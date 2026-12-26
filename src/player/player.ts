import * as Tone from 'tone';
import { audio, LOOK_AHEAD } from '../audio/engine';
import type { Song, SongNote } from './song';

type Listener = () => void;
export type PracticeMilestone = '¡Crack!' | '¡Brutal!' | '¡Imparable!';
export interface PracticeHitEvent {
  midi: number;
  hits: number;
  combo: number;
  maxCombo: number;
  accuracy: number;
  chordSize: number;
  timingErrorMs: number;
  milestone: PracticeMilestone | null;
}
export type PracticeHitHandler = (ev: PracticeHitEvent) => void;
export type HandFilter = 'both' | 'left' | 'right';

/** Ventana (en segundos de canción) para aceptar una pulsación ligeramente anticipada en Modo Aprender. */
const EARLY_WINDOW = 0.28;
/** Ventana tolerante (±220 ms) para emparejar notas en modo tocar-encima (no Espera). */
const PLAY_ALONG_WINDOW = 0.22;
/** Notas separadas menos de esto se agrupan como un mismo acorde simultáneo. */
const CHORD_EPS = 0.055;
/** Separación mínima (s) para activar un bucle A-B válido. */
const MIN_LOOP_SPAN = 0.25;

/**
 * Reproductor de archivos .mid sincronizado con Tone.Transport.seconds.
 * Soporta Modo Aprender (espera real en la línea del teclado para teclado PC y piano MIDI USB),
 * seguimiento de práctica (hits, racha, racha máxima, precisión), filtro de manos y bucle A-B opcional.
 */
class SongPlayer {
  song: Song | null = null;
  playing = false;
  rate = 1;
  learnMode = false;
  handFilter: HandFilter = 'both';

  /** Marcadores de bucle A-B (en segundos de canción). */
  loopA: number | null = null;
  loopB: number | null = null;
  loopEnabled = false;

  /** Teclas exactas que el usuario debe pulsar ahora en Modo Aprender. */
  waitingFor = new Set<number>();

  /** Seguimiento de práctica activo siempre que hay una canción cargada. */
  hits = 0;
  misses = 0;
  combo = 0;
  maxCombo = 0;

  /** Notificación cuando el usuario acierta una nota/acorde en Modo Espera o tocando encima. */
  onPracticeHit: PracticeHitHandler | null = null;

  private part: Tone.Part<{ time: number; n: SongNote }> | null = null;
  private listeners = new Set<Listener>();
  private cursor = 0;
  private cleared = new Set<number>();
  private matchedPlayNotes = new Set<number>();
  private presses = new Map<number, { t: number; used: boolean }>();
  private waitIdx: number[] = [];
  private waitGroupSize = 1;

  private get transport() {
    return Tone.getTransport();
  }

  get waitMode(): boolean {
    return this.learnMode;
  }

  get streak(): number {
    return this.combo;
  }

  get accuracy(): number {
    const total = this.hits + this.misses;
    return total > 0 ? Math.round((this.hits / total) * 100) : 100;
  }

  get hasValidLoop(): boolean {
    return (
      this.loopA !== null &&
      this.loopB !== null &&
      this.loopB - this.loopA >= MIN_LOOP_SPAN
    );
  }

  matchesHand(hand: 0 | 1): boolean {
    if (this.handFilter === 'both') return true;
    return this.handFilter === 'right' ? hand === 0 : hand === 1;
  }

  subscribe = (fn: Listener) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  private emit() {
    this.listeners.forEach((l) => l());
  }

  private resetPracticeStats() {
    this.hits = 0;
    this.misses = 0;
    this.combo = 0;
    this.maxCombo = 0;
    this.matchedPlayNotes.clear();
  }

  private clearPlayMatchesFrom(songTime: number) {
    const notes = this.song?.notes;
    if (!notes || this.matchedPlayNotes.size === 0) return;
    for (const idx of Array.from(this.matchedPlayNotes)) {
      const n = notes[idx];
      if (!n || n.time >= songTime - 0.01) {
        this.matchedPlayNotes.delete(idx);
      }
    }
  }

  private firstPlayableNoteTime(): number {
    const notes = this.song?.notes;
    if (!notes) return Infinity;
    for (let i = 0; i < notes.length; i++) {
      if (this.matchesHand(notes[i].hand)) return notes[i].time;
    }
    return Infinity;
  }

  private firstIndexAtOrAfter(notes: SongNote[], targetTime: number): number {
    let lo = 0;
    let hi = notes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (notes[mid].time < targetTime) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private detectMilestone(prevCombo: number, nextCombo: number): PracticeMilestone | null {
    if (prevCombo < 50 && nextCombo >= 50) return '¡Imparable!';
    if (prevCombo < 30 && nextCombo >= 30) return '¡Brutal!';
    if (prevCombo < 15 && nextCombo >= 15) return '¡Crack!';
    return null;
  }

  private recordHit(
    midi: number,
    chordSize: number,
    timingErrorSec: number,
    emitCallout: boolean,
  ) {
    const prevCombo = this.combo;
    this.hits++;
    this.combo++;
    if (this.combo > this.maxCombo) this.maxCombo = this.combo;
    const milestone = this.detectMilestone(prevCombo, this.combo);
    if (emitCallout || milestone !== null) {
      this.onPracticeHit?.({
        midi,
        hits: this.hits,
        combo: this.combo,
        maxCombo: this.maxCombo,
        accuracy: this.accuracy,
        chordSize,
        timingErrorMs: Math.round(Math.abs(timingErrorSec) * 1000),
        milestone,
      });
    }
  }

  private recordMiss() {
    this.misses++;
    this.combo = 0;
  }

  load(song: Song | null) {
    this.stop();
    this.song = song;
    this.resetPracticeStats();
    this.loopA = null;
    this.loopB = null;
    this.loopEnabled = false;
    this.reschedule(0);
    this.emit();
  }

  /** Tiempo de canción sincronizado con Tone.Transport.seconds. */
  get time(): number {
    const t = this.transport;
    let s = t.seconds;
    if (t.state === 'started' && !this.learnMode) s -= LOOK_AHEAD;
    return Math.max(0, s) * this.rate;
  }

  private reschedule(songTime: number) {
    this.part?.dispose();
    this.part = null;
    const song = this.song;
    if (!song) return;
    const rate = this.rate;
    const events = song.notes
      .filter((n) => this.matchesHand(n.hand))
      .map((n) => ({ time: n.time / rate, n }));
    this.part = new Tone.Part((time, ev) => {
      // En Modo Aprender el usuario toca las notas manualmente; no suenan automáticamente.
      if (this.learnMode) return;
      audio.playScheduled(ev.n.midi, ev.n.duration / rate, time, ev.n.velocity);
    }, events);
    this.part.start(0);
    this.transport.seconds = songTime / rate;
    this.resetWait(songTime);
  }

  private resetWait(songTime: number) {
    this.cleared.clear();
    this.presses.clear();
    this.waitingFor.clear();
    this.waitIdx = [];
    this.waitGroupSize = 1;
    const notes = this.song?.notes ?? [];
    let i = 0;
    while (i < notes.length && (notes[i].time < songTime - 0.001 || !this.matchesHand(notes[i].hand))) i++;
    this.cursor = i;
  }

  private finishedRun = false;

  async play() {
    if (!this.song) return;
    await audio.unlock();
    if (this.finishedRun) {
      this.finishedRun = false;
      this.resetPracticeStats();
    }
    if (this.loopEnabled && this.hasValidLoop && this.loopA !== null && this.loopB !== null) {
      if (this.time < this.loopA - 0.05 || this.time >= this.loopB - 0.05) {
        this.seek(this.loopA);
      }
    } else if (this.time >= this.song.duration - 0.05) {
      this.seek(0);
    }
    this.transport.start();
    this.playing = true;
    this.emit();
  }

  pause() {
    if (!this.playing && this.waitingFor.size === 0) return;
    this.transport.pause();
    this.playing = false;
    this.waitingFor.clear();
    this.waitIdx = [];
    audio.stopScheduled();
    this.emit();
  }

  toggle() {
    if (this.playing) this.pause();
    else void this.play();
  }

  stop(markFinished = false) {
    this.transport.stop();
    this.transport.seconds = 0;
    this.playing = false;
    this.waitingFor.clear();
    this.waitIdx = [];
    this.finishedRun = markFinished;
    if (this.song) audio.stopScheduled();
    this.resetWait(0);
    this.emit();
  }

  restart() {
    if (!this.song) return;
    this.finishedRun = false;
    this.seek(0);
  }

  seek(songTime: number) {
    if (!this.song) return;
    const wasPlaying = this.playing;
    const target = Math.max(0, Math.min(songTime, this.song.duration));
    if (wasPlaying) this.transport.pause();
    audio.stopScheduled();
    this.transport.seconds = target / this.rate;
    this.finishedRun = false;
    if (target <= 0.01) {
      this.resetPracticeStats();
    } else {
      this.clearPlayMatchesFrom(target);
    }
    this.resetWait(target);
    if (wasPlaying) this.transport.start();
    this.emit();
  }

  setRate(rate: number) {
    if (rate === this.rate) return;
    const songTime = this.time;
    const wasStarted = this.transport.state === 'started';
    const wasWaiting = this.waitingFor.size > 0;
    if (wasStarted) this.transport.pause();
    this.rate = rate;
    this.reschedule(songTime);
    // Si estaba esperando una tecla, el reloj debe permanecer detenido hasta acertar.
    if (wasStarted && !wasWaiting) this.transport.start();
    this.emit();
  }

  setHandFilter(filter: HandFilter) {
    if (this.handFilter === filter) return;
    const songTime = this.time;
    const wasStarted = this.transport.state === 'started';
    const wasPlaying = this.playing;
    if (wasStarted) this.transport.pause();
    audio.stopScheduled();
    this.handFilter = filter;
    this.clearPlayMatchesFrom(Math.max(0, songTime - PLAY_ALONG_WINDOW));
    this.reschedule(songTime);
    if (wasPlaying) this.transport.start();
    this.emit();
  }

  setLoopA(sec?: number) {
    if (!this.song) return;
    const t = Math.max(0, Math.min(sec ?? this.time, this.song.duration));
    this.loopA = t;
    if (this.loopB !== null && this.loopB - this.loopA < MIN_LOOP_SPAN) {
      this.loopB = null;
      this.loopEnabled = false;
    } else if (this.loopB !== null) {
      this.loopEnabled = true;
    }
    this.emit();
  }

  setLoopB(sec?: number) {
    if (!this.song) return;
    const t = Math.max(0, Math.min(sec ?? this.time, this.song.duration));
    if (this.loopA === null || t - this.loopA < MIN_LOOP_SPAN) {
      this.loopA = Math.max(0, t - Math.min(4, t));
    }
    this.loopB = t;
    this.loopEnabled = this.hasValidLoop;
    this.emit();
  }

  toggleLoop() {
    if (!this.hasValidLoop) return;
    this.loopEnabled = !this.loopEnabled;
    if (this.loopEnabled && this.loopA !== null && this.loopB !== null) {
      const cur = this.time;
      if (cur < this.loopA || cur >= this.loopB) {
        this.seek(this.loopA);
      }
    }
    this.emit();
  }

  clearLoop() {
    if (this.loopA === null && this.loopB === null && !this.loopEnabled) return;
    this.loopA = null;
    this.loopB = null;
    this.loopEnabled = false;
    this.emit();
  }

  setLearnMode(on: boolean) {
    if (this.learnMode === on) return;
    this.learnMode = on;
    this.combo = 0;
    const curTime = this.time;
    if (on) {
      audio.stopScheduled();
    }
    this.clearPlayMatchesFrom(Math.max(0, curTime - PLAY_ALONG_WINDOW));
    this.resetWait(curTime);
    if (!on && this.playing && this.transport.state !== 'started') {
      this.transport.start();
    }
    this.emit();
  }

  toggleLearnMode() {
    this.setLearnMode(!this.learnMode);
  }

  /** Registra cada pulsación del usuario (teclado PC, ratón o piano MIDI USB). */
  userPress(midi: number) {
    if (!this.song || !this.playing) return;
    const now = this.time;

    if (this.learnMode) {
      this.presses.set(midi, { t: now, used: false });

      if (this.waitingFor.has(midi)) {
        this.waitingFor.delete(midi);
        for (const i of this.waitIdx) {
          if (this.song.notes[i].midi === midi) this.cleared.add(i);
        }
        this.presses.get(midi)!.used = true;
        const chordComplete = this.waitingFor.size === 0;
        const groupSize = this.waitGroupSize;
        if (chordComplete) {
          this.waitIdx = [];
        }
        this.recordHit(midi, groupSize, 0, chordComplete);

        if (chordComplete && this.playing) {
          void audio.unlock();
          if (this.transport.state !== 'started') this.transport.start();
        }
        this.emit();
      } else if (this.waitingFor.size > 0) {
        // Tecla distinta mientras se espera un objetivo: reinicia racha suavemente sin romper la pausa
        this.recordMiss();
        this.emit();
      } else {
        // Pulsación anticipada mientras corre el reloj en Modo Espera: no penalizar si coincide con una nota próxima
        const notes = this.song.notes;
        let matchesSoon = false;
        const start = this.firstIndexAtOrAfter(notes, now - 0.05);
        for (let i = start; i < notes.length && notes[i].time <= now + EARLY_WINDOW + 0.08; i++) {
          if (!this.cleared.has(i) && this.matchesHand(notes[i].hand) && notes[i].midi === midi) {
            matchesSoon = true;
            break;
          }
        }
        if (!matchesSoon && (this.hits > 0 || now >= this.firstPlayableNoteTime() - EARLY_WINDOW)) {
          this.recordMiss();
          this.emit();
        }
      }
      return;
    }

    // Modo tocar-encima (no Espera): empareja pulsaciones dentro de ±220 ms (cada nota a lo sumo una vez)
    const notes = this.song.notes;
    const win = PLAY_ALONG_WINDOW * Math.max(1, this.rate);
    const startIdx = this.firstIndexAtOrAfter(notes, now - win);
    let bestIdx = -1;
    let bestErr = Infinity;

    for (let i = startIdx; i < notes.length && notes[i].time <= now + win; i++) {
      if (this.matchedPlayNotes.has(i)) continue;
      const n = notes[i];
      if (n.midi !== midi || !this.matchesHand(n.hand)) continue;
      const err = Math.abs(n.time - now);
      if (err <= win && err < bestErr) {
        bestErr = err;
        bestIdx = i;
      }
    }

    if (bestIdx >= 0) {
      this.matchedPlayNotes.add(bestIdx);
      const hitTime = notes[bestIdx].time;
      let chordSize = 1;
      for (let j = bestIdx - 1; j >= 0 && hitTime - notes[j].time <= CHORD_EPS; j--) {
        if (this.matchesHand(notes[j].hand)) chordSize++;
      }
      for (let j = bestIdx + 1; j < notes.length && notes[j].time - hitTime <= CHORD_EPS; j++) {
        if (this.matchesHand(notes[j].hand)) chordSize++;
      }
      this.recordHit(midi, chordSize, hitTime - now, true);
      this.emit();
    } else if (this.hits > 0 || now >= this.firstPlayableNoteTime() - win) {
      this.recordMiss();
      this.emit();
    }
  }

  /** Ejecutado a 60 FPS desde el visualizador: pausa al llegar notas en Modo Aprender, aplica bucle A-B y detecta fin. */
  tick() {
    const song = this.song;
    if (!song || !this.playing) return;
    const t = this.time;

    if (this.learnMode && this.waitingFor.size === 0) {
      const notes = song.notes;
      while (this.cursor < notes.length && (this.cleared.has(this.cursor) || !this.matchesHand(notes[this.cursor].hand))) {
        this.cursor++;
      }
      if (this.cursor < notes.length && notes[this.cursor].time <= t) {
        const t0 = notes[this.cursor].time;
        const group: number[] = [];
        for (let i = this.cursor; i < notes.length && notes[i].time <= t0 + CHORD_EPS; i++) {
          if (!this.cleared.has(i) && this.matchesHand(notes[i].hand)) group.push(i);
        }
        const pending: number[] = [];
        const matched: { midi: number; err: number }[] = [];
        for (const i of group) {
          const p = this.presses.get(notes[i].midi);
          if (p && !p.used && p.t >= notes[i].time - EARLY_WINDOW) {
            p.used = true;
            this.cleared.add(i);
            matched.push({ midi: notes[i].midi, err: notes[i].time - p.t });
          } else {
            pending.push(i);
          }
        }
        for (let mIdx = 0; mIdx < matched.length; mIdx++) {
          const isFinal = mIdx === matched.length - 1 && pending.length === 0;
          this.recordHit(matched[mIdx].midi, group.length, matched[mIdx].err, isFinal);
        }
        if (pending.length) {
          // Congela por completo el reloj de la canción en el instante exacto del acorde.
          if (this.transport.state === 'started') this.transport.pause();
          this.transport.seconds = t0 / this.rate;
          this.waitIdx = pending;
          this.waitGroupSize = group.length;
          this.waitingFor = new Set(pending.map((i) => notes[i].midi));
          this.emit();
        } else if (matched.length > 0) {
          this.emit();
        }
      }
    }

    // Bucle A-B continuo cuando no estamos congelados esperando una tecla
    if (
      this.loopEnabled &&
      this.hasValidLoop &&
      this.loopA !== null &&
      this.loopB !== null &&
      this.waitingFor.size === 0 &&
      t >= this.loopB
    ) {
      this.seek(this.loopA);
      return;
    }

    // Nunca detener la canción mientras el Modo Aprender espera una tecla.
    if (this.waitingFor.size === 0 && this.time >= song.duration + 0.35) {
      this.stop(true);
    }
  }
}

export const player = new SongPlayer();

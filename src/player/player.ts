import * as Tone from 'tone';
import { audio, LOOK_AHEAD } from '../audio/engine';
import type { Song, SongNote } from './song';

type Listener = () => void;
export type LearnHitHandler = (midi: number, streak: number, chordSize: number) => void;
export type HandFilter = 'both' | 'left' | 'right';

/** Ventana (en segundos de canción) para aceptar una pulsación ligeramente anticipada en Modo Aprender. */
const EARLY_WINDOW = 0.28;
/** Notas separadas menos de esto se agrupan como un mismo acorde simultáneo. */
const CHORD_EPS = 0.055;
/** Separación mínima (s) para activar un bucle A-B válido. */
const MIN_LOOP_SPAN = 0.25;

/**
 * Reproductor de archivos .mid sincronizado con Tone.Transport.seconds.
 * Soporta Modo Aprender (espera real en la línea del teclado para teclado PC y piano MIDI USB),
 * filtro de manos (Ambas / Izquierda / Derecha) y bucle A-B opcional.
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

  /** Continuidad de aciertos seguidos en Modo Aprender (para recompensas exclusivas). */
  streak = 0;

  /** Notificación exclusiva cuando el usuario acierta en Modo Aprender. */
  onLearnHit: LearnHitHandler | null = null;

  private part: Tone.Part<{ time: number; n: SongNote }> | null = null;
  private listeners = new Set<Listener>();
  private cursor = 0;
  private cleared = new Set<number>();
  private presses = new Map<number, { t: number; used: boolean }>();
  private waitIdx: number[] = [];
  private waitGroupSize = 1;

  private get transport() {
    return Tone.getTransport();
  }

  get waitMode(): boolean {
    return this.learnMode;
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

  load(song: Song | null) {
    this.stop();
    this.song = song;
    this.streak = 0;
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

  async play() {
    if (!this.song) return;
    await audio.unlock();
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

  stop() {
    this.transport.stop();
    this.transport.seconds = 0;
    this.playing = false;
    this.waitingFor.clear();
    this.waitIdx = [];
    if (this.song) audio.stopScheduled();
    this.resetWait(0);
    this.emit();
  }

  seek(songTime: number) {
    if (!this.song) return;
    const wasPlaying = this.playing;
    const target = Math.max(0, Math.min(songTime, this.song.duration));
    if (wasPlaying) this.transport.pause();
    audio.stopScheduled();
    this.transport.seconds = target / this.rate;
    if (target <= 0.01) this.streak = 0;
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
    this.streak = 0;
    const curTime = this.time;
    if (on) {
      audio.stopScheduled();
    }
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
    if (!this.song || !this.learnMode || !this.playing) return;
    const now = this.time;
    this.presses.set(midi, { t: now, used: false });

    if (this.waitingFor.has(midi)) {
      this.waitingFor.delete(midi);
      for (const i of this.waitIdx) {
        if (this.song.notes[i].midi === midi) this.cleared.add(i);
      }
      this.presses.get(midi)!.used = true;
      this.streak++;

      if (this.waitingFor.size === 0) {
        const groupSize = this.waitGroupSize;
        this.waitIdx = [];
        this.onLearnHit?.(midi, this.streak, groupSize);
        if (this.playing) {
          void audio.unlock();
          if (this.transport.state !== 'started') this.transport.start();
        }
      }
      this.emit();
    } else if (this.waitingFor.size > 0) {
      // Tecla distinta mientras se espera un objetivo: reinicia la racha de continuidad
      this.streak = 0;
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
        let lastMatchedMidi = -1;
        for (const i of group) {
          const p = this.presses.get(notes[i].midi);
          if (p && !p.used && p.t >= notes[i].time - EARLY_WINDOW) {
            p.used = true;
            this.cleared.add(i);
            this.streak++;
            lastMatchedMidi = notes[i].midi;
          } else {
            pending.push(i);
          }
        }
        if (pending.length) {
          // Congela por completo el reloj de la canción en el instante exacto del acorde.
          if (this.transport.state === 'started') this.transport.pause();
          this.transport.seconds = t0 / this.rate;
          this.waitIdx = pending;
          this.waitGroupSize = group.length;
          this.waitingFor = new Set(pending.map((i) => notes[i].midi));
          this.emit();
        } else if (lastMatchedMidi >= 0) {
          this.onLearnHit?.(lastMatchedMidi, this.streak, group.length);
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
      this.stop();
    }
  }
}

export const player = new SongPlayer();

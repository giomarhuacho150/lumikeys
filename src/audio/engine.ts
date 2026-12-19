import * as Tone from 'tone';
import { toneNote } from '../lib/notes';

export type InstrumentId = 'grand' | 'felt' | 'epiano';
export type LoadState = 'loading' | 'ready' | 'error';

/** Latencia de planificación: baja para tocar en vivo. */
export const LOOK_AHEAD = 0.05;

const SALAMANDER_BASE = 'https://tonejs.github.io/audio/salamander/';

function salamanderUrls(): Record<string, string> {
  const urls: Record<string, string> = { A0: 'A0.mp3', C8: 'C8.mp3' };
  for (let o = 1; o <= 7; o++) {
    urls[`C${o}`] = `C${o}.mp3`;
    urls[`D#${o}`] = `Ds${o}.mp3`;
    urls[`F#${o}`] = `Fs${o}.mp3`;
    urls[`A${o}`] = `A${o}.mp3`;
  }
  return urls;
}

/** Cualquier fuente sonora capaz de atacar/soltar notas. */
interface Voice {
  triggerAttack(note: string, time?: number, velocity?: number): unknown;
  triggerRelease(note: string, time?: number): unknown;
  triggerAttackRelease(note: string, duration: number, time?: number, velocity?: number): unknown;
}

type Listener = () => void;

/**
 * Motor de audio de LumiKeys.
 * - Tone.Sampler (Salamander Grand Piano) compartido entre "Grand" y "Felt".
 * - Sintetizador polifónico de respaldo instantáneo mientras cargan las muestras.
 * - Pedal de sustain con notas retenidas.
 */
class AudioEngine {
  private initialized = false;
  private unlocked = false;
  private master!: Tone.Volume;

  private fallback!: Tone.PolySynth;
  private grand: Tone.Sampler | null = null;
  private felt: Tone.Sampler | null = null;
  private epiano!: Tone.PolySynth<Tone.FMSynth>;

  private grandBus!: Tone.Gain;
  private feltBus!: Tone.Gain;
  private epBus!: Tone.Gain;
  private grandVerb!: Tone.Reverb;
  private feltVerb!: Tone.Reverb;
  private epVerb!: Tone.Reverb;
  private reverbAmount = 0.42;

  instrument: InstrumentId = 'grand';
  loadState: LoadState = 'loading';
  private listeners = new Set<Listener>();

  // estado de notas en vivo
  private live = new Map<number, { voice: Voice; note: string }>();
  private held = new Set<number>();
  private sustained = new Set<number>();
  private decayTimers = new Map<number, number>();
  private pedalDown = false;
  sustain = true;

  /** Crea el grafo de audio (puede hacerse antes del gesto del usuario). */
  init() {
    if (this.initialized) return;
    this.initialized = true;
    Tone.setContext(new Tone.Context({ latencyHint: 'interactive', lookAhead: LOOK_AHEAD }));

    this.master = new Tone.Volume(0).toDestination();
    const limiter = new Tone.Limiter(-1).connect(this.master);
    const comp = new Tone.Compressor({ threshold: -14, ratio: 2.2, attack: 0.015, release: 0.22 }).connect(limiter);

    // --- Bus Grand Piano: presencia brillante, cuerpo grave y reverb cálida de sala de concierto
    this.grandVerb = new Tone.Reverb({ decay: 2.5, preDelay: 0.015, wet: 0.19 }).connect(comp);
    const grandEq = new Tone.EQ3({
      low: 1.5,
      mid: 0.4,
      high: 2.4,
      lowFrequency: 220,
      highFrequency: 2800,
    }).connect(this.grandVerb);
    this.grandBus = new Tone.Gain(1.5).connect(grandEq);

    // --- Bus Felt Lo-Fi: paso bajo cálido + leve "wow" + reverb suave
    this.feltVerb = new Tone.Reverb({ decay: 3.6, preDelay: 0.02, wet: 0.34 }).connect(comp);
    const feltFilter = new Tone.Filter({ type: 'lowpass', frequency: 1350, rolloff: -24, Q: 0.4 }).connect(this.feltVerb);
    const feltWow = new Tone.Vibrato({ frequency: 0.6, depth: 0.04, wet: 1 }).connect(feltFilter);
    this.feltBus = new Tone.Gain(1.25).connect(feltWow);

    // --- Bus Electric Piano: tremolo + chorus + reverb
    this.epVerb = new Tone.Reverb({ decay: 2.2, wet: 0.2 }).connect(comp);
    const epChorus = new Tone.Chorus({ frequency: 0.8, delayTime: 3.5, depth: 0.35, wet: 0.35 }).connect(this.epVerb).start();
    const epTrem = new Tone.Tremolo({ frequency: 4.2, depth: 0.28, spread: 120 }).connect(epChorus).start();
    this.epBus = new Tone.Gain(0.9).connect(epTrem);

    this.epiano = new Tone.PolySynth(Tone.FMSynth, {
      harmonicity: 1,
      modulationIndex: 2.6,
      oscillator: { type: 'sine' },
      modulation: { type: 'sine' },
      envelope: { attack: 0.002, decay: 1.9, sustain: 0.18, release: 0.9 },
      modulationEnvelope: { attack: 0.002, decay: 0.55, sustain: 0.12, release: 0.5 },
      volume: -9,
    }).connect(this.epBus);
    this.epiano.maxPolyphony = 40;

    // --- Respaldo instantáneo (suena desde el primer milisegundo con decaimiento natural)
    this.fallback = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'triangle8' },
      envelope: { attack: 0.004, decay: 1.9, sustain: 0, release: 1.6 },
      volume: -7,
    }).connect(this.grandBus);
    this.fallback.maxPolyphony = 48;

    this.applyReverb();
    this.loadSamples();
  }

  private applyReverb() {
    if (!this.initialized) return;
    const a = Math.max(0, Math.min(1, this.reverbAmount));
    this.grandVerb.wet.rampTo(a * 0.5, 0.08);
    this.feltVerb.wet.rampTo(a * 0.72, 0.08);
    this.epVerb.wet.rampTo(a * 0.5, 0.08);
  }

  /** Controla la mezcla de reverb (0..1) manteniendo el carácter de cada instrumento. */
  setReverb(v01: number) {
    this.init();
    this.reverbAmount = Math.max(0, Math.min(1, v01));
    this.applyReverb();
  }

  /** Ajusta el tamaño de sala (decay del convolver) del instrumento activo. */
  setReverbDecay(decaySec: number) {
    this.init();
    const d = Math.max(0.6, Math.min(8, decaySec));
    const verb = this.instrument === 'felt' ? this.feltVerb : this.instrument === 'epiano' ? this.epVerb : this.grandVerb;
    if (Math.abs(Number(verb.decay) - d) > 0.05) verb.decay = d;
  }

  private loadSamples() {
    const urls = salamanderUrls();
    const buffers = new Tone.ToneAudioBuffers({
      urls,
      baseUrl: SALAMANDER_BASE,
      onload: () => {
        const map: Record<string, Tone.ToneAudioBuffer> = {};
        Object.keys(urls).forEach((k) => (map[k] = buffers.get(k)));
        this.grand = new Tone.Sampler({ urls: map, release: 2.6, attack: 0, volume: 3 }).connect(this.grandBus);
        this.felt = new Tone.Sampler({ urls: map, release: 3.2, attack: 0.012, volume: -1 }).connect(this.feltBus);
        this.setLoadState('ready');
      },
      onerror: (e) => {
        console.warn('[LumiKeys] No se pudieron cargar las muestras, usando sintetizador.', e);
        this.setLoadState('error');
      },
    });
  }

  private setLoadState(s: LoadState) {
    this.loadState = s;
    this.emit();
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

  /** Desbloquea el AudioContext. Llamar desde cualquier gesto del usuario. */
  async unlock() {
    this.init();
    if (this.unlocked && Tone.getContext().state === 'running') return;
    try {
      await Tone.start();
      this.unlocked = Tone.getContext().state === 'running';
    } catch {
      /* el navegador aún no lo permite; se reintentará en el siguiente gesto */
    }
  }

  get isRunning() {
    return this.initialized && Tone.getContext().state === 'running';
  }

  get sustainedNotes(): ReadonlySet<number> {
    return this.sustained;
  }

  setInstrument(id: InstrumentId) {
    this.instrument = id;
    this.emit();
  }

  setVolume(v01: number) {
    this.init();
    this.master.volume.rampTo(v01 <= 0 ? -Infinity : Tone.gainToDb(v01) + 2, 0.04);
  }

  /** Voz activa para el instrumento seleccionado (o el respaldo si aún carga). */
  private currentVoice(): Voice {
    switch (this.instrument) {
      case 'grand':
        return this.grand ?? this.fallback;
      case 'felt':
        return this.felt ?? this.fallback;
      case 'epiano':
        return this.epiano;
    }
  }

  private clearDecayTimer(midi: number) {
    const id = this.decayTimers.get(midi);
    if (id !== undefined) {
      window.clearTimeout(id);
      this.decayTimers.delete(midi);
    }
  }

  private clearAllDecayTimers() {
    this.decayTimers.forEach((id) => window.clearTimeout(id));
    this.decayTimers.clear();
  }

  private scheduleWarmRelease(midi: number) {
    this.clearDecayTimer(midi);
    // Decaimiento cálido y realista de piano de cola cuando sustain está activo por defecto
    const id = window.setTimeout(() => {
      this.decayTimers.delete(midi);
      if (this.pedalDown || this.held.has(midi)) return;
      if (this.sustained.delete(midi)) {
        this.release(midi);
      }
    }, 1850);
    this.decayTimers.set(midi, id);
  }

  // ---------- Notas en vivo (teclado, ratón, MIDI) ----------
  noteOn(midi: number, velocity = 0.75) {
    this.init();
    if (Tone.getContext().state !== 'running') void this.unlock();
    this.clearDecayTimer(midi);
    const now = Tone.immediate();
    const prev = this.live.get(midi);
    if (prev) prev.voice.triggerRelease(prev.note, now);
    const voice = this.currentVoice();
    const note = toneNote(midi);
    voice.triggerAttack(note, now, velocity);
    this.live.set(midi, { voice, note });
    this.held.add(midi);
    this.sustained.delete(midi);
  }

  noteOff(midi: number) {
    this.held.delete(midi);
    if (this.sustain) {
      if (this.live.has(midi)) {
        this.sustained.add(midi);
        if (!this.pedalDown) {
          this.scheduleWarmRelease(midi);
        }
      }
      return;
    }
    this.release(midi);
  }

  private release(midi: number) {
    this.clearDecayTimer(midi);
    const v = this.live.get(midi);
    if (!v) return;
    v.voice.triggerRelease(v.note, Tone.immediate());
    this.live.delete(midi);
  }

  private dampSustained() {
    this.clearAllDecayTimers();
    this.sustained.forEach((m) => {
      if (!this.held.has(m)) this.release(m);
    });
    this.sustained.clear();
  }

  /** Pedal opcional (Space): mantiene sustain ilimitado mientras se pulsa y limpia colas al soltar. */
  pressPedal() {
    this.pedalDown = true;
    this.clearAllDecayTimers();
    if (!this.sustain) {
      this.sustain = true;
      this.emit();
    }
  }

  releasePedal() {
    this.pedalDown = false;
    this.dampSustained();
  }

  setSustain(on: boolean) {
    if (on) {
      this.pedalDown = true;
      this.clearAllDecayTimers();
    } else {
      this.pedalDown = false;
      this.dampSustained();
    }
    if (this.sustain === on) return;
    this.sustain = on;
    this.emit();
  }

  releaseAll() {
    this.pedalDown = false;
    this.clearAllDecayTimers();
    this.held.clear();
    this.sustained.clear();
    [...this.live.keys()].forEach((m) => this.release(m));
  }

  // ---------- Notas programadas (reproductor) ----------
  playScheduled(midi: number, duration: number, time: number, velocity: number) {
    this.init();
    const voice = this.currentVoice();
    voice.triggerAttackRelease(toneNote(midi), Math.max(0.05, duration), time, velocity);
  }

  stopScheduled() {
    if (!this.initialized) return;
    // corta colas del reproductor sin afectar a lo que el usuario mantiene pulsado
    this.clearAllDecayTimers();
    const now = Tone.immediate();
    [this.grand, this.felt].forEach((s) => s?.releaseAll(now));
    this.epiano.releaseAll(now);
    this.fallback.releaseAll(now);
    this.live.clear();
    this.held.clear();
    this.sustained.clear();
  }
}

export const audio = new AudioEngine();

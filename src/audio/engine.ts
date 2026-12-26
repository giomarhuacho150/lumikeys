import * as Tone from 'tone';
import { toneNote } from '../lib/notes';

export type InstrumentId = 'grand' | 'felt' | 'epiano';
export type LoadState = 'loading' | 'ready' | 'error';

/** Latencia de planificación: equilibrada para evitar underruns en Firefox/Linux y mantener tacto ágil. */
export const LOOK_AHEAD = 0.06;

/** Límite estricto de voces simultáneas en vivo para evitar explosión de polifonía con Sustain ON. */
const MAX_LIVE_VOICES = 24;
/** Límite estricto de voces para sintetizadores polifónicos (FM / respaldo). */
const MAX_SYNTH_POLYPHONY = 24;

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

export interface OriginalAudioHandle {
  source: AudioBufferSourceNode;
  gain: GainNode;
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
 * - Cadena limpia con margen dinámico (headroom) + Compresor suave + Volumen maestro + Tone.Limiter(-1.5) al final.
 * - Cero asignaciones de nodos de audio por pulsación.
 * - Polifonía acotada (24 voces) con voice-stealing suave de notas sostenidas más antiguas.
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
  private originalBus!: Tone.Gain;
  private grandVerb!: Tone.Reverb;
  private feltVerb!: Tone.Reverb;
  private epVerb!: Tone.Reverb;
  private reverbAmount = 0.36;

  instrument: InstrumentId = 'grand';
  loadState: LoadState = 'loading';
  private listeners = new Set<Listener>();

  // Estado de notas en vivo (Map preserva orden de inserción para voice-stealing determinista)
  private live = new Map<number, { voice: Voice; note: string }>();
  private held = new Set<number>();
  private sustained = new Set<number>();
  private decayTimers = new Map<number, number>();
  private pedalDown = false;
  sustain = true;

  /** Crea el grafo de audio una sola vez (cero nodos creados al tocar). */
  init() {
    if (this.initialized) return;
    this.initialized = true;
    Tone.setContext(new Tone.Context({ latencyHint: 'interactive', lookAhead: LOOK_AHEAD }));

    // Limitador maestro SIEMPRE al final de la cadena para garantizar 0 dBFS clipping incluso con acordes apilados
    const masterLimiter = new Tone.Limiter(-1.5).toDestination();
    this.master = new Tone.Volume(-1.5).connect(masterLimiter);
    const comp = new Tone.Compressor({
      threshold: -18,
      ratio: 3.0,
      knee: 12,
      attack: 0.012,
      release: 0.24,
    }).connect(this.master);
    // Margen de seguridad previo al compresor para absorber acordes densos y glissandos con Sustain
    const headroom = new Tone.Gain(0.62).connect(comp);
    // Bus directo y transparente para "Audio original" (conectado al volumen maestro y limitador, sin reverb)
    this.originalBus = new Tone.Gain(0.95).connect(this.master);

    // --- Bus Grand Piano: equilibrado, cálido y sin picos agresivos
    this.grandVerb = new Tone.Reverb({ decay: 2.1, preDelay: 0.015, wet: 0.17 }).connect(headroom);
    const grandEq = new Tone.EQ3({
      low: 0.8,
      mid: 0.0,
      high: 1.5,
      lowFrequency: 210,
      highFrequency: 3000,
    }).connect(this.grandVerb);
    this.grandBus = new Tone.Gain(0.95).connect(grandEq);

    // --- Bus Felt Lo-Fi: paso bajo suave + leve modulación + reverb acogedora
    this.feltVerb = new Tone.Reverb({ decay: 2.9, preDelay: 0.02, wet: 0.28 }).connect(headroom);
    const feltFilter = new Tone.Filter({ type: 'lowpass', frequency: 1350, rolloff: -24, Q: 0.4 }).connect(this.feltVerb);
    const feltWow = new Tone.Vibrato({ frequency: 0.55, depth: 0.035, wet: 1 }).connect(feltFilter);
    this.feltBus = new Tone.Gain(0.9).connect(feltWow);

    // --- Bus Electric Piano: ligero chorus + tremolo + filtro suave anti-aliasing en agudos
    this.epVerb = new Tone.Reverb({ decay: 1.9, wet: 0.18 }).connect(headroom);
    const epChorus = new Tone.Chorus({ frequency: 0.75, delayTime: 3.2, depth: 0.28, wet: 0.28 }).connect(this.epVerb).start();
    const epTrem = new Tone.Tremolo({ frequency: 3.8, depth: 0.22, spread: 90 }).connect(epChorus).start();
    const epLowpass = new Tone.Filter({ type: 'lowpass', frequency: 4800, rolloff: -12, Q: 0.3 }).connect(epTrem);
    this.epBus = new Tone.Gain(0.75).connect(epLowpass);

    // PolySynth FM controlado: polifonía limitada y colas de release limpias para evitar saturación/zumbidos
    this.epiano = new Tone.PolySynth(Tone.FMSynth, {
      harmonicity: 1,
      modulationIndex: 2.1,
      oscillator: { type: 'sine' },
      modulation: { type: 'sine' },
      envelope: { attack: 0.005, decay: 1.55, sustain: 0.14, release: 0.55 },
      modulationEnvelope: { attack: 0.004, decay: 0.45, sustain: 0.08, release: 0.32 },
      volume: -11,
    }).connect(this.epBus);
    this.epiano.maxPolyphony = MAX_SYNTH_POLYPHONY;

    // --- Respaldo instantáneo ligero mientras cargan las muestras de Salamander
    this.fallback = new Tone.PolySynth(Tone.Synth, {
      oscillator: { type: 'triangle' },
      envelope: { attack: 0.006, decay: 1.5, sustain: 0, release: 0.85 },
      volume: -11,
    }).connect(this.grandBus);
    this.fallback.maxPolyphony = MAX_SYNTH_POLYPHONY;

    this.applyReverb();
    this.loadSamples();
  }

  private applyReverb() {
    if (!this.initialized) return;
    const a = Math.max(0, Math.min(1, this.reverbAmount));
    this.grandVerb.wet.rampTo(a * 0.46, 0.08);
    this.feltVerb.wet.rampTo(a * 0.68, 0.08);
    this.epVerb.wet.rampTo(a * 0.45, 0.08);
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
    const d = Math.max(0.6, Math.min(5.0, decaySec));
    const verb = this.instrument === 'felt' ? this.feltVerb : this.instrument === 'epiano' ? this.epVerb : this.grandVerb;
    if (Math.abs(Number(verb.decay) - d) > 0.1) verb.decay = d;
  }

  private loadSamples() {
    const urls = salamanderUrls();
    const buffers = new Tone.ToneAudioBuffers({
      urls,
      baseUrl: SALAMANDER_BASE,
      onload: () => {
        const map: Record<string, Tone.ToneAudioBuffer> = {};
        Object.keys(urls).forEach((k) => (map[k] = buffers.get(k)));
        this.grand = new Tone.Sampler({ urls: map, release: 1.9, attack: 0.002, volume: -2 }).connect(this.grandBus);
        this.felt = new Tone.Sampler({ urls: map, release: 2.3, attack: 0.014, volume: -4 }).connect(this.feltBus);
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
    if (this.instrument === id) return;
    // Libera colas activas del instrumento anterior al cambiar para evitar voces huérfanas
    if (this.initialized) this.releaseAll();
    this.instrument = id;
    this.emit();
  }

  setVolume(v01: number) {
    this.init();
    const clamped = Math.max(0, Math.min(1, v01));
    // Sin boost positivo (+2 dB eliminado): 100% equivale a -1.5 dB con headroom limpio antes del Limiter
    this.master.volume.rampTo(clamped <= 0 ? -Infinity : Tone.gainToDb(clamped) - 1.5, 0.04);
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
    // Decaimiento cálido y controlado cuando sustain está activo (más corto en Electric para evitar sobrecarga FM)
    const decayMs = this.instrument === 'epiano' ? 1250 : 1650;
    const id = window.setTimeout(() => {
      this.decayTimers.delete(midi);
      if (this.pedalDown || this.held.has(midi)) return;
      if (this.sustained.delete(midi)) {
        this.release(midi);
      }
    }, decayMs);
    this.decayTimers.set(midi, id);
  }

  /**
   * Voice stealing limpio: prioriza liberar la nota sostenida más antigua (no pulsada físicamente)
   * antes de tocar notas actualmente mantenidas, evitando saturación y cortes bruscos.
   */
  private enforceVoiceCap(incomingMidi: number) {
    while (this.live.size >= MAX_LIVE_VOICES) {
      let victim: number | undefined;
      for (const midi of this.live.keys()) {
        if (midi === incomingMidi) continue;
        if (!this.held.has(midi)) {
          victim = midi;
          break;
        }
      }
      if (victim === undefined) {
        for (const midi of this.live.keys()) {
          if (midi !== incomingMidi) {
            victim = midi;
            break;
          }
        }
      }
      if (victim === undefined) break;
      this.sustained.delete(victim);
      this.release(victim);
    }
  }

  // ---------- Notas en vivo (teclado, ratón, MIDI) ----------
  noteOn(midi: number, velocity = 0.75) {
    this.init();
    if (Tone.getContext().state !== 'running') void this.unlock();
    this.clearDecayTimer(midi);

    const now = Tone.immediate();
    const prev = this.live.get(midi);
    if (prev) {
      prev.voice.triggerRelease(prev.note, now);
      this.live.delete(midi);
    } else {
      this.enforceVoiceCap(midi);
    }

    const voice = this.currentVoice();
    const note = toneNote(midi);
    // Atenuación suave cuando hay muchas voces activas para evitar bombeo del limitador
    const polyScale = this.live.size > 8 ? Math.max(0.68, 1 - (this.live.size - 8) * 0.02) : 1;
    const safeVel = Math.max(0.08, Math.min(0.95, velocity * polyScale));

    voice.triggerAttack(note, now, safeVel);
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

  /** Pedal opcional (Space): mantiene sustain mientras se pulsa y limpia colas al soltar. */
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

  /** Crea un AudioBufferSourceNode con GainNode propio conectado al bus maestro transparente "Original". */
  createOriginalBufferSource(buffer: AudioBuffer, playbackRate: number): OriginalAudioHandle {
    this.init();
    const ctx = Tone.getContext().rawContext;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = playbackRate;
    const gain = ctx.createGain();
    source.connect(gain);
    Tone.connect(gain, this.originalBus);
    return { source, gain };
  }

  /**
   * Libera las voces activas de un Tone.Sampler con fade-out corto (evitando colas de 2s al cambiar
   * a Audio Original) y cancela fuentes programadas dentro de la ventana LOOK_AHEAD.
   */
  private releaseSamplerFast(sampler: Tone.Sampler | null, now: number, fastFadeSec: number) {
    if (!sampler) return;
    const activeMap = (
      sampler as unknown as {
        _activeSources?: Map<
          number,
          Array<{
            fadeOut: number;
            _startTime?: number;
            _gainNode?: { gain: { cancelScheduledValues: (t: number) => void; setValueAtTime: (v: number, t: number) => void } };
            stop: (time?: number) => void;
          }>
        >;
      }
    )._activeSources;

    if (activeMap instanceof Map) {
      activeMap.forEach((sources) => {
        while (sources.length) {
          const source = sources.shift();
          if (!source) continue;
          const startTime = typeof source._startTime === 'number' ? source._startTime : -1;
          if (startTime > now + 0.001) {
            // Fuente aún no iniciada (en ventana LOOK_AHEAD): silenciar y cancelar antes de sonar
            try {
              source._gainNode?.gain.cancelScheduledValues(now);
              source._gainNode?.gain.setValueAtTime(0, now);
              source.fadeOut = 0.002;
              source.stop(startTime);
            } catch {
              try {
                source.stop(now);
              } catch {
                /* ignore */
              }
            }
          } else {
            try {
              source.fadeOut = fastFadeSec;
              source.stop(now);
            } catch {
              /* ignore */
            }
          }
        }
      });
    }
    sampler.releaseAll(now);
  }

  // ---------- Notas programadas (reproductor) ----------
  playScheduled(midi: number, duration: number, time: number, velocity: number) {
    this.init();
    const voice = this.currentVoice();
    // En Electric limitamos la duración sostenida programada para que pasajes rápidos nunca saturen FM
    const maxDur = this.instrument === 'epiano' ? 2.4 : 4.5;
    const dur = Math.max(0.05, Math.min(maxDur, duration));
    const safeVel = Math.max(0.1, Math.min(0.92, velocity * 0.88));
    voice.triggerAttackRelease(toneNote(midi), dur, time, safeVel);
  }

  stopScheduled(fastFadeSec = 0.022) {
    if (!this.initialized) return;
    this.clearAllDecayTimers();
    const now = Tone.immediate();
    this.releaseSamplerFast(this.grand, now, fastFadeSec);
    this.releaseSamplerFast(this.felt, now, fastFadeSec);
    this.epiano.releaseAll(now);
    this.fallback.releaseAll(now);
    // Cancelar también cualquier ataque PolySynth ya planificado en la ventana LOOK_AHEAD
    const future = now + LOOK_AHEAD + 0.015;
    this.epiano.releaseAll(future);
    this.fallback.releaseAll(future);
    this.live.clear();
    this.held.clear();
    this.sustained.clear();
  }
}

export const audio = new AudioEngine();

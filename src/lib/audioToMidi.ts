import { Midi } from "@tonejs/midi";
import { MIDI_MAX, MIDI_MIN } from "./notes";
import { LEAD_IN, buildSong, type Song, type SongNote } from "../player/song";
import type { PianoProBackend } from "./pianoProOnnx";

export type { PianoProBackend };

export const AUDIO_VIDEO_ACCEPT =
    "audio/*,video/*,.mp4,.webm,.mov,.m4v,.mp3,.wav,.ogg,.m4a,.flac,.aac,.opus";

export type TranscriptionEngineChoice = "piano-pro" | "basic-pitch";
export type TranscriptionSensitivity = "low" | "medium" | "high";
export type TranscriptionStage =
    | "downloading-model"
    | "preparing-spectrogram"
    | "loading-ai"
    | "transcribing"
    | "fallback-dsp";

export interface AudioTranscriptionOptions {
    engine?: TranscriptionEngineChoice;
    sensitivity?: TranscriptionSensitivity;
    onProgress?: (progress: number, stage?: TranscriptionStage, backend?: PianoProBackend) => void;
}

export interface AudioTranscriptionResult {
    song: Song;
    noteCount: number;
    durationSec: number;
    sensitivity: TranscriptionSensitivity;
    engine: "piano-pro" | "basic-pitch" | "dsp-fallback";
    backend?: PianoProBackend;
}

export class AudioTranscriptionError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "AudioTranscriptionError";
    }
}

const AUDIO_EXTENSIONS = new Set(["mp3", "wav", "ogg", "oga", "m4a", "flac", "aac", "opus", "weba"]);

export function isAudioLikeFile(file: File): boolean {
    const type = (file.type || "").toLowerCase();
    if (type.startsWith("audio/")) return true;
    const dot = file.name.lastIndexOf(".");
    const ext = dot >= 0 ? file.name.slice(dot + 1).toLowerCase() : "";
    return AUDIO_EXTENSIONS.has(ext);
}

// ============================================================================
// 1. AUDIO DECODING & 22050 HZ MONO RESAMPLING
// ============================================================================

const BASIC_PITCH_SAMPLE_RATE = 22050;

const BASIC_PITCH_SENSITIVITY: Record<
    TranscriptionSensitivity,
    { onsetThresh: number; frameThresh: number; minNoteLen: number }
> = {
    low: { onsetThresh: 0.6, frameThresh: 0.4, minNoteLen: 14 },
    medium: { onsetThresh: 0.5, frameThresh: 0.3, minNoteLen: 11 },
    high: { onsetThresh: 0.35, frameThresh: 0.22, minNoteLen: 8 },
};

const BASIC_PITCH_CLEANUP: Record<
    TranscriptionSensitivity,
    {
        minDurationSec: number;
        ampFloorRatio: number;
        suppressOctaveGhosts: boolean;
        maxPolyphony: number;
    }
> = {
    low: { minDurationSec: 0.12, ampFloorRatio: 0.36, suppressOctaveGhosts: true, maxPolyphony: 6 },
    medium: { minDurationSec: 0.095, ampFloorRatio: 0.28, suppressOctaveGhosts: true, maxPolyphony: 8 },
    high: { minDurationSec: 0.07, ampFloorRatio: 0.20, suppressOctaveGhosts: false, maxPolyphony: 10 },
};

const STUTTER_MAX_GAP_SEC = 0.075;
const STUTTER_WEAK_RATIO = 0.85;
const STUTTER_SHORT_DUR_SEC = 0.11;
const OCTAVE_GHOST_WINDOW_SEC = 0.035;
const OCTAVE_GHOST_AMP_RATIO = 0.55;
const POLYPHONY_ONSET_WINDOW_SEC = 0.045;

interface BasicPitchTimedEvent {
    pitchMidi: number;
    startTimeSeconds: number;
    durationSeconds: number;
    amplitude?: number;
}

interface CleanedPianoNote {
    midi: number;
    start: number;
    end: number;
    duration: number;
    amplitude: number;
}

/**
 * Post-processes raw Basic Pitch `noteFramesToTime(...)` output for clean, playable piano bars:
 *  1. Minimum duration filter (drops reverberant glitch micro-notes)
 *  2. Dynamic velocity floor relative to track 85th-percentile amplitude
 *  3. Same-pitch stutter merge (eliminates rapid false re-triggers on the same key)
 *  4. Soft octave-ghost suppression (±12 semitones within ±35 ms, skipped in Alta)
 *  5. Onset-window & active-voice polyphony cap (prevents strings/pads from flooding the keyboard)
 */
function cleanupBasicPitchNotes(
    timedNotes: readonly BasicPitchTimedEvent[],
    sensitivity: TranscriptionSensitivity,
): CleanedPianoNote[] {
    const cfg = BASIC_PITCH_CLEANUP[sensitivity];

    // 1. Piano range check (MIDI 21..108) + Minimum duration filter
    const durFiltered: CleanedPianoNote[] = [];
    for (let i = 0; i < timedNotes.length; i++) {
        const n = timedNotes[i];
        if (
            !Number.isFinite(n.pitchMidi) ||
            !Number.isFinite(n.startTimeSeconds) ||
            !Number.isFinite(n.durationSeconds)
        ) {
            continue;
        }
        const midi = Math.round(n.pitchMidi);
        if (midi < MIDI_MIN || midi > MIDI_MAX) continue;
        if (n.durationSeconds < cfg.minDurationSec) continue;

        const start = Math.max(0, n.startTimeSeconds);
        const duration = n.durationSeconds;
        const amplitude = Number.isFinite(n.amplitude) && (n.amplitude ?? 0) > 0 ? (n.amplitude as number) : 0.5;
        durFiltered.push({ midi, start, end: start + duration, duration, amplitude });
    }
    if (durFiltered.length === 0) return [];

    // 2. Dynamic velocity floor (85th-percentile reference amplitude)
    const p85 = percentile(
        durFiltered.map(n => n.amplitude),
        0.85,
    );
    const ampFloor = p85 * cfg.ampFloorRatio;
    const ampFiltered = durFiltered.filter(n => n.amplitude >= ampFloor);
    if (ampFiltered.length === 0) return [];

    ampFiltered.sort((a, b) => a.start - b.start || b.amplitude - a.amplitude || a.midi - b.midi);

    // 3. Same-pitch stutter merge (gap < 75 ms and noticeably weaker or < 110 ms)
    const merged: CleanedPianoNote[] = [];
    const lastByMidi = new Map<number, CleanedPianoNote>();
    for (let i = 0; i < ampFiltered.length; i++) {
        const cur = ampFiltered[i];
        const prev = lastByMidi.get(cur.midi);
        if (prev) {
            const gap = cur.start - prev.end;
            if (gap < STUTTER_MAX_GAP_SEC && (cur.amplitude < prev.amplitude * STUTTER_WEAK_RATIO || cur.duration < STUTTER_SHORT_DUR_SEC)) {
                prev.end = Math.max(prev.end, cur.end);
                prev.duration = prev.end - prev.start;
                prev.amplitude = Math.max(prev.amplitude, cur.amplitude);
                continue;
            }
            // Prevent visual overlap on an intentional louder re-strike of the same key
            if (cur.start < prev.end) {
                prev.end = Math.max(prev.start + 0.04, cur.start - 0.012);
                prev.duration = prev.end - prev.start;
            }
        }
        merged.push(cur);
        lastByMidi.set(cur.midi, cur);
    }

    // 4. Soft octave-ghost suppression (±35 ms, ±12 semitones, < 0.55x amplitude & shorter; skipped in Alta)
    let afterOctave = merged;
    if (cfg.suppressOctaveGhosts && merged.length > 1) {
        const orderByAmp = merged
            .map((note, idx) => ({ note, idx }))
            .sort((a, b) => b.note.amplitude - a.note.amplitude || b.note.duration - a.note.duration);
        const keptOctave: CleanedPianoNote[] = [];
        const keptByMidi = new Map<number, CleanedPianoNote[]>();
        const isSuppressedByOctave = (cand: CleanedPianoNote, octaveMidi: number): boolean => {
            const list = keptByMidi.get(octaveMidi);
            if (!list) return false;
            for (let j = 0; j < list.length; j++) {
                const strong = list[j];
                if (Math.abs(cand.start - strong.start) > OCTAVE_GHOST_WINDOW_SEC) continue;
                if (cand.amplitude < strong.amplitude * OCTAVE_GHOST_AMP_RATIO && cand.duration < strong.duration) {
                    return true;
                }
            }
            return false;
        };
        for (let i = 0; i < orderByAmp.length; i++) {
            const cand = orderByAmp[i].note;
            if (isSuppressedByOctave(cand, cand.midi - 12) || isSuppressedByOctave(cand, cand.midi + 12)) {
                continue;
            }
            keptOctave.push(cand);
            const bucket = keptByMidi.get(cand.midi);
            if (bucket) bucket.push(cand);
            else keptByMidi.set(cand.midi, [cand]);
        }
        afterOctave = keptOctave;
    }

    // 5. Polyphony cap: keep at most the strongest 6 / 8 / 10 simultaneous notes at any onset window
    afterOctave.sort((a, b) => a.start - b.start || b.amplitude - a.amplitude || a.midi - b.midi);
    const capped: CleanedPianoNote[] = [];
    const active: CleanedPianoNote[] = [];

    let idx = 0;
    while (idx < afterOctave.length) {
        const winStart = afterOctave[idx].start;
        const cluster: CleanedPianoNote[] = [];
        while (idx < afterOctave.length && afterOctave[idx].start - winStart <= POLYPHONY_ONSET_WINDOW_SEC) {
            cluster.push(afterOctave[idx]);
            idx++;
        }

        // Drop notes that have already finished before this onset window
        for (let a = active.length - 1; a >= 0; a--) {
            if (active[a].end <= winStart + 0.025) {
                active.splice(a, 1);
            }
        }

        // Strongest notes in the onset window get priority
        cluster.sort((a, b) => b.amplitude - a.amplitude || b.duration - a.duration);

        const maxForWindow = Math.min(cluster.length, cfg.maxPolyphony);
        for (let c = 0; c < maxForWindow; c++) {
            const cand = cluster[c];
            if (active.length < cfg.maxPolyphony) {
                active.push(cand);
                capped.push(cand);
                continue;
            }

            // Replace an older weaker sustained pad/reverb tail if the new strike is clearly stronger
            let weakestIdx = -1;
            for (let a = 0; a < active.length; a++) {
                if (active[a].start >= winStart - POLYPHONY_ONSET_WINDOW_SEC) continue;
                if (weakestIdx < 0 || active[a].amplitude < active[weakestIdx].amplitude) {
                    weakestIdx = a;
                }
            }
            if (weakestIdx >= 0 && cand.amplitude > active[weakestIdx].amplitude) {
                const displaced = active[weakestIdx];
                displaced.end = Math.max(displaced.start + 0.05, cand.start);
                displaced.duration = displaced.end - displaced.start;
                active[weakestIdx] = cand;
                capped.push(cand);
            }
        }
    }

    capped.sort((a, b) => a.start - b.start || a.midi - b.midi);
    return capped;
}

function resolveBasicPitchModelUrl(): string {
    const rawBase = import.meta.env.BASE_URL || "./";
    const base = rawBase.endsWith("/") ? rawBase : `${rawBase}/`;
    return `${base}models/basic-pitch/model.json`;
}

function assertAudibleSignal(audioBuffer: AudioBuffer): void {
    const channels = audioBuffer.numberOfChannels;
    let peak = 0;
    for (let ch = 0; ch < channels; ch++) {
        const data = audioBuffer.getChannelData(ch);
        for (let i = 0; i < data.length; i++) {
            const a = Math.abs(data[i]);
            if (a > peak) peak = a;
        }
    }
    if (peak < 1e-4) {
        throw new AudioTranscriptionError("La pista de audio está en silencio o tiene un volumen demasiado bajo.");
    }
}

async function decodeFileToAudioBuffer(file: File): Promise<AudioBuffer> {
    let buf: ArrayBuffer;
    try {
        buf = await file.arrayBuffer();
    } catch {
        throw new AudioTranscriptionError("No se pudo leer el archivo seleccionado.");
    }
    if (!buf.byteLength) {
        throw new AudioTranscriptionError("El archivo está vacío.");
    }

    const AudioCtxCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtxCtor) {
        throw new AudioTranscriptionError("Tu navegador no soporta Web Audio API para analizar audio.");
    }

    const ctx = new AudioCtxCtor();
    try {
        // Clone buffer because some browsers detach it during decodeAudioData
        const decoded = await ctx.decodeAudioData(buf.slice(0));
        if (!decoded || decoded.length === 0 || decoded.duration < 0.15) {
            throw new AudioTranscriptionError(
                "El archivo no contiene una pista de audio válida o es demasiado corto.",
            );
        }
        assertAudibleSignal(decoded);
        return decoded;
    } catch (err) {
        if (err instanceof AudioTranscriptionError) throw err;
        throw new AudioTranscriptionError(
            "No se pudo decodificar el audio de este archivo. Puede que el vídeo no tenga pista de audio o use un códec no compatible con tu navegador.",
        );
    } finally {
        await ctx.close().catch(() => {});
    }
}

async function resampleTo22050Mono(audioBuffer: AudioBuffer): Promise<AudioBuffer> {
    const OfflineCtxCtor =
        window.OfflineAudioContext ||
        (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
    if (!OfflineCtxCtor) {
        throw new Error("OfflineAudioContext no disponible en este navegador");
    }

    const targetLength = Math.max(1, Math.ceil(audioBuffer.duration * BASIC_PITCH_SAMPLE_RATE));
    const offlineCtx = new OfflineCtxCtor(1, targetLength, BASIC_PITCH_SAMPLE_RATE);
    const source = offlineCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(offlineCtx.destination);
    source.start(0);
    const rendered = await offlineCtx.startRendering();

    // Gently lift very quiet recordings so Basic Pitch operates in its ideal dynamic range
    const monoData = rendered.getChannelData(0);
    let peak = 0;
    for (let i = 0; i < monoData.length; i++) {
        const a = Math.abs(monoData[i]);
        if (a > peak) peak = a;
    }
    if (peak > 1e-4 && peak < 0.75) {
        const gain = Math.min(4.0, 0.9 / peak);
        for (let i = 0; i < monoData.length; i++) {
            monoData[i] = Math.max(-1, Math.min(1, monoData[i] * gain));
        }
    }
    return rendered;
}

// ============================================================================
// 2. PRIMARY CLIENT-SIDE AI ENGINE: SPOTIFY BASIC PITCH (LAZY-LOADED TFJS)
// ============================================================================

async function loadBasicPitchModules() {
    // Dynamic import() guarantees @tensorflow/tfjs and @spotify/basic-pitch stay out of the main entry chunk
    const [tf, bp] = await Promise.all([
        import("@tensorflow/tfjs"),
        import("@spotify/basic-pitch"),
    ]);
    return { tf, bp };
}

async function selectTfBackend(
    tf: Awaited<ReturnType<typeof loadBasicPitchModules>>["tf"],
    preferred: "webgl" | "cpu",
): Promise<"webgl" | "cpu"> {
    if (preferred === "webgl") {
        try {
            const ok = tf.getBackend() === "webgl" ? true : await tf.setBackend("webgl");
            if (ok) {
                await tf.ready();
                return "webgl";
            }
        } catch {
            // Fall through gracefully to CPU backend
        }
    }
    await tf.setBackend("cpu");
    await tf.ready();
    return "cpu";
}

async function runBasicPitchPass(
    tf: Awaited<ReturnType<typeof loadBasicPitchModules>>["tf"],
    bp: Awaited<ReturnType<typeof loadBasicPitchModules>>["bp"],
    modelUrl: string,
    resampledBuffer: AudioBuffer,
    sensitivity: TranscriptionSensitivity,
    onProgress?: (progress: number, stage?: TranscriptionStage) => void,
): Promise<SongNote[]> {
    let loadedModel: { dispose: () => void } | null = null;
    let outerScopeOpen = false;
    let batchScopeOpen = false;

    const closeBatchScope = () => {
        if (batchScopeOpen) {
            tf.engine().endScope();
            batchScopeOpen = false;
        }
    };

    const frames: number[][] = [];
    const onsets: number[][] = [];
    const contours: number[][] = [];

    try {
        const basicPitch = new bp.BasicPitch(modelUrl);
        loadedModel = await basicPitch.model;

        onProgress?.(0, "transcribing");

        // Outer scope captures prepareData() tensors; inner per-batch scopes free WebGL textures every chunk
        tf.engine().startScope();
        outerScopeOpen = true;

        await basicPitch.evaluateModel(
            resampledBuffer,
            (f: number[][], o: number[][], c: number[][]) => {
                frames.push(...f);
                onsets.push(...o);
                contours.push(...c);
                closeBatchScope();
            },
            (pct: number) => {
                closeBatchScope();
                const clamped = Math.max(0, Math.min(1, Number.isFinite(pct) ? pct : 0));
                onProgress?.(clamped * 0.94, "transcribing");
                if (clamped < 1) {
                    tf.engine().startScope();
                    batchScopeOpen = true;
                }
            },
        );
    } finally {
        closeBatchScope();
        if (outerScopeOpen) {
            tf.engine().endScope();
            outerScopeOpen = false;
        }
        loadedModel?.dispose();
    }

    if (frames.length < 2 || onsets.length < 2) {
        return [];
    }

    onProgress?.(0.96, "transcribing");

    const cfg = BASIC_PITCH_SENSITIVITY[sensitivity];
    const polyNotes = bp.outputToNotesPoly(
        frames,
        onsets,
        cfg.onsetThresh,
        cfg.frameThresh,
        cfg.minNoteLen,
    );
    const notesWithBends = bp.addPitchBendsToNoteEvents(contours, polyNotes);
    const timedNotes = bp.noteFramesToTime(notesWithBends);

    // Piano cleanup post-processing tuned by Sensibilidad (micro-notes, velocity floor, stutters, octave ghosts, polyphony)
    const cleaned = cleanupBasicPitchNotes(timedNotes, sensitivity);

    if (cleaned.length === 0) {
        return [];
    }

    // Normalize velocities across the extracted piece into a natural musical piano range [0.34, 0.96]
    const amps = cleaned.map(n => n.amplitude);
    const refHigh = Math.max(0.45, percentile(amps, 0.95));
    const refLow = Math.min(refHigh * 0.4, percentile(amps, 0.1));
    const span = Math.max(0.12, refHigh - refLow);

    const songNotes: SongNote[] = cleaned.map(n => {
        const norm = Math.max(0, Math.min(1, (n.amplitude - refLow) / span));
        const velocity = Math.max(0.32, Math.min(0.96, 0.36 + norm * 0.58));
        return {
            midi: n.midi,
            time: n.start,
            duration: Math.max(0.05, n.duration),
            velocity,
            hand: n.midi >= 60 ? 0 : 1, // Middle C (MIDI 60) left/right hand split
        };
    });

    onProgress?.(0.99, "transcribing");
    return songNotes;
}

async function transcribeWithBasicPitch(
    decoded: AudioBuffer,
    sensitivity: TranscriptionSensitivity,
    onProgress?: (progress: number, stage?: TranscriptionStage) => void,
): Promise<SongNote[]> {
    onProgress?.(0, "loading-ai");
    const [resampled, { tf, bp }] = await Promise.all([
        resampleTo22050Mono(decoded),
        loadBasicPitchModules(),
    ]);

    const modelUrl = resolveBasicPitchModelUrl();
    const activeBackend = await selectTfBackend(tf, "webgl");

    try {
        return await runBasicPitchPass(tf, bp, modelUrl, resampled, sensitivity, onProgress);
    } catch (err) {
        // If WebGL shader compilation or GPU inference failed on a restricted device, retry once on CPU backend
        if (activeBackend === "webgl") {
            console.warn("[LumiKeys] Basic Pitch WebGL falló, reintentando en CPU:", err);
            await selectTfBackend(tf, "cpu");
            return await runBasicPitchPass(tf, bp, modelUrl, resampled, sensitivity, onProgress);
        }
        throw err;
    }
}

// ============================================================================
// 3. AUTOMATIC FALLBACK: LIGHTWEIGHT JS RADIX-2 FFT + HARMONIC-SUPPRESSION DSP
// ============================================================================

interface FftPlan {
    size: number;
    bitRev: Uint32Array;
    cos: Float32Array;
    sin: Float32Array;
    window: Float32Array;
    re: Float32Array;
    im: Float32Array;
    mag: Float32Array;
}

function createFftPlan(size: number): FftPlan {
    const bits = Math.round(Math.log2(size));
    const bitRev = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
        let rev = 0;
        let x = i;
        for (let b = 0; b < bits; b++) {
            rev = (rev << 1) | (x & 1);
            x >>= 1;
        }
        bitRev[i] = rev;
    }

    const half = size >> 1;
    const cos = new Float32Array(half);
    const sin = new Float32Array(half);
    for (let i = 0; i < half; i++) {
        const angle = (-2 * Math.PI * i) / size;
        cos[i] = Math.cos(angle);
        sin[i] = Math.sin(angle);
    }

    const window = new Float32Array(size);
    const denom = size - 1;
    for (let i = 0; i < size; i++) {
        window[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / denom));
    }

    return {
        size,
        bitRev,
        cos,
        sin,
        window,
        re: new Float32Array(size),
        im: new Float32Array(size),
        mag: new Float32Array(half + 1),
    };
}

function computeMagnitudeSpectrum(plan: FftPlan, signal: Float32Array, centerSample: number): Float32Array {
    const { size, bitRev, cos, sin, window, re, im, mag } = plan;
    const start = centerSample - (size >> 1);
    const sigLen = signal.length;

    for (let i = 0; i < size; i++) {
        const idx = start + i;
        const s = idx >= 0 && idx < sigLen ? signal[idx] * window[i] : 0;
        const rev = bitRev[i];
        re[rev] = s;
        im[rev] = 0;
    }

    for (let len = 2; len <= size; len <<= 1) {
        const halfLen = len >> 1;
        const step = size / len;
        for (let i = 0; i < size; i += len) {
            for (let j = 0; j < halfLen; j++) {
                const twIdx = j * step;
                const wr = cos[twIdx];
                const wi = sin[twIdx];
                const u = i + j;
                const v = u + halfLen;
                const tr = wr * re[v] - wi * im[v];
                const ti = wr * im[v] + wi * re[v];
                re[v] = re[u] - tr;
                im[v] = im[u] - ti;
                re[u] += tr;
                im[u] += ti;
            }
        }
    }

    const scale = 4 / size;
    const half = size >> 1;
    for (let k = 0; k <= half; k++) {
        mag[k] = Math.hypot(re[k], im[k]) * scale;
    }
    return mag;
}

function mixDownAndNormalize(audioBuffer: AudioBuffer): Float32Array {
    const len = audioBuffer.length;
    const channels = audioBuffer.numberOfChannels;
    const mono = new Float32Array(len);
    const invCh = 1 / Math.max(1, channels);

    for (let ch = 0; ch < channels; ch++) {
        const data = audioBuffer.getChannelData(ch);
        for (let i = 0; i < len; i++) {
            mono[i] += data[i] * invCh;
        }
    }

    let peak = 0;
    for (let i = 0; i < len; i++) {
        const a = Math.abs(mono[i]);
        if (a > peak) peak = a;
    }
    if (peak < 1e-4) {
        throw new AudioTranscriptionError("La pista de audio está en silencio o tiene un volumen demasiado bajo.");
    }

    const gain = 1 / peak;
    for (let i = 0; i < len; i++) {
        mono[i] *= gain;
    }
    return mono;
}

function downsampleBoxcar(input: Float32Array, factor: number): Float32Array {
    if (factor <= 1) return input;
    const outLen = Math.floor(input.length / factor);
    const out = new Float32Array(outLen);
    const inv = 1 / factor;
    for (let i = 0; i < outLen; i++) {
        const base = i * factor;
        let sum = 0;
        for (let j = 0; j < factor; j++) sum += input[base + j];
        out[i] = sum * inv;
    }
    return out;
}

const NOTE_COUNT = MIDI_MAX - MIDI_MIN + 1; // 88 piano keys (A0=21 .. C8=108)
const HOP_SEC = 0.037;
const MIN_NOTE_DUR_SEC = 0.07;
const MAX_POLYPHONY = 4;
const SPLIT_BASS_MIDI = 54;
const MAIN_FFT_SIZE = 4096;
const LOW_FFT_SIZE = 2048;

const HARMONIC_MASK: readonly [number, number][] = [
    [12, 0.64],
    [19, 0.42],
    [24, 0.26],
    [28, 0.16],
    [31, 0.10],
];

const DSP_SENSITIVITY_CONFIG: Record<
    TranscriptionSensitivity,
    { onsetRatio: number; sustainRatio: number; rearticulateRatio: number; floorMul: number }
> = {
    low: { onsetRatio: 0.24, sustainRatio: 0.13, rearticulateRatio: 1.75, floorMul: 1.45 },
    medium: { onsetRatio: 0.16, sustainRatio: 0.085, rearticulateRatio: 1.5, floorMul: 1.0 },
    high: { onsetRatio: 0.105, sustainRatio: 0.055, rearticulateRatio: 1.35, floorMul: 0.7 },
};

interface SemitoneSpec {
    midi: number;
    useLow: boolean;
    bCenter: number;
    bLo: number;
    bHi: number;
    weight: number;
}

function buildSemitoneTable(srMain: number, srLow: number): SemitoneSpec[] {
    const binHzMain = srMain / MAIN_FFT_SIZE;
    const binHzLow = srLow / LOW_FFT_SIZE;
    const semiTolLo = Math.pow(2, -0.42 / 12);
    const semiTolHi = Math.pow(2, 0.42 / 12);
    const specs: SemitoneSpec[] = [];

    for (let i = 0; i < NOTE_COUNT; i++) {
        const midi = MIDI_MIN + i;
        const freq = 440 * Math.pow(2, (midi - 69) / 12);
        const useLow = midi <= SPLIT_BASS_MIDI;
        const binHz = useLow ? binHzLow : binHzMain;
        const maxBin = (useLow ? LOW_FFT_SIZE : MAIN_FFT_SIZE) >> 1;

        const bCenter = freq / binHz;
        const bLo = Math.max(1, Math.floor((freq * semiTolLo) / binHz));
        const bHi = Math.min(maxBin - 1, Math.ceil((freq * semiTolHi) / binHz));

        let rangeWeight = 1.0;
        if (midi < 36) {
            rangeWeight = 0.56 + 0.44 * ((midi - MIDI_MIN) / (36 - MIDI_MIN));
        } else if (midi > 96) {
            rangeWeight = 0.62 + 0.38 * ((MIDI_MAX - midi) / (MIDI_MAX - 96));
        }

        const tilt = Math.max(0.78, Math.min(1.32, Math.pow(freq / 440, 0.18)));
        specs.push({ midi, useLow, bCenter, bLo, bHi, weight: rangeWeight * tilt });
    }
    return specs;
}

function sampleSemitoneEnergy(mag: Float32Array, spec: SemitoneSpec): number {
    const span = spec.bHi - spec.bLo;
    let val = 0;
    if (span <= 1) {
        const k0 = Math.max(1, Math.floor(spec.bCenter) - 1);
        const k1 = Math.min(mag.length - 2, Math.ceil(spec.bCenter) + 1);
        let wSum = 0;
        let acc = 0;
        for (let k = k0; k <= k1; k++) {
            const d = (k - spec.bCenter) / 0.55;
            const w = Math.exp(-d * d);
            acc += mag[k] * w;
            wSum += w;
        }
        val = wSum > 0 ? acc / wSum : 0;
    } else {
        let bestK = spec.bLo;
        let bestV = 0;
        for (let k = spec.bLo; k <= spec.bHi; k++) {
            if (mag[k] > bestV) {
                bestV = mag[k];
                bestK = k;
            }
        }
        if (bestV > 0 && bestK > 1 && bestK < mag.length - 1) {
            const a = mag[bestK - 1];
            const b = bestV;
            const c = mag[bestK + 1];
            const denom = a - 2 * b + c;
            if (denom < -1e-9) {
                const delta = Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denom));
                bestV = b - 0.25 * (a - c) * delta;
            }
        }
        val = bestV;
    }
    return val * spec.weight;
}

function subtractLocalNoiseFloor(raw: Float32Array, out: Float32Array, scratch: Float32Array) {
    const winHalf = 7;
    for (let i = 0; i < NOTE_COUNT; i++) {
        let count = 0;
        const lo = Math.max(0, i - winHalf);
        const hi = Math.min(NOTE_COUNT - 1, i + winHalf);
        for (let j = lo; j <= hi; j++) {
            if (Math.abs(j - i) <= 1) continue;
            scratch[count++] = raw[j];
        }
        for (let a = 1; a < count; a++) {
            const key = scratch[a];
            let b = a - 1;
            while (b >= 0 && scratch[b] > key) {
                scratch[b + 1] = scratch[b];
                b--;
            }
            scratch[b + 1] = key;
        }
        const floor = count > 0 ? scratch[Math.floor(count * 0.45)] : 0;
        const cleaned = raw[i] - floor * 1.15;
        out[i] = cleaned > 0 ? cleaned : 0;
    }
}

interface FrameVoice {
    midi: number;
    energy: number;
}

function peelPolyphonicVoices(
    cleanFrame: Float32Array,
    res: Float32Array,
    minEnergy: number,
    maxVoices: number,
): FrameVoice[] {
    res.set(cleanFrame);
    const voices: FrameVoice[] = [];

    for (let v = 0; v < maxVoices; v++) {
        let bestIdx = -1;
        let bestSalience = 0;

        for (let i = 0; i < NOTE_COUNT; i++) {
            const e = res[i];
            if (e <= minEnergy) continue;
            if (i > 0 && res[i - 1] > e * 1.02) continue;
            if (i < NOTE_COUNT - 1 && res[i + 1] > e * 1.02) continue;

            const h2 = i + 12 < NOTE_COUNT ? Math.min(1, res[i + 12] / (e + 1e-6)) : 0;
            const h3 = i + 19 < NOTE_COUNT ? Math.min(1, res[i + 19] / (e + 1e-6)) : 0;
            const salience = e * (1 + 0.16 * h2 + 0.08 * h3);
            if (salience > bestSalience) {
                bestSalience = salience;
                bestIdx = i;
            }
        }

        if (bestIdx < 0) break;

        if (bestIdx >= 12) {
            const sub = bestIdx - 12;
            const subE = res[sub];
            if (
                subE > minEnergy &&
                subE >= res[bestIdx] * 0.42 &&
                (sub === 0 || res[sub - 1] <= subE * 1.05) &&
                res[sub + 1] <= subE * 1.05
            ) {
                bestIdx = sub;
            }
        }

        const strength = res[bestIdx];
        voices.push({ midi: MIDI_MIN + bestIdx, energy: strength });

        res[bestIdx] = 0;
        const sideSub = strength * 0.48;
        if (bestIdx > 0) res[bestIdx - 1] = res[bestIdx - 1] > sideSub ? res[bestIdx - 1] - sideSub : 0;
        if (bestIdx < NOTE_COUNT - 1) res[bestIdx + 1] = res[bestIdx + 1] > sideSub ? res[bestIdx + 1] - sideSub : 0;

        for (let h = 0; h < HARMONIC_MASK.length; h++) {
            const [offset, ratio] = HARMONIC_MASK[h];
            const hIdx = bestIdx + offset;
            if (hIdx >= NOTE_COUNT) break;
            const sub = strength * ratio;
            res[hIdx] = res[hIdx] > sub ? res[hIdx] - sub : 0;
            if (offset <= 19) {
                if (hIdx > 0 && res[hIdx - 1] < sub * 0.45) res[hIdx - 1] *= 0.5;
                if (hIdx < NOTE_COUNT - 1 && res[hIdx + 1] < sub * 0.45) res[hIdx + 1] *= 0.5;
            }
        }
    }

    return voices;
}

function yieldToMain(): Promise<void> {
    return new Promise(resolve => window.setTimeout(resolve, 0));
}

function percentile(values: number[], p: number): number {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(sorted.length * p)));
    return sorted[idx];
}

interface ActiveTrackedNote {
    midi: number;
    startFrame: number;
    lastActiveFrame: number;
    strongFrames: number;
    peakEnergy: number;
    prevEnergy: number;
    minSincePeak: number;
    gapFrames: number;
}

async function transcribeWithDspFallback(
    decoded: AudioBuffer,
    sensitivity: TranscriptionSensitivity,
    onProgress?: (progress: number, stage?: TranscriptionStage) => void,
): Promise<SongNote[]> {
    onProgress?.(0.08, "fallback-dsp");

    const origSr = decoded.sampleRate;
    const monoFull = mixDownAndNormalize(decoded);

    const mainFactor = Math.max(1, Math.floor(origSr / BASIC_PITCH_SAMPLE_RATE));
    const monoMain = downsampleBoxcar(monoFull, mainFactor);
    const srMain = origSr / mainFactor;

    const lowFactor = 4;
    const monoLow = downsampleBoxcar(monoMain, lowFactor);
    const srLow = srMain / lowFactor;

    const durationSec = decoded.duration;
    const frameCount = Math.max(1, Math.floor(durationSec / HOP_SEC));

    const mainPlan = createFftPlan(MAIN_FFT_SIZE);
    const lowPlan = createFftPlan(LOW_FFT_SIZE);
    const semitones = buildSemitoneTable(srMain, srLow);

    const rawFrame = new Float32Array(NOTE_COUNT);
    const cleanFrames = new Array<Float32Array>(frameCount);
    const frameMaxEnergies = new Float32Array(frameCount);
    const floorScratch = new Float32Array(20);

    for (let f = 0; f < frameCount; f++) {
        const t = f * HOP_SEC;
        const centerMain = Math.round(t * srMain);
        const centerLow = Math.round(t * srLow);

        const magMain = computeMagnitudeSpectrum(mainPlan, monoMain, centerMain);
        const magLow = computeMagnitudeSpectrum(lowPlan, monoLow, centerLow);

        for (let i = 0; i < NOTE_COUNT; i++) {
            const spec = semitones[i];
            rawFrame[i] = sampleSemitoneEnergy(spec.useLow ? magLow : magMain, spec);
        }

        const clean = new Float32Array(NOTE_COUNT);
        subtractLocalNoiseFloor(rawFrame, clean, floorScratch);
        cleanFrames[f] = clean;

        let fMax = 0;
        for (let i = 0; i < NOTE_COUNT; i++) {
            if (clean[i] > fMax) fMax = clean[i];
        }
        frameMaxEnergies[f] = fMax;

        if ((f & 127) === 127) {
            onProgress?.(0.12 + (f / frameCount) * 0.64, "fallback-dsp");
            await yieldToMain();
        }
    }

    onProgress?.(0.78, "fallback-dsp");

    const activePeaks: number[] = [];
    for (let f = 0; f < frameCount; f++) {
        if (frameMaxEnergies[f] > 1e-4) activePeaks.push(frameMaxEnergies[f]);
    }
    const p95 = percentile(activePeaks, 0.95);
    if (p95 <= 1e-4) {
        throw new AudioTranscriptionError(
            "No se detectó señal tonal suficiente en el audio. Prueba con otro archivo.",
        );
    }

    const cfg = DSP_SENSITIVITY_CONFIG[sensitivity];
    const globalFloor = Math.max(0.012, p95 * cfg.onsetRatio * 0.42 * cfg.floorMul);

    const localHalf = 14;
    const localPeakEnv = new Float32Array(frameCount);
    for (let f = 0; f < frameCount; f++) {
        const lo = Math.max(0, f - localHalf);
        const hi = Math.min(frameCount - 1, f + localHalf);
        let sum = 0;
        for (let k = lo; k <= hi; k++) sum += frameMaxEnergies[k];
        localPeakEnv[f] = sum / (hi - lo + 1);
    }

    const peelScratch = new Float32Array(NOTE_COUNT);
    const active = new Map<number, ActiveTrackedNote>();
    const rawNotes: SongNote[] = [];

    const finalizeNote = (st: ActiveTrackedNote, endFrame: number) => {
        const startSec = st.startFrame * HOP_SEC;
        const endSec = Math.max(startSec, endFrame * HOP_SEC);
        const dur = endSec - startSec;
        if (dur < MIN_NOTE_DUR_SEC || st.strongFrames < 2) return;
        const vel = Math.max(0.32, Math.min(0.96, 0.34 + (st.peakEnergy / p95) * 0.58));
        rawNotes.push({
            midi: st.midi,
            time: startSec,
            duration: dur,
            velocity: vel,
            hand: st.midi >= 60 ? 0 : 1,
        });
    };

    const frameVoiceMap = new Map<number, number>();

    for (let f = 0; f < frameCount; f++) {
        const refLevel = localPeakEnv[f] * 0.58 + p95 * 0.42;
        const onsetThresh = Math.max(globalFloor, refLevel * cfg.onsetRatio);
        const sustainThresh = onsetThresh * (cfg.sustainRatio / cfg.onsetRatio);

        const peeled = peelPolyphonicVoices(cleanFrames[f], peelScratch, sustainThresh, MAX_POLYPHONY + 2);
        frameVoiceMap.clear();
        for (let i = 0; i < peeled.length; i++) {
            frameVoiceMap.set(peeled[i].midi, peeled[i].energy);
        }

        for (const [midi, st] of Array.from(active.entries())) {
            const e = frameVoiceMap.get(midi) ?? 0;
            const heldFrames = f - st.startFrame;

            if (e >= sustainThresh) {
                const dipped = st.minSincePeak < st.peakEnergy * 0.72;
                const spiked =
                    e >= onsetThresh &&
                    e > st.prevEnergy * cfg.rearticulateRatio &&
                    e > st.minSincePeak * cfg.rearticulateRatio;

                if (heldFrames >= 3 && dipped && spiked) {
                    finalizeNote(st, f);
                    active.set(midi, {
                        midi,
                        startFrame: f,
                        lastActiveFrame: f,
                        strongFrames: 1,
                        peakEnergy: e,
                        prevEnergy: e,
                        minSincePeak: e,
                        gapFrames: 0,
                    });
                } else if (heldFrames > 20 && e < st.peakEnergy * 0.11) {
                    finalizeNote(st, f);
                    active.delete(midi);
                } else {
                    if (e > st.peakEnergy) {
                        st.peakEnergy = e;
                        st.minSincePeak = e;
                    } else if (e < st.minSincePeak) {
                        st.minSincePeak = e;
                    }
                    if (e >= onsetThresh * 0.72) st.strongFrames++;
                    st.lastActiveFrame = f;
                    st.prevEnergy = e;
                    st.gapFrames = 0;
                }
            } else {
                st.gapFrames++;
                if (st.gapFrames >= 2) {
                    finalizeNote(st, st.lastActiveFrame);
                    active.delete(midi);
                }
            }
        }

        for (let i = 0; i < peeled.length; i++) {
            const { midi, energy } = peeled[i];
            if (energy < onsetThresh || active.has(midi)) continue;

            if (active.size >= MAX_POLYPHONY) {
                let weakest: ActiveTrackedNote | null = null;
                for (const st of active.values()) {
                    if (f - st.startFrame < 3) continue;
                    if (!weakest || st.prevEnergy < weakest.prevEnergy) weakest = st;
                }
                if (!weakest || energy < weakest.prevEnergy * 1.35) continue;
                finalizeNote(weakest, f);
                active.delete(weakest.midi);
            }

            active.set(midi, {
                midi,
                startFrame: f,
                lastActiveFrame: f,
                strongFrames: 1,
                peakEnergy: energy,
                prevEnergy: energy,
                minSincePeak: energy,
                gapFrames: 0,
            });
        }
    }

    for (const st of active.values()) {
        finalizeNote(st, st.lastActiveFrame + 1);
    }

    onProgress?.(0.97, "fallback-dsp");
    return rawNotes;
}

// ============================================================================
// 4. PUBLIC TRANSCRIPTION ENTRY POINT (IA PRO ONNX + BASIC PITCH + DSP FALLBACK)
// ============================================================================

export async function transcribeAudioOrVideoFile(
    file: File,
    opts: AudioTranscriptionOptions = {},
): Promise<AudioTranscriptionResult> {
    const requestedEngine: TranscriptionEngineChoice = opts.engine ?? "piano-pro";
    const sensitivity: TranscriptionSensitivity = opts.sensitivity ?? "medium";
    const onProgress = opts.onProgress;
    onProgress?.(0, requestedEngine === "piano-pro" ? "downloading-model" : "loading-ai");

    const decoded = await decodeFileToAudioBuffer(file);
    const durationSec = decoded.duration;

    let rawNotes: SongNote[];
    let engine: "piano-pro" | "basic-pitch" | "dsp-fallback" = requestedEngine;
    let backend: PianoProBackend | undefined;

    if (requestedEngine === "piano-pro") {
        try {
            // Lazy-loaded worker client (keeps onnxruntime-web & pianoProOnnx out of the main entry chunk)
            const { transcribeWithPianoProInWorker } = await import("./pianoProClient");
            const res = await transcribeWithPianoProInWorker(decoded, {
                sensitivity,
                onProgress: (p, stage, b) => onProgress?.(p, stage, b),
            });
            rawNotes = res.notes;
            backend = res.backend;
            engine = "piano-pro";
        } catch (err) {
            if (err instanceof AudioTranscriptionError) throw err;
            console.warn("[LumiKeys] IA Pro (ONNX) no disponible, intentando con IA Rápida (Basic Pitch):", err);
            try {
                engine = "basic-pitch";
                rawNotes = await transcribeWithBasicPitch(decoded, sensitivity, onProgress);
            } catch (bpErr) {
                if (bpErr instanceof AudioTranscriptionError) throw bpErr;
                console.warn("[LumiKeys] Basic Pitch no disponible, usando análisis espectral local:", bpErr);
                engine = "dsp-fallback";
                rawNotes = await transcribeWithDspFallback(decoded, sensitivity, onProgress);
            }
        }
    } else {
        try {
            engine = "basic-pitch";
            rawNotes = await transcribeWithBasicPitch(decoded, sensitivity, onProgress);
        } catch (err) {
            if (err instanceof AudioTranscriptionError) throw err;
            console.warn("[LumiKeys] Basic Pitch no disponible, usando análisis espectral local:", err);
            engine = "dsp-fallback";
            rawNotes = await transcribeWithDspFallback(decoded, sensitivity, onProgress);
        }
    }

    if (rawNotes.length === 0) {
        throw new AudioTranscriptionError(
            "No se detectaron notas claras en este archivo. Prueba subir la sensibilidad o usar un vídeo de piano solo.",
        );
    }

    const cleanTitle =
        file.name
            .replace(/\.[^.]+$/, "")
            .replace(/[_-]+/g, " ")
            .trim() || "Audio extraído";

    // Retain the decoded AudioBuffer in session memory attached to this song for synced "Original" playback
    const song = buildSong(
        `audio:${file.name}:${file.size}:${engine}:${sensitivity}:${Date.now()}`,
        cleanTitle,
        rawNotes,
        decoded,
    );
    onProgress?.(1, engine === "dsp-fallback" ? "fallback-dsp" : "transcribing", backend);

    return {
        song,
        noteCount: song.notes.length,
        durationSec,
        sensitivity,
        engine,
        backend,
    };
}

// ============================================================================
// 5. STANDARD .MID EXPORT (USING EXISTING @tonejs/midi)
// ============================================================================

export function exportSongToMidiBytes(song: Song): Uint8Array {
    const midi = new Midi();
    midi.name = song.title;

    const rightTrack = midi.addTrack();
    rightTrack.name = "Mano derecha";
    rightTrack.instrument.number = 0; // Acoustic Grand Piano

    const leftTrack = midi.addTrack();
    leftTrack.name = "Mano izquierda";
    leftTrack.instrument.number = 0;

    for (const n of song.notes) {
        const track = n.hand === 0 ? rightTrack : leftTrack;
        track.addNote({
            midi: n.midi,
            time: Math.max(0, n.time - LEAD_IN),
            duration: Math.max(0.05, n.duration),
            velocity: Math.max(0.1, Math.min(1, n.velocity)),
        });
    }

    return midi.toArray();
}

export function downloadSongAsMidi(song: Song): void {
    const bytes = exportSongToMidiBytes(song);
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const blob = new Blob([buffer], { type: "audio/midi" });
    const url = URL.createObjectURL(blob);
    const safeName = song.title.replace(/[\\/:*?"<>|]+/g, "").trim() || "lumikeys-extraido";
    const a = document.createElement("a");
    a.href = url;
    a.download = `${safeName}.mid`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

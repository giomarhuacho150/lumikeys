import type { SongNote } from "../player/song";
import type { TranscriptionSensitivity } from "./audioToMidi";

// ============================================================================
// ByteDance High-Resolution Piano Transcription (MAESTRO, CRNN ONNX opset 17)
// Exact preprocessing, overlap-stitching, regression decoding & musical cleanup
// ============================================================================

export const PIANO_PRO_SAMPLE_RATE = 16000;
export const PIANO_PRO_SEGMENT_SECONDS = 10;
export const PIANO_PRO_SEGMENT_SAMPLES = PIANO_PRO_SAMPLE_RATE * PIANO_PRO_SEGMENT_SECONDS; // 160000
export const PIANO_PRO_SEGMENT_STEP = PIANO_PRO_SEGMENT_SAMPLES / 2; // 80000 (50% overlap)
export const PIANO_PRO_N_FFT = 2048;
export const PIANO_PRO_HOP_LENGTH = 160; // 100 fps
export const PIANO_PRO_FRAMES_PER_SECOND = 100;
export const PIANO_PRO_SEGMENT_FRAMES = PIANO_PRO_SEGMENT_SAMPLES / PIANO_PRO_HOP_LENGTH + 1; // 1001
export const PIANO_PRO_TRIMMED_FRAMES = PIANO_PRO_SEGMENT_FRAMES - 1; // 1000
export const PIANO_PRO_N_MELS = 229;
export const PIANO_PRO_F_MIN = 30;
export const PIANO_PRO_F_MAX = 8000;
export const PIANO_PRO_LOG_AMIN = 1e-10;
export const PIANO_PRO_CLASSES = 88;
export const PIANO_PRO_BEGIN_NOTE = 21; // A0
export const PIANO_PRO_VELOCITY_SCALE = 128;

const MODEL_CACHE_NAME = "lumikeys-piano-pro-v1";
const MODEL_REL_PATH = "models/piano-pro/piano_pro.onnx";
const ORT_WASM_REL_DIR = "ort/";

export type PianoProBackend = "webgpu" | "wasm";
export type PianoProProgressStage = "downloading-model" | "preparing-spectrogram" | "transcribing";

export interface PianoProThresholds {
    onset: number;
    offset: number;
    frame: number;
}

export const PIANO_PRO_THRESHOLDS: Record<TranscriptionSensitivity, PianoProThresholds> = {
    low: { onset: 0.42, offset: 0.35, frame: 0.22 },
    medium: { onset: 0.32, offset: 0.30, frame: 0.14 },
    high: { onset: 0.24, offset: 0.25, frame: 0.10 },
};

export interface PianoProRawNote {
    midi: number;
    onsetTime: number;
    offsetTime: number;
    velocityNorm: number; // 0..1
    midiVelocity: number; // 1..127
}

export interface PianoProOutputs {
    regOnset: Float32Array;
    regOffset: Float32Array;
    frame: Float32Array;
    velocity: Float32Array;
    framesNum: number;
}

export interface PianoProTranscribeOptions {
    sensitivity?: TranscriptionSensitivity;
    onProgress?: (progress: number, stage: PianoProProgressStage, backend?: PianoProBackend) => void;
}

export interface PianoProTranscribeResult {
    notes: SongNote[];
    backend: PianoProBackend;
}

// ============================================================================
// 1. EXACT LIBROSA-EQUIVALENT LOG-MEL SPECTROGRAM (N_FFT=2048, HOP=160, 229 MELS)
// ============================================================================

interface SparseMelRow {
    startBin: number;
    endBin: number;
    weights: Float32Array;
}

interface LogMelPlan {
    bitRev: Uint32Array;
    cos: Float32Array;
    sin: Float32Array;
    hann: Float32Array;
    re: Float32Array;
    im: Float32Array;
    power: Float32Array;
    melRows: SparseMelRow[];
}

let cachedLogMelPlan: LogMelPlan | null = null;

function hzToMelSlaney(hz: number): number {
    const fSp = 200.0 / 3.0;
    const minLogHz = 1000.0;
    const minLogMel = minLogHz / fSp; // 15.0
    const logStep = Math.log(6.4) / 27.0;
    return hz >= minLogHz ? minLogMel + Math.log(hz / minLogHz) / logStep : hz / fSp;
}

function melToHzSlaney(mel: number): number {
    const fSp = 200.0 / 3.0;
    const minLogHz = 1000.0;
    const minLogMel = minLogHz / fSp; // 15.0
    const logStep = Math.log(6.4) / 27.0;
    return mel >= minLogMel ? minLogHz * Math.exp(logStep * (mel - minLogMel)) : mel * fSp;
}

/**
 * Builds the exact librosa Slaney mel filterbank (htk=False, norm='slaney')
 * in sparse-row representation for fast O(frames * ~2000) dot products.
 */
function buildSlaneyMelFilterbank(
    sr: number,
    nFft: number,
    nMels: number,
    fMin: number,
    fMax: number,
): SparseMelRow[] {
    const nFreqs = (nFft >> 1) + 1; // 1025
    const fftFreqs = new Float64Array(nFreqs);
    const binHz = sr / nFft;
    for (let k = 0; k < nFreqs; k++) {
        fftFreqs[k] = k * binHz;
    }

    const minMel = hzToMelSlaney(fMin);
    const maxMel = hzToMelSlaney(fMax);
    const melPoints = nMels + 2;
    const melFreqs = new Float64Array(melPoints);
    for (let i = 0; i < melPoints; i++) {
        const m = minMel + ((maxMel - minMel) * i) / (melPoints - 1);
        melFreqs[i] = melToHzSlaney(m);
    }

    const rows: SparseMelRow[] = new Array(nMels);
    for (let i = 0; i < nMels; i++) {
        const fLeft = melFreqs[i];
        const fCenter = melFreqs[i + 1];
        const fRight = melFreqs[i + 2];
        const dLeft = fCenter - fLeft;
        const dRight = fRight - fCenter;
        // Slaney area normalization: 2 / (mel_f[i+2] - mel_f[i])
        const enorm = 2.0 / (fRight - fLeft);

        let startBin = -1;
        let endBin = -1;
        const tmp = new Float32Array(nFreqs);

        for (let k = 0; k < nFreqs; k++) {
            const f = fftFreqs[k];
            const lower = (f - fLeft) / dLeft;
            const upper = (fRight - f) / dRight;
            const w = Math.max(0, Math.min(lower, upper)) * enorm;
            if (w > 0) {
                if (startBin < 0) startBin = k;
                endBin = k;
                tmp[k] = w;
            }
        }

        if (startBin < 0) {
            rows[i] = { startBin: 0, endBin: -1, weights: new Float32Array(0) };
        } else {
            const weights = new Float32Array(endBin - startBin + 1);
            for (let k = startBin; k <= endBin; k++) {
                weights[k - startBin] = tmp[k];
            }
            rows[i] = { startBin, endBin, weights };
        }
    }

    return rows;
}

function getLogMelPlan(): LogMelPlan {
    if (cachedLogMelPlan) return cachedLogMelPlan;

    const size = PIANO_PRO_N_FFT;
    const bits = Math.round(Math.log2(size)); // 11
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

    // Periodic Hann window: 0.5 - 0.5 * cos(2*pi*n / 2048), n = 0..2047
    const hann = new Float32Array(size);
    for (let n = 0; n < size; n++) {
        hann[n] = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / size);
    }

    cachedLogMelPlan = {
        bitRev,
        cos,
        sin,
        hann,
        re: new Float32Array(size),
        im: new Float32Array(size),
        power: new Float32Array(half + 1),
        melRows: buildSlaneyMelFilterbank(
            PIANO_PRO_SAMPLE_RATE,
            PIANO_PRO_N_FFT,
            PIANO_PRO_N_MELS,
            PIANO_PRO_F_MIN,
            PIANO_PRO_F_MAX,
        ),
    };
    return cachedLogMelPlan;
}

/**
 * Reflect-pads a 1D waveform by `pad` samples on both ends (exact `numpy.pad(..., mode='reflect')`,
 * no edge repeat).
 */
function reflectPad(input: Float32Array, pad: number): Float32Array {
    const len = input.length;
    const out = new Float32Array(len + pad * 2);
    if (len === 0) return out;
    if (len === 1) {
        out.fill(input[0]);
        return out;
    }

    // Fast path for normal segments where len > pad (160000 > 1024)
    if (len > pad) {
        for (let i = 0; i < pad; i++) {
            out[i] = input[pad - i];
        }
        out.set(input, pad);
        for (let i = 0; i < pad; i++) {
            out[pad + len + i] = input[len - 2 - i];
        }
        return out;
    }

    // General cyclic reflection for very short signals
    const period = 2 * (len - 1);
    const reflectIdx = (idx: number): number => {
        let m = idx % period;
        if (m < 0) m += period;
        return m < len ? m : period - m;
    };
    for (let i = 0; i < out.length; i++) {
        out[i] = input[reflectIdx(i - pad)];
    }
    return out;
}

/**
 * Computes the exact librosa/torchlibrosa-equivalent log-mel spectrogram for a 16 kHz mono segment.
 * For a 10.0s (160000 sample) segment, produces a flat Float32Array of length `1001 * 229`
 * representing tensor shape `[1, 1, 1001, 229]`.
 */
export function computeLogMelSegment(waveform: Float32Array): {
    data: Float32Array;
    frames: number;
    nMels: number;
} {
    const plan = getLogMelPlan();
    const { bitRev, cos, sin, hann, re, im, power, melRows } = plan;
    const nFft = PIANO_PRO_N_FFT;
    const half = nFft >> 1; // 1024
    const hop = PIANO_PRO_HOP_LENGTH; // 160
    const nMels = PIANO_PRO_N_MELS; // 229

    const padded = reflectPad(waveform, half);
    const frames = 1 + Math.floor((padded.length - nFft) / hop);
    const out = new Float32Array(frames * nMels);
    const log10Inv = 10.0 / Math.LN10;

    for (let f = 0; f < frames; f++) {
        const offset = f * hop;

        // Window & bit-reverse load for radix-2 Cooley-Tukey FFT
        for (let i = 0; i < nFft; i++) {
            const rev = bitRev[i];
            re[rev] = padded[offset + i] * hann[i];
            im[rev] = 0;
        }

        // In-place iterative radix-2 FFT
        for (let len = 2; len <= nFft; len <<= 1) {
            const halfLen = len >> 1;
            const step = nFft / len;
            for (let i = 0; i < nFft; i += len) {
                for (let j = 0; j < halfLen; j++) {
                    const tw = j * step;
                    const wr = cos[tw];
                    const wi = sin[tw];
                    const u = i + j;
                    const v = u + halfLen;
                    const rv = re[v];
                    const iv = im[v];
                    const tr = wr * rv - wi * iv;
                    const ti = wr * iv + wi * rv;
                    re[v] = re[u] - tr;
                    im[v] = im[u] - ti;
                    re[u] += tr;
                    im[u] += ti;
                }
            }
        }

        // Unnormalized power spectrum (bins 0..1024): re^2 + im^2
        for (let k = 0; k <= half; k++) {
            const rk = re[k];
            const ik = im[k];
            power[k] = rk * rk + ik * ik;
        }

        // Mel projection + 10 * log10(max(melPower, 1e-10))
        const rowOffset = f * nMels;
        for (let m = 0; m < nMels; m++) {
            const row = melRows[m];
            const w = row.weights;
            const start = row.startBin;
            let sum = 0;
            for (let k = 0; k < w.length; k++) {
                sum += power[start + k] * w[k];
            }
            out[rowOffset + m] = Math.log(sum > PIANO_PRO_LOG_AMIN ? sum : PIANO_PRO_LOG_AMIN) * log10Inv;
        }
    }

    return { data: out, frames, nMels };
}

// ============================================================================
// 2. ENFRAME (10s / 50% OVERLAP) & OVERLAP-STITCHING (DEFRAME)
// ============================================================================

/**
 * Zero-pads and slices a 16 kHz mono PCM signal into 10.0s (160000-sample)
 * segments with 50% overlap (step = 80000).
 */
export function enframeAudio16k(pcm16k: Float32Array): Float32Array[] {
    const segLen = PIANO_PRO_SEGMENT_SAMPLES; // 160000
    const step = PIANO_PRO_SEGMENT_STEP; // 80000
    const paddedLen = Math.max(segLen, Math.ceil(pcm16k.length / step) * step);
    const padded = new Float32Array(paddedLen);
    padded.set(pcm16k, 0);

    const segments: Float32Array[] = [];
    for (let ptr = 0; ptr + segLen <= paddedLen; ptr += step) {
        segments.push(padded.subarray(ptr, ptr + segLen));
    }
    return segments;
}

/**
 * Trims the extra trailing center-padded frame ([0..999]) from each [1, 1001, 88]
 * segment output and stitches overlapped segments ([0:750], middle [250:750], last [250:1000]).
 */
export function stitchSegmentOutputs(
    segmentOutputs: readonly Float32Array[],
    classesNum = PIANO_PRO_CLASSES,
    maxFrames?: number,
): { data: Float32Array; framesNum: number } {
    const n = segmentOutputs.length;
    if (n === 0) {
        return { data: new Float32Array(0), framesNum: 0 };
    }

    const trimFrames = PIANO_PRO_TRIMMED_FRAMES; // 1000
    const q1 = trimFrames / 4; // 250
    const q3 = (trimFrames * 3) / 4; // 750
    const midLen = q3 - q1; // 500

    let full: Float32Array;
    let totalFrames: number;

    if (n === 1) {
        totalFrames = trimFrames;
        full = segmentOutputs[0].slice(0, trimFrames * classesNum);
    } else {
        totalFrames = q3 + (n - 2) * midLen + (trimFrames - q1);
        full = new Float32Array(totalFrames * classesNum);
        let writeFrame = 0;

        // First segment: [0..750)
        full.set(segmentOutputs[0].subarray(0, q3 * classesNum), 0);
        writeFrame += q3;

        // Middle segments: [250..750)
        for (let i = 1; i < n - 1; i++) {
            full.set(
                segmentOutputs[i].subarray(q1 * classesNum, q3 * classesNum),
                writeFrame * classesNum,
            );
            writeFrame += midLen;
        }

        // Last segment: [250..1000)
        full.set(
            segmentOutputs[n - 1].subarray(q1 * classesNum, trimFrames * classesNum),
            writeFrame * classesNum,
        );
    }

    if (maxFrames !== undefined && maxFrames > 0 && maxFrames < totalFrames) {
        return {
            data: full.subarray(0, maxFrames * classesNum),
            framesNum: maxFrames,
        };
    }

    return { data: full, framesNum: totalFrames };
}

// ============================================================================
// 3. EXACT BYTEDANCE REGRESSION POST-PROCESSOR (LOCAL-PEAK ONSET/OFFSET + FSM)
// ============================================================================

function binarizeRegression(
    reg: Float32Array,
    framesNum: number,
    classesNum: number,
    threshold: number,
    neighbour: number,
): { binary: Uint8Array; shift: Float32Array } {
    const total = framesNum * classesNum;
    const binary = new Uint8Array(total);
    const shift = new Float32Array(total);

    if (framesNum <= neighbour * 2) {
        return { binary, shift };
    }

    for (let k = 0; k < classesNum; k++) {
        for (let n = neighbour; n < framesNum - neighbour; n++) {
            const idx = n * classesNum + k;
            const xCur = reg[idx];
            if (xCur <= threshold) continue;

            // ByteDance is_monotonic_neighbour: strictly non-increasing on both sides over `neighbour` steps
            let monotonic = true;
            for (let i = 0; i < neighbour; i++) {
                if (
                    reg[(n - i) * classesNum + k] < reg[(n - i - 1) * classesNum + k] ||
                    reg[(n + i) * classesNum + k] < reg[(n + i + 1) * classesNum + k]
                ) {
                    monotonic = false;
                    break;
                }
            }
            if (!monotonic) continue;

            binary[idx] = 1;

            const xPrev = reg[(n - 1) * classesNum + k];
            const xNext = reg[(n + 1) * classesNum + k];
            if (xPrev > xNext) {
                const denom = xCur - xNext;
                shift[idx] = denom > 1e-9 ? (xNext - xPrev) / denom / 2 : 0;
            } else {
                const denom = xCur - xPrev;
                shift[idx] = denom > 1e-9 ? (xNext - xPrev) / denom / 2 : 0;
            }
        }
    }

    return { binary, shift };
}

/**
 * Decodes stitched ByteDance CRNN outputs into raw note events using
 * local-peak onset (`neighbour = 2`) & offset (`neighbour = 4`) regression
 * plus ByteDance's frame state machine (`beginNote = 21`, `velocityScale = 128`).
 */
export function decodePianoProOutputs(
    outputs: PianoProOutputs,
    thresholds: PianoProThresholds,
): PianoProRawNote[] {
    const { regOnset, regOffset, frame, velocity, framesNum } = outputs;
    const classesNum = PIANO_PRO_CLASSES;

    const { binary: onsetBin, shift: onsetShift } = binarizeRegression(
        regOnset,
        framesNum,
        classesNum,
        thresholds.onset,
        2,
    );
    const { binary: offsetBin, shift: offsetShift } = binarizeRegression(
        regOffset,
        framesNum,
        classesNum,
        thresholds.offset,
        4,
    );

    const rawNotes: PianoProRawNote[] = [];

    const pushTuple = (
        k: number,
        bgn: number,
        fin: number,
        bgnShift: number,
        finShift: number,
        velVal: number,
    ) => {
        const onsetTime = Math.max(0, (bgn + bgnShift) / PIANO_PRO_FRAMES_PER_SECOND);
        const offsetTime = Math.max(onsetTime + 0.01, (fin + finShift) / PIANO_PRO_FRAMES_PER_SECOND);
        const clampedVel = Math.max(0, Math.min(1, Number.isFinite(velVal) ? velVal : 0.6));
        const midiVelocity = Math.max(
            1,
            Math.min(127, Math.trunc(clampedVel * PIANO_PRO_VELOCITY_SCALE)),
        );
        rawNotes.push({
            midi: PIANO_PRO_BEGIN_NOTE + k,
            onsetTime,
            offsetTime,
            velocityNorm: clampedVel,
            midiVelocity,
        });
    };

    for (let k = 0; k < classesNum; k++) {
        let bgn = -1;
        let frameDisappear = -1;
        let offsetOccur = -1;

        for (let i = 0; i < framesNum; i++) {
            const idx = i * classesNum + k;

            if (onsetBin[idx] === 1) {
                if (bgn >= 0) {
                    const fin = Math.max(i - 1, 0);
                    const bgnIdx = bgn * classesNum + k;
                    pushTuple(k, bgn, fin, onsetShift[bgnIdx], 0, velocity[bgnIdx]);
                    frameDisappear = -1;
                    offsetOccur = -1;
                }
                bgn = i;
            }

            if (bgn >= 0 && i > bgn) {
                if (frame[idx] <= thresholds.frame && frameDisappear < 0) {
                    frameDisappear = i;
                }

                if (offsetBin[idx] === 1 && offsetOccur < 0) {
                    offsetOccur = i;
                }

                if (frameDisappear >= 0) {
                    const fin =
                        offsetOccur >= 0 && offsetOccur - bgn > frameDisappear - offsetOccur
                            ? offsetOccur
                            : frameDisappear;
                    const bgnIdx = bgn * classesNum + k;
                    const finIdx = fin * classesNum + k;
                    pushTuple(k, bgn, fin, onsetShift[bgnIdx], offsetShift[finIdx], velocity[bgnIdx]);
                    bgn = -1;
                    frameDisappear = -1;
                    offsetOccur = -1;
                }

                if (bgn >= 0 && (i - bgn >= 600 || i === framesNum - 1)) {
                    const fin = i;
                    const bgnIdx = bgn * classesNum + k;
                    const finIdx = fin * classesNum + k;
                    pushTuple(k, bgn, fin, onsetShift[bgnIdx], offsetShift[finIdx], velocity[bgnIdx]);
                    bgn = -1;
                    frameDisappear = -1;
                    offsetOccur = -1;
                }
            }
        }
    }

    rawNotes.sort((a, b) => a.onsetTime - b.onsetTime || a.midi - b.midi);
    return rawNotes;
}

// ============================================================================
// 4. MUSICAL CLEANUP PASS (TUNED GENTLY FOR IA PRO)
//    - Chord-onset snap (22 ms cluster -> weighted average onset)
//    - Sustain & ghost guard (trim > 6.0 s, drop < 65 ms / < 90 ms in Baja)
//    - Smoothed pitch-continuity hand split around MIDI 60
// ============================================================================

const CHORD_SNAP_WINDOW_SEC = 0.022;
const MAX_NOTE_DURATION_SEC = 6.0;

interface WorkNote {
    midi: number;
    time: number;
    end: number;
    velocity: number;
    hand: 0 | 1;
}

/**
 * Gentle musical post-processing tuned specifically for IA Pro's accurate MAESTRO output.
 */
export function cleanupPianoProNotes(
    rawNotes: readonly PianoProRawNote[],
    sensitivity: TranscriptionSensitivity,
    audioDurationSec?: number,
): SongNote[] {
    const minDurationSec = sensitivity === "low" ? 0.09 : 0.065;
    const maxStartSec = audioDurationSec !== undefined ? audioDurationSec + 0.05 : Infinity;
    const maxEndSec = audioDurationSec !== undefined ? audioDurationSec + 0.45 : Infinity;

    // 1. Sustain & ghost guard: trim runaway stuck notes (> 6.0s) and drop micro-glitches
    const filtered: WorkNote[] = [];
    for (let i = 0; i < rawNotes.length; i++) {
        const n = rawNotes[i];
        if (!Number.isFinite(n.onsetTime) || !Number.isFinite(n.offsetTime)) continue;
        const start = Math.max(0, n.onsetTime);
        if (start > maxStartSec) continue;
        const rawEnd = Math.min(maxEndSec, n.offsetTime);
        const dur = Math.min(MAX_NOTE_DURATION_SEC, rawEnd - start);
        if (dur < minDurationSec) continue;

        // Preserve expressive MAESTRO dynamics in a comfortable playable range [0.28, 0.96]
        const velNorm = Math.max(0, Math.min(1, n.midiVelocity / 127));
        const velocity = Math.max(0.28, Math.min(0.96, 0.24 + velNorm * 0.72));

        filtered.push({
            midi: n.midi,
            time: start,
            end: start + dur,
            velocity,
            hand: n.midi >= 60 ? 0 : 1,
        });
    }

    if (filtered.length === 0) return [];
    filtered.sort((a, b) => a.time - b.time || a.midi - b.midi);

    // 2. Chord-onset snap: cluster notes within 22 ms -> velocity-weighted average onset
    const snapped: WorkNote[] = [];
    let idx = 0;
    while (idx < filtered.length) {
        const anchorTime = filtered[idx].time;
        let endIdx = idx + 1;
        while (endIdx < filtered.length && filtered[endIdx].time - anchorTime <= CHORD_SNAP_WINDOW_SEC) {
            endIdx++;
        }

        if (endIdx - idx === 1) {
            snapped.push(filtered[idx]);
        } else {
            let weightSum = 0;
            let timeSum = 0;
            for (let j = idx; j < endIdx; j++) {
                const w = Math.max(0.15, filtered[j].velocity);
                weightSum += w;
                timeSum += filtered[j].time * w;
            }
            const avgTime = timeSum / weightSum;

            // Keep strongest entry if snapping merges two identical pitches in the same 22 ms window
            const byMidi = new Map<number, WorkNote>();
            for (let j = idx; j < endIdx; j++) {
                const item = filtered[j];
                const nextEnd = Math.max(avgTime + minDurationSec, item.end);
                const candidate: WorkNote = {
                    midi: item.midi,
                    time: avgTime,
                    end: Math.min(avgTime + MAX_NOTE_DURATION_SEC, nextEnd),
                    velocity: item.velocity,
                    hand: item.hand,
                };
                const existing = byMidi.get(item.midi);
                if (!existing) {
                    byMidi.set(item.midi, candidate);
                } else {
                    existing.end = Math.max(existing.end, candidate.end);
                    existing.velocity = Math.max(existing.velocity, candidate.velocity);
                }
            }
            const clusterOut = Array.from(byMidi.values()).sort((a, b) => a.midi - b.midi);
            for (let c = 0; c < clusterOut.length; c++) {
                snapped.push(clusterOut[c]);
            }
        }
        idx = endIdx;
    }

    // 3. Prevent visual same-pitch overlap on re-strikes
    const lastByMidi = new Map<number, WorkNote>();
    for (let i = 0; i < snapped.length; i++) {
        const cur = snapped[i];
        const prev = lastByMidi.get(cur.midi);
        if (prev && cur.time < prev.end) {
            prev.end = Math.max(prev.time + 0.04, cur.time - 0.012);
        }
        lastByMidi.set(cur.midi, cur);
    }

    // 4. Smoothed pitch-continuity hand assignment around MIDI 60 (Middle C)
    //    Prevents rapid runs crossing C4 from flickering awkwardly between left/right colors.
    const HYST_LOW = 54;
    const HYST_HIGH = 66;
    const CONTINUITY_WINDOW_SEC = 0.42;

    let lastRightMidi = 67;
    let lastRightTime = -10;
    let lastLeftMidi = 53;
    let lastLeftTime = -10;

    let cIdx = 0;
    while (cIdx < snapped.length) {
        const t0 = snapped[cIdx].time;
        let cEnd = cIdx + 1;
        while (cEnd < snapped.length && snapped[cEnd].time - t0 <= 0.004) {
            cEnd++;
        }

        // Single note or chord at t0
        if (cEnd - cIdx === 1) {
            const n = snapped[cIdx];
            if (n.midi < HYST_LOW) {
                n.hand = 1;
            } else if (n.midi > HYST_HIGH) {
                n.hand = 0;
            } else {
                const rightRecent = t0 - lastRightTime <= CONTINUITY_WINDOW_SEC;
                const leftRecent = t0 - lastLeftTime <= CONTINUITY_WINDOW_SEC;
                const dRight = rightRecent ? Math.abs(n.midi - lastRightMidi) : Infinity;
                const dLeft = leftRecent ? Math.abs(n.midi - lastLeftMidi) : Infinity;

                if (dRight <= 5 && dRight + 2 < dLeft) {
                    n.hand = 0;
                } else if (dLeft <= 5 && dLeft + 2 < dRight) {
                    n.hand = 1;
                } else if (rightRecent && !leftRecent && dRight <= 4 && n.midi >= 56) {
                    n.hand = 0;
                } else if (leftRecent && !rightRecent && dLeft <= 4 && n.midi <= 64) {
                    n.hand = 1;
                } else {
                    n.hand = n.midi >= 60 ? 0 : 1;
                }
            }

            if (n.hand === 0) {
                lastRightMidi = n.midi;
                lastRightTime = t0;
            } else {
                lastLeftMidi = n.midi;
                lastLeftTime = t0;
            }
        } else {
            // Simultaneous chord: assign outer notes cleanly, keep tight boundary clusters coherent
            const lowMidi = snapped[cIdx].midi;
            const highMidi = snapped[cEnd - 1].midi;
            const span = highMidi - lowMidi;

            for (let j = cIdx; j < cEnd; j++) {
                const n = snapped[j];
                if (n.midi < HYST_LOW) {
                    n.hand = 1;
                } else if (n.midi > HYST_HIGH) {
                    n.hand = 0;
                } else if (span <= 8) {
                    // Tight single-hand chord crossing C4 -> assign uniformly by chord center & continuity
                    const center = (lowMidi + highMidi) * 0.5;
                    const rightRecent = t0 - lastRightTime <= CONTINUITY_WINDOW_SEC;
                    const leftRecent = t0 - lastLeftTime <= CONTINUITY_WINDOW_SEC;
                    if (center >= 58.5 && rightRecent && Math.abs(center - lastRightMidi) <= 6) {
                        n.hand = 0;
                    } else if (center <= 61.5 && leftRecent && Math.abs(center - lastLeftMidi) <= 6) {
                        n.hand = 1;
                    } else {
                        n.hand = center >= 60 ? 0 : 1;
                    }
                } else {
                    n.hand = n.midi >= 60 ? 0 : 1;
                }
            }

            // Update hand trackers from chord centroids
            let rSum = 0;
            let rCnt = 0;
            let lSum = 0;
            let lCnt = 0;
            for (let j = cIdx; j < cEnd; j++) {
                if (snapped[j].hand === 0) {
                    rSum += snapped[j].midi;
                    rCnt++;
                } else {
                    lSum += snapped[j].midi;
                    lCnt++;
                }
            }
            if (rCnt > 0) {
                lastRightMidi = rSum / rCnt;
                lastRightTime = t0;
            }
            if (lCnt > 0) {
                lastLeftMidi = lSum / lCnt;
                lastLeftTime = t0;
            }
        }

        cIdx = cEnd;
    }

    // Remove isolated 1-note hand flicker inside a rapid legato line crossing Middle C
    for (let i = 1; i < snapped.length - 1; i++) {
        const cur = snapped[i];
        if (cur.midi < 55 || cur.midi > 65) continue;
        const prev = snapped[i - 1];
        const next = snapped[i + 1];
        if (prev.hand !== next.hand || prev.hand === cur.hand) continue;
        const dtPrev = cur.time - prev.time;
        const dtNext = next.time - cur.time;
        if (dtPrev > 0.015 && dtPrev <= 0.28 && dtNext > 0.015 && dtNext <= 0.28) {
            if (Math.abs(cur.midi - prev.midi) <= 5 && Math.abs(next.midi - cur.midi) <= 5) {
                cur.hand = prev.hand;
            }
        }
    }

    return snapped.map(n => ({
        midi: n.midi,
        time: n.time,
        duration: Math.max(0.05, Math.min(MAX_NOTE_DURATION_SEC, n.end - n.time)),
        velocity: n.velocity,
        hand: n.hand,
    }));
}

// ============================================================================
// 5. BROWSER RESAMPLING (16 kHz MONO), CACHE API MODEL FETCH & LAZY ORT SESSION
// ============================================================================

function resolveBaseAssetUrl(relPath: string): string {
    const rawBase =
        typeof import.meta !== "undefined" && import.meta.env && import.meta.env.BASE_URL
            ? import.meta.env.BASE_URL
            : "./";
    const base = rawBase.endsWith("/") ? rawBase : `${rawBase}/`;
    const joined = `${base}${relPath.replace(/^\/+/, "")}`;
    if (typeof window !== "undefined" && typeof document !== "undefined") {
        return new URL(joined, document.baseURI).href;
    }
    return joined;
}

export function resolvePianoProAssetUrls(): { modelUrl: string; wasmPaths: string } {
    return {
        modelUrl: resolveBaseAssetUrl(MODEL_REL_PATH),
        wasmPaths: resolveBaseAssetUrl(ORT_WASM_REL_DIR),
    };
}

export async function resampleTo16kMono(audioBuffer: AudioBuffer): Promise<Float32Array> {
    const OfflineCtxCtor =
        window.OfflineAudioContext ||
        (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
    if (!OfflineCtxCtor) {
        throw new Error("OfflineAudioContext no disponible en este navegador");
    }

    const targetLength = Math.max(1, Math.ceil(audioBuffer.duration * PIANO_PRO_SAMPLE_RATE));
    const offlineCtx = new OfflineCtxCtor(1, targetLength, PIANO_PRO_SAMPLE_RATE);
    const source = offlineCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(offlineCtx.destination);
    source.start(0);
    const rendered = await offlineCtx.startRendering();
    // Clone channel buffer so it stays detached from OfflineAudioContext internals
    return new Float32Array(rendered.getChannelData(0));
}

async function fetchModelBytesWithCache(
    modelUrl: string,
    onDownloadProgress?: (ratio: number) => void,
): Promise<Uint8Array> {
    // 1. Check Cache API first for instant repeat visits
    if (typeof caches !== "undefined") {
        try {
            const cache = await caches.open(MODEL_CACHE_NAME);
            const cached = await cache.match(modelUrl);
            if (cached && cached.ok) {
                const buf = await cached.arrayBuffer();
                if (buf.byteLength > 1_000_000) {
                    onDownloadProgress?.(1);
                    return new Uint8Array(buf);
                }
            }
        } catch {
            // Cache API may be restricted in private browsing; fall through to fetch
        }
    }

    // 2. Network fetch with streaming progress
    onDownloadProgress?.(0);
    const res = await fetch(modelUrl);
    if (!res.ok) {
        throw new Error(`No se pudo descargar piano_pro.onnx (HTTP ${res.status})`);
    }

    const totalBytes = Number(res.headers.get("content-length")) || 40_481_071;
    let bytes: Uint8Array;

    if (res.body && typeof res.body.getReader === "function") {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let received = 0;
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
                chunks.push(value);
                received += value.byteLength;
                onDownloadProgress?.(Math.min(0.99, received / Math.max(1, totalBytes)));
            }
        }
        bytes = new Uint8Array(received);
        let pos = 0;
        for (const chunk of chunks) {
            bytes.set(chunk, pos);
            pos += chunk.byteLength;
        }
    } else {
        bytes = new Uint8Array(await res.arrayBuffer());
    }

    onDownloadProgress?.(1);

    // 3. Persist binary in Cache API so subsequent visits load instantly
    if (typeof caches !== "undefined" && bytes.byteLength > 1_000_000) {
        try {
            const cache = await caches.open(MODEL_CACHE_NAME);
            const copy = new Uint8Array(bytes.byteLength);
            copy.set(bytes);
            await cache.put(
                modelUrl,
                new Response(copy, {
                    status: 200,
                    headers: {
                        "Content-Type": "application/octet-stream",
                        "Content-Length": String(copy.byteLength),
                    },
                }),
            );
        } catch {
            // Ignore cache quota or private-mode errors cleanly
        }
    }

    return bytes;
}

type OrtModule = typeof import("onnxruntime-web");
type OrtSession = import("onnxruntime-web").InferenceSession;

interface CachedOrtState {
    ort: OrtModule;
    session: OrtSession;
    backend: PianoProBackend;
}

let cachedOrtState: CachedOrtState | null = null;
let cachedModelBytes: Uint8Array | null = null;
let lastDetectedBackend: PianoProBackend | null = null;

export function getLastPianoProBackend(): PianoProBackend | null {
    return cachedOrtState?.backend ?? lastDetectedBackend;
}

async function hasUsableWebGpu(): Promise<boolean> {
    if (typeof navigator === "undefined") return false;
    const gpu = (
        navigator as unknown as {
            gpu?: { requestAdapter?: (opts?: { powerPreference?: "low-power" | "high-performance" }) => Promise<unknown> };
        }
    ).gpu;
    if (!gpu || typeof gpu.requestAdapter !== "function") return false;
    try {
        const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
        return adapter != null;
    } catch {
        return false;
    }
}

function configureOrtEnv(ort: OrtModule, wasmPaths?: string): void {
    ort.env.wasm.wasmPaths = wasmPaths ?? resolveBaseAssetUrl(ORT_WASM_REL_DIR);
    ort.env.webgpu.powerPreference = "high-performance";
    // Avoid multi-threaded SharedArrayBuffer warnings on static hosts without COOP/COEP (GitHub Pages)
    ort.env.wasm.numThreads =
        typeof crossOriginIsolated !== "undefined" && crossOriginIsolated
            ? Math.min(4, (typeof navigator !== "undefined" && navigator.hardwareConcurrency) || 2)
            : 1;
    ort.env.wasm.proxy = false;
    ort.env.logLevel = "error";
}

async function createOrtSession(
    ort: OrtModule,
    modelBytes: Uint8Array,
    preferWebGpu: boolean,
    wasmPaths?: string,
): Promise<{ session: OrtSession; backend: PianoProBackend }> {
    configureOrtEnv(ort, wasmPaths);

    if (preferWebGpu && (await hasUsableWebGpu())) {
        try {
            const session = await ort.InferenceSession.create(modelBytes, {
                executionProviders: ["webgpu", "wasm"],
                graphOptimizationLevel: "all",
            });
            lastDetectedBackend = "webgpu";
            return { session, backend: "webgpu" };
        } catch (err) {
            console.warn("[LumiKeys] WebGPU ONNX session falló, cambiando a WASM:", err);
        }
    }

    const session = await ort.InferenceSession.create(modelBytes, {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all",
    });
    lastDetectedBackend = "wasm";
    return { session, backend: "wasm" };
}

async function ensureOrtSession(
    onDownloadProgress?: (ratio: number) => void,
    forceWasm = false,
    assetUrls?: { modelUrl?: string; wasmPaths?: string },
): Promise<CachedOrtState> {
    if (cachedOrtState && (!forceWasm || cachedOrtState.backend === "wasm")) {
        return cachedOrtState;
    }

    // Dynamic import keeps onnxruntime-web strictly outside the main entry chunk
    const ort = await import("onnxruntime-web");

    if (!cachedModelBytes) {
        const modelUrl = assetUrls?.modelUrl ?? resolveBaseAssetUrl(MODEL_REL_PATH);
        cachedModelBytes = await fetchModelBytesWithCache(modelUrl, onDownloadProgress);
    } else {
        onDownloadProgress?.(1);
    }

    if (cachedOrtState && forceWasm && cachedOrtState.backend !== "wasm") {
        await cachedOrtState.session.release().catch(() => {});
        cachedOrtState = null;
    }

    const { session, backend } = await createOrtSession(ort, cachedModelBytes, !forceWasm, assetUrls?.wasmPaths);
    cachedOrtState = { ort, session, backend };
    return cachedOrtState;
}

function yieldFrame(): Promise<void> {
    return new Promise(resolve => globalThis.setTimeout(resolve, 0));
}

async function runSegmentsThroughSession(
    state: CachedOrtState,
    logmelSegments: readonly { data: Float32Array; frames: number; nMels: number }[],
    onProgress?: (progress: number, stage: PianoProProgressStage, backend?: PianoProBackend) => void,
): Promise<{
    regOnsetSegs: Float32Array[];
    regOffsetSegs: Float32Array[];
    frameSegs: Float32Array[];
    velocitySegs: Float32Array[];
}> {
    const { ort, session, backend } = state;
    const regOnsetSegs: Float32Array[] = [];
    const regOffsetSegs: Float32Array[] = [];
    const frameSegs: Float32Array[] = [];
    const velocitySegs: Float32Array[] = [];
    const total = logmelSegments.length;

    for (let i = 0; i < total; i++) {
        onProgress?.(i / total, "transcribing", backend);
        await yieldFrame();

        const seg = logmelSegments[i];
        const inputTensor = new ort.Tensor("float32", seg.data, [1, 1, seg.frames, seg.nMels]);
        const feeds: Record<string, import("onnxruntime-web").Tensor> = { logmel: inputTensor };
        const results = await session.run(feeds);

        // Copy output data out of ORT tensors before disposing GPU/WASM buffers
        regOnsetSegs.push(new Float32Array(results.reg_onset_output.data as Float32Array));
        regOffsetSegs.push(new Float32Array(results.reg_offset_output.data as Float32Array));
        frameSegs.push(new Float32Array(results.frame_output.data as Float32Array));
        velocitySegs.push(new Float32Array(results.velocity_output.data as Float32Array));

        inputTensor.dispose();
        results.reg_onset_output.dispose();
        results.reg_offset_output.dispose();
        results.frame_output.dispose();
        results.velocity_output.dispose();

        onProgress?.((i + 1) / total, "transcribing", backend);
    }

    return { regOnsetSegs, regOffsetSegs, frameSegs, velocitySegs };
}

export interface PianoProPcmTranscribeOptions extends PianoProTranscribeOptions {
    modelUrl?: string;
    wasmPaths?: string;
}

/**
 * Runs the full `piano_pro.onnx` pipeline on pre-resampled 16 kHz mono PCM samples.
 * Safe to execute inside a Dedicated Web Worker (no DOM / AudioContext dependencies).
 */
export async function transcribePcm16kWithPianoProOnnx(
    pcm16k: Float32Array,
    audioDurationSec: number,
    opts: PianoProPcmTranscribeOptions = {},
): Promise<PianoProTranscribeResult> {
    const sensitivity: TranscriptionSensitivity = opts.sensitivity ?? "medium";
    const onProgress = opts.onProgress;
    const assetUrls = { modelUrl: opts.modelUrl, wasmPaths: opts.wasmPaths };

    onProgress?.(0, "downloading-model");

    let state = await ensureOrtSession(
        ratio => onProgress?.(ratio, "downloading-model"),
        false,
        assetUrls,
    );

    // 2. Enframe into 10.0s (160000-sample) segments with 50% overlap & compute log-mel [1, 1, 1001, 229]
    onProgress?.(0, "preparing-spectrogram", state.backend);
    await yieldFrame();

    const pcmSegments = enframeAudio16k(pcm16k);
    const logmelSegments: { data: Float32Array; frames: number; nMels: number }[] = [];
    for (let i = 0; i < pcmSegments.length; i++) {
        logmelSegments.push(computeLogMelSegment(pcmSegments[i]));
        onProgress?.((i + 1) / pcmSegments.length, "preparing-spectrogram", state.backend);
        if (i + 1 < pcmSegments.length) await yieldFrame();
    }

    // 3. Run ONNX inference across segments (auto-fallback from WebGPU -> WASM if GPU execution fails)
    let segOutputs: Awaited<ReturnType<typeof runSegmentsThroughSession>>;
    try {
        segOutputs = await runSegmentsThroughSession(state, logmelSegments, (p, stage, b) =>
            onProgress?.(p * 0.94, stage, b),
        );
    } catch (err) {
        if (state.backend === "webgpu") {
            console.warn("[LumiKeys] Inferencia WebGPU falló, reintentando con WASM:", err);
            state = await ensureOrtSession(undefined, true, assetUrls);
            segOutputs = await runSegmentsThroughSession(state, logmelSegments, (p, stage, b) =>
                onProgress?.(p * 0.94, stage, b),
            );
        } else {
            throw err;
        }
    }

    // 4. Trim extra frame [0..999] & overlap-stitch ([0:750], [250:750], [250:1000])
    const validFrames = Math.ceil(pcm16k.length / PIANO_PRO_HOP_LENGTH) + 2;
    const regOnset = stitchSegmentOutputs(segOutputs.regOnsetSegs, PIANO_PRO_CLASSES, validFrames);
    const regOffset = stitchSegmentOutputs(segOutputs.regOffsetSegs, PIANO_PRO_CLASSES, validFrames);
    const frame = stitchSegmentOutputs(segOutputs.frameSegs, PIANO_PRO_CLASSES, validFrames);
    const velocity = stitchSegmentOutputs(segOutputs.velocitySegs, PIANO_PRO_CLASSES, validFrames);

    onProgress?.(0.97, "transcribing", state.backend);

    // 5. Decode notes via ByteDance regression FSM + gentle musical cleanup
    const thresholds = PIANO_PRO_THRESHOLDS[sensitivity];
    const rawNotes = decodePianoProOutputs(
        {
            regOnset: regOnset.data,
            regOffset: regOffset.data,
            frame: frame.data,
            velocity: velocity.data,
            framesNum: regOnset.framesNum,
        },
        thresholds,
    );

    const cleaned = cleanupPianoProNotes(rawNotes, sensitivity, audioDurationSec);
    onProgress?.(1, "transcribing", state.backend);

    return {
        notes: cleaned,
        backend: state.backend,
    };
}

/**
 * Full browser transcription pipeline for `piano_pro.onnx` (ByteDance MAESTRO CRNN).
 * Lazy-loads `onnxruntime-web`, caches the 40.48 MB model via Cache API, computes exact
 * librosa-equivalent log-mel spectrograms, runs WebGPU (with seamless WASM fallback),
 * stitches 50%-overlapped 10s segments, decodes via regression FSM, and applies gentle cleanup.
 */
export async function transcribeWithPianoProOnnx(
    decoded: AudioBuffer,
    opts: PianoProTranscribeOptions = {},
): Promise<PianoProTranscribeResult> {
    const onProgress = opts.onProgress;
    onProgress?.(0, "downloading-model");

    // Pre-warm ORT session in parallel with 16 kHz resampling on main-thread fallback
    const [pcm16k] = await Promise.all([
        resampleTo16kMono(decoded),
        ensureOrtSession(ratio => onProgress?.(ratio, "downloading-model")),
    ]);

    return transcribePcm16kWithPianoProOnnx(pcm16k, decoded.duration, opts);
}

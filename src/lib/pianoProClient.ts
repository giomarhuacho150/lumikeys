import type {
    PianoProBackend,
    PianoProProgressStage,
    PianoProTranscribeOptions,
    PianoProTranscribeResult,
} from "./pianoProOnnx";
import {
    resampleTo16kMono,
    resolvePianoProAssetUrls,
    transcribeWithPianoProOnnx,
} from "./pianoProOnnx";
import type { PianoProWorkerRequest, PianoProWorkerResponse } from "./pianoProWorker";

interface PendingJob {
    resolve: (res: PianoProTranscribeResult) => void;
    reject: (err: Error) => void;
    onProgress?: (progress: number, stage: PianoProProgressStage, backend?: PianoProBackend) => void;
}

let workerInstance: Worker | null = null;
let workerDisabled = false;
let nextJobId = 1;
const pendingJobs = new Map<number, PendingJob>();

function failAllPending(err: Error) {
    for (const [id, job] of pendingJobs) {
        pendingJobs.delete(id);
        job.reject(err);
    }
}

function getOrCreateWorker(): Worker | null {
    if (workerDisabled || typeof Worker === "undefined") return null;
    if (workerInstance) return workerInstance;

    try {
        const w = new Worker(new URL("./pianoProWorker.ts", import.meta.url), { type: "module" });
        w.onmessage = (ev: MessageEvent<PianoProWorkerResponse>) => {
            const msg = ev.data;
            const job = pendingJobs.get(msg.id);
            if (!job) return;
            if (msg.type === "progress") {
                job.onProgress?.(msg.progress, msg.stage, msg.backend);
            } else if (msg.type === "result") {
                pendingJobs.delete(msg.id);
                job.resolve({ notes: msg.notes, backend: msg.backend });
            } else if (msg.type === "error") {
                pendingJobs.delete(msg.id);
                job.reject(new Error(msg.message));
            }
        };
        w.onerror = ev => {
            const message = ev.message || "Piano Pro Worker error";
            console.warn("[LumiKeys] Error en pianoProWorker, cambiando a hilo principal:", message);
            workerDisabled = true;
            if (workerInstance === w) {
                workerInstance = null;
            }
            w.terminate();
            failAllPending(new Error(message));
        };
        workerInstance = w;
        return w;
    } catch (err) {
        console.warn("[LumiKeys] No se pudo iniciar pianoProWorker:", err);
        workerDisabled = true;
        return null;
    }
}

/**
 * Runs `piano_pro.onnx` log-mel preprocessing + ONNX (WebGPU/WASM) inference + decoding
 * inside a dedicated Web Worker so the 3D WebGL scene and HUD never freeze during transcription.
 * Falls back cleanly to main-thread `transcribeWithPianoProOnnx` only if Workers cannot start.
 */
export async function transcribeWithPianoProInWorker(
    decoded: AudioBuffer,
    opts: PianoProTranscribeOptions = {},
): Promise<PianoProTranscribeResult> {
    const worker = getOrCreateWorker();
    if (!worker) {
        return transcribeWithPianoProOnnx(decoded, opts);
    }

    opts.onProgress?.(0, "downloading-model");
    const pcm16k = await resampleTo16kMono(decoded);
    const { modelUrl, wasmPaths } = resolvePianoProAssetUrls();
    const id = nextJobId++;

    try {
        return await new Promise<PianoProTranscribeResult>((resolve, reject) => {
            pendingJobs.set(id, { resolve, reject, onProgress: opts.onProgress });
            const req: PianoProWorkerRequest = {
                id,
                pcm16k,
                audioDurationSec: decoded.duration,
                sensitivity: opts.sensitivity ?? "medium",
                modelUrl,
                wasmPaths,
            };
            // Transfer PCM Float32Array buffer with zero-copy into the worker thread
            worker.postMessage(req, [pcm16k.buffer]);
        });
    } catch (err) {
        // Only fall back to main thread if the Worker itself failed to load/initialize
        if (workerDisabled) {
            return transcribeWithPianoProOnnx(decoded, opts);
        }
        throw err;
    }
}

import type { SongNote } from "../player/song";
import type { TranscriptionSensitivity } from "./audioToMidi";
import {
    transcribePcm16kWithPianoProOnnx,
    type PianoProBackend,
    type PianoProProgressStage,
} from "./pianoProOnnx";

export interface PianoProWorkerRequest {
    id: number;
    pcm16k: Float32Array;
    audioDurationSec: number;
    sensitivity: TranscriptionSensitivity;
    modelUrl: string;
    wasmPaths: string;
}

export type PianoProWorkerResponse =
    | {
          type: "progress";
          id: number;
          progress: number;
          stage: PianoProProgressStage;
          backend?: PianoProBackend;
      }
    | {
          type: "result";
          id: number;
          notes: SongNote[];
          backend: PianoProBackend;
      }
    | {
          type: "error";
          id: number;
          message: string;
      };

interface WorkerGlobalScopeLike {
    onmessage: ((ev: MessageEvent<PianoProWorkerRequest>) => void) | null;
    postMessage: (message: PianoProWorkerResponse) => void;
}

const workerScope = self as unknown as WorkerGlobalScopeLike;

workerScope.onmessage = (ev: MessageEvent<PianoProWorkerRequest>) => {
    const { id, pcm16k, audioDurationSec, sensitivity, modelUrl, wasmPaths } = ev.data;
    void transcribePcm16kWithPianoProOnnx(pcm16k, audioDurationSec, {
        sensitivity,
        modelUrl,
        wasmPaths,
        onProgress: (progress, stage, backend) => {
            workerScope.postMessage({ type: "progress", id, progress, stage, backend });
        },
    })
        .then(res => {
            workerScope.postMessage({
                type: "result",
                id,
                notes: res.notes,
                backend: res.backend,
            });
        })
        .catch(err => {
            const message = err instanceof Error ? err.message : String(err);
            workerScope.postMessage({ type: "error", id, message });
        });
};

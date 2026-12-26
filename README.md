# LumiKeys

**LumiKeys** is a browser-based 3D piano studio built with React, TypeScript, Three.js, Tone.js, and ONNX Runtime Web. Play live with a USB MIDI keyboard or QWERTY keyboard, practice `.mid` files and VirtualPiano sheets, transcribe solo piano audio/video locally in the browser, and export standard `.mid` files.

## Features

- **3D Piano Studio & Frutiger Aero UI**: Interactive Three.js keyboard (`61`, `76`, or `88` keys), selectable **Crystal** and **Ebony** chassis styles, three camera views (`Estudio`, `Cine`, `Cenital`), critically-damped key physics, optical note particles, a frosted-glass HUD (`backdrop-filter` restricted to static containers for smooth WebGL performance), Hide-HUD recording mode (`Alt+H`, `F9`, or `Tab`; `Esc` to restore), and a liquid-crystal welcome overlay that unmounts cleanly after entry.
- **Adaptive Wallpapers**: Four built-in pre-blurred atmospheric presets (`Atardecer`, `Bosque`, `Estudio`, `Índigo`) plus custom static images, animated GIF/WebP/AVIF/APNG, and looping videos (up to 50 MB, persisted in IndexedDB). A 64×64 saturation-weighted hue histogram extracts primary/secondary colors to tint falling notes, lighting, and HUD accents, with adjustable blur and dim controls.
- **Audio Engine**: Tone.js synth chain with **Grand** and **Felt** (Salamander Grand Piano samples with instant triangle-synth fallback while loading) and **Electric** (FM) instruments, 24-voice polyphony cap with voice stealing, sustain toggle/pedal, and a master compressor + limiter.
- **Live Input & Practice Mode**:
  - **Web MIDI API**: USB MIDI auto-scan, device selector (filtering Linux ALSA virtual `Midi Through` ports), velocity sensitivity, and sustain pedal (`CC 64`).
  - **QWERTY Keyboard**: Physical `KeyboardEvent.code` mapping (layout-independent) with **MAX** 61-key mode (`1–0`, `Q–P`, `A–L`, `Z–M` + `Shift` for sharps) and **Real** 2-octave mode (`←`/`→` or `Z`/`X` octave shift), `Space` sustain pedal, and switchable keycap labels (`PC`, `Do-Re-Mi`, `C-D-E`, or hidden).
  - **Playback & Learning**: **Wait Mode** (`Modo Espera`) that pauses at each note/chord until played, live combo & accuracy HUD, speed control (`0.25x`–`1.25x`), hand filtering (`Ambas` / `Izq` / `Der`), A–B loop markers, `.mid` drag-and-drop import, VirtualPiano notation parser, built-in/manifest demos ([`public/demos/README.md`](public/demos/README.md)), and two-track `.mid` export (`Mano derecha` / `Mano izquierda`).

## Audio-to-MIDI & Synced Playback

Drop or pick an audio or video file (`mp3`, `wav`, `ogg`, `m4a`, `flac`, `aac`, `opus`, `mp4`, `webm`, `mov`, `m4v`) to extract playable notes entirely client-side:

- **Primary Engine — `IA Pro (Piano)` (`piano_pro.onnx`)**:
  - Uses the note-only acoustic branch of ByteDance's MAESTRO-trained High-Resolution Piano Transcription CRNN (MIT license), exported to ONNX opset 17 with FP16-compressed weights and FP32 compute (`~38.6 MiB` / `40.48 MB`, no WebGPU `shader-f16` required).
  - Runs off the main thread in a dedicated ES module Web Worker ([`src/lib/pianoProWorker.ts`](src/lib/pianoProWorker.ts) via [`src/lib/pianoProClient.ts`](src/lib/pianoProClient.ts)) with zero-copy `Float32Array` transfer so the 3D scene stays responsive.
  - Lazy-loads `onnxruntime-web` with automatic **WebGPU** execution (`high-performance`) and seamless **WASM** fallback, caching the model in the browser Cache API (`lumikeys-piano-pro-v1`) after the first load.
  - Computes librosa-equivalent 16 kHz log-mel spectrograms (`n_fft=2048`, `hop=160`, `229` Slaney mels), stitches 50%-overlapped 10 s segments, and decodes note onsets/offsets/velocities with ByteDance's regression state machine (`Baja`, `Media`, `Alta` sensitivity).
- **Musical Cleanup Pass**:
  - For `IA Pro`, [`cleanupPianoProNotes`](src/lib/pianoProOnnx.ts) trims stuck notes (`> 6.0 s`), drops micro-glitches (`< 65 ms`, or `< 90 ms` in `Baja`), snaps chords within `22 ms` using velocity-weighted onset averaging, prevents same-pitch visual overlap, and splits hands around Middle C (`MIDI 60`) with pitch-continuity hysteresis to avoid flickering on legato runs.
- **Fallback Engines**:
  - **`IA Rápida` (Spotify Basic Pitch)**: Selectable in the UI for lightweight or non-solo-piano audio and used as an automatic fallback if `piano_pro.onnx` fails. Lazy-loads `@spotify/basic-pitch` + `@tensorflow/tfjs` (WebGL with CPU fallback) using bundled weights in `public/models/basic-pitch/`, followed by its own piano cleanup pass (minimum duration, dynamic amplitude floor, stutter merge, octave-ghost suppression, and polyphony cap).
  - **Local DSP Fallback**: Automatic radix-2 FFT + harmonic-suppression extractor ([`src/lib/audioToMidi.ts`](src/lib/audioToMidi.ts)) if both neural engines are unavailable.
- **Synced `Piano` / `Original` Audio Mode**:
  - Extracted songs keep their decoded `AudioBuffer` in session memory aligned with the `2.0 s` note lead-in. Switch seamlessly mid-playback between synthesized **Piano** and the **Original** audio track while staying synchronized with playback speed, seeking, A–B loops, and Wait Mode.

## Local Setup

Requires **Node.js** (22+ recommended) and **pnpm**.

```bash
pnpm install
pnpm run typecheck
pnpm run build
pnpm dev
```

Available scripts from [`package.json`](package.json):

| Command | Description |
| --- | --- |
| `pnpm dev` | Start the Vite development server |
| `pnpm run typecheck` | Run TypeScript type checking (`tsc -b --noEmit`) |
| `pnpm run build` | Type-check and build the static bundle into `dist/` |
| `pnpm run preview` | Preview the production build locally |

### Linux Hybrid GPU (`prime-run`)

On Linux systems with hybrid graphics (integrated iGPU + discrete NVIDIA GPU via PRIME offload), launch your browser with `prime-run` (for example, `prime-run chromium` or `prime-run google-chrome`) so both Three.js WebGL rendering and `onnxruntime-web`'s WebGPU backend (`powerPreference: "high-performance"`) select the discrete GPU instead of falling back to integrated graphics or WASM CPU execution.

### GitHub Pages Subpath Deployment

[`vite.config.ts`](vite.config.ts) is configured for relative subpath hosting (such as `https://giomarhuacho150.github.io/lumikeys/`):

- Uses `base: './'` so models (`models/piano-pro/piano_pro.onnx`, `models/basic-pitch/model.json`), demos (`demos/manifest.json`), and worker assets resolve cleanly under any subpath.
- Includes a custom Vite plugin (`lumikeys-ort-wasm-assets`) that serves and emits `onnxruntime-web`'s external JSEP runtime files (`ort-wasm-simd-threaded.jsep.wasm` and `ort-wasm-simd-threaded.jsep.mjs`) under `ort/`.
- Automatically sets `ort.env.wasm.numThreads = 1` when `crossOriginIsolated` is `false`, avoiding `SharedArrayBuffer` errors on static hosts without COOP/COEP headers.
- Deployment to GitHub Pages is automated in [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) on pushes to `main` (and `workflow_dispatch`). Note that the workflow currently runs `npm ci && npm run build` using Node 22; keep `package-lock.json` in sync or switch the workflow to `pnpm` when merging into `main`.

## ONNX Model Assets & Reproducible Export

LumiKeys expects the transcription models at:

- `public/models/piano-pro/piano_pro.onnx` (`40,481,071` bytes / `~38.6 MiB`) — currently **tracked in git** on `feat/frutiger-aero-ui`. If you host the weights separately (e.g., as a local build step or GitHub Release asset), place `piano_pro.onnx` at this path before building.
- `public/models/basic-pitch/` (`model.json`, `group1-shard1of1.bin`) — tracked in git.

To regenerate and verify `piano_pro.onnx` from ByteDance's official MIT-licensed Zenodo checkpoint (`CRNN_note_F1=0.9677_pedal_F1=0.9186.pth`), use [`scripts/export_piano_onnx.py`](scripts/export_piano_onnx.py):

```bash
python3 scripts/export_piano_onnx.py \
  --audio path/to/solo_piano_10s.wav \
  --final-output public/models/piano-pro/piano_pro.onnx
```

The script downloads the checkpoint into `.tools/checkpoints/` (gitignored), strips the three unused pedal sub-models and keeps STFT/log-mel outside the graph (`42.95M -> 20.22M` parameters), fuses eval-mode BatchNorm layers, exports opset-17 `fp32`, `fp16` (weight-compressed, default), and `int8` variants into `.tools/export/`, and verifies standard ONNX op compliance, constant-folding of FP16 casts, dynamic time-axis shapes, silence stability, and decoded MIDI note parity against PyTorch.

## Project Structure

```text
├── .github/workflows/deploy.yml   # GitHub Pages build & deploy workflow
├── public/
│   ├── demos/                     # Optional .mid demos + manifest.json
│   └── models/
│       ├── basic-pitch/           # Bundled Basic Pitch TFJS model
│       └── piano-pro/             # piano_pro.onnx (ByteDance MAESTRO CRNN)
├── scripts/
│   └── export_piano_onnx.py       # Reproducible PyTorch -> ONNX export & verification
├── src/
│   ├── audio/engine.ts            # Tone.js instruments, sustain, limiter, original audio bus
│   ├── components/                # TopBar, StudioPanel, SongModal, IntroOverlay, ComboHud, LiveWallpaper
│   ├── input/                     # Note bus, Web MIDI manager, physical QWERTY keyboard hook
│   ├── lib/                       # Audio-to-MIDI pipeline, Piano Pro ONNX/Worker, keymap, note layout
│   ├── player/                    # SongPlayer (Wait Mode, A-B loop, synced audio), MIDI & VirtualPiano parsers
│   └── visual/                    # Three.js Piano3DScene, shaders, OpticalParticles, adaptive themes & wallpapers
└── vite.config.ts                 # Subpath base, React/Tailwind plugins, ORT JSEP WASM asset emitter
```

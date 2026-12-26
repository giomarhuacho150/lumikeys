import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import * as Tone from "tone";
import { audio, type InstrumentId, type LoadState } from "./audio/engine";
import { ComboHud } from "./components/ComboHud";
import { EyeIcon, UploadIcon } from "./components/icons";
import { IntroOverlay } from "./components/IntroOverlay";
import { LiveWallpaper } from "./components/LiveWallpaper";
import { SongModal } from "./components/SongModal";
import { StudioPanel } from "./components/StudioPanel";
import { TopBar, type ActiveMenu } from "./components/TopBar";
import { notes } from "./input/noteBus";
import { useComputerKeyboard } from "./input/useComputerKeyboard";
import { midiManager } from "./input/webmidi";
import {
    AUDIO_VIDEO_ACCEPT,
    AudioTranscriptionError,
    downloadSongAsMidi,
    isAudioLikeFile,
    transcribeAudioOrVideoFile,
    type PianoProBackend,
    type TranscriptionEngineChoice,
    type TranscriptionSensitivity,
    type TranscriptionStage,
} from "./lib/audioToMidi";
import {
    KEY_LABEL_ORDER,
    MAX_BASE_OCTAVE,
    MIN_BASE_OCTAVE,
    detectLayoutLabels,
    fallbackLabels,
    labelsForMax,
    labelsForOctave,
    type KeyLabelMode,
    type KeyMapMode,
} from "./lib/keymap";
import { computeLayout, noteName } from "./lib/notes";
import { loadDemoSong } from "./player/demos";
import { player, type HandFilter, type SongAudioSource } from "./player/player";
import { parseMidiFile, type Song } from "./player/song";
import { parseVirtualPiano } from "./player/virtualPiano";
import { INSTRUMENT_DECAY } from "./studio/genres";
import { Piano3DScene } from "./visual/Piano3DScene";
import {
    BUILTIN_WALLPAPER_ORDER,
    KEYBOARD_RANGES,
    KEYBOARD_RANGE_BOUNDS,
    VIEW_ORDER,
    getPresetPalette,
    type AdaptivePalette,
    type CameraView,
    type ChassisStyle,
    type KeyboardRange,
    type WallpaperId,
} from "./visual/themes";
import {
    WALLPAPER_ACCEPT,
    WALLPAPER_MAX_BYTES,
    buildWallpaperRender,
    clearCustomWallpaper,
    isAnimatedWallpaperKind,
    isSupportedWallpaperType,
    loadCustomWallpaper,
    resolveWallpaperMime,
    saveCustomWallpaper,
    wallpaperMediaKind,
} from "./visual/wallpaper";

function usePersisted<T extends string | number | boolean>(
    key: string,
    initial: T,
    valid: (v: unknown) => v is T,
    migrate?: (v: unknown) => unknown,
    persistOnChangeOnly = false,
) {
    const [v, setVState] = useState<T>(() => {
        try {
            const raw = localStorage.getItem(`lumikeys:${key}`);
            if (raw !== null) {
                const parsed: unknown = JSON.parse(raw);
                const candidate = migrate ? migrate(parsed) : parsed;
                if (valid(candidate)) return candidate;
            }
        } catch {
            /* ignore */
        }
        return initial;
    });
    const dirtyRef = useRef(!persistOnChangeOnly);

    const setV = useCallback((next: T | ((prev: T) => T)) => {
        dirtyRef.current = true;
        setVState(next);
    }, []);

    useEffect(() => {
        if (!dirtyRef.current) return;
        try {
            localStorage.setItem(`lumikeys:${key}`, JSON.stringify(v));
        } catch {
            /* ignore */
        }
    }, [key, v]);
    return [v, setV] as const;
}

const isBool = (v: unknown): v is boolean => typeof v === "boolean";

const isView = (v: unknown): v is CameraView => (VIEW_ORDER as readonly unknown[]).includes(v);
const isChassisStyle = (v: unknown): v is ChassisStyle => v === "crystal" || v === "ebony";
const isLabelMode = (v: unknown): v is KeyLabelMode => (KEY_LABEL_ORDER as readonly unknown[]).includes(v);
const isWallpaperId = (v: unknown): v is WallpaperId =>
    v === "custom" || (BUILTIN_WALLPAPER_ORDER as readonly unknown[]).includes(v);
const isBlur = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 44;
const isDim = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0.1 && v <= 0.75;
const isRange = (v: unknown): v is KeyboardRange => (KEYBOARD_RANGES as readonly unknown[]).includes(v);
const isKeyMapMode = (v: unknown): v is KeyMapMode => v === "max" || v === "real";
const isOctave = (v: unknown): v is number =>
    typeof v === "number" && Number.isInteger(v) && v >= MIN_BASE_OCTAVE && v <= MAX_BASE_OCTAVE;
const migrateView = (v: unknown) => (v === "low" ? "cinematic" : v);

const isEditableElement = (el: EventTarget | null) => {
    if (!(el instanceof HTMLElement)) return false;
    return el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "INPUT" || el.tagName === "SELECT";
};

interface PlayerUiSnapshot {
    song: Song | null;
    playing: boolean;
    rate: number;
    learnMode: boolean;
    handFilter: HandFilter;
    hasOriginalAudio: boolean;
    audioSource: SongAudioSource;
    loopA: number | null;
    loopB: number | null;
    loopEnabled: boolean;
}

function readPlayerUi(): PlayerUiSnapshot {
    return {
        song: player.song,
        playing: player.playing,
        rate: player.rate,
        learnMode: player.learnMode,
        handFilter: player.handFilter,
        hasOriginalAudio: player.hasOriginalAudio,
        audioSource: player.audioSource,
        loopA: player.loopA,
        loopB: player.loopB,
        loopEnabled: player.loopEnabled,
    };
}

interface AudioUiSnapshot {
    sustain: boolean;
    loadState: LoadState;
}

function readAudioUi(): AudioUiSnapshot {
    return {
        sustain: audio.sustain,
        loadState: audio.loadState,
    };
}

export default function App() {
    const [introPhase, setIntroPhase] = useState<"visible" | "exiting" | "dismissed">("visible");
    const [songsOpen, setSongsOpen] = useState(false);
    const [activeMenu, setActiveMenu] = useState<ActiveMenu>(null);
    const [zen, setZen] = useState(false);
    const [instrument, setInstrumentState] = useState<InstrumentId>("grand");
    const [volume, setVolume] = useState(0.92);

    const [wallpaperId, setWallpaperId] = usePersisted<WallpaperId>("wallpaperId", "dusk-window", isWallpaperId);
    const [blurPx, setBlurPx] = usePersisted<number>("wallpaperBlur", 22, isBlur);
    const [dimAmount, setDimAmount] = usePersisted<number>("wallpaperDim", 0.36, isDim);
    const [customBlob, setCustomBlob] = useState<Blob | null>(null);
    const [customMime, setCustomMime] = useState<string | null>(null);
    const [customName, setCustomName] = useState<string>("");
    const [liveUrl, setLiveUrl] = useState<string | null>(null);
    const [wallpaperError, setWallpaperError] = useState<string | null>(null);
    const [customLoaded, setCustomLoaded] = useState(false);
    const [customPalette, setCustomPalette] = useState<AdaptivePalette | null>(null);

    const palette = useMemo<AdaptivePalette>(() => {
        if (wallpaperId === "custom") {
            return customPalette ?? getPresetPalette("dusk-window");
        }
        return getPresetPalette(wallpaperId);
    }, [wallpaperId, customPalette]);

    const [extractedSongs, setExtractedSongs] = useState<Song[]>([]);
    const [audioEngine, setAudioEngine] = useState<TranscriptionEngineChoice>("piano-pro");
    const [audioSensitivity, setAudioSensitivity] = useState<TranscriptionSensitivity>("medium");
    const [audioAnalyzing, setAudioAnalyzing] = useState(false);
    const [audioStage, setAudioStage] = useState<TranscriptionStage>("downloading-model");
    const [audioProgress, setAudioProgress] = useState(0);
    const [audioBackend, setAudioBackend] = useState<PianoProBackend | null>(null);
    const [audioError, setAudioError] = useState<string | null>(null);

    const [keyboardRange, setKeyboardRange] = usePersisted<KeyboardRange>("keyRange", 61, isRange, undefined, true);
    const [keyMapMode, setKeyMapMode] = usePersisted<KeyMapMode>("keyMapMode", "max", isKeyMapMode);
    const [baseOctave, setBaseOctave] = usePersisted<number>("baseOctave", 3, isOctave);
    const [labelMode, setLabelMode] = usePersisted<KeyLabelMode>("labelMode", "pc", isLabelMode);
    const [view, setView] = usePersisted<CameraView>("view3d", "studio", isView, migrateView);
    const [chassisStyle, setChassisStyle] = usePersisted<ChassisStyle>("chassisStyle", "crystal", isChassisStyle);
    const [showCombo, setShowCombo] = usePersisted<boolean>("showCombo", true, isBool);
    const [pcLabels, setPcLabels] = useState<Record<string, string>>(() => fallbackLabels());
    const [dragging, setDragging] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [scene, setScene] = useState<Piano3DScene | null>(null);

    const hostRef = useRef<HTMLDivElement>(null);
    const midiFileRef = useRef<HTMLInputElement>(null);
    const audioFileRef = useRef<HTMLInputElement>(null);
    const bgFileRef = useRef<HTMLInputElement>(null);
    const renderGenRef = useRef(0);
    const audioJobRef = useRef(0);
    const wallpaperIdRef = useRef(wallpaperId);
    wallpaperIdRef.current = wallpaperId;
    const songsOpenRef = useRef(songsOpen);
    songsOpenRef.current = songsOpen;
    const volumeRef = useRef(volume);
    volumeRef.current = volume;
    const initRef = useRef({ view, chassisStyle, labelMode, palette });

    const introBlocking = introPhase === "visible";
    const introMounted = introPhase !== "dismissed";

    const midi = useSyncExternalStore(midiManager.subscribe, midiManager.getSnapshot);
    const [playerUi, setPlayerUi] = useState<PlayerUiSnapshot>(readPlayerUi);
    const [audioUi, setAudioUi] = useState<AudioUiSnapshot>(readAudioUi);
    useEffect(() => {
        const syncPlayer = () => {
            const next = readPlayerUi();
            setPlayerUi(prev =>
                prev.song === next.song &&
                prev.playing === next.playing &&
                prev.rate === next.rate &&
                prev.learnMode === next.learnMode &&
                prev.handFilter === next.handFilter &&
                prev.hasOriginalAudio === next.hasOriginalAudio &&
                prev.audioSource === next.audioSource &&
                prev.loopA === next.loopA &&
                prev.loopB === next.loopB &&
                prev.loopEnabled === next.loopEnabled
                    ? prev
                    : next,
            );
        };
        return player.subscribe(syncPlayer);
    }, []);
    useEffect(() => {
        const syncAudio = () => {
            const next = readAudioUi();
            setAudioUi(prev =>
                prev.sustain === next.sustain && prev.loadState === next.loadState ? prev : next,
            );
        };
        return audio.subscribe(syncAudio);
    }, []);

    // Preserve physical KeyboardEvent.code mapping (MAX 61-key default or Real 2-octave) + Space sustain
    // Ignored while the welcome intro overlay is visible so accidental typing cannot trigger hidden notes.
    useComputerKeyboard(keyMapMode, baseOctave, setBaseOctave, !introBlocking);

    const handleEnterIntro = useCallback(() => {
        setIntroPhase(prev => (prev === "visible" ? "exiting" : prev));
        scene?.triggerWakeUpWave();
        void (async () => {
            try {
                await audio.unlock();
                if (volumeRef.current > 0 && audio.isRunning) {
                    const start = Tone.now() + 0.02;
                    const shimmer = [
                        { midi: 72, vel: 0.22 }, // C5
                        { midi: 76, vel: 0.2 }, // E5
                        { midi: 79, vel: 0.18 }, // G5
                    ];
                    for (let i = 0; i < shimmer.length; i++) {
                        const note = shimmer[i];
                        audio.playScheduled(note.midi, 1.25, start + i * 0.065, note.vel);
                    }
                }
            } catch {
                /* never block entry if Web Audio unlock fails */
            }
        })();
    }, [scene]);

    const handleIntroExited = useCallback(() => {
        setIntroPhase("dismissed");
    }, []);

    useEffect(() => audio.setInstrument(instrument), [instrument]);
    useEffect(() => audio.setVolume(volume), [volume]);

    // Load persisted custom wallpaper from IndexedDB once on startup
    useEffect(() => {
        let cancelled = false;
        void loadCustomWallpaper().then(stored => {
            if (cancelled) return;
            if (stored) {
                setCustomBlob(stored.blob);
                setCustomMime(stored.mimeType);
                setCustomName(stored.name);
            } else if (wallpaperId === "custom") {
                setWallpaperId("dusk-window");
            }
            setCustomLoaded(true);
        });
        return () => {
            cancelled = true;
        };
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    // All custom uploads (static image, GIF/WebP/AVIF/APNG, looping video) render live in the DOM behind the transparent WebGL canvas:
    // images/GIFs via <img> (object-cover w-full h-full) and videos via <video autoPlay loop muted playsInline>.
    const customKind = customBlob ? wallpaperMediaKind(customMime ?? customBlob.type, customName) : null;
    const liveKind = wallpaperId === "custom" && customKind ? customKind : null;
    const liveBlob = liveKind ? customBlob : null;

    // One object URL per live Blob; revoked cleanly on change/unmount (StrictMode-safe)
    useEffect(() => {
        if (!liveBlob) {
            setLiveUrl(null);
            return;
        }
        const url = URL.createObjectURL(liveBlob);
        setLiveUrl(url);
        return () => URL.revokeObjectURL(url);
    }, [liveBlob]);

    // Sync Klementine smoked-glass HUD CSS tokens smoothly with auto-extracted wallpaper palette
    useEffect(() => {
        const root = document.documentElement.style;
        root.setProperty("--lumi-accent", palette.accentHex);
        root.setProperty("--klem-surface-rgb", palette.hudSurfaceRgb);
        root.setProperty("--klem-deep-rgb", palette.hudDeepRgb);
        root.setProperty("--klem-border-rgb", palette.hudBorderRgb);
    }, [palette]);

    // Pre-blur wallpaper offscreen once per change (zero runtime blur cost) and feed texture + palette to 3D scene
    useEffect(() => {
        if (!scene) return;
        if (wallpaperId === "custom" && !customLoaded) return;

        const gen = ++renderGenRef.current;
        if (liveKind) {
            // Live GIF/video: hide the opaque backdrop quad; extracted custom palette applies immediately
            scene.setLiveBackdrop(true);
            return;
        }
        scene.setLiveBackdrop(false);
        const timer = window.setTimeout(() => {
            void buildWallpaperRender(wallpaperId, blurPx, dimAmount, customBlob).then(rendered => {
                if (gen !== renderGenRef.current) return;
                scene.setWallpaper(rendered.canvas, rendered.palette, rendered.aspect);
            });
        }, 35);

        return () => window.clearTimeout(timer);
    }, [scene, wallpaperId, blurPx, dimAmount, customBlob, customLoaded, liveKind]);

    const handleLivePalette = useCallback(
        (p: AdaptivePalette) => {
            setCustomPalette(p);
            if (wallpaperIdRef.current === "custom") {
                scene?.setAdaptivePalette(p);
            }
        },
        [scene],
    );

    const handleSelectWallpaper = useCallback(
        (id: WallpaperId) => {
            setWallpaperId(id);
            if (!scene) return;
            if (id === "custom") {
                if (customPalette) scene.setAdaptivePalette(customPalette);
            } else {
                scene.resetPresetPalette(getPresetPalette(id));
            }
        },
        [scene, customPalette, setWallpaperId],
    );

    // Keep 3D scene strictly synchronized with the active preset or custom-extracted palette on every switch
    useEffect(() => {
        if (!scene) return;
        if (wallpaperId === "custom") {
            scene.setAdaptivePalette(palette);
        } else {
            scene.resetPresetPalette(palette);
        }
    }, [scene, wallpaperId, palette]);

    // Clear stale inline feedback once the relevant popover/modal closes
    useEffect(() => {
        if (activeMenu !== "wallpaper") setWallpaperError(null);
    }, [activeMenu]);

    useEffect(() => {
        if (!songsOpen) setAudioError(null);
    }, [songsOpen]);

    // Keyboard layout + MIDI auto-scan + AudioContext unlock
    useEffect(() => {
        detectLayoutLabels().then(l => l && setPcLabels(l));
        if (midiManager.getSnapshot().supported) void midiManager.scan();
        const unlock = () => void audio.unlock();
        const opts = { capture: true } as const;
        window.addEventListener("pointerdown", unlock, opts);
        window.addEventListener("keydown", unlock, opts);
        window.addEventListener("touchend", unlock, opts);
        return () => {
            window.removeEventListener("pointerdown", unlock, opts);
            window.removeEventListener("keydown", unlock, opts);
            window.removeEventListener("touchend", unlock, opts);
        };
    }, []);

    // Hide-HUD recording mode shortcuts: Alt+H / F9 / Tab toggle, Esc restores.
    // Bare KeyH is a playable key (G5 in MAX, unused but reserved in REAL), and useComputerKeyboard ignores any
    // Alt-modified key, so Alt+H can never trigger a note. F9 / Tab / Escape are not in src/lib/keymap.ts.
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (introBlocking || songsOpen || isEditableElement(e.target)) return;
            if (zen && e.code === "Escape") {
                e.preventDefault();
                setZen(false);
                return;
            }
            if (e.repeat) return;
            const isAltH = e.code === "KeyH" && e.altKey && !e.ctrlKey && !e.metaKey;
            const isF9 = e.code === "F9" && !e.ctrlKey && !e.metaKey && !e.altKey;
            const isTab = e.code === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey && activeMenu === null;
            if (isAltH || isF9 || isTab) {
                e.preventDefault();
                setZen(prev => {
                    const next = !prev;
                    if (next) setActiveMenu(null);
                    return next;
                });
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [introBlocking, songsOpen, zen, activeMenu]);

    const rangeBounds = KEYBOARD_RANGE_BOUNDS[keyboardRange];
    const layout = useMemo(() => computeLayout(rangeBounds.lo, rangeBounds.hi), [rangeBounds.lo, rangeBounds.hi]);
    const pcLabelMap = useMemo(
        () => (keyMapMode === "max" ? labelsForMax(pcLabels) : labelsForOctave(baseOctave, pcLabels)),
        [keyMapMode, baseOctave, pcLabels],
    );
    const keyLabels = useMemo(() => {
        if (labelMode === "off") return new Map<number, string>();
        if (labelMode === "pc") return pcLabelMap;
        const style = labelMode === "solfege" ? "solfege" : "letters";
        const out = new Map<number, string>();
        for (let m = layout.lo; m <= layout.hi; m++) out.set(m, noteName(m, style, false));
        return out;
    }, [labelMode, pcLabelMap, layout.lo, layout.hi]);

    // Single persistent WebGL scene
    const initialLayoutRef = useRef(layout);
    useEffect(() => {
        const s = new Piano3DScene(hostRef.current!, initialLayoutRef.current, {
            view: initRef.current.view,
            chassisStyle: initRef.current.chassisStyle,
            initialPalette: initRef.current.palette,
            showLabels: initRef.current.labelMode !== "off",
        });
        setScene(s);
        if (import.meta.env.DEV) (window as unknown as { __lumi?: Piano3DScene }).__lumi = s;
        return () => {
            s.dispose();
            setScene(null);
        };
    }, []);

    useEffect(() => scene?.setLayout(layout), [scene, layout]);
    useEffect(() => scene?.setView(view), [scene, view]);
    useEffect(() => scene?.setChassisStyle(chassisStyle), [scene, chassisStyle]);
    useEffect(() => scene?.setHudReservedPx(zen ? 8 : 62), [scene, zen]);
    useEffect(() => scene?.setComboFeedbackEnabled(showCombo), [scene, showCombo]);
    useEffect(() => scene?.setTranscribing(audioAnalyzing), [scene, audioAnalyzing]);
    useEffect(() => {
        if (!scene) return;
        scene.setLabels(keyLabels);
        scene.setLabelsVisible(labelMode !== "off");
        scene.setLearnLabelInfo(labelMode, pcLabelMap);
    }, [scene, keyLabels, labelMode, pcLabelMap]);

    const showError = useCallback((msg: string) => {
        setError(msg);
        window.setTimeout(() => setError(null), 4000);
    }, []);

    const loadSong = useCallback((s: Song | null) => {
        notes.releaseAll();
        player.load(s);
    }, []);

    const handleSelectDemo = useCallback(
        async (demoId: string, withWait: boolean) => {
            try {
                const s = await loadDemoSong(demoId);
                loadSong(s);
                player.setLearnMode(withWait);
                setError(null);
                await audio.unlock();
                await player.play();
            } catch (e) {
                console.error(e);
                showError("No se pudo cargar la demo .mid.");
            }
        },
        [loadSong, showError],
    );

    const handleMidiFile = useCallback(
        async (file: File | undefined | null) => {
            if (!file) return;
            try {
                const s = await parseMidiFile(file);
                const keepWait = player.learnMode;
                loadSong(s);
                player.setLearnMode(keepWait);
                setError(null);
                await audio.unlock();
                await player.play();
            } catch (e) {
                console.error(e);
                showError("Archivo .mid no válido.");
            }
        },
        [loadSong, showError],
    );

    const handleAudioVideoFile = useCallback(
        async (file: File | undefined | null) => {
            if (!file) return;
            const jobId = ++audioJobRef.current;
            setAudioAnalyzing(true);
            setAudioStage(audioEngine === "piano-pro" ? "downloading-model" : "loading-ai");
            setAudioProgress(0);
            setAudioError(null);
            try {
                const res = await transcribeAudioOrVideoFile(file, {
                    engine: audioEngine,
                    sensitivity: audioSensitivity,
                    onProgress: (p, stage, backend) => {
                        if (jobId !== audioJobRef.current) return;
                        if (stage) setAudioStage(stage);
                        if (backend) setAudioBackend(backend);
                        setAudioProgress(p);
                    },
                });
                if (jobId !== audioJobRef.current) return;
                if (res.backend) setAudioBackend(res.backend);
                setExtractedSongs(prev => {
                    const evicted = prev.slice(7);
                    for (const old of evicted) {
                        if (old.id !== player.song?.id) {
                            old.originalAudio = undefined;
                        }
                    }
                    return [res.song, ...prev.slice(0, 7)];
                });
                const keepWait = player.learnMode;
                loadSong(res.song);
                player.setLearnMode(keepWait);
                setError(null);
                setSongsOpen(false);
                await audio.unlock();
                await player.play();
            } catch (e) {
                if (jobId !== audioJobRef.current) return;
                const msg =
                    e instanceof AudioTranscriptionError
                        ? e.message
                        : "No se pudo analizar el audio de este archivo. Comprueba que tenga pista de audio compatible.";
                setAudioError(msg);
                if (!songsOpenRef.current) showError(msg);
            } finally {
                if (jobId === audioJobRef.current) {
                    setAudioAnalyzing(false);
                    setAudioStage("downloading-model");
                    setAudioProgress(0);
                }
            }
        },
        [audioEngine, audioSensitivity, loadSong, showError],
    );

    const handleSelectExtractedSong = useCallback(
        async (song: Song, withWait: boolean) => {
            loadSong(song);
            player.setLearnMode(withWait);
            setError(null);
            await audio.unlock();
            await player.play();
        },
        [loadSong],
    );

    const handleRemoveExtractedSong = useCallback(
        (songId: string) => {
            if (player.song?.id === songId) {
                player.setLearnMode(false);
                loadSong(null);
            }
            setExtractedSongs(prev => {
                const target = prev.find(s => s.id === songId);
                if (target) {
                    target.originalAudio = undefined;
                }
                return prev.filter(s => s.id !== songId);
            });
        },
        [loadSong],
    );

    const handleWallpaperUpload = useCallback(
        async (file: File | undefined | null) => {
            if (!file) return;
            const fail = (msg: string) => {
                setWallpaperError(msg);
                if (activeMenu !== "wallpaper") showError(msg);
            };
            const mime = resolveWallpaperMime(file);
            if (!isSupportedWallpaperType(mime, file.name)) {
                fail("Formato no compatible. Usa imágenes (JPG, PNG, WebP, AVIF, GIF) o vídeo (MP4, WebM, MOV, MKV).");
                return;
            }
            if (file.size > WALLPAPER_MAX_BYTES) {
                fail(`El archivo pesa ${(file.size / 1048576).toFixed(1)} MB — el máximo es 50 MB.`);
                return;
            }
            const stored = await saveCustomWallpaper(file);
            // Animated GIF/video default to razor-sharp (0 px blur) for TikTok/Reels recordings
            if (isAnimatedWallpaperKind(wallpaperMediaKind(stored.mimeType, stored.name))) setBlurPx(0);
            setCustomPalette(null);
            setCustomBlob(stored.blob);
            setCustomMime(stored.mimeType);
            setCustomName(stored.name);
            setWallpaperId("custom");
            setWallpaperError(null);
            setError(null);
        },
        [activeMenu, setBlurPx, setWallpaperId, showError],
    );

    const handleClearCustomWallpaper = useCallback(() => {
        void clearCustomWallpaper();
        setCustomPalette(null);
        setCustomBlob(null);
        setCustomMime(null);
        setCustomName("");
        if (wallpaperId === "custom") setWallpaperId("dusk-window");
    }, [wallpaperId, setWallpaperId]);

    const handleVirtualPiano = useCallback(
        async (notation: string, withWait: boolean) => {
            try {
                const s = parseVirtualPiano(notation);
                loadSong(s);
                player.setLearnMode(withWait);
                setError(null);
                await audio.unlock();
                await player.play();
            } catch (e) {
                console.error(e);
                showError("No se detectaron notas válidas de VirtualPiano.");
            }
        },
        [loadSong, showError],
    );

    const changeInstrument = useCallback((id: InstrumentId) => {
        setInstrumentState(id);
        audio.setReverbDecay(INSTRUMENT_DECAY[id]);
    }, []);

    const handleSustain = useCallback(() => {
        audio.setSustain(!audio.sustain);
    }, []);

    const activeMenuRef = useRef(activeMenu);
    activeMenuRef.current = activeMenu;

    const handleLiveWallpaperError = useCallback(
        (failedKind: "image" | "gif" | "video") => {
            const msg =
                failedKind === "video"
                    ? "Este formato o códec de vídeo no es compatible con tu navegador. Prueba con MP4 (H.264), WebM o GIF."
                    : "No se pudo cargar la imagen seleccionada. Prueba con JPG, PNG, WebP o GIF.";
            setWallpaperError(msg);
            if (activeMenuRef.current !== "wallpaper") showError(msg);
            void clearCustomWallpaper();
            setCustomPalette(null);
            setCustomBlob(null);
            setCustomMime(null);
            setCustomName("");
            setWallpaperId("dusk-window");
        },
        [setWallpaperId, showError],
    );

    const handleEnterZen = useCallback(() => {
        setActiveMenu(null);
        setSongsOpen(false);
        setZen(true);
    }, []);

    const handleOpenSongs = useCallback(() => {
        setActiveMenu(null);
        setSongsOpen(v => !v);
    }, []);

    const handleToggleMenu = useCallback((menu: Exclude<ActiveMenu, null>) => {
        setSongsOpen(false);
        setActiveMenu(cur => (cur === menu ? null : menu));
    }, []);

    const handleCloseMenu = useCallback(() => setActiveMenu(null), []);
    const handleCloseSongs = useCallback(() => setSongsOpen(false), []);
    const handleAudioSource = useCallback((src: SongAudioSource) => player.setAudioSource(src), []);
    const handleCloseSong = useCallback(() => {
        player.setLearnMode(false);
        loadSong(null);
    }, [loadSong]);
    const handlePickCustomWallpaper = useCallback(() => bgFileRef.current?.click(), []);
    const handlePickMidiFile = useCallback(() => midiFileRef.current?.click(), []);
    const handlePickAudioVideoFile = useCallback(() => audioFileRef.current?.click(), []);
    const handleToggleCombo = useCallback(() => setShowCombo(v => !v), [setShowCombo]);
    const handleToggleLearnMode = useCallback(() => player.toggleLearnMode(), []);
    const handleDownloadMidi = useCallback((s: Song) => downloadSongAsMidi(s), []);
    const handleSelectDemoCb = useCallback(
        (id: string, withWait: boolean) => {
            void handleSelectDemo(id, withWait);
        },
        [handleSelectDemo],
    );
    const handleSelectExtractedCb = useCallback(
        (s: Song, withWait: boolean) => {
            void handleSelectExtractedSong(s, withWait);
        },
        [handleSelectExtractedSong],
    );
    const handleDropMidiCb = useCallback(
        (file: File) => {
            void handleMidiFile(file);
        },
        [handleMidiFile],
    );
    const handleDropAudioVideoCb = useCallback(
        (file: File) => {
            void handleAudioVideoFile(file);
        },
        [handleAudioVideoFile],
    );
    const handleSubmitVirtualPianoCb = useCallback(
        (notation: string, withWait: boolean) => {
            void handleVirtualPiano(notation, withWait);
        },
        [handleVirtualPiano],
    );

    // Full-screen Drag & Drop for .mid files (and images!)
    useEffect(() => {
        let depth = 0;
        const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
        const enter = (e: DragEvent) => {
            if (!hasFiles(e)) return;
            e.preventDefault();
            depth++;
            setDragging(true);
        };
        const over = (e: DragEvent) => {
            if (!hasFiles(e)) return;
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
        };
        const leave = (e: DragEvent) => {
            if (!hasFiles(e)) return;
            depth = Math.max(0, depth - 1);
            if (depth === 0) setDragging(false);
        };
        const drop = (e: DragEvent) => {
            if (!hasFiles(e)) return;
            e.preventDefault();
            depth = 0;
            setDragging(false);
            setSongsOpen(false);
            setActiveMenu(null);
            const files = Array.from(e.dataTransfer?.files ?? []);
            const midiFile = files.find(x => /\.(mid|midi)$/i.test(x.name));
            if (midiFile) {
                void handleMidiFile(midiFile);
                return;
            }
            const audioFile = files.find(x => isAudioLikeFile(x));
            if (audioFile) {
                void handleAudioVideoFile(audioFile);
                return;
            }
            const mediaFile = files.find(
                x =>
                    isSupportedWallpaperType(resolveWallpaperMime(x), x.name) ||
                    x.type.startsWith("image/") ||
                    x.type.startsWith("video/"),
            );
            if (mediaFile) {
                void handleWallpaperUpload(mediaFile);
                return;
            }
            if (files[0]) void handleMidiFile(files[0]);
        };
        window.addEventListener("dragenter", enter);
        window.addEventListener("dragover", over);
        window.addEventListener("dragleave", leave);
        window.addEventListener("drop", drop);
        return () => {
            window.removeEventListener("dragenter", enter);
            window.removeEventListener("dragover", over);
            window.removeEventListener("dragleave", leave);
            window.removeEventListener("drop", drop);
        };
    }, [handleAudioVideoFile, handleMidiFile, handleWallpaperUpload]);

    const sustain = audioUi.sustain;

    return (
        <div className="relative h-dvh w-screen overflow-hidden select-none">
            {liveKind && liveUrl && (
                <LiveWallpaper
                    url={liveUrl}
                    kind={liveKind}
                    blurPx={blurPx}
                    dimAmount={dimAmount}
                    onPalette={handleLivePalette}
                    onError={handleLiveWallpaperError}
                />
            )}

            <div
                ref={hostRef}
                className="fixed inset-0 z-0"
                aria-label={`Piano 3D de ${keyboardRange} teclas (${rangeBounds.label})`}
                role="application"
                onPointerDown={handleCloseMenu}
            />

            <TopBar
                zen={zen || introBlocking}
                onEnterZen={handleEnterZen}
                songsOpen={songsOpen}
                onOpenSongs={handleOpenSongs}
                activeMenu={activeMenu}
                onToggleMenu={handleToggleMenu}
                palette={palette}
                song={playerUi.song}
                playing={playerUi.playing}
                rate={playerUi.rate}
                learnMode={playerUi.learnMode}
                hasOriginalAudio={playerUi.hasOriginalAudio}
                audioSource={playerUi.audioSource}
                onAudioSource={handleAudioSource}
                loopA={playerUi.loopA}
                loopB={playerUi.loopB}
                loopEnabled={playerUi.loopEnabled}
                scene={scene}
                onCloseSong={handleCloseSong}
            />

            {/* Kinetic streak stage (upper-right, toggled by Ajustes → Racha; stays visible in Hide-HUD mode) */}
            <div
                aria-hidden={introBlocking || undefined}
                className={`transition-opacity duration-500 ease-out ${
                    introBlocking ? "pointer-events-none opacity-0" : "opacity-100"
                }`}
            >
                <ComboHud enabled={showCombo} accentHex={palette.accentHex} />
            </div>

            {/* Viewport-anchored compact popovers (strictly fixed at top: 62px right under the top bar) */}
            <StudioPanel
                activeMenu={zen ? null : activeMenu}
                onClose={handleCloseMenu}
                wallpaperId={wallpaperId}
                onSelectWallpaper={handleSelectWallpaper}
                hasCustomWallpaper={customBlob !== null}
                customKind={customKind}
                wallpaperError={wallpaperError}
                onPickCustomWallpaper={handlePickCustomWallpaper}
                onClearCustomWallpaper={handleClearCustomWallpaper}
                blurPx={blurPx}
                onBlurPx={setBlurPx}
                dimAmount={dimAmount}
                onDimAmount={setDimAmount}
                palette={palette}
                instrument={instrument}
                onInstrument={changeInstrument}
                audioLoadState={audioUi.loadState}
                hasOriginalAudio={playerUi.hasOriginalAudio}
                audioSource={playerUi.audioSource}
                onAudioSource={handleAudioSource}
                volume={volume}
                onVolume={setVolume}
                sustain={sustain}
                onToggleSustain={handleSustain}
                keyboardRange={keyboardRange}
                onKeyboardRange={setKeyboardRange}
                keyMapMode={keyMapMode}
                onKeyMapMode={setKeyMapMode}
                baseOctave={baseOctave}
                onBaseOctave={setBaseOctave}
                view={view}
                onView={setView}
                chassisStyle={chassisStyle}
                onChassisStyle={setChassisStyle}
                labelMode={labelMode}
                onLabelMode={setLabelMode}
                showCombo={showCombo}
                onToggleCombo={handleToggleCombo}
                song={playerUi.song}
                rate={playerUi.rate}
                handFilter={playerUi.handFilter}
                loopA={playerUi.loopA}
                loopB={playerUi.loopB}
                loopEnabled={playerUi.loopEnabled}
                midi={midi}
            />

            <SongModal
                open={songsOpen && !zen}
                onClose={handleCloseSongs}
                palette={palette}
                activeSong={playerUi.song}
                extractedSongs={extractedSongs}
                learnMode={playerUi.learnMode}
                onToggleLearnMode={handleToggleLearnMode}
                onSelectDemo={handleSelectDemoCb}
                onSelectExtractedSong={handleSelectExtractedCb}
                onRemoveExtractedSong={handleRemoveExtractedSong}
                onDownloadMidi={handleDownloadMidi}
                onPickMidiFile={handlePickMidiFile}
                onDropMidiFile={handleDropMidiCb}
                onPickAudioVideoFile={handlePickAudioVideoFile}
                onDropAudioVideoFile={handleDropAudioVideoCb}
                audioEngine={audioEngine}
                onAudioEngine={setAudioEngine}
                audioSensitivity={audioSensitivity}
                onAudioSensitivity={setAudioSensitivity}
                audioAnalyzing={audioAnalyzing}
                audioStage={audioStage}
                audioProgress={audioProgress}
                audioBackend={audioBackend}
                audioError={audioError}
                onSubmitVirtualPiano={handleSubmitVirtualPianoCb}
            />

            {/* Hide-HUD recording mode: tiny ultra-subtle restore button (low opacity until hovered) */}
            {zen && !introBlocking && (
                <button
                    type="button"
                    onClick={() => setZen(false)}
                    className="klem-restore fixed right-3 top-3 z-30 inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full"
                    aria-label="Mostrar barra (Alt+H o Esc)"
                    title="Mostrar barra (Alt+H · Esc)"
                >
                    <EyeIcon width={14} height={14} />
                </button>
            )}

            {error && (
                <div className="klem-error fixed left-1/2 top-[64px] z-50 -translate-x-1/2 rounded-full px-4 py-1.5 text-[12px] font-medium">
                    {error}
                </div>
            )}

            <input
                ref={midiFileRef}
                type="file"
                accept=".mid,.midi,audio/midi,audio/x-midi"
                className="hidden"
                onChange={e => {
                    void handleMidiFile(e.target.files?.[0]);
                    e.target.value = "";
                }}
            />

            <input
                ref={audioFileRef}
                type="file"
                accept={AUDIO_VIDEO_ACCEPT}
                className="hidden"
                onChange={e => {
                    void handleAudioVideoFile(e.target.files?.[0]);
                    e.target.value = "";
                }}
            />

            <input
                ref={bgFileRef}
                type="file"
                accept={WALLPAPER_ACCEPT}
                className="hidden"
                onChange={e => {
                    void handleWallpaperUpload(e.target.files?.[0]);
                    e.target.value = "";
                }}
            />

            {introMounted && (
                <IntroOverlay
                    exiting={introPhase === "exiting"}
                    palette={palette}
                    onEnter={handleEnterIntro}
                    onExited={handleIntroExited}
                />
            )}

            {dragging && (
                <div className="klem-backdrop pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-6">
                    <div className="klem-modal flex flex-col items-center gap-2 rounded-[22px] px-8 py-6 text-center">
                        <span className="klem-circle-btn is-active !h-9 !w-9">
                            <UploadIcon width={15} height={15} />
                        </span>
                        <p className="text-[13.5px] font-medium text-[var(--klem-ink)]">
                            Suelta .mid, audio, imagen, GIF o vídeo
                        </p>
                    </div>
                </div>
            )}
        </div>
    );
}

import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { audio, type InstrumentId } from "./audio/engine";
import { EyeIcon, UploadIcon } from "./components/icons";
import { SongModal } from "./components/SongModal";
import { StudioPanel } from "./components/StudioPanel";
import { TopBar, type ActiveMenu } from "./components/TopBar";
import { notes } from "./input/noteBus";
import { useComputerKeyboard } from "./input/useComputerKeyboard";
import { midiManager } from "./input/webmidi";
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
import { player } from "./player/player";
import { parseMidiFile, type Song } from "./player/song";
import { parseVirtualPiano } from "./player/virtualPiano";
import { INSTRUMENT_DECAY } from "./studio/genres";
import { Piano3DScene } from "./visual/Piano3DScene";
import {
    BUILTIN_WALLPAPER_ORDER,
    KEYBOARD_RANGES,
    KEYBOARD_RANGE_BOUNDS,
    VIEW_ORDER,
    WALLPAPER_PRESETS,
    type AdaptivePalette,
    type CameraView,
    type KeyboardRange,
    type WallpaperId,
} from "./visual/themes";
import {
    buildWallpaperRender,
    clearCustomWallpaper,
    loadCustomWallpaper,
    saveCustomWallpaper,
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

export default function App() {
    const [songsOpen, setSongsOpen] = useState(false);
    const [activeMenu, setActiveMenu] = useState<ActiveMenu>(null);
    const [zen, setZen] = useState(false);
    const [instrument, setInstrumentState] = useState<InstrumentId>("grand");
    const [volume, setVolume] = useState(0.92);

    const [wallpaperId, setWallpaperId] = usePersisted<WallpaperId>("wallpaperId", "dusk-window", isWallpaperId);
    const [blurPx, setBlurPx] = usePersisted<number>("wallpaperBlur", 22, isBlur);
    const [dimAmount, setDimAmount] = usePersisted<number>("wallpaperDim", 0.36, isDim);
    const [customBlob, setCustomBlob] = useState<Blob | null>(null);
    const [customLoaded, setCustomLoaded] = useState(false);
    const [palette, setPalette] = useState<AdaptivePalette>(() => WALLPAPER_PRESETS["dusk-window"].fallbackPalette);

    const [keyboardRange, setKeyboardRange] = usePersisted<KeyboardRange>("keyRange", 61, isRange, undefined, true);
    const [keyMapMode, setKeyMapMode] = usePersisted<KeyMapMode>("keyMapMode", "max", isKeyMapMode);
    const [baseOctave, setBaseOctave] = usePersisted<number>("baseOctave", 3, isOctave);
    const [labelMode, setLabelMode] = usePersisted<KeyLabelMode>("labelMode", "pc", isLabelMode);
    const [view, setView] = usePersisted<CameraView>("view3d", "studio", isView, migrateView);
    const [showCombo, setShowCombo] = usePersisted<boolean>("showCombo", true, isBool);
    const [pcLabels, setPcLabels] = useState<Record<string, string>>(() => fallbackLabels());
    const [dragging, setDragging] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [scene, setScene] = useState<Piano3DScene | null>(null);

    const hostRef = useRef<HTMLDivElement>(null);
    const midiFileRef = useRef<HTMLInputElement>(null);
    const bgFileRef = useRef<HTMLInputElement>(null);
    const renderGenRef = useRef(0);
    const initRef = useRef({ view, labelMode, palette });

    const midi = useSyncExternalStore(midiManager.subscribe, midiManager.getSnapshot);
    const [, bump] = useReducer((x: number) => x + 1, 0);
    useEffect(() => player.subscribe(() => bump()), []);
    useEffect(() => audio.subscribe(() => bump()), []);

    // Preserve physical KeyboardEvent.code mapping (MAX 61-key default or Real 2-octave) + Space sustain
    useComputerKeyboard(keyMapMode, baseOctave, setBaseOctave);

    useEffect(() => audio.setInstrument(instrument), [instrument]);
    useEffect(() => audio.setVolume(volume), [volume]);

    // Load persisted custom wallpaper from IndexedDB once on startup
    useEffect(() => {
        let cancelled = false;
        void loadCustomWallpaper().then(stored => {
            if (cancelled) return;
            if (stored) {
                setCustomBlob(stored.blob);
            } else if (wallpaperId === "custom") {
                setWallpaperId("dusk-window");
            }
            setCustomLoaded(true);
        });
        return () => {
            cancelled = true;
        };
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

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
        const timer = window.setTimeout(() => {
            void buildWallpaperRender(wallpaperId, blurPx, dimAmount, customBlob).then(rendered => {
                if (gen !== renderGenRef.current) return;
                setPalette(rendered.palette);
                scene.setWallpaper(rendered.canvas, rendered.palette, rendered.aspect);
            });
        }, 35);

        return () => window.clearTimeout(timer);
    }, [scene, wallpaperId, blurPx, dimAmount, customBlob, customLoaded]);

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

    // Zen mode shortcut: Alt+H (keeps bare KeyH free for G5 in MAX keyboard mapping) and Tab
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (songsOpen || isEditableElement(e.target)) return;
            const isAltH = e.code === "KeyH" && e.altKey && !e.ctrlKey && !e.metaKey;
            const isTab = e.code === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey;
            if (isAltH || isTab) {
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
    }, [songsOpen]);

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
    useEffect(() => scene?.setHudReservedPx(zen ? 8 : 62), [scene, zen]);
    useEffect(() => scene?.setComboFeedbackEnabled(showCombo), [scene, showCombo]);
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

    const handleImageUpload = useCallback(
        async (file: File | undefined | null) => {
            if (!file) return;
            if (!file.type.startsWith("image/")) {
                showError("Selecciona un archivo de imagen válido (JPG, PNG, WebP).");
                return;
            }
            const stored = await saveCustomWallpaper(file);
            setCustomBlob(stored.blob);
            setWallpaperId("custom");
            setError(null);
        },
        [setWallpaperId, showError],
    );

    const handleClearCustomWallpaper = useCallback(() => {
        void clearCustomWallpaper();
        setCustomBlob(null);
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
            const imgFile = files.find(x => x.type.startsWith("image/"));
            if (imgFile) {
                void handleImageUpload(imgFile);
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
    }, [handleMidiFile, handleImageUpload]);

    const sustain = audio.sustain;

    return (
        <div className="relative h-dvh w-screen overflow-hidden select-none">
            <div
                ref={hostRef}
                className="fixed inset-0 z-0"
                aria-label={`Piano 3D de ${keyboardRange} teclas (${rangeBounds.label})`}
                role="application"
                onPointerDown={() => setActiveMenu(null)}
            />

            <TopBar
                zen={zen}
                onEnterZen={() => {
                    setActiveMenu(null);
                    setSongsOpen(false);
                    setZen(true);
                }}
                songsOpen={songsOpen}
                onOpenSongs={() => {
                    setActiveMenu(null);
                    setSongsOpen(v => !v);
                }}
                activeMenu={activeMenu}
                onToggleMenu={menu => {
                    setSongsOpen(false);
                    setActiveMenu(cur => (cur === menu ? null : menu));
                }}
                palette={palette}
                song={player.song}
                playing={player.playing}
                rate={player.rate}
                learnMode={player.learnMode}
                loopA={player.loopA}
                loopB={player.loopB}
                loopEnabled={player.loopEnabled}
                showCombo={showCombo}
                hits={player.hits}
                combo={player.combo}
                maxCombo={player.maxCombo}
                accuracy={player.accuracy}
                scene={scene}
                onCloseSong={() => {
                    player.setLearnMode(false);
                    loadSong(null);
                }}
            />

            {/* Viewport-anchored compact popovers (strictly fixed at top: 62px right under the top bar) */}
            <StudioPanel
                activeMenu={zen ? null : activeMenu}
                onClose={() => setActiveMenu(null)}
                wallpaperId={wallpaperId}
                onSelectWallpaper={setWallpaperId}
                hasCustomWallpaper={customBlob !== null}
                onPickCustomWallpaper={() => bgFileRef.current?.click()}
                onClearCustomWallpaper={handleClearCustomWallpaper}
                blurPx={blurPx}
                onBlurPx={setBlurPx}
                dimAmount={dimAmount}
                onDimAmount={setDimAmount}
                palette={palette}
                instrument={instrument}
                onInstrument={changeInstrument}
                audioLoadState={audio.loadState}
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
                labelMode={labelMode}
                onLabelMode={setLabelMode}
                showCombo={showCombo}
                onToggleCombo={() => setShowCombo(v => !v)}
                song={player.song}
                rate={player.rate}
                handFilter={player.handFilter}
                loopA={player.loopA}
                loopB={player.loopB}
                loopEnabled={player.loopEnabled}
                midi={midi}
            />

            <SongModal
                open={songsOpen && !zen}
                onClose={() => setSongsOpen(false)}
                palette={palette}
                activeSong={player.song}
                learnMode={player.learnMode}
                onToggleLearnMode={() => player.toggleLearnMode()}
                onSelectDemo={(id, withWait) => void handleSelectDemo(id, withWait)}
                onPickMidiFile={() => midiFileRef.current?.click()}
                onDropMidiFile={file => void handleMidiFile(file)}
                onSubmitVirtualPiano={(notation, withWait) => void handleVirtualPiano(notation, withWait)}
            />

            {/* Subtle Zen exit whisper */}
            {zen && (
                <button
                    type="button"
                    onClick={() => setZen(false)}
                    className="klem-bar fixed right-4 top-2.5 z-30 inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-medium opacity-55 transition-opacity hover:opacity-100"
                    title="Mostrar barra (Alt+H o Tab)"
                >
                    <EyeIcon width={13} height={13} />
                    <span>Alt+H</span>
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
                ref={bgFileRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={e => {
                    void handleImageUpload(e.target.files?.[0]);
                    e.target.value = "";
                }}
            />

            {dragging && (
                <div className="klem-backdrop pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-6">
                    <div className="klem-modal flex flex-col items-center gap-2 rounded-[18px] px-8 py-6 text-center">
                        <span className="klem-circle-btn is-active !h-9 !w-9">
                            <UploadIcon width={15} height={15} />
                        </span>
                        <p className="text-[13.5px] font-medium text-[var(--klem-ink)]">
                            Suelta .mid o imagen
                        </p>
                    </div>
                </div>
            )}
        </div>
    );
}

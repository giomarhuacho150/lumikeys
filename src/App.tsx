import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { audio, type InstrumentId } from "./audio/engine";
import { SongModal } from "./components/SongModal";
import { StudioPanel, type SettingsTab } from "./components/StudioPanel";
import { TopBar, type DockMode } from "./components/TopBar";
import { notes } from "./input/noteBus";
import { useComputerKeyboard } from "./input/useComputerKeyboard";
import { midiManager } from "./input/webmidi";
import {
    KEY_LABEL_ORDER,
    detectLayoutLabels,
    fallbackLabels,
    labelsForMax,
    type KeyLabelMode,
} from "./lib/keymap";
import { computeLayout, noteName } from "./lib/notes";
import { DEMO_SPECS, getDemoSong } from "./player/demos";
import { player } from "./player/player";
import { parseMidiFile, type Song } from "./player/song";
import { parseVirtualPiano } from "./player/virtualPiano";
import { INSTRUMENT_DECAY } from "./studio/genres";
import { Piano3DScene } from "./visual/Piano3DScene";
import {
    ATMOSPHERE_ACCENT,
    ATMOSPHERE_ORDER,
    KEYBOARD_RANGES,
    KEYBOARD_RANGE_BOUNDS,
    VIEW_ORDER,
    type AtmosphereId,
    type CameraView,
    type KeyboardRange,
} from "./visual/themes";

function usePersisted<T extends string | number | boolean>(
    key: string,
    initial: T,
    valid: (v: unknown) => v is T,
    migrate?: (v: unknown) => unknown,
) {
    const [v, setV] = useState<T>(() => {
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
    useEffect(() => {
        try {
            localStorage.setItem(`lumikeys:${key}`, JSON.stringify(v));
        } catch {
            /* ignore */
        }
    }, [key, v]);
    return [v, setV] as const;
}

const isView = (v: unknown): v is CameraView => (VIEW_ORDER as readonly unknown[]).includes(v);
const isLabelMode = (v: unknown): v is KeyLabelMode => (KEY_LABEL_ORDER as readonly unknown[]).includes(v);
const isAtmosphere = (v: unknown): v is AtmosphereId => (ATMOSPHERE_ORDER as readonly unknown[]).includes(v);
const isRange = (v: unknown): v is KeyboardRange => (KEYBOARD_RANGES as readonly unknown[]).includes(v);
const migrateView = (v: unknown) => (v === "low" ? "cinematic" : v);

const noopOctave = () => {};

const isEditableElement = (el: EventTarget | null) => {
    if (!(el instanceof HTMLElement)) return false;
    return el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "INPUT" || el.tagName === "SELECT";
};

export default function App() {
    const [songsOpen, setSongsOpen] = useState(false);
    const [panelOpen, setPanelOpen] = useState(false);
    const [settingsTab, setSettingsTab] = useState<SettingsTab>("instrument");
    const [zen, setZen] = useState(false);
    const [dimmed, setDimmed] = useState(false);
    const [instrument, setInstrumentState] = useState<InstrumentId>("grand");
    const [volume, setVolume] = useState(0.92);
    const [atmosphere, setAtmosphere] = usePersisted<AtmosphereId>("atmosphere", "nocturno", isAtmosphere);
    const [keyboardRange, setKeyboardRange] = usePersisted<KeyboardRange>("keyRange", 61, isRange);
    const [labelMode, setLabelMode] = usePersisted<KeyLabelMode>("labelMode", "pc", isLabelMode);
    const [view, setView] = usePersisted<CameraView>("view3d", "studio", isView, migrateView);
    const [pcLabels, setPcLabels] = useState<Record<string, string>>(() => fallbackLabels());
    const [dragging, setDragging] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [scene, setScene] = useState<Piano3DScene | null>(null);

    const hostRef = useRef<HTMLDivElement>(null);
    const fileRef = useRef<HTMLInputElement>(null);
    const dimTimerRef = useRef<number | null>(null);
    const initRef = useRef({ view, labelMode, atmosphere });

    const midi = useSyncExternalStore(midiManager.subscribe, midiManager.getSnapshot);
    const [, bump] = useReducer((x: number) => x + 1, 0);
    useEffect(() => player.subscribe(() => bump()), []);
    useEffect(() => audio.subscribe(() => bump()), []);

    // Preserve 61-key QWERTY MAX mapping (KeyboardEvent.code) + Space sustain pedal
    useComputerKeyboard("max", 3, noopOctave);

    useEffect(() => audio.setInstrument(instrument), [instrument]);
    useEffect(() => audio.setVolume(volume), [volume]);

    // Sync CSS accent variable cleanly with active Atmosphere
    useEffect(() => {
        document.documentElement.style.setProperty("--lumi-accent", ATMOSPHERE_ACCENT[atmosphere]);
    }, [atmosphere]);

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

    // Tab key toggles full Zen mode cleanly (unless typing in Spotlight modal input)
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (songsOpen || isEditableElement(e.target)) return;
            if (e.code === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey) {
                e.preventDefault();
                setZen(prev => {
                    const next = !prev;
                    if (next) setPanelOpen(false);
                    return next;
                });
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [songsOpen]);

    // Smooth auto-dim after 3s of continuous playing (stays awake when Wait Mode is paused waiting for user)
    const isWaitingForNote = player.learnMode && player.waitingFor.size > 0;
    useEffect(() => {
        const isActivelyFlowing = () =>
            (player.playing && !(player.learnMode && player.waitingFor.size > 0)) || notes.active.size > 0;

        const scheduleDim = () => {
            if (dimTimerRef.current !== null) window.clearTimeout(dimTimerRef.current);
            setDimmed(false);
            dimTimerRef.current = window.setTimeout(() => {
                if (isActivelyFlowing()) setDimmed(true);
            }, 3000);
        };

        const unsubNote = notes.on((_midi, on) => {
            if (on) {
                if (dimTimerRef.current !== null) window.clearTimeout(dimTimerRef.current);
                dimTimerRef.current = window.setTimeout(() => {
                    if (isActivelyFlowing()) setDimmed(true);
                }, 3000);
            } else if (!isActivelyFlowing()) {
                if (dimTimerRef.current !== null) window.clearTimeout(dimTimerRef.current);
                setDimmed(false);
            }
        });

        const onPointerMove = (e: PointerEvent) => {
            if (e.clientY < 130) {
                scheduleDim();
            }
        };

        if (isActivelyFlowing()) {
            scheduleDim();
        } else {
            if (dimTimerRef.current !== null) window.clearTimeout(dimTimerRef.current);
            setDimmed(false);
        }

        window.addEventListener("pointermove", onPointerMove, { passive: true });
        return () => {
            unsubNote();
            window.removeEventListener("pointermove", onPointerMove);
            if (dimTimerRef.current !== null) window.clearTimeout(dimTimerRef.current);
        };
    }, [player.playing, isWaitingForNote]);

    const rangeBounds = KEYBOARD_RANGE_BOUNDS[keyboardRange];
    const layout = useMemo(() => computeLayout(rangeBounds.lo, rangeBounds.hi), [rangeBounds.lo, rangeBounds.hi]);
    const pcLabelMap = useMemo(() => labelsForMax(pcLabels), [pcLabels]);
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
            atmosphere: initRef.current.atmosphere,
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
    useEffect(() => scene?.setAtmosphere(atmosphere), [scene, atmosphere]);
    useEffect(() => scene?.setView(view), [scene, view]);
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
            const s = getDemoSong(demoId);
            loadSong(s);
            player.setLearnMode(withWait);
            setError(null);
            await audio.unlock();
            await player.play();
        },
        [loadSong],
    );

    const handleModeChange = useCallback(
        (mode: DockMode) => {
            if (mode === "play") {
                player.setLearnMode(false);
                loadSong(null);
                return;
            }
            // Entering Aprender mode: enable Espera (Wait Mode) and ensure a piece is ready
            player.setLearnMode(true);
            if (!player.song) {
                const defaultDemo = getDemoSong(DEMO_SPECS[0].id);
                loadSong(defaultDemo);
                player.setLearnMode(true);
                void audio.unlock().then(() => player.play());
            } else if (!player.playing) {
                void audio.unlock().then(() => player.play());
            }
        },
        [loadSong],
    );

    const handleFile = useCallback(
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

    const handleMidiClick = useCallback(() => {
        if (midi.devices.length === 0) {
            void midiManager.scan();
        } else {
            setSettingsTab("instrument");
            setPanelOpen(v => !v);
        }
    }, [midi.devices.length]);

    // Full-screen Drag & Drop for .mid files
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
            const files = Array.from(e.dataTransfer?.files ?? []);
            void handleFile(files.find(x => /\.(mid|midi)$/i.test(x.name)) ?? files[0]);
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
    }, [handleFile]);

    const sustain = audio.sustain;
    const accent = ATMOSPHERE_ACCENT[atmosphere];

    return (
        <div className="relative h-dvh w-screen overflow-hidden bg-black text-white select-none">
            <div
                ref={hostRef}
                className="fixed inset-0 z-0"
                aria-label={`Piano 3D de ${keyboardRange} teclas (${rangeBounds.label})`}
                role="application"
                onPointerDown={() => setPanelOpen(false)}
            />

            <TopBar
                zen={zen}
                dimmed={dimmed}
                songsOpen={songsOpen}
                onOpenSongs={() => {
                    setPanelOpen(false);
                    setSongsOpen(v => !v);
                }}
                panelOpen={panelOpen}
                onTogglePanel={() => {
                    setSongsOpen(false);
                    setPanelOpen(v => !v);
                }}
                midi={midi}
                sustain={sustain}
                onToggleSustain={handleSustain}
                atmosphere={atmosphere}
                song={player.song}
                playing={player.playing}
                rate={player.rate}
                learnMode={player.learnMode}
                scene={scene}
                onModeChange={handleModeChange}
                onCloseSong={() => {
                    player.setLearnMode(false);
                    loadSong(null);
                }}
                onMidiClick={handleMidiClick}
                settingsPopover={
                    <StudioPanel
                        open={panelOpen && !zen}
                        onClose={() => setPanelOpen(false)}
                        initialTab={settingsTab}
                        atmosphere={atmosphere}
                        onAtmosphere={setAtmosphere}
                        instrument={instrument}
                        onInstrument={changeInstrument}
                        keyboardRange={keyboardRange}
                        onKeyboardRange={setKeyboardRange}
                        view={view}
                        onView={setView}
                        labelMode={labelMode}
                        onLabelMode={setLabelMode}
                        volume={volume}
                        onVolume={setVolume}
                        midi={midi}
                    />
                }
            />

            <SongModal
                open={songsOpen && !zen}
                onClose={() => setSongsOpen(false)}
                atmosphere={atmosphere}
                activeSong={player.song}
                onSelectDemo={(id, withWait) => void handleSelectDemo(id, withWait)}
                onPickMidiFile={() => fileRef.current?.click()}
                onDropMidiFile={file => void handleFile(file)}
                onSubmitVirtualPiano={(notation, withWait) => void handleVirtualPiano(notation, withWait)}
            />

            {/* Subtle Zen exit whisper */}
            {zen && (
                <button
                    type="button"
                    onClick={() => setZen(false)}
                    className="glass-capsule fixed right-4 top-[14px] z-30 rounded-full px-3 py-1.5 font-mono text-[10.5px] text-white/40 opacity-35 transition-opacity hover:text-white/85 hover:opacity-100 cursor-pointer"
                    title="Salir de modo Zen (Tab)"
                >
                    Tab
                </button>
            )}

            {error && (
                <div className="glass-capsule fixed left-1/2 top-[108px] z-50 -translate-x-1/2 rounded-full border-red-400/25 px-4 py-1.5 text-[11.5px] text-red-200/95">
                    {error}
                </div>
            )}

            <input
                ref={fileRef}
                type="file"
                accept=".mid,.midi,audio/midi,audio/x-midi"
                className="hidden"
                onChange={e => {
                    void handleFile(e.target.files?.[0]);
                    e.target.value = "";
                }}
            />

            {dragging && (
                <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-6 backdrop-blur-md">
                    <div
                        className="spotlight-modal flex flex-col items-center gap-2 rounded-2xl px-10 py-8 text-center"
                        style={{ borderColor: `${accent}55`, boxShadow: `0 0 60px ${accent}20` }}
                    >
                        <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: accent, boxShadow: `0 0 12px ${accent}` }}
                        />
                        <p className="text-[14px] font-medium tracking-tight text-white">Suelta tu archivo .mid</p>
                        <p className="font-mono text-[10.5px] text-white/42">88 teclas · A0–C8</p>
                    </div>
                </div>
            )}
        </div>
    );
}

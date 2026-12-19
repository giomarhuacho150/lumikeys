import { useCallback, useEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { audio, type InstrumentId } from "./audio/engine";
import { StudioPanel } from "./components/StudioPanel";
import { TopBar } from "./components/TopBar";
import { notes } from "./input/noteBus";
import { useComputerKeyboard } from "./input/useComputerKeyboard";
import { midiManager } from "./input/webmidi";
import {
    KEY_LABEL_ORDER,
    MAX_MIDI_HI,
    MAX_MIDI_LO,
    detectLayoutLabels,
    fallbackLabels,
    labelsForMax,
    type KeyLabelMode,
} from "./lib/keymap";
import { computeLayout, noteName } from "./lib/notes";
import { player } from "./player/player";
import { createQuickPracticeSong, parseMidiFile, type Song } from "./player/song";
import { GENRES, INSTRUMENT_DECAY, type GenreId } from "./studio/genres";
import { Piano3DScene } from "./visual/Piano3DScene";
import {
    DEFAULT_PALETTE,
    PALETTES,
    PALETTE_ORDER,
    VIEW_ORDER,
    type CameraView,
    type PaletteId,
} from "./visual/themes";

function usePersisted<T extends string | boolean>(key: string, initial: T, valid: (v: unknown) => v is T) {
    const [v, setV] = useState<T>(() => {
        try {
            const raw = localStorage.getItem(`lumikeys:${key}`);
            if (raw !== null) {
                const parsed: unknown = JSON.parse(raw);
                if (valid(parsed)) return parsed;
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

const isPalette = (v: unknown): v is PaletteId => (PALETTE_ORDER as readonly unknown[]).includes(v);
const isView = (v: unknown): v is CameraView => (VIEW_ORDER as readonly unknown[]).includes(v);
const isLabelMode = (v: unknown): v is KeyLabelMode => (KEY_LABEL_ORDER as readonly unknown[]).includes(v);

const noopOctave = () => {};

export default function App() {
    const [panelOpen, setPanelOpen] = useState(false);
    const [genre, setGenre] = useState<GenreId | null>(null);
    const [instrument, setInstrumentState] = useState<InstrumentId>("grand");
    const [volume, setVolume] = useState(0.92);
    const [reverb, setReverb] = useState(0.42);
    const [reverbDecay, setReverbDecay] = useState(2.5);
    const [labelMode, setLabelMode] = usePersisted<KeyLabelMode>("labelMode", "pc", isLabelMode);
    const [palette, setPalette] = usePersisted<PaletteId>("palette3d", DEFAULT_PALETTE, isPalette);
    const [view, setView] = usePersisted<CameraView>("view3d", "studio", isView);
    const [pcLabels, setPcLabels] = useState<Record<string, string>>(() => fallbackLabels());
    const [dragging, setDragging] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [scene, setScene] = useState<Piano3DScene | null>(null);

    const hostRef = useRef<HTMLDivElement>(null);
    const fileRef = useRef<HTMLInputElement>(null);
    const initRef = useRef({ palette, view, labelMode });

    const midi = useSyncExternalStore(midiManager.subscribe, midiManager.getSnapshot);
    const [, bump] = useReducer((x: number) => x + 1, 0);
    useEffect(() => player.subscribe(() => bump()), []);
    useEffect(() => audio.subscribe(() => bump()), []);

    // Mapeo MAX de 61 teclas (1–0, Q–P, A–L, Z–M + Shift para negras) y Space = pedal
    useComputerKeyboard("max", 3, noopOctave);

    useEffect(() => audio.setInstrument(instrument), [instrument]);
    useEffect(() => audio.setVolume(volume), [volume]);
    useEffect(() => audio.setReverb(reverb), [reverb]);
    useEffect(() => audio.setReverbDecay(reverbDecay), [reverbDecay, instrument]);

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

    const layout = useMemo(() => computeLayout(MAX_MIDI_LO, MAX_MIDI_HI), []);
    const pcLabelMap = useMemo(() => labelsForMax(pcLabels), [pcLabels]);
    const keyLabels = useMemo(() => {
        if (labelMode === "off") return new Map<number, string>();
        if (labelMode === "pc") return pcLabelMap;
        const style = labelMode === "solfege" ? "solfege" : "letters";
        const out = new Map<number, string>();
        for (let m = MAX_MIDI_LO; m <= MAX_MIDI_HI; m++) out.set(m, noteName(m, style, false));
        return out;
    }, [labelMode, pcLabelMap]);

    // Escena WebGL desacoplada de React (un único contexto, dispose completo al desmontar)
    useEffect(() => {
        const s = new Piano3DScene(hostRef.current!, layout, {
            palette: initRef.current.palette,
            view: initRef.current.view,
            showLabels: initRef.current.labelMode !== "off",
        });
        setScene(s);
        if (import.meta.env.DEV) (window as unknown as { __lumi?: Piano3DScene }).__lumi = s;
        return () => {
            s.dispose();
            setScene(null);
        };
    }, [layout]);

    useEffect(() => scene?.setPalette(palette), [scene, palette]);
    useEffect(() => scene?.setView(view), [scene, view]);
    useEffect(() => {
        if (!scene) return;
        scene.setLabels(keyLabels);
        scene.setLabelsVisible(labelMode !== "off");
        scene.setLearnLabelInfo(labelMode, pcLabelMap);
    }, [scene, keyLabels, labelMode, pcLabelMap]);

    const loadSong = useCallback((s: Song | null) => {
        notes.releaseAll();
        player.load(s);
    }, []);

    const handleFile = useCallback(
        async (file: File | undefined | null) => {
            if (!file) return;
            try {
                const s = await parseMidiFile(file);
                loadSong(s);
                setError(null);
                await audio.unlock();
                await player.play();
            } catch (e) {
                console.error(e);
                setError("No se pudo leer el archivo .mid. Verifica que sea un archivo MIDI válido.");
                window.setTimeout(() => setError(null), 4000);
            }
        },
        [loadSong],
    );

    const applyGenre = useCallback(
        (id: GenreId) => {
            const g = GENRES[id];
            setGenre(id);
            setInstrumentState(g.instrument);
            setReverb(g.reverb);
            setReverbDecay(g.decay);
            setPalette(g.palette);
        },
        [setPalette],
    );

    const changeInstrument = useCallback((id: InstrumentId) => {
        setGenre(null);
        setInstrumentState(id);
        setReverbDecay(INSTRUMENT_DECAY[id]);
    }, []);

    const changePalette = useCallback(
        (p: PaletteId) => {
            setGenre(null);
            setPalette(p);
        },
        [setPalette],
    );

    const changeReverb = useCallback((v: number) => {
        setGenre(null);
        setReverb(v);
    }, []);

    const handleSustain = useCallback(() => {
        audio.setSustain(!audio.sustain);
    }, []);

    const handleQuickPractice = useCallback(async () => {
        const s = createQuickPracticeSong();
        loadSong(s);
        player.setLearnMode(true);
        setError(null);
        await audio.unlock();
        await player.play();
    }, [loadSong]);

    // Drag & Drop de .mid en toda la pantalla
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

    const pal = PALETTES[palette];
    const sustain = audio.sustain;

    return (
        <div className="relative h-dvh w-screen overflow-hidden bg-black text-white">
            <div
                ref={hostRef}
                className="fixed inset-0 z-0"
                aria-label="Piano 3D de 61 teclas C2 a C7"
                role="application"
            />

            <TopBar
                panelOpen={panelOpen}
                onTogglePanel={() => setPanelOpen(v => !v)}
                palette={palette}
                midi={midi}
                song={player.song}
                playing={player.playing}
                rate={player.rate}
                learnMode={player.learnMode}
                scene={scene}
                onOpenFile={() => fileRef.current?.click()}
                onCloseSong={() => loadSong(null)}
            />

            <StudioPanel
                open={panelOpen}
                onClose={() => setPanelOpen(false)}
                palette={palette}
                genre={genre}
                onGenre={applyGenre}
                instrument={instrument}
                onInstrument={changeInstrument}
                sustain={sustain}
                onToggleSustain={handleSustain}
                volume={volume}
                onVolume={setVolume}
                reverb={reverb}
                onReverb={changeReverb}
                midi={midi}
                learnMode={player.learnMode}
                onToggleLearnMode={() => player.toggleLearnMode()}
                rate={player.rate}
                onRate={r => player.setRate(r)}
                onQuickPractice={() => void handleQuickPractice()}
                labelMode={labelMode}
                onLabelMode={setLabelMode}
                view={view}
                onView={setView}
                onPalette={changePalette}
            />

            {error && (
                <p className="fixed inset-x-0 top-9 z-30 border-b border-red-400/10 bg-black/60 px-4 py-1.5 text-center text-[11.5px] text-red-200/90 backdrop-blur-md">
                    {error}
                </p>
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
                <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm">
                    <div className="text-center">
                        <p className="text-lg font-medium tracking-tight" style={{ color: pal.uiBright }}>
                            Suelta tu archivo .mid
                        </p>
                        <p className="mt-1 text-xs text-white/45">Se reproducirá al instante</p>
                    </div>
                </div>
            )}
        </div>
    );
}

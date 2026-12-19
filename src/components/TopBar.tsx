import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { midiManager, type MidiSnapshot } from "../input/webmidi";
import { formatTime } from "../lib/notes";
import { player } from "../player/player";
import type { Song } from "../player/song";
import type { Piano3DScene } from "../visual/Piano3DScene";
import { PALETTES, VIEW_LABEL, type CameraView, type PaletteId } from "../visual/themes";
import { CloseIcon, PauseIcon, PlayIcon } from "./icons";

export type StudioInstrument = "grand" | "felt";

const SPEEDS = [0.5, 0.75, 1, 1.25] as const;
const AUTO_HIDE_MS = 2500;

interface Props {
    instrument: StudioInstrument;
    onChangeInstrument: (id: StudioInstrument) => void;
    showLabels: boolean;
    onToggleLabels: () => void;
    palette: PaletteId;
    onCyclePalette: () => void;
    view: CameraView;
    onCycleView: () => void;
    midi: MidiSnapshot;
    song: Song | null;
    playing: boolean;
    rate: number;
    learnMode: boolean;
    scene: Piano3DScene | null;
    onOpenFile: () => void;
    onCloseSong: () => void;
}

const Sep = () => <span className="console-sep" aria-hidden="true" />;

function Ctl({
    children,
    onClick,
    active,
    title,
    className = "",
    activeColor,
}: {
    children: ReactNode;
    onClick: () => void;
    active?: boolean;
    title?: string;
    className?: string;
    activeColor?: string;
}) {
    return (
        <button
            type="button"
            title={title}
            aria-pressed={active}
            className={`console-btn ${active ? "is-active" : ""} ${className}`}
            style={active && activeColor ? { color: activeColor } : undefined}
            onClick={e => {
                onClick();
                e.currentTarget.blur();
            }}
        >
            {children}
        </button>
    );
}

export function TopBar({
    instrument,
    onChangeInstrument,
    showLabels,
    onToggleLabels,
    palette,
    onCyclePalette,
    view,
    onCycleView,
    midi,
    song,
    playing,
    rate,
    learnMode,
    scene,
    onOpenFile,
    onCloseSong,
}: Props) {
    const [midiOpen, setMidiOpen] = useState(false);
    const [visible, setVisible] = useState(true);
    const midiWrapRef = useRef<HTMLDivElement>(null);
    const barRef = useRef<HTMLDivElement>(null);
    const fillRef = useRef<HTMLDivElement>(null);
    const timeRef = useRef<HTMLSpanElement>(null);
    const hideTimerRef = useRef<number | null>(null);
    const midiOpenRef = useRef(false);
    midiOpenRef.current = midiOpen;
    const pal = PALETTES[palette];

    const scheduleHide = useCallback(() => {
        if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
        hideTimerRef.current = null;
        if (midiOpenRef.current) return;
        hideTimerRef.current = window.setTimeout(() => {
            if (!midiOpenRef.current) setVisible(false);
        }, AUTO_HIDE_MS);
    }, []);

    const reveal = useCallback(() => {
        setVisible(true);
        scheduleHide();
    }, [scheduleHide]);

    // Auto-ocultado cinematográfico tras 2.5 s sin actividad
    useEffect(() => {
        let lx = -1;
        let ly = -1;
        scheduleHide();
        const onMove = (e: MouseEvent) => {
            if (Math.abs(e.clientX - lx) < 1 && Math.abs(e.clientY - ly) < 1) return;
            lx = e.clientX;
            ly = e.clientY;
            reveal();
        };
        const onTouch = (e: TouchEvent) => {
            const t = e.touches[0];
            if (t && t.clientY < 90) reveal();
        };
        window.addEventListener("mousemove", onMove, { passive: true });
        window.addEventListener("touchstart", onTouch, { passive: true });
        return () => {
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("touchstart", onTouch);
            if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
        };
    }, [reveal, scheduleHide]);

    useEffect(() => {
        if (midiOpen) {
            setVisible(true);
            if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
            hideTimerRef.current = null;
        } else scheduleHide();
    }, [midiOpen, scheduleHide]);

    useEffect(() => {
        if (!midiOpen) return;
        const onDown = (e: PointerEvent) => {
            if (midiWrapRef.current && !midiWrapRef.current.contains(e.target as Node)) setMidiOpen(false);
        };
        const onKey = (e: KeyboardEvent) => e.code === "Escape" && setMidiOpen(false);
        window.addEventListener("pointerdown", onDown);
        window.addEventListener("keydown", onKey);
        return () => {
            window.removeEventListener("pointerdown", onDown);
            window.removeEventListener("keydown", onKey);
        };
    }, [midiOpen]);

    // Progreso a 60 FPS directamente desde la escena 3D (sin re-renders de React)
    useEffect(() => {
        if (!scene) return;
        let last = "";
        scene.onTime = time => {
            const s = player.song;
            if (!s) return;
            if (fillRef.current) {
                fillRef.current.style.transform = `scaleX(${Math.min(1, Math.max(0, time / s.duration))})`;
            }
            const txt = `${formatTime(time / player.rate)} / ${formatTime(s.duration / player.rate)}`;
            if (txt !== last && timeRef.current) {
                timeRef.current.textContent = txt;
                last = txt;
            }
        };
        return () => {
            scene.onTime = null;
        };
    }, [scene, song]);

    const seekFromClientX = (x: number) => {
        if (!song || !barRef.current) return;
        const r = barRef.current.getBoundingClientRect();
        player.seek(Math.min(1, Math.max(0, (x - r.left) / r.width)) * song.duration);
    };

    const hasMidi = midi.devices.length > 0;
    const act = (fn: () => void) => () => {
        reveal();
        fn();
    };

    return (
        <header
            className={`console-bar fixed inset-x-0 top-0 z-30 border-b border-white/[0.07] bg-black/45 backdrop-blur-md ${
                visible ? "is-visible" : "is-hidden"
            }`}
        >
            <nav
                aria-label="Controles del piano"
                className="flex h-9 items-center gap-0 overflow-x-auto px-2 text-[11.5px] sm:px-4"
            >
                <Ctl onClick={act(onOpenFile)} title="Cargar archivo .mid (o arrástralo a la pantalla)">
                    Cargar .mid
                </Ctl>
                <Sep />
                <Ctl
                    onClick={act(() => player.toggleLearnMode())}
                    active={learnMode}
                    activeColor="#67e8f9"
                    title="Modo Aprender: la canción espera a que toques cada nota"
                >
                    Aprender
                </Ctl>
                <Sep />
                <div ref={midiWrapRef} className="relative">
                    <Ctl
                        onClick={() => {
                            const next = !midiOpen;
                            setMidiOpen(next);
                            if (next) void midiManager.scan();
                        }}
                        active={midiOpen}
                        title="Piano USB (Web MIDI)"
                    >
                        <span className="inline-flex items-center gap-1.5">
                            MIDI
                            {hasMidi && <span className="h-[5px] w-[5px] bg-emerald-400" aria-label="conectado" />}
                        </span>
                    </Ctl>
                    {midiOpen && (
                        <div className="console-drop absolute left-0 top-[calc(100%+5px)] w-64 border border-white/[0.07] bg-black/80 p-2 text-[11px] backdrop-blur-md">
                            <div className="mb-1.5 flex items-center justify-between text-white/55">
                                <span>Piano USB (MIDI)</span>
                                <button
                                    type="button"
                                    className="console-btn h-6 px-1.5"
                                    onClick={() => void midiManager.scan()}
                                >
                                    {midi.permission === "scanning" ? "Buscando…" : "Re-escanear"}
                                </button>
                            </div>
                            {!midi.supported || midi.permission === "denied" ? (
                                <p className="text-white/45">
                                    {midi.error ?? "Web MIDI no está disponible en este navegador."}
                                </p>
                            ) : midi.devices.length === 0 ? (
                                <p className="text-white/45">
                                    {midi.permission === "scanning"
                                        ? "Buscando pianos MIDI conectados…"
                                        : "Ningún piano USB detectado. Conecta tu teclado y pulsa Re-escanear."}
                                </p>
                            ) : (
                                <div className="flex flex-col">
                                    {midi.devices.length > 1 && (
                                        <button
                                            type="button"
                                            className={`console-row ${midi.selectedId === "all" ? "is-selected" : ""}`}
                                            onClick={() => {
                                                midiManager.selectDevice("all");
                                                setMidiOpen(false);
                                            }}
                                        >
                                            Todos los pianos ({midi.devices.length})
                                        </button>
                                    )}
                                    {midi.devices.map(d => (
                                        <button
                                            key={d.id}
                                            type="button"
                                            className={`console-row ${midi.selectedId === d.id ? "is-selected" : ""}`}
                                            onClick={() => {
                                                midiManager.selectDevice(d.id);
                                                setMidiOpen(false);
                                            }}
                                        >
                                            <span className="truncate">{d.name}</span>
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}
                </div>
                <Sep />
                <Ctl
                    onClick={act(() => onChangeInstrument(instrument === "grand" ? "felt" : "grand"))}
                    title="Cambiar sonido: Salamander Grand / Felt"
                >
                    <span className={instrument === "grand" ? "text-white" : "text-white/35"}>Grand</span>
                    <span className="px-1 text-white/25">·</span>
                    <span className={instrument === "felt" ? "text-white" : "text-white/35"}>Felt</span>
                </Ctl>
                <Sep />
                <Ctl onClick={act(onCycleView)} title="Cambiar ángulo de cámara">
                    {VIEW_LABEL[view]}
                </Ctl>
                <Sep />
                <Ctl
                    onClick={act(onToggleLabels)}
                    active={showLabels}
                    title="Mostrar / ocultar letras 1–M en las teclas"
                >
                    <span className={showLabels ? "" : "text-white/35 line-through decoration-white/25"}>Teclas</span>
                </Ctl>
                <Sep />
                <Ctl onClick={act(onCyclePalette)} title={`Paleta: ${pal.name}`}>
                    <span className="inline-flex items-center gap-1.5">
                        <span className="h-[7px] w-[7px]" style={{ backgroundColor: pal.ui }} aria-hidden="true" />
                        Color
                    </span>
                </Ctl>

                {song && (
                    <>
                        <span className="min-w-4 flex-1" />
                        <Ctl onClick={act(() => player.toggle())} title={playing ? "Pausar" : "Reproducir"}>
                            {playing ? <PauseIcon width={11} height={11} /> : <PlayIcon width={11} height={11} />}
                        </Ctl>
                        <span className="hidden max-w-[180px] truncate px-2 text-white/55 md:inline">{song.title}</span>
                        <Sep />
                        <span
                            ref={timeRef}
                            className="shrink-0 px-2 font-mono text-[10.5px] tabular-nums text-white/50"
                        >
                            0:00 / {formatTime(song.duration / rate)}
                        </span>
                        <Sep />
                        <Ctl
                            onClick={act(() =>
                                player.setRate(
                                    SPEEDS[(SPEEDS.indexOf(rate as (typeof SPEEDS)[number]) + 1) % SPEEDS.length],
                                ),
                            )}
                            title="Velocidad de reproducción"
                            className="font-mono"
                        >
                            {rate.toFixed(rate % 1 === 0 ? 1 : 2)}x
                        </Ctl>
                        <Sep />
                        <Ctl onClick={act(onCloseSong)} title="Cerrar canción">
                            <CloseIcon width={11} height={11} />
                        </Ctl>
                    </>
                )}
            </nav>

            {song && (
                <div
                    ref={barRef}
                    role="slider"
                    aria-label="Progreso de la canción"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    tabIndex={-1}
                    className="absolute inset-x-0 -bottom-[5px] h-[9px] cursor-pointer"
                    onPointerDown={e => {
                        reveal();
                        seekFromClientX(e.clientX);
                        const onMove = (ev: PointerEvent) => seekFromClientX(ev.clientX);
                        const onUp = () => {
                            window.removeEventListener("pointermove", onMove);
                            window.removeEventListener("pointerup", onUp);
                        };
                        window.addEventListener("pointermove", onMove);
                        window.addEventListener("pointerup", onUp);
                    }}
                >
                    <div className="absolute inset-x-0 top-[3px] h-[2px] bg-white/[0.06]" />
                    <div
                        ref={fillRef}
                        className="absolute inset-x-0 top-[3px] h-[2px] origin-left"
                        style={{ transform: "scaleX(0)", backgroundColor: pal.ui }}
                    />
                </div>
            )}
        </header>
    );
}

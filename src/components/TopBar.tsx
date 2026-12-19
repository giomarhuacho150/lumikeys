import { useEffect, useRef, type ReactNode } from "react";
import type { MidiSnapshot } from "../input/webmidi";
import { formatTime } from "../lib/notes";
import { player } from "../player/player";
import type { Song } from "../player/song";
import type { Piano3DScene } from "../visual/Piano3DScene";
import { CloseIcon, PauseIcon, PlayIcon, SlidersIcon } from "./icons";

const SPEEDS = [0.5, 0.75, 1] as const;
const ACCENT = "#65d6b1";

interface Props {
    panelOpen: boolean;
    onTogglePanel: () => void;
    midi: MidiSnapshot;
    song: Song | null;
    playing: boolean;
    rate: number;
    learnMode: boolean;
    scene: Piano3DScene | null;
    onOpenFile: () => void;
    onCloseSong: () => void;
    onListen: () => void;
    onLearn: () => void;
}

function Button({
    children,
    onClick,
    active,
    title,
    className = "",
}: {
    children: ReactNode;
    onClick: () => void;
    active?: boolean;
    title?: string;
    className?: string;
}) {
    return (
        <button
            type="button"
            title={title}
            aria-pressed={active}
            className={`console-btn ${active ? "is-active" : ""} ${className}`}
            onClick={onClick}
        >
            {children}
        </button>
    );
}

export function TopBar({
    panelOpen,
    onTogglePanel,
    midi,
    song,
    playing,
    rate,
    learnMode,
    scene,
    onOpenFile,
    onCloseSong,
    onListen,
    onLearn,
}: Props) {
    const progressRef = useRef<HTMLDivElement>(null);
    const fillRef = useRef<HTMLDivElement>(null);
    const timeRef = useRef<HTMLSpanElement>(null);

    useEffect(() => {
        if (!scene) return;
        scene.onTime = time => {
            const currentSong = player.song;
            if (!currentSong) return;
            if (fillRef.current) {
                fillRef.current.style.transform = `scaleX(${Math.min(1, Math.max(0, time / currentSong.duration))})`;
            }
            if (timeRef.current) {
                timeRef.current.textContent = `${formatTime(time / player.rate)} / ${formatTime(currentSong.duration / player.rate)}`;
            }
        };
        return () => {
            scene.onTime = null;
        };
    }, [scene]);

    useEffect(() => {
        if (!song || !timeRef.current) return;
        timeRef.current.textContent = `${formatTime(player.time / rate)} / ${formatTime(song.duration / rate)}`;
    }, [song, rate]);

    const seekFromClientX = (clientX: number) => {
        if (!song || !progressRef.current) return;
        const bounds = progressRef.current.getBoundingClientRect();
        player.seek(Math.min(1, Math.max(0, (clientX - bounds.left) / bounds.width)) * song.duration);
    };

    return (
        <header className="console-bar fixed inset-x-0 top-0 z-30 border-b border-white/[0.08] bg-black/55 backdrop-blur-md">
            <nav
                aria-label="Controles del piano"
                className="flex min-h-14 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-2.5 py-1.5 sm:px-4"
            >
                <div className="flex min-w-0 items-center justify-between gap-1">
                    <Button
                        onClick={onOpenFile}
                        title={song ? "Cambiar archivo MIDI" : "Cargar archivo MIDI"}
                        className="max-w-[150px]"
                    >
                        <span className="truncate">{song ? song.title : "Cargar .mid"}</span>
                    </Button>
                    {song && (
                        <Button onClick={onCloseSong} title="Quitar archivo" className="!px-2 text-white/55">
                            <CloseIcon width={14} height={14} />
                        </Button>
                    )}
                    <span className="mx-1 hidden h-6 w-px shrink-0 bg-white/15 sm:block" aria-hidden="true" />
                    <Button onClick={onListen} active={!learnMode} title="Reproducir la canción normalmente">
                        Escuchar
                    </Button>
                    <Button onClick={onLearn} active={learnMode} title="Esperar cada nota hasta que la pulses">
                        Aprender
                    </Button>
                </div>

                {song && (
                    <div className="flex items-center justify-center gap-1">
                        <Button onClick={() => player.toggle()} title={playing ? "Pausa" : "Play"} className="!px-3">
                            {playing ? <PauseIcon width={15} height={15} /> : <PlayIcon width={15} height={15} />}
                        </Button>
                        <span
                            ref={timeRef}
                            className="min-w-[82px] text-center font-mono text-[11px] tabular-nums text-white/60"
                        >
                            {formatTime(player.time / rate)} / {formatTime(song.duration / rate)}
                        </span>
                        <div className="ml-1 flex items-center" role="group" aria-label="Velocidad">
                            {SPEEDS.map(speed => (
                                <Button
                                    key={speed}
                                    onClick={() => player.setRate(speed)}
                                    active={rate === speed}
                                    className="!px-2 font-mono text-[11px]"
                                >
                                    {speed}x
                                </Button>
                            ))}
                        </div>
                    </div>
                )}

                <div className="ml-auto flex items-center gap-1">
                    <span
                        className="inline-flex h-10 items-center gap-2 px-2 text-[11px] font-medium text-white/75"
                        title={midi.devices.length ? "Piano MIDI conectado" : "Sin piano MIDI conectado"}
                    >
                        <span
                            className={`h-2 w-2 rounded-full ${midi.devices.length ? "bg-emerald-400" : "bg-white/25"}`}
                            aria-hidden="true"
                        />
                        MIDI
                    </span>
                    <Button
                        onClick={onTogglePanel}
                        active={panelOpen}
                        title={panelOpen ? "Cerrar ajustes" : "Abrir ajustes"}
                        className="gap-2"
                    >
                        <SlidersIcon width={15} height={15} />
                        <span>Ajustes</span>
                    </Button>
                </div>
            </nav>
            {song && (
                <div
                    ref={progressRef}
                    role="slider"
                    aria-label="Progreso de la canción"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    tabIndex={0}
                    className="absolute inset-x-0 bottom-0 h-1 cursor-pointer"
                    onKeyDown={event => {
                        if (!song || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
                        event.preventDefault();
                        player.seek(player.time + (event.key === "ArrowRight" ? 5 : -5));
                    }}
                    onPointerDown={event => {
                        seekFromClientX(event.clientX);
                        const move = (pointer: PointerEvent) => seekFromClientX(pointer.clientX);
                        const up = () => {
                            window.removeEventListener("pointermove", move);
                            window.removeEventListener("pointerup", up);
                        };
                        window.addEventListener("pointermove", move);
                        window.addEventListener("pointerup", up);
                    }}
                >
                    <div className="absolute inset-x-0 bottom-0 h-0.5 bg-white/15" />
                    <div
                        ref={fillRef}
                        className="absolute inset-x-0 bottom-0 h-0.5 origin-left"
                        style={{ transform: "scaleX(0)", backgroundColor: ACCENT }}
                    />
                </div>
            )}
        </header>
    );
}

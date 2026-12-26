import { useEffect, useRef, useState, type ReactNode } from "react";
import type { MidiSnapshot } from "../input/webmidi";
import { formatTime } from "../lib/notes";
import { player } from "../player/player";
import type { Song } from "../player/song";
import type { Piano3DScene } from "../visual/Piano3DScene";
import { ATMOSPHERE_ACCENT, type AtmosphereId } from "../visual/themes";
import { CloseIcon, MusicIcon, PauseIcon, PlayIcon, SlidersIcon, WaitIcon } from "./icons";

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25] as const;

export type DockMode = "play" | "learn";

interface Props {
    zen: boolean;
    dimmed: boolean;
    songsOpen: boolean;
    onOpenSongs: () => void;
    panelOpen: boolean;
    onTogglePanel: () => void;
    midi: MidiSnapshot;
    sustain: boolean;
    onToggleSustain: () => void;
    atmosphere: AtmosphereId;
    song: Song | null;
    playing: boolean;
    rate: number;
    learnMode: boolean;
    scene: Piano3DScene | null;
    onModeChange: (mode: DockMode) => void;
    onCloseSong: () => void;
    onMidiClick: () => void;
    settingsPopover?: ReactNode;
}

export function TopBar({
    zen,
    dimmed,
    songsOpen,
    onOpenSongs,
    panelOpen,
    onTogglePanel,
    midi,
    sustain,
    onToggleSustain,
    atmosphere,
    song,
    playing,
    rate,
    learnMode,
    scene,
    onModeChange,
    onCloseSong,
    onMidiClick,
    settingsPopover,
}: Props) {
    const [speedOpen, setSpeedOpen] = useState(false);
    const speedRef = useRef<HTMLDivElement>(null);
    const progressRef = useRef<HTMLDivElement>(null);
    const fillRef = useRef<HTMLDivElement>(null);
    const thumbRef = useRef<HTMLSpanElement>(null);
    const curTimeRef = useRef<HTMLSpanElement>(null);
    const durTimeRef = useRef<HTMLSpanElement>(null);

    const activeMode: DockMode = song ? "learn" : "play";
    const accent = ATMOSPHERE_ACCENT[atmosphere];

    useEffect(() => {
        if (!scene) return;
        scene.onTime = time => {
            const currentSong = player.song;
            if (!currentSong) return;
            const pct = Math.min(1, Math.max(0, time / currentSong.duration));
            if (fillRef.current) {
                fillRef.current.style.width = `${(pct * 100).toFixed(2)}%`;
            }
            if (thumbRef.current) {
                thumbRef.current.style.left = `${(pct * 100).toFixed(2)}%`;
            }
            if (curTimeRef.current) {
                curTimeRef.current.textContent = formatTime(time / player.rate);
            }
            if (durTimeRef.current) {
                durTimeRef.current.textContent = formatTime(currentSong.duration / player.rate);
            }
        };
        return () => {
            scene.onTime = null;
        };
    }, [scene]);

    useEffect(() => {
        if (!song) {
            setSpeedOpen(false);
            return;
        }
        const pct = Math.min(1, Math.max(0, player.time / song.duration));
        if (fillRef.current) fillRef.current.style.width = `${(pct * 100).toFixed(2)}%`;
        if (thumbRef.current) thumbRef.current.style.left = `${(pct * 100).toFixed(2)}%`;
        if (curTimeRef.current) curTimeRef.current.textContent = formatTime(player.time / rate);
        if (durTimeRef.current) durTimeRef.current.textContent = formatTime(song.duration / rate);
    }, [song, rate]);

    useEffect(() => {
        if (!speedOpen) return;
        const onDown = (e: PointerEvent) => {
            if (speedRef.current && !speedRef.current.contains(e.target as Node)) {
                setSpeedOpen(false);
            }
        };
        const onKey = (e: KeyboardEvent) => {
            if (e.code === "Escape") setSpeedOpen(false);
        };
        window.addEventListener("pointerdown", onDown);
        window.addEventListener("keydown", onKey);
        return () => {
            window.removeEventListener("pointerdown", onDown);
            window.removeEventListener("keydown", onKey);
        };
    }, [speedOpen]);

    if (zen) return null;

    const seekFromClientX = (clientX: number) => {
        if (!song || !progressRef.current) return;
        const bounds = progressRef.current.getBoundingClientRect();
        player.seek(Math.min(1, Math.max(0, (clientX - bounds.left) / bounds.width)) * song.duration);
    };

    const hasMidi = midi.devices.length > 0;
    const midiTooltip = hasMidi
        ? midi.devices.map(d => d.name).join(" · ")
        : midi.supported
          ? "Sin piano MIDI (clic para escanear)"
          : "Web MIDI no disponible";

    const isDim = dimmed && !panelOpen && !songsOpen && !speedOpen;

    return (
        <header className="pointer-events-none fixed inset-x-0 top-[10px] z-30 flex justify-center px-3">
            {/* Single Unified Compact Glass Header (zero wrapper opacity/transform so backdrop-filter never glitches) */}
            <div className="pointer-events-auto relative max-w-[calc(100vw-20px)]">
                <div
                    className={`unified-dock flex flex-col ${
                        song ? "rounded-[22px]" : "rounded-full"
                    } ${isDim ? "is-dimmed" : ""}`}
                >
                    {/* Top Row: Primary Dock Controls */}
                    <nav
                        aria-label="Barra principal"
                        className="dock-content flex h-[44px] items-center justify-between gap-2 px-2.5"
                    >
                        {/* LEFT: Canciones Trigger + Truncatable Active Track Badge */}
                        <div className="flex min-w-0 items-center gap-1.5">
                            <button
                                type="button"
                                onClick={onOpenSongs}
                                aria-expanded={songsOpen}
                                title={song ? `Cambiar obra (${song.title})` : "Abrir catálogo y partituras"}
                                className={`hud-btn shrink-0 !px-2.5 ${songsOpen ? "is-active" : ""}`}
                            >
                                <MusicIcon width={13} height={13} className="shrink-0 opacity-85" />
                                <span>Canciones</span>
                            </button>

                            {song && (
                                <button
                                    type="button"
                                    onClick={onOpenSongs}
                                    title={`Obra activa: ${song.title}`}
                                    className="hidden min-w-0 max-w-[132px] cursor-pointer items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.045] px-2.5 py-0.5 text-left transition-colors hover:border-white/[0.16] hover:bg-white/[0.075] lg:inline-flex"
                                >
                                    <span
                                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                                        style={{
                                            backgroundColor: accent,
                                            boxShadow: playing ? `0 0 8px ${accent}` : "none",
                                        }}
                                        aria-hidden="true"
                                    />
                                    <span className="truncate text-[11px] font-medium text-white/86">
                                        {song.title}
                                    </span>
                                </button>
                            )}
                        </div>

                        <span className="hud-divider" aria-hidden="true" />

                        {/* CENTER: Primary Mode Switcher (Tocar · Aprender) */}
                        <div className="hud-seg shrink-0" role="group" aria-label="Modo de interpretación">
                            <button
                                type="button"
                                aria-pressed={activeMode === "play"}
                                onClick={() => onModeChange("play")}
                                className={`hud-seg-btn ${activeMode === "play" ? "is-active" : ""}`}
                            >
                                Tocar
                            </button>
                            <button
                                type="button"
                                aria-pressed={activeMode === "learn"}
                                onClick={() => onModeChange("learn")}
                                className={`hud-seg-btn ${activeMode === "learn" ? "is-active" : ""}`}
                            >
                                Aprender
                            </button>
                        </div>

                        <span className="hud-divider" aria-hidden="true" />

                        {/* RIGHT: Sustain · MIDI · Ajustes (strictly shrink-0 so Ajustes is never squished or clipped) */}
                        <div className="flex shrink-0 items-center gap-1">
                            <button
                                type="button"
                                aria-pressed={sustain}
                                onClick={onToggleSustain}
                                title="Pedal Sustain (Espacio / MIDI CC64)"
                                className={`hud-btn shrink-0 !px-2.5 ${sustain ? "is-active" : ""}`}
                            >
                                <span
                                    className="h-1.5 w-1.5 shrink-0 rounded-full transition-colors"
                                    style={{
                                        backgroundColor: sustain ? accent : "rgba(255,255,255,0.26)",
                                        boxShadow: sustain ? `0 0 8px ${accent}` : "none",
                                    }}
                                    aria-hidden="true"
                                />
                                <span className="hidden sm:inline">Sustain</span>
                            </button>

                            <button
                                type="button"
                                onClick={onMidiClick}
                                title={midiTooltip}
                                className="hud-btn shrink-0 !px-2"
                            >
                                <span
                                    className={`h-1.5 w-1.5 shrink-0 rounded-full transition-all ${
                                        hasMidi
                                            ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]"
                                            : midi.permission === "scanning"
                                              ? "animate-pulse bg-amber-300"
                                              : "bg-white/24"
                                    }`}
                                    aria-hidden="true"
                                />
                                <span className="font-mono text-[10.5px] tracking-[0.03em] text-white/64">MIDI</span>
                            </button>

                            <button
                                type="button"
                                aria-label="Ajustes"
                                aria-expanded={panelOpen}
                                onClick={onTogglePanel}
                                title="Ajustes (Tab para modo Zen)"
                                className={`hud-btn hud-icon-btn ${panelOpen ? "is-active" : ""}`}
                            >
                                <SlidersIcon width={14} height={14} className="shrink-0" />
                            </button>
                        </div>
                    </nav>

                    {/* Docked Transport Shelf — directly inside the unified header when a song is loaded */}
                    {song && (
                        <div
                            role="region"
                            aria-label="Transporte de canción"
                            className="dock-content flex h-[33px] items-center justify-between gap-2 border-t border-white/[0.07] px-2.5"
                        >
                            {/* Play / Pause */}
                            <button
                                type="button"
                                onClick={() => player.toggle()}
                                aria-label={playing ? "Pausar" : "Reproducir"}
                                title={playing ? "Pausar" : "Reproducir"}
                                className="hud-btn !h-6 !w-6 !min-w-6 !px-0"
                                style={
                                    playing
                                        ? {
                                              color: "#ffffff",
                                              backgroundColor: `${accent}28`,
                                              borderColor: `${accent}58`,
                                          }
                                        : undefined
                                }
                            >
                                {playing ? <PauseIcon width={10.5} height={10.5} /> : <PlayIcon width={10.5} height={10.5} />}
                            </button>

                            {/* Active-Fill Scrub Bar + Two-Tone Timestamp */}
                            <div className="flex min-w-0 flex-1 items-center gap-2.5 px-1">
                                <div
                                    ref={progressRef}
                                    role="slider"
                                    aria-label="Progreso"
                                    aria-valuemin={0}
                                    aria-valuemax={100}
                                    tabIndex={0}
                                    className="group relative flex h-5 min-w-[84px] flex-1 cursor-pointer items-center"
                                    onKeyDown={event => {
                                        if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
                                        event.preventDefault();
                                        player.seek(player.time + (event.key === "ArrowRight" ? 5 : -5));
                                    }}
                                    onPointerDown={event => {
                                        seekFromClientX(event.clientX);
                                        const move = (p: PointerEvent) => seekFromClientX(p.clientX);
                                        const up = () => {
                                            window.removeEventListener("pointermove", move);
                                            window.removeEventListener("pointerup", up);
                                        };
                                        window.addEventListener("pointermove", move);
                                        window.addEventListener("pointerup", up);
                                    }}
                                >
                                    <div className="relative h-[3.5px] w-full rounded-full bg-white/[0.12]">
                                        <div
                                            ref={fillRef}
                                            className="h-full rounded-full"
                                            style={{
                                                width: "0%",
                                                background: `linear-gradient(90deg, ${accent}aa 0%, ${accent} 100%)`,
                                                boxShadow: `0 0 8px ${accent}66`,
                                            }}
                                        />
                                        <span
                                            ref={thumbRef}
                                            aria-hidden="true"
                                            className="pointer-events-none absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 scale-75 rounded-full border border-white/90 bg-[#14151c] opacity-0 transition-all duration-150 group-hover:scale-100 group-hover:opacity-100"
                                            style={{
                                                left: "0%",
                                                boxShadow: `0 0 8px ${accent}`,
                                            }}
                                        />
                                    </div>
                                </div>

                                <span className="shrink-0 font-mono text-[10px] tabular-nums">
                                    <span ref={curTimeRef} className="text-white/82">
                                        {formatTime(player.time / rate)}
                                    </span>
                                    <span className="mx-0.5 text-white/28">/</span>
                                    <span ref={durTimeRef} className="text-white/42">
                                        {formatTime(song.duration / rate)}
                                    </span>
                                </span>
                            </div>

                            <span className="hud-divider !h-3" aria-hidden="true" />

                            {/* Speed Selector · Espera · Close */}
                            <div className="flex shrink-0 items-center gap-1">
                                <div ref={speedRef} className="relative">
                                    <button
                                        type="button"
                                        onClick={() => setSpeedOpen(v => !v)}
                                        aria-expanded={speedOpen}
                                        title="Velocidad de reproducción"
                                        className={`hud-btn !h-6 !px-2 font-mono text-[10px] ${rate !== 1 ? "is-active" : ""}`}
                                    >
                                        {rate}x
                                    </button>
                                    {speedOpen && (
                                        <div
                                            role="menu"
                                            aria-label="Velocidad"
                                            className="glass-dropdown absolute left-1/2 top-[calc(100%+8px)] z-50 flex -translate-x-1/2 items-center gap-0.5 rounded-full p-1"
                                        >
                                            {SPEEDS.map(sp => (
                                                <button
                                                    key={sp}
                                                    type="button"
                                                    onClick={() => {
                                                        player.setRate(sp);
                                                        setSpeedOpen(false);
                                                    }}
                                                    className={`h-6 rounded-full px-2.5 font-mono text-[10.5px] transition-colors cursor-pointer ${
                                                        rate === sp
                                                            ? "bg-white/16 text-white shadow-sm"
                                                            : "text-white/55 hover:bg-white/[0.06] hover:text-white"
                                                    }`}
                                                >
                                                    {sp}x
                                                </button>
                                            ))}
                                        </div>
                                    )}
                                </div>

                                <button
                                    type="button"
                                    aria-pressed={learnMode}
                                    onClick={() => player.toggleLearnMode()}
                                    title="Modo Espera: pausa en cada nota hasta tocarla"
                                    className={`hud-btn !h-6 !px-2.5 text-[10.5px] ${learnMode ? "is-active" : ""}`}
                                >
                                    <WaitIcon width={11} height={11} className="shrink-0" />
                                    <span>Espera</span>
                                </button>

                                <button
                                    type="button"
                                    onClick={onCloseSong}
                                    aria-label="Cerrar canción"
                                    title="Volver a Tocar"
                                    className="hud-btn !h-6 !w-6 !min-w-6 !px-0 text-white/42 hover:text-white"
                                >
                                    <CloseIcon width={11} height={11} className="shrink-0" />
                                </button>
                            </div>
                        </div>
                    )}
                </div>

                {settingsPopover}
            </div>
        </header>
    );
}

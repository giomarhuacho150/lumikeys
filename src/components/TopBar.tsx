import { memo, useEffect, useRef } from "react";
import { formatTime } from "../lib/notes";
import { player, type SongAudioSource } from "../player/player";
import type { Song } from "../player/song";
import type { Piano3DScene } from "../visual/Piano3DScene";
import type { AdaptivePalette } from "../visual/themes";
import {
    CloseIcon,
    EyeOffIcon,
    GearIcon,
    ImageIcon,
    MusicIcon,
    PauseIcon,
    PianoBrandIcon,
    PlayIcon,
    RestartIcon,
    SoundFadersIcon,
    WaitIcon,
} from "./icons";

export type ActiveMenu = "sound" | "wallpaper" | "settings" | null;

interface Props {
    zen: boolean;
    onEnterZen: () => void;
    songsOpen: boolean;
    onOpenSongs: () => void;
    activeMenu: ActiveMenu;
    onToggleMenu: (menu: Exclude<ActiveMenu, null>) => void;
    palette: AdaptivePalette;
    song: Song | null;
    playing: boolean;
    rate: number;
    learnMode: boolean;
    hasOriginalAudio: boolean;
    audioSource: SongAudioSource;
    onAudioSource: (source: SongAudioSource) => void;
    loopA: number | null;
    loopB: number | null;
    loopEnabled: boolean;
    scene: Piano3DScene | null;
    onCloseSong: () => void;
}

export const TopBar = memo(function TopBar({
    zen,
    onEnterZen,
    songsOpen,
    onOpenSongs,
    activeMenu,
    onToggleMenu,
    palette,
    song,
    playing,
    rate,
    learnMode,
    hasOriginalAudio,
    audioSource,
    onAudioSource,
    loopA,
    loopB,
    loopEnabled,
    scene,
    onCloseSong,
}: Props) {
    const progressRef = useRef<HTMLDivElement>(null);
    const fillRef = useRef<HTMLDivElement>(null);
    const thumbRef = useRef<HTMLSpanElement>(null);
    const curTimeRef = useRef<HTMLSpanElement>(null);
    const durTimeRef = useRef<HTMLSpanElement>(null);

    const accent = palette.accentHex;

    useEffect(() => {
        if (!scene) return;
        let lastPctPermille = -1;
        let lastCurStr = "";
        let lastDurStr = "";
        scene.onTime = time => {
            const currentSong = player.song;
            if (!currentSong) return;
            const dur = currentSong.duration;
            const pct = dur > 0 ? Math.min(1, Math.max(0, time / dur)) : 0;
            const pctPermille = Math.round(pct * 1000);
            if (pctPermille !== lastPctPermille) {
                lastPctPermille = pctPermille;
                if (fillRef.current) fillRef.current.style.transform = `scaleX(${(pctPermille / 1000).toFixed(4)})`;
                if (thumbRef.current) thumbRef.current.style.left = `${(pctPermille / 10).toFixed(1)}%`;
            }
            const curStr = formatTime(time / player.rate);
            if (curStr !== lastCurStr) {
                lastCurStr = curStr;
                if (curTimeRef.current) curTimeRef.current.textContent = curStr;
            }
            const durStr = formatTime(dur / player.rate);
            if (durStr !== lastDurStr) {
                lastDurStr = durStr;
                if (durTimeRef.current) durTimeRef.current.textContent = durStr;
            }
        };
        return () => {
            scene.onTime = null;
        };
    }, [scene]);

    useEffect(() => {
        if (!song) return;
        const pct = song.duration > 0 ? Math.min(1, Math.max(0, player.time / song.duration)) : 0;
        if (fillRef.current) fillRef.current.style.transform = `scaleX(${pct.toFixed(4)})`;
        if (thumbRef.current) thumbRef.current.style.left = `${(pct * 100).toFixed(1)}%`;
        if (curTimeRef.current) curTimeRef.current.textContent = formatTime(player.time / rate);
        if (durTimeRef.current) durTimeRef.current.textContent = formatTime(song.duration / rate);
    }, [song, rate]);

    const seekFromClientX = (clientX: number) => {
        if (!song || !progressRef.current) return;
        const bounds = progressRef.current.getBoundingClientRect();
        player.seek(Math.min(1, Math.max(0, (clientX - bounds.left) / bounds.width)) * song.duration);
    };

    const loopStartPct = song && loopA !== null ? Math.min(100, Math.max(0, (loopA / song.duration) * 100)) : null;
    const loopEndPct = song && loopB !== null ? Math.min(100, Math.max(0, (loopB / song.duration) * 100)) : null;

    return (
        <>
            <header className="pointer-events-none fixed inset-x-0 top-2.5 z-30 flex justify-center px-3">
            <nav
                aria-label="Barra principal"
                aria-hidden={zen || undefined}
                inert={zen}
                className={`klem-bar pointer-events-auto flex h-[44px] max-w-[calc(100vw-20px)] items-center gap-2 rounded-full pl-2 pr-1.5 ${zen ? "is-hidden" : ""}`}
            >
                {/* Brand */}
                <div className="flex shrink-0 items-center gap-2 pr-0.5">
                    <span className="klem-brand-icon">
                        <PianoBrandIcon width={15} height={15} />
                    </span>
                    <span className="text-[13.5px] font-semibold tracking-[-0.015em] text-[var(--klem-ink)]">
                        LumiKeys
                    </span>
                </div>

                {/* Crisp vertical divider right after the brand mark */}
                <span className="h-4 w-px shrink-0 bg-white/20" aria-hidden="true" />

                {/* Compact Inline Mini Player (only visible when a song is loaded) */}
                {song && (
                    <>
                        <div
                            role="region"
                            aria-label="Mini reproductor"
                            className={`klem-player-well min-w-0 ${
                                hasOriginalAudio
                                    ? "max-w-[356px] sm:min-w-[238px]"
                                    : "max-w-[320px] sm:min-w-[228px]"
                            }`}
                        >
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                <div className="flex items-center justify-between gap-2">
                                    <span
                                        className="truncate text-[11px] font-medium tracking-[-0.005em] text-[var(--klem-ink)]"
                                        title={song.title}
                                    >
                                        {song.title}
                                    </span>
                                    {rate !== 1 && (
                                        <span className="shrink-0 font-mono text-[9.5px] text-[var(--klem-ink-muted)]">
                                            {rate}x
                                        </span>
                                    )}
                                </div>

                                <div className="flex items-center gap-2">
                                    <div
                                        ref={progressRef}
                                        role="slider"
                                        aria-label="Progreso de canción"
                                        aria-valuemin={0}
                                        aria-valuemax={100}
                                        tabIndex={0}
                                        className="group relative flex h-3 min-w-[74px] flex-1 cursor-pointer items-center"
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
                                        <div className="relative h-[3.5px] w-full rounded-full bg-white/20">
                                            {loopStartPct !== null && loopEndPct !== null && loopEndPct > loopStartPct && (
                                                <div
                                                    className="pointer-events-none absolute inset-y-0 rounded-full"
                                                    style={{
                                                        left: `${loopStartPct}%`,
                                                        width: `${loopEndPct - loopStartPct}%`,
                                                        backgroundColor: loopEnabled ? `${accent}55` : `${accent}26`,
                                                    }}
                                                />
                                            )}
                                            <div
                                                ref={fillRef}
                                                className="h-full w-full origin-left rounded-full will-change-transform"
                                                style={{
                                                    transform: "scaleX(0)",
                                                    background: `linear-gradient(90deg, rgba(255,255,255,0.95), color-mix(in srgb, ${accent} 60%, #ffffff))`,
                                                    boxShadow: `0 0 8px color-mix(in srgb, ${accent} 40%, transparent)`,
                                                }}
                                            />
                                            <span
                                                ref={thumbRef}
                                                aria-hidden="true"
                                                className="pointer-events-none absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_1px_4px_rgba(0,0,0,0.35)] transition-transform duration-150 group-hover:scale-125"
                                                style={{ left: "0%" }}
                                            />
                                        </div>
                                    </div>

                                    <span className="shrink-0 font-mono text-[9.5px] tabular-nums text-[var(--klem-ink-muted)]">
                                        <span ref={curTimeRef} className="text-[var(--klem-ink-soft)]">
                                            {formatTime(player.time / rate)}
                                        </span>
                                        <span className="mx-0.5 opacity-60">/</span>
                                        <span ref={durTimeRef}>{formatTime(song.duration / rate)}</span>
                                    </span>
                                </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-1">
                                <button
                                    type="button"
                                    onClick={() => player.restart()}
                                    aria-label="Reiniciar canción"
                                    title="Reiniciar al principio (0:00)"
                                    className="klem-circle-btn"
                                >
                                    <RestartIcon width={11} height={11} />
                                </button>

                                <button
                                    type="button"
                                    onClick={() => player.toggle()}
                                    aria-label={playing ? "Pausar" : "Reproducir"}
                                    title={playing ? "Pausar" : "Reproducir"}
                                    className={`klem-circle-btn ${playing ? "is-active" : ""}`}
                                >
                                    {playing ? (
                                        <PauseIcon width={10} height={10} />
                                    ) : (
                                        <PlayIcon width={10} height={10} />
                                    )}
                                </button>

                                {hasOriginalAudio && (
                                    <button
                                        type="button"
                                        aria-pressed={audioSource === "original"}
                                        onClick={() =>
                                            onAudioSource(audioSource === "original" ? "piano" : "original")
                                        }
                                        title={
                                            audioSource === "original"
                                                ? "Audio: Pista original (clic para cambiar a Piano)"
                                                : "Audio: Piano sintetizado (clic para cambiar a Original)"
                                        }
                                        className={`klem-btn !h-[1.68rem] !rounded-full !px-2 text-[10px] ${
                                            audioSource === "original" ? "is-active" : ""
                                        }`}
                                    >
                                        {audioSource === "original" ? "Orig" : "Piano"}
                                    </button>
                                )}

                                <button
                                    type="button"
                                    aria-pressed={learnMode}
                                    onClick={() => player.toggleLearnMode()}
                                    title={
                                        learnMode
                                            ? "Modo Espera activo: pausa hasta pulsar la nota"
                                            : "Activar Modo Espera"
                                    }
                                    className={`klem-btn !h-[1.68rem] !rounded-full !px-2 text-[10.5px] ${learnMode ? "is-active" : ""}`}
                                >
                                    <WaitIcon width={11} height={11} className="shrink-0" />
                                    <span className="hidden lg:inline">Espera</span>
                                </button>

                                <button
                                    type="button"
                                    onClick={onCloseSong}
                                    aria-label="Cerrar canción"
                                    title="Cerrar canción"
                                    className="klem-btn-ghost h-6 w-6"
                                >
                                    <CloseIcon width={11} height={11} />
                                </button>
                            </div>
                        </div>
                        <span className="klem-divider" aria-hidden="true" />
                    </>
                )}

                {/* Clean Single-Row Action Pills: Canciones · Sonido · Fondo · Ajustes */}
                <div className="flex shrink-0 items-center gap-1.5">
                    <button
                        type="button"
                        onClick={onOpenSongs}
                        aria-expanded={songsOpen}
                        className={`klem-btn ${songsOpen ? "is-active" : ""}`}
                    >
                        <MusicIcon width={12.5} height={12.5} className="shrink-0 opacity-85" />
                        <span>Canciones</span>
                    </button>

                    <button
                        type="button"
                        onClick={() => onToggleMenu("sound")}
                        aria-expanded={activeMenu === "sound"}
                        className={`klem-btn ${activeMenu === "sound" ? "is-active" : ""}`}
                    >
                        <SoundFadersIcon width={12.5} height={12.5} className="shrink-0 opacity-85" />
                        <span>Sonido</span>
                    </button>

                    <button
                        type="button"
                        onClick={() => onToggleMenu("wallpaper")}
                        aria-expanded={activeMenu === "wallpaper"}
                        className={`klem-btn ${activeMenu === "wallpaper" ? "is-active" : ""}`}
                    >
                        <ImageIcon width={12.5} height={12.5} className="shrink-0 opacity-85" />
                        <span>Fondo</span>
                        <span className="hidden items-center -space-x-1 sm:inline-flex" aria-hidden="true">
                            <span
                                className="h-2.5 w-2.5 rounded-full border border-black/40"
                                style={{ backgroundColor: palette.leftHex }}
                            />
                            <span
                                className="h-2.5 w-2.5 rounded-full border border-black/40"
                                style={{ backgroundColor: palette.rightHex }}
                            />
                        </span>
                    </button>

                    <button
                        type="button"
                        onClick={() => onToggleMenu("settings")}
                        aria-expanded={activeMenu === "settings"}
                        className={`klem-btn ${activeMenu === "settings" ? "is-active" : ""}`}
                    >
                        <GearIcon width={12.5} height={12.5} className="shrink-0 opacity-85" />
                        <span>Ajustes</span>
                    </button>

                    <button
                        type="button"
                        onClick={onEnterZen}
                        aria-label="Ocultar barra (Alt+H)"
                        title="Ocultar barra (Alt+H)"
                        className="klem-btn-ghost ml-0.5 h-8 w-8"
                    >
                        <EyeOffIcon width={13} height={13} />
                    </button>
                </div>
            </nav>
        </header>
    </>
    );
});

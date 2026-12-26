import { useEffect, useRef } from "react";
import { formatTime } from "../lib/notes";
import { player } from "../player/player";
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
    loopA: number | null;
    loopB: number | null;
    loopEnabled: boolean;
    showCombo: boolean;
    hits: number;
    combo: number;
    maxCombo: number;
    accuracy: number;
    scene: Piano3DScene | null;
    onCloseSong: () => void;
}

export function TopBar({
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
    loopA,
    loopB,
    loopEnabled,
    showCombo,
    hits,
    combo,
    maxCombo,
    accuracy,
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
        scene.onTime = time => {
            const currentSong = player.song;
            if (!currentSong) return;
            const pct = Math.min(1, Math.max(0, time / currentSong.duration));
            if (fillRef.current) fillRef.current.style.width = `${(pct * 100).toFixed(2)}%`;
            if (thumbRef.current) thumbRef.current.style.left = `${(pct * 100).toFixed(2)}%`;
            if (curTimeRef.current) curTimeRef.current.textContent = formatTime(time / player.rate);
            if (durTimeRef.current) durTimeRef.current.textContent = formatTime(currentSong.duration / player.rate);
        };
        return () => {
            scene.onTime = null;
        };
    }, [scene]);

    useEffect(() => {
        if (!song) return;
        const pct = Math.min(1, Math.max(0, player.time / song.duration));
        if (fillRef.current) fillRef.current.style.width = `${(pct * 100).toFixed(2)}%`;
        if (thumbRef.current) thumbRef.current.style.left = `${(pct * 100).toFixed(2)}%`;
        if (curTimeRef.current) curTimeRef.current.textContent = formatTime(player.time / rate);
        if (durTimeRef.current) durTimeRef.current.textContent = formatTime(song.duration / rate);
    }, [song, rate]);

    if (zen) return null;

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
                className="klem-bar pointer-events-auto flex h-[44px] max-w-[calc(100vw-20px)] items-center gap-2 rounded-[15px] px-2.5"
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

                {/* Compact Inline Mini Player (only visible when a song is loaded) */}
                {song && (
                    <>
                        <span className="klem-divider hidden sm:block" aria-hidden="true" />
                        <div
                            role="region"
                            aria-label="Mini reproductor"
                            className="klem-player-well min-w-0 max-w-[320px] sm:min-w-[228px]"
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
                                        <div className="relative h-[3.5px] w-full rounded-full bg-white/[0.14]">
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
                                                className="h-full rounded-full"
                                                style={{ width: "0%", backgroundColor: accent }}
                                            />
                                            <span
                                                ref={thumbRef}
                                                aria-hidden="true"
                                                className="pointer-events-none absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white bg-[var(--lumi-accent)] transition-transform duration-150 group-hover:scale-125"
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
                    </>
                )}

                <span className="klem-divider" aria-hidden="true" />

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
                        aria-label="Modo Zen"
                        title="Zen (Alt+H)"
                        className="klem-btn-ghost h-7 w-7"
                    >
                        <EyeOffIcon width={13} height={13} />
                    </button>
                </div>
            </nav>
        </header>

        {/* Tasteful calm smoked-glass combo/hits pill (upper-right, below top bar, never blocking piano) */}
        {showCombo && song && hits > 0 && (
            <div
                role="status"
                aria-live="polite"
                aria-label={`Racha ${combo}, ${hits} aciertos, ${accuracy}% precisión`}
                title={`Racha máx. ×${maxCombo}`}
                className="klem-combo-pill pointer-events-none fixed right-3.5 top-[62px] z-20 flex h-[34px] items-center gap-2.5 rounded-full px-3"
            >
                <span
                    key={combo > 0 ? `c-${combo}` : "c-0"}
                    className={`font-mono text-[13.5px] font-semibold tracking-[-0.02em] tabular-nums ${combo > 0 ? "klem-combo-pop" : ""}`}
                    style={{
                        color: combo > 0 ? accent : "var(--klem-ink-muted)",
                        textShadow:
                            combo >= 15
                                ? `0 0 12px color-mix(in srgb, ${accent} 48%, transparent)`
                                : undefined,
                    }}
                >
                    ×{combo}
                </span>

                <span className="klem-divider !h-3.5" aria-hidden="true" />

                <span className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
                    <span className="text-[var(--klem-ink-soft)]">
                        {hits}{" "}
                        <span className="text-[10px] font-normal text-[var(--klem-ink-muted)]">
                            {hits === 1 ? "hit" : "hits"}
                        </span>
                    </span>
                    <span className="text-[var(--klem-ink-muted)]">·</span>
                    <span className="text-[var(--klem-ink-soft)]">{accuracy}%</span>
                </span>
            </div>
        )}
    </>
    );
}

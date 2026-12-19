import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { MidiSnapshot } from "../input/webmidi";
import { formatTime } from "../lib/notes";
import { player } from "../player/player";
import type { Song } from "../player/song";
import type { Piano3DScene } from "../visual/Piano3DScene";
import { PALETTES, type PaletteId } from "../visual/themes";
import { CloseIcon, PauseIcon, PlayIcon, SlidersIcon } from "./icons";

const SPEEDS = [0.5, 0.75, 1, 1.25] as const;
const AUTO_HIDE_MS = 2500;

const rateLabel = (r: number) => (r === 1 ? "1x" : `${r}x`);

interface Props {
    panelOpen: boolean;
    onTogglePanel: () => void;
    palette: PaletteId;
    midi: MidiSnapshot;
    song: Song | null;
    playing: boolean;
    rate: number;
    learnMode: boolean;
    scene: Piano3DScene | null;
    onOpenFile: () => void;
    onCloseSong: () => void;
}

function Ctl({
    children,
    onClick,
    active,
    title,
    className = "",
    style,
}: {
    children: ReactNode;
    onClick: () => void;
    active?: boolean;
    title?: string;
    className?: string;
    style?: CSSProperties;
}) {
    return (
        <button
            type="button"
            title={title}
            aria-pressed={active}
            className={`console-btn ${active ? "is-active" : ""} ${className}`}
            style={style}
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
    panelOpen,
    onTogglePanel,
    palette,
    midi,
    song,
    playing,
    rate,
    learnMode,
    scene,
    onOpenFile,
    onCloseSong,
}: Props) {
    const [visible, setVisible] = useState(true);
    const barRef = useRef<HTMLDivElement>(null);
    const fillRef = useRef<HTMLDivElement>(null);
    const timeRef = useRef<HTMLSpanElement>(null);
    const hideTimerRef = useRef<number | null>(null);
    const panelOpenRef = useRef(panelOpen);
    panelOpenRef.current = panelOpen;
    const pal = PALETTES[palette];

    const clearHide = useCallback(() => {
        if (hideTimerRef.current !== null) {
            window.clearTimeout(hideTimerRef.current);
            hideTimerRef.current = null;
        }
    }, []);

    const scheduleHide = useCallback(() => {
        clearHide();
        if (panelOpenRef.current) return;
        hideTimerRef.current = window.setTimeout(() => {
            if (!panelOpenRef.current) setVisible(false);
        }, AUTO_HIDE_MS);
    }, [clearHide]);

    const reveal = useCallback(() => {
        setVisible(true);
        scheduleHide();
    }, [scheduleHide]);

    // Auto-ocultado tras 2.5 s de inactividad, solo si el panel lateral está cerrado.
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
            clearHide();
        };
    }, [reveal, scheduleHide, clearHide]);

    // El panel abierto mantiene la barra fija y visible; al cerrarlo se reprograma el ocultado.
    useEffect(() => {
        if (panelOpen) {
            setVisible(true);
            clearHide();
        } else {
            scheduleHide();
        }
    }, [panelOpen, scheduleHide, clearHide]);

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

    // Actualiza el total mostrado de inmediato al cambiar la velocidad.
    useEffect(() => {
        if (!song || !timeRef.current) return;
        timeRef.current.textContent = `${formatTime(player.time / rate)} / ${formatTime(song.duration / rate)}`;
    }, [song, rate]);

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

    const learnStyle: CSSProperties | undefined = learnMode
        ? {
              color: pal.uiBright,
              backgroundColor: `${pal.ui}1f`,
              boxShadow: `inset 0 -2px 0 ${pal.ui}`,
              textShadow: `0 0 12px ${pal.ui}99`,
          }
        : undefined;

    const studioStyle: CSSProperties | undefined = panelOpen
        ? {
              color: pal.uiBright,
              backgroundColor: `${pal.ui}14`,
          }
        : undefined;

    return (
        <header
            className={`console-bar fixed inset-x-0 top-0 z-30 border-b border-white/[0.07] bg-black/45 backdrop-blur-md ${
                visible ? "is-visible" : "is-hidden"
            }`}
        >
            <nav
                aria-label="Controles del piano"
                className="grid h-9 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 px-2 text-[11.5px] sm:px-4"
            >
                <div className="flex min-w-0 items-center gap-0.5">
                    <Ctl onClick={act(onOpenFile)} title="Cargar archivo .mid (o arrástralo a la pantalla)">
                        Cargar .mid
                    </Ctl>
                    {song && (
                        <>
                            <span
                                className="min-w-0 max-w-[76px] truncate pl-1 text-[10.5px] text-white/45 sm:max-w-[150px]"
                                title={song.title}
                            >
                                {song.title}
                            </span>
                            <Ctl
                                onClick={act(onCloseSong)}
                                title="Cerrar canción"
                                className="!px-1.5 text-white/35"
                            >
                                <CloseIcon width={10} height={10} />
                            </Ctl>
                        </>
                    )}
                    <span className="mx-1.5 h-4 w-px shrink-0 bg-white/20" aria-hidden="true" />
                    <Ctl
                        onClick={act(() => player.toggleLearnMode())}
                        active={learnMode}
                        title="Modo Aprender: la canción espera a que toques cada nota"
                        className="learn-btn"
                        style={learnStyle}
                    >
                        Aprender
                    </Ctl>
                    <span className="mx-1 hidden h-3 w-px shrink-0 bg-white/10 sm:inline-block" aria-hidden="true" />
                    <button
                        type="button"
                        onClick={act(onTogglePanel)}
                        title={hasMidi ? "Piano real conectado" : "Conectar piano USB en Estudio"}
                        className="console-btn inline-flex items-center gap-1.5 !px-2 text-[10px] uppercase tracking-[0.14em]"
                    >
                        <span
                            className={`h-[5px] w-[5px] rounded-full ${
                                hasMidi
                                    ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]"
                                    : "bg-white/20"
                            }`}
                            aria-hidden="true"
                        />
                        MIDI
                    </button>
                </div>

                <div className="flex items-center justify-center gap-0.5">
                    {song && (
                        <>
                            <Ctl onClick={act(() => player.toggle())} title={playing ? "Pausar" : "Reproducir"}>
                                {playing ? <PauseIcon width={11} height={11} /> : <PlayIcon width={11} height={11} />}
                            </Ctl>
                            <span
                                ref={timeRef}
                                className="shrink-0 px-1.5 font-mono text-[10.5px] tabular-nums text-white/50"
                            >
                                {formatTime(player.time / rate)} / {formatTime(song.duration / rate)}
                            </span>
                            <span className="h-3 w-px bg-white/10" aria-hidden="true" />
                            <Ctl
                                onClick={act(() =>
                                    player.setRate(
                                        SPEEDS[(SPEEDS.indexOf(rate as (typeof SPEEDS)[number]) + 1) % SPEEDS.length],
                                    ),
                                )}
                                title="Velocidad de reproducción (0.5x–1.25x)"
                                className="font-mono"
                            >
                                {rateLabel(rate)}
                            </Ctl>
                        </>
                    )}
                </div>

                <div className="flex items-center justify-end">
                    <Ctl
                        onClick={act(onTogglePanel)}
                        active={panelOpen}
                        title={panelOpen ? "Cerrar panel de estudio" : "Abrir panel de estudio"}
                        className="gap-1.5"
                        style={studioStyle}
                    >
                        <SlidersIcon width={13} height={13} />
                        <span>Estudio</span>
                    </Ctl>
                </div>
            </nav>

            {song && (
                <div
                    ref={barRef}
                    role="slider"
                    aria-label="Progreso de la canción"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    tabIndex={-1}
                    className="absolute inset-x-0 bottom-0 h-2 cursor-pointer"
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
                    <div className="absolute inset-x-0 bottom-0 h-[2px] bg-white/[0.07]" />
                    <div
                        ref={fillRef}
                        className="absolute inset-x-0 bottom-0 h-[2px] origin-left"
                        style={{ transform: "scaleX(0)", backgroundColor: pal.ui }}
                    />
                </div>
            )}
        </header>
    );
}

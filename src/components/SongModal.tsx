import { memo, useEffect, useState, type DragEvent } from "react";
import {
    isAudioLikeFile,
    type PianoProBackend,
    type TranscriptionEngineChoice,
    type TranscriptionSensitivity,
    type TranscriptionStage,
} from "../lib/audioToMidi";
import { BUILTIN_DEMO_ITEMS, loadDemoCatalog, type DemoCatalogItem } from "../player/demos";
import type { Song } from "../player/song";
import { countVirtualPianoNotes } from "../player/virtualPiano";
import type { AdaptivePalette } from "../visual/themes";
import {
    AudioWaveIcon,
    CloseIcon,
    DownloadIcon,
    KeyboardTextIcon,
    MusicIcon,
    PlayIcon,
    RefreshIcon,
    TrashIcon,
    UploadIcon,
} from "./icons";

export type SongModalTab = "demos" | "midi" | "vp";

const ENGINE_OPTIONS: readonly [TranscriptionEngineChoice, string][] = [
    ["piano-pro", "IA Pro (Piano)"],
    ["basic-pitch", "IA Rápida"],
];

const SENSITIVITY_OPTIONS: readonly [TranscriptionSensitivity, string][] = [
    ["low", "Baja"],
    ["medium", "Media"],
    ["high", "Alta"],
];

interface Props {
    open: boolean;
    onClose: () => void;
    palette: AdaptivePalette;
    activeSong: Song | null;
    extractedSongs: readonly Song[];
    learnMode: boolean;
    onToggleLearnMode: () => void;
    onSelectDemo: (demoId: string, withWait: boolean) => void;
    onSelectExtractedSong: (song: Song, withWait: boolean) => void;
    onRemoveExtractedSong: (songId: string) => void;
    onDownloadMidi: (song: Song) => void;
    onPickMidiFile: () => void;
    onDropMidiFile: (file: File) => void;
    onPickAudioVideoFile: () => void;
    onDropAudioVideoFile: (file: File) => void;
    audioEngine: TranscriptionEngineChoice;
    onAudioEngine: (e: TranscriptionEngineChoice) => void;
    audioSensitivity: TranscriptionSensitivity;
    onAudioSensitivity: (s: TranscriptionSensitivity) => void;
    audioAnalyzing: boolean;
    audioStage: TranscriptionStage;
    audioProgress: number;
    audioBackend: PianoProBackend | null;
    audioError: string | null;
    onSubmitVirtualPiano: (notation: string, withWait: boolean) => void;
}

const VP_SAMPLE = "wro p ya d qsr a se d ro";

export const SongModal = memo(function SongModal({
    open,
    onClose,
    palette,
    activeSong,
    extractedSongs,
    learnMode,
    onToggleLearnMode,
    onSelectDemo,
    onSelectExtractedSong,
    onRemoveExtractedSong,
    onDownloadMidi,
    onPickMidiFile,
    onDropMidiFile,
    onPickAudioVideoFile,
    onDropAudioVideoFile,
    audioEngine,
    onAudioEngine,
    audioSensitivity,
    onAudioSensitivity,
    audioAnalyzing,
    audioStage,
    audioProgress,
    audioBackend,
    audioError,
    onSubmitVirtualPiano,
}: Props) {
    const [tab, setTab] = useState<SongModalTab>("demos");
    const [demos, setDemos] = useState<readonly DemoCatalogItem[]>(BUILTIN_DEMO_ITEMS);
    const [vpText, setVpText] = useState("");
    const [dropHover, setDropHover] = useState(false);

    useEffect(() => {
        let cancelled = false;
        void loadDemoCatalog().then(items => {
            if (!cancelled) setDemos(items);
        });
        return () => {
            cancelled = true;
        };
    }, []);

    useEffect(() => {
        if (!open) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.code === "Escape") {
                e.preventDefault();
                onClose();
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [open, onClose]);

    if (!open) return null;

    const accent = palette.accentHex;
    const detectedNotes = countVirtualPianoNotes(vpText);

    const handleLocalDrop = (e: DragEvent<HTMLDivElement>) => {
        e.preventDefault();
        e.stopPropagation();
        setDropHover(false);
        const files = Array.from(e.dataTransfer.files ?? []);
        const midiFile = files.find(f => /\.(mid|midi)$/i.test(f.name));
        if (midiFile) {
            onDropMidiFile(midiFile);
            onClose();
            return;
        }
        const mediaFile = files.find(
            f => isAudioLikeFile(f) || f.type.startsWith("video/") || /\.(mp4|webm|mov|m4v)$/i.test(f.name),
        );
        if (mediaFile) {
            onDropAudioVideoFile(mediaFile);
            return;
        }
        if (files[0]) {
            onDropMidiFile(files[0]);
            onClose();
        }
    };

    const progressPct = Math.round(Math.max(0, Math.min(1, audioProgress)) * 100);
    const latestExtracted = extractedSongs[0] ?? null;
    const backendBadge =
        audioEngine === "piano-pro" && audioBackend
            ? audioBackend === "webgpu"
                ? "WebGPU"
                : "WASM"
            : null;

    const progressLabel = (() => {
        if (audioStage === "downloading-model") {
            return progressPct > 0 && progressPct < 100
                ? `Descargando IA Pro (${progressPct}%)…`
                : "Descargando IA Pro (40 MB, solo 1 vez)…";
        }
        if (audioStage === "preparing-spectrogram") {
            return "Preparando espectrograma…";
        }
        if (audioStage === "loading-ai") {
            return "Cargando IA local…";
        }
        if (audioStage === "fallback-dsp") {
            return `Analizando audio (${progressPct}%)…`;
        }
        return audioEngine === "piano-pro"
            ? `Transcribiendo piano (${progressPct}%)…`
            : `Transcribiendo notas (${progressPct}%)…`;
    })();

    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-label="Canciones"
            className="klem-backdrop fixed inset-0 z-50 flex items-start justify-center px-3 pt-[62px]"
            onPointerDown={e => {
                if (e.target === e.currentTarget) onClose();
            }}
        >
            <div className="klem-modal w-full max-w-[456px] overflow-hidden rounded-[22px]">
                {/* Header & 3-Tab Switcher */}
                <div className="klem-hairline flex items-center justify-between gap-2 border-b px-3.5 py-2.5">
                    <div className="klem-seg grid-cols-3" role="tablist" aria-label="Canciones">
                        <button
                            type="button"
                            role="tab"
                            aria-selected={tab === "demos"}
                            onClick={() => setTab("demos")}
                            className={`klem-seg-opt !px-3 ${tab === "demos" ? "is-active" : ""}`}
                        >
                            <MusicIcon width={12} height={12} />
                            <span>Demos</span>
                        </button>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={tab === "midi"}
                            onClick={() => setTab("midi")}
                            className={`klem-seg-opt !px-2.5 ${tab === "midi" ? "is-active" : ""}`}
                        >
                            <UploadIcon width={12} height={12} />
                            <span>.mid / Audio</span>
                        </button>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={tab === "vp"}
                            onClick={() => setTab("vp")}
                            className={`klem-seg-opt !px-3 ${tab === "vp" ? "is-active" : ""}`}
                        >
                            <KeyboardTextIcon width={12} height={12} />
                            <span>VirtualPiano</span>
                        </button>
                    </div>

                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Cerrar"
                        className="klem-btn-ghost h-7 w-7"
                    >
                        <CloseIcon width={13} height={13} />
                    </button>
                </div>

                {/* Tab 1: Session extracted songs + Real .mid demos */}
                {tab === "demos" && (
                    <div className="studio-scroll max-h-[54dvh] space-y-1 overflow-y-auto p-2.5">
                        {extractedSongs.length > 0 && (
                            <div className="mb-1.5 space-y-1 pb-1.5 border-b border-white/15">
                                <div className="px-2.5 pt-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--klem-ink-muted)]">
                                    Extraídas en esta sesión
                                </div>
                                {extractedSongs.map(s => {
                                    const isCurrent = activeSong?.id === s.id;
                                    return (
                                        <div
                                            key={s.id}
                                            className="flex items-center justify-between gap-2 rounded-[14px] border px-2.5 py-1.5 transition-colors hover:bg-white/10"
                                            style={{
                                                background: isCurrent ? "rgba(255, 255, 255, 0.2)" : undefined,
                                                borderColor: isCurrent ? "rgba(255, 255, 255, 0.4)" : "transparent",
                                            }}
                                        >
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    onSelectExtractedSong(s, learnMode);
                                                    onClose();
                                                }}
                                                className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
                                            >
                                                <span className={`klem-circle-btn !h-7 !w-7 ${isCurrent ? "is-active" : ""}`}>
                                                    <PlayIcon width={10.5} height={10.5} />
                                                </span>
                                                <span className="flex min-w-0 flex-col">
                                                    <span className="truncate text-[12.5px] font-medium text-[var(--klem-ink)]">
                                                        {s.title}
                                                    </span>
                                                    <span className="truncate text-[10.5px] text-[var(--klem-ink-muted)]">
                                                        {s.notes.length} notas · audio
                                                    </span>
                                                </span>
                                            </button>
                                            <div className="flex shrink-0 items-center gap-1">
                                                <button
                                                    type="button"
                                                    onClick={() => onDownloadMidi(s)}
                                                    title="Descargar .mid"
                                                    aria-label={`Descargar ${s.title} como .mid`}
                                                    className="klem-btn !h-7 !px-2.5 text-[10.5px]"
                                                >
                                                    <DownloadIcon width={11} height={11} />
                                                    <span>.mid</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => onRemoveExtractedSong(s.id)}
                                                    title="Eliminar de esta sesión"
                                                    aria-label={`Eliminar ${s.title}`}
                                                    className="klem-btn-ghost h-7 w-7"
                                                >
                                                    <TrashIcon width={11.5} height={11.5} />
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}

                        {demos.map(d => {
                            const isCurrent = activeSong?.id === d.id;
                            return (
                                <button
                                    key={d.id}
                                    type="button"
                                    onClick={() => {
                                        onSelectDemo(d.id, learnMode);
                                        onClose();
                                    }}
                                    className="group flex w-full cursor-pointer items-center justify-between gap-3 rounded-[14px] border px-3 py-2 text-left transition-colors hover:bg-white/10"
                                    style={{
                                        background: isCurrent ? "rgba(255, 255, 255, 0.2)" : undefined,
                                        borderColor: isCurrent ? "rgba(255, 255, 255, 0.4)" : "transparent",
                                    }}
                                >
                                    <span className="flex min-w-0 items-center gap-3">
                                        <span className={`klem-circle-btn !h-7 !w-7 ${isCurrent ? "is-active" : ""}`}>
                                            <PlayIcon width={10.5} height={10.5} />
                                        </span>
                                        <span className="flex min-w-0 flex-col">
                                            <span className="truncate text-[12.5px] font-medium text-[var(--klem-ink)]">
                                                {d.title}
                                            </span>
                                            {d.composer && (
                                                <span className="truncate text-[10.5px] text-[var(--klem-ink-muted)]">
                                                    {d.composer}
                                                </span>
                                            )}
                                        </span>
                                    </span>
                                    <span className="shrink-0 font-mono text-[10.5px] text-[var(--klem-ink-muted)]">
                                        {d.badge}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                )}

                {/* Tab 2: .mid Upload + Experimental Audio / Video to Notes Importer */}
                {tab === "midi" && (
                    <div className="space-y-3 p-3.5">
                        <div
                            onDragOver={e => {
                                e.preventDefault();
                                setDropHover(true);
                            }}
                            onDragLeave={() => setDropHover(false)}
                            onDrop={handleLocalDrop}
                            onClick={() => {
                                onPickMidiFile();
                                onClose();
                            }}
                            role="button"
                            tabIndex={0}
                            onKeyDown={e => {
                                if (e.key === "Enter" || e.key === " ") {
                                    e.preventDefault();
                                    onPickMidiFile();
                                    onClose();
                                }
                            }}
                            className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border border-dashed px-5 py-5 text-center transition-colors"
                            style={{
                                borderColor: dropHover ? accent : "rgba(255, 255, 255, 0.30)",
                                background: dropHover ? "rgba(255, 255, 255, 0.14)" : "rgba(10, 18, 28, 0.20)",
                            }}
                        >
                            <span className={`klem-circle-btn !h-8 !w-8 ${dropHover ? "is-active" : ""}`}>
                                <UploadIcon width={14} height={14} />
                            </span>
                            <p className="text-[12.5px] font-medium text-[var(--klem-ink)]">
                                Elegir o soltar archivo .mid
                            </p>
                        </div>

                        {/* Audio / Video to Notes section (IA Pro Solo Piano + IA Rápida) */}
                        <div className="klem-tray space-y-2.5 p-3">
                            <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5">
                                    <span className="klem-label">Motor</span>
                                    {backendBadge && (
                                        <span className="rounded-full border border-white/24 bg-white/12 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wider text-white/90">
                                            {backendBadge}
                                        </span>
                                    )}
                                </div>
                                <div className="klem-seg w-[224px] grid-cols-2" role="group" aria-label="Motor de IA">
                                    {ENGINE_OPTIONS.map(([id, label]) => (
                                        <button
                                            key={id}
                                            type="button"
                                            disabled={audioAnalyzing}
                                            aria-pressed={audioEngine === id}
                                            onClick={() => onAudioEngine(id)}
                                            className={`klem-seg-opt !h-[1.58rem] !px-1.5 text-[10.5px] disabled:opacity-50 ${audioEngine === id ? "is-active" : ""}`}
                                        >
                                            {label}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            <div className="flex items-center justify-between gap-2">
                                <span className="klem-label">Sensibilidad</span>
                                <div className="klem-seg w-[224px] grid-cols-3" role="group" aria-label="Sensibilidad">
                                    {SENSITIVITY_OPTIONS.map(([id, label]) => (
                                        <button
                                            key={id}
                                            type="button"
                                            disabled={audioAnalyzing}
                                            aria-pressed={audioSensitivity === id}
                                            onClick={() => onAudioSensitivity(id)}
                                            className={`klem-seg-opt !h-[1.58rem] !px-1.5 text-[10.5px] disabled:opacity-50 ${audioSensitivity === id ? "is-active" : ""}`}
                                        >
                                            {label}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            <button
                                type="button"
                                disabled={audioAnalyzing}
                                onClick={onPickAudioVideoFile}
                                className={`klem-btn !h-9 w-full justify-center text-[12px] disabled:pointer-events-none ${audioAnalyzing ? "is-active" : ""}`}
                            >
                                {audioAnalyzing ? (
                                    <>
                                        <RefreshIcon width={13} height={13} className="shrink-0 animate-spin" />
                                        <span className="truncate">{progressLabel}</span>
                                        {backendBadge && (
                                            <span className="shrink-0 rounded-full border border-white/30 bg-white/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wide text-white">
                                                {backendBadge}
                                            </span>
                                        )}
                                    </>
                                ) : (
                                    <>
                                        <AudioWaveIcon width={13.5} height={13.5} />
                                        <span>Extraer de audio / vídeo</span>
                                    </>
                                )}
                            </button>

                            <p className="text-[10.5px] leading-snug text-white/75">
                                {audioEngine === "piano-pro"
                                    ? "IA Pro (ByteDance MAESTRO): máxima precisión en piano solo. Se guarda en caché local tras la primera carga."
                                    : "IA Rápida (Basic Pitch): ultraligera para dispositivos con poca RAM o melodías que no son solo piano."}
                            </p>

                            {audioError && (
                                <p role="alert" className="klem-inline-error">
                                    {audioError}
                                </p>
                            )}

                            {latestExtracted && !audioAnalyzing && (
                                <div className="flex items-center justify-between gap-2 border-t border-white/14 pt-2">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            onSelectExtractedSong(latestExtracted, learnMode);
                                            onClose();
                                        }}
                                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                                    >
                                        <span className="klem-circle-btn !h-6 !w-6">
                                            <PlayIcon width={9} height={9} />
                                        </span>
                                        <span className="truncate text-[11px] font-medium text-[var(--klem-ink)]">
                                            {latestExtracted.title}
                                        </span>
                                        <span className="shrink-0 font-mono text-[10px] text-[var(--klem-ink-muted)]">
                                            {latestExtracted.notes.length} notas
                                        </span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => onDownloadMidi(latestExtracted)}
                                        className="klem-btn !h-6.5 !px-2.5 text-[10.5px]"
                                    >
                                        <DownloadIcon width={10.5} height={10.5} />
                                        <span>Descargar .mid</span>
                                    </button>
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {/* Tab 3: VirtualPiano */}
                {tab === "vp" && (
                    <div className="space-y-3 p-3.5">
                        <textarea
                            rows={4}
                            autoFocus
                            value={vpText}
                            onChange={e => setVpText(e.target.value)}
                            onKeyDown={e => {
                                if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && detectedNotes > 0) {
                                    e.preventDefault();
                                    onSubmitVirtualPiano(vpText, learnMode);
                                    onClose();
                                }
                            }}
                            placeholder="wro p ya d qsr a se d ro   ·   [etu]"
                            spellCheck={false}
                            className="klem-textarea studio-scroll w-full resize-none rounded-[12px] px-3 py-2.5 font-mono text-[12px] leading-relaxed"
                        />

                        <div className="flex items-center justify-between gap-2">
                            {vpText.trim().length === 0 ? (
                                <button
                                    type="button"
                                    onClick={() => setVpText(VP_SAMPLE)}
                                    className="klem-btn !h-7 !px-2.5 text-[11px]"
                                >
                                    Ejemplo
                                </button>
                            ) : (
                                <span className="font-mono text-[10.5px] text-[var(--klem-ink-muted)]">
                                    {detectedNotes} {detectedNotes === 1 ? "nota" : "notas"}
                                </span>
                            )}

                            <button
                                type="button"
                                disabled={detectedNotes === 0}
                                onClick={() => {
                                    onSubmitVirtualPiano(vpText, learnMode);
                                    onClose();
                                }}
                                className="klem-cta !h-7.5 !px-3.5 disabled:pointer-events-none disabled:opacity-35"
                            >
                                <PlayIcon width={10.5} height={10.5} />
                                <span>Tocar</span>
                            </button>
                        </div>
                    </div>
                )}

                {/* Single clean Modo Espera toggle in modal footer */}
                <div className="klem-hairline flex items-center justify-between border-t px-4 py-2.5">
                    <span className="klem-label">Modo Espera</span>
                    <button
                        type="button"
                        role="switch"
                        aria-checked={learnMode}
                        aria-label="Modo Espera"
                        onClick={onToggleLearnMode}
                        className="klem-switch"
                    >
                        <span className="klem-switch-thumb" />
                    </button>
                </div>
            </div>
        </div>
    );
});

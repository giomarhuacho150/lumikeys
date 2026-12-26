import { useEffect, useState, type DragEvent } from "react";
import { BUILTIN_DEMO_ITEMS, loadDemoCatalog, type DemoCatalogItem } from "../player/demos";
import type { Song } from "../player/song";
import { countVirtualPianoNotes } from "../player/virtualPiano";
import type { AdaptivePalette } from "../visual/themes";
import { CloseIcon, KeyboardTextIcon, MusicIcon, PlayIcon, UploadIcon } from "./icons";

export type SongModalTab = "demos" | "midi" | "vp";

interface Props {
    open: boolean;
    onClose: () => void;
    palette: AdaptivePalette;
    activeSong: Song | null;
    learnMode: boolean;
    onToggleLearnMode: () => void;
    onSelectDemo: (demoId: string, withWait: boolean) => void;
    onPickMidiFile: () => void;
    onDropMidiFile: (file: File) => void;
    onSubmitVirtualPiano: (notation: string, withWait: boolean) => void;
}

const VP_SAMPLE = "wro p ya d qsr a se d ro";

export function SongModal({
    open,
    onClose,
    palette,
    activeSong,
    learnMode,
    onToggleLearnMode,
    onSelectDemo,
    onPickMidiFile,
    onDropMidiFile,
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
        const target = files.find(f => /\.(mid|midi)$/i.test(f.name)) ?? files[0];
        if (target) {
            onDropMidiFile(target);
            onClose();
        }
    };

    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-label="Canciones"
            className="klem-backdrop fixed inset-0 z-50 flex items-start justify-center px-4 pt-[10dvh]"
            onPointerDown={e => {
                if (e.target === e.currentTarget) onClose();
            }}
        >
            <div className="klem-modal w-full max-w-[456px] overflow-hidden rounded-[18px]">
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
                            className={`klem-seg-opt !px-3 ${tab === "midi" ? "is-active" : ""}`}
                        >
                            <UploadIcon width={12} height={12} />
                            <span>.mid</span>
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

                {/* Tab 1: Real .mid demos from public/demos/manifest.json + built-in fallback */}
                {tab === "demos" && (
                    <div className="studio-scroll max-h-[54dvh] space-y-1 overflow-y-auto p-2.5">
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
                                    className="group flex w-full cursor-pointer items-center justify-between gap-3 rounded-[12px] px-3 py-2 text-left transition-colors hover:bg-white/[0.055]"
                                    style={{
                                        background: isCurrent ? "rgba(255, 255, 255, 0.075)" : undefined,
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

                {/* Tab 2: .mid Dropzone */}
                {tab === "midi" && (
                    <div className="p-3.5">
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
                            className="flex cursor-pointer flex-col items-center justify-center gap-2.5 rounded-[14px] border border-dashed px-6 py-9 text-center transition-colors"
                            style={{
                                borderColor: dropHover ? accent : "rgba(255, 255, 255, 0.16)",
                                background: dropHover ? "rgba(255, 255, 255, 0.06)" : "rgba(5, 7, 13, 0.36)",
                            }}
                        >
                            <span className={`klem-circle-btn !h-9 !w-9 ${dropHover ? "is-active" : ""}`}>
                                <UploadIcon width={15} height={15} />
                            </span>
                            <p className="text-[12.5px] font-medium text-[var(--klem-ink)]">
                                Elegir o soltar archivo .mid
                            </p>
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
                                className="klem-btn is-active !h-7.5 !px-3.5 text-[11.5px] disabled:pointer-events-none disabled:opacity-35"
                            >
                                <PlayIcon width={10.5} height={10.5} />
                                <span>Tocar</span>
                            </button>
                        </div>
                    </div>
                )}

                {/* Single clean Modo Espera toggle in modal footer */}
                <div className="klem-hairline flex items-center justify-between border-t px-4 py-2.5">
                    <span className="text-[11.5px] font-medium text-[var(--klem-ink-soft)]">Modo Espera</span>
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
}

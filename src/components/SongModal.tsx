import { useEffect, useState, type DragEvent } from "react";
import { DEMO_SPECS } from "../player/demos";
import type { Song } from "../player/song";
import { countVirtualPianoNotes } from "../player/virtualPiano";
import { ATMOSPHERE_ACCENT, type AtmosphereId } from "../visual/themes";
import { CloseIcon, KeyboardTextIcon, MusicIcon, PlayIcon, UploadIcon, WaitIcon } from "./icons";

export type SongModalTab = "demos" | "midi" | "vp";

interface Props {
    open: boolean;
    onClose: () => void;
    atmosphere: AtmosphereId;
    activeSong: Song | null;
    onSelectDemo: (demoId: string, withWait: boolean) => void;
    onPickMidiFile: () => void;
    onDropMidiFile: (file: File) => void;
    onSubmitVirtualPiano: (notation: string, withWait: boolean) => void;
}

const VP_SAMPLE = "wro p ya d qsr a se d ro";

export function SongModal({
    open,
    onClose,
    atmosphere,
    activeSong,
    onSelectDemo,
    onPickMidiFile,
    onDropMidiFile,
    onSubmitVirtualPiano,
}: Props) {
    const [tab, setTab] = useState<SongModalTab>("demos");
    const [vpText, setVpText] = useState("");
    const [dropHover, setDropHover] = useState(false);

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

    const accent = ATMOSPHERE_ACCENT[atmosphere];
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
            className="spotlight-backdrop fixed inset-0 z-50 flex items-start justify-center px-4 pt-[12dvh]"
            onPointerDown={e => {
                if (e.target === e.currentTarget) onClose();
            }}
        >
            <div className="spotlight-modal w-full max-w-[484px] overflow-hidden rounded-[24px]">
                {/* Spotlight Top Header & Pill 3-Tab Switcher */}
                <div className="flex items-center justify-between gap-2 border-b border-white/[0.07] px-4 py-3">
                    <div className="hud-seg" role="tablist" aria-label="Fuentes de canciones">
                        <button
                            type="button"
                            role="tab"
                            aria-selected={tab === "demos"}
                            onClick={() => setTab("demos")}
                            className={`hud-seg-btn gap-1.5 !px-3 ${tab === "demos" ? "is-active" : ""}`}
                        >
                            <MusicIcon width={12} height={12} />
                            <span>Demos</span>
                        </button>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={tab === "midi"}
                            onClick={() => setTab("midi")}
                            className={`hud-seg-btn gap-1.5 !px-3 ${tab === "midi" ? "is-active" : ""}`}
                        >
                            <UploadIcon width={12} height={12} />
                            <span>Archivo .mid</span>
                        </button>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={tab === "vp"}
                            onClick={() => setTab("vp")}
                            className={`hud-seg-btn gap-1.5 !px-3 ${tab === "vp" ? "is-active" : ""}`}
                        >
                            <KeyboardTextIcon width={12} height={12} />
                            <span>Pegar letras</span>
                        </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                        <kbd className="kbd-hint hidden sm:inline-flex">Esc</kbd>
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label="Cerrar canciones"
                            className="hud-btn !h-7 !w-7 !px-0 text-white/50 hover:text-white"
                        >
                            <CloseIcon width={13} height={13} />
                        </button>
                    </div>
                </div>

                {/* Tab 1: Built-in Expressive Demos */}
                {tab === "demos" && (
                    <div className="space-y-1 p-2.5">
                        {DEMO_SPECS.map(d => {
                            const isCurrent = activeSong?.id === d.id;
                            return (
                                <div
                                    key={d.id}
                                    className={`group flex items-center justify-between gap-2.5 rounded-2xl px-3 py-2.5 transition-colors ${
                                        isCurrent
                                            ? "bg-white/[0.075] ring-1 ring-white/[0.08]"
                                            : "hover:bg-white/[0.045]"
                                    }`}
                                >
                                    <button
                                        type="button"
                                        onClick={() => {
                                            onSelectDemo(d.id, false);
                                            onClose();
                                        }}
                                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
                                    >
                                        <span
                                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/[0.045] text-white/75 transition-all group-hover:scale-105 group-hover:border-white/20 group-hover:text-white"
                                            style={
                                                isCurrent
                                                    ? {
                                                          borderColor: `${accent}66`,
                                                          backgroundColor: `${accent}24`,
                                                          color: "#ffffff",
                                                          boxShadow: `0 0 12px ${accent}33`,
                                                      }
                                                    : undefined
                                            }
                                        >
                                            <PlayIcon width={11.5} height={11.5} />
                                        </span>
                                        <span className="min-w-0">
                                            <span className="block truncate text-[12.5px] font-medium tracking-[0.005em] text-white/92">
                                                {d.title}
                                            </span>
                                            <span className="block font-mono text-[10.5px] text-white/42">
                                                {d.meta}
                                            </span>
                                        </span>
                                    </button>

                                    <button
                                        type="button"
                                        onClick={() => {
                                            onSelectDemo(d.id, true);
                                            onClose();
                                        }}
                                        title="Practicar con Modo Espera"
                                        className="hud-btn !h-7 !px-3 text-[11px] text-white/56 hover:text-white"
                                    >
                                        <WaitIcon width={11} height={11} />
                                        <span>Espera</span>
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                )}

                {/* Tab 2: .mid Dropzone + File Picker */}
                {tab === "midi" && (
                    <div className="p-4">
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
                            className="flex cursor-pointer flex-col items-center justify-center gap-3 rounded-[18px] border border-dashed px-6 py-10 text-center transition-all"
                            style={{
                                borderColor: dropHover ? accent : "rgba(255,255,255,0.13)",
                                backgroundColor: dropHover ? `${accent}14` : "rgba(255,255,255,0.025)",
                            }}
                        >
                            <span
                                className="flex h-10 w-10 items-center justify-center rounded-full border border-white/12 bg-white/[0.05] text-white/82"
                                style={dropHover ? { borderColor: accent, color: "#fff" } : undefined}
                            >
                                <UploadIcon width={15} height={15} />
                            </span>
                            <div className="space-y-1">
                                <p className="text-[12.5px] font-medium text-white/92">
                                    Seleccionar o soltar archivo .mid
                                </p>
                                <p className="font-mono text-[10.5px] text-white/40">
                                    88 teclas (A0–C8) · Separación de manos · Pedal CC64
                                </p>
                            </div>
                        </div>
                    </div>
                )}

                {/* Tab 3: VirtualPiano Notation Input */}
                {tab === "vp" && (
                    <div className="space-y-3.5 p-4">
                        <div className="flex items-center justify-between">
                            <span className="text-[11px] font-medium tracking-[0.01em] text-white/64">
                                Notación VirtualPiano · 61 teclas
                            </span>
                            <div className="flex items-center gap-2">
                                {vpText.trim().length === 0 ? (
                                    <button
                                        type="button"
                                        onClick={() => setVpText(VP_SAMPLE)}
                                        className="cursor-pointer rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 font-mono text-[10px] text-white/55 transition-colors hover:border-white/20 hover:text-white/90"
                                    >
                                        Ejemplo
                                    </button>
                                ) : (
                                    <span className="rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-0.5 font-mono text-[10px] tabular-nums text-white/65">
                                        {detectedNotes} {detectedNotes === 1 ? "nota" : "notas"}
                                    </span>
                                )}
                            </div>
                        </div>

                        <textarea
                            rows={4}
                            autoFocus
                            value={vpText}
                            onChange={e => setVpText(e.target.value)}
                            onKeyDown={e => {
                                if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && detectedNotes > 0) {
                                    e.preventDefault();
                                    onSubmitVirtualPiano(vpText, true);
                                    onClose();
                                }
                            }}
                            placeholder="wro p ya d qsr a se d ro   ·   [etu]"
                            spellCheck={false}
                            className="vp-textarea studio-scroll w-full resize-none rounded-2xl px-3.5 py-3 font-mono text-[12px] leading-relaxed text-white/92 placeholder:text-white/26"
                        />

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                            <div className="flex items-center gap-1.5 text-[10px] text-white/38">
                                <kbd className="kbd-hint">[etu]</kbd>
                                <span>acorde</span>
                                <span className="text-white/20">·</span>
                                <kbd className="kbd-hint">|</kbd>
                                <span>pausa</span>
                                <span className="hidden sm:inline text-white/20">·</span>
                                <kbd className="kbd-hint hidden sm:inline-flex">Ctrl ↵</kbd>
                            </div>

                            <div className="flex items-center gap-1.5">
                                <button
                                    type="button"
                                    disabled={detectedNotes === 0}
                                    onClick={() => {
                                        onSubmitVirtualPiano(vpText, false);
                                        onClose();
                                    }}
                                    className="hud-btn !h-8 !px-3.5 text-[11.5px] disabled:pointer-events-none disabled:opacity-30"
                                >
                                    <PlayIcon width={11} height={11} />
                                    <span>Escuchar</span>
                                </button>
                                <button
                                    type="button"
                                    disabled={detectedNotes === 0}
                                    onClick={() => {
                                        onSubmitVirtualPiano(vpText, true);
                                        onClose();
                                    }}
                                    className="hud-btn is-active !h-8 !px-3.5 text-[11.5px] disabled:pointer-events-none disabled:opacity-30"
                                >
                                    <WaitIcon width={11.5} height={11.5} />
                                    <span>Aprender</span>
                                </button>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}

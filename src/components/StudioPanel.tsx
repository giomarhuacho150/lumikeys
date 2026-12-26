import { useEffect, type CSSProperties, type ReactNode } from "react";
import type { InstrumentId, LoadState } from "../audio/engine";
import { midiManager, type MidiSnapshot } from "../input/webmidi";
import {
    MAX_BASE_OCTAVE,
    MIN_BASE_OCTAVE,
    type KeyLabelMode,
    type KeyMapMode,
} from "../lib/keymap";
import { formatTime } from "../lib/notes";
import { player, type HandFilter } from "../player/player";
import type { Song } from "../player/song";
import {
    BUILTIN_WALLPAPER_ORDER,
    WALLPAPER_PRESETS,
    type AdaptivePalette,
    type CameraView,
    type KeyboardRange,
    type WallpaperId,
} from "../visual/themes";
import { CloseIcon, LoopIcon, RefreshIcon, UploadIcon } from "./icons";
import type { ActiveMenu } from "./TopBar";

const INSTRUMENTS: readonly [InstrumentId, string][] = [
    ["grand", "Grand"],
    ["felt", "Felt"],
    ["epiano", "Electric"],
];

const RANGES: readonly [KeyboardRange, string][] = [
    [61, "61"],
    [76, "76"],
    [88, "88"],
];

const KEYMAP_MODES: readonly [KeyMapMode, string][] = [
    ["max", "MAX"],
    ["real", "Real"],
];

const VIEWS: readonly [CameraView, string][] = [
    ["studio", "Estudio"],
    ["cinematic", "Cine"],
    ["top", "Cenital"],
];

const LABELS: readonly [KeyLabelMode, string][] = [
    ["pc", "PC"],
    ["solfege", "Do-Re-Mi"],
    ["letters", "C-D-E"],
    ["off", "Oculto"],
];

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25] as const;

const isVirtualMidiPort = (name: string) => /midi\s*through/i.test(name);

interface Props {
    activeMenu: ActiveMenu;
    onClose: () => void;
    wallpaperId: WallpaperId;
    onSelectWallpaper: (id: WallpaperId) => void;
    hasCustomWallpaper: boolean;
    onPickCustomWallpaper: () => void;
    onClearCustomWallpaper: () => void;
    blurPx: number;
    onBlurPx: (px: number) => void;
    dimAmount: number;
    onDimAmount: (v: number) => void;
    palette: AdaptivePalette;
    instrument: InstrumentId;
    onInstrument: (id: InstrumentId) => void;
    audioLoadState: LoadState;
    volume: number;
    onVolume: (volume: number) => void;
    sustain: boolean;
    onToggleSustain: () => void;
    keyboardRange: KeyboardRange;
    onKeyboardRange: (range: KeyboardRange) => void;
    keyMapMode: KeyMapMode;
    onKeyMapMode: (mode: KeyMapMode) => void;
    baseOctave: number;
    onBaseOctave: (oct: number) => void;
    view: CameraView;
    onView: (view: CameraView) => void;
    labelMode: KeyLabelMode;
    onLabelMode: (mode: KeyLabelMode) => void;
    showCombo: boolean;
    onToggleCombo: () => void;
    song: Song | null;
    rate: number;
    handFilter: HandFilter;
    loopA: number | null;
    loopB: number | null;
    loopEnabled: boolean;
    midi: MidiSnapshot;
}

function Field({ label, meta, children }: { label: string; meta?: string; children: ReactNode }) {
    return (
        <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-[var(--klem-ink-soft)]">{label}</span>
                {meta && (
                    <span className="font-mono text-[10px] tabular-nums text-[var(--klem-ink-muted)]">{meta}</span>
                )}
            </div>
            {children}
        </div>
    );
}

function Segmented<T extends string | number>({
    value,
    options,
    onChange,
    templateColumns,
}: {
    value: T;
    options: readonly (readonly [T, string])[];
    onChange: (value: T) => void;
    templateColumns?: string;
}) {
    return (
        <div
            className="klem-seg"
            style={{ gridTemplateColumns: templateColumns ?? `repeat(${options.length}, minmax(0, 1fr))` }}
        >
            {options.map(([id, label]) => (
                <button
                    key={String(id)}
                    type="button"
                    aria-pressed={value === id}
                    onClick={() => onChange(id)}
                    className={`klem-seg-opt ${value === id ? "is-active" : ""}`}
                >
                    <span className="truncate">{label}</span>
                </button>
            ))}
        </div>
    );
}

export function StudioPanel({
    activeMenu,
    onClose,
    wallpaperId,
    onSelectWallpaper,
    hasCustomWallpaper,
    onPickCustomWallpaper,
    onClearCustomWallpaper,
    blurPx,
    onBlurPx,
    dimAmount,
    onDimAmount,
    palette,
    instrument,
    onInstrument,
    audioLoadState,
    volume,
    onVolume,
    sustain,
    onToggleSustain,
    keyboardRange,
    onKeyboardRange,
    keyMapMode,
    onKeyMapMode,
    baseOctave,
    onBaseOctave,
    view,
    onView,
    labelMode,
    onLabelMode,
    showCombo,
    onToggleCombo,
    song,
    rate,
    handFilter,
    loopA,
    loopB,
    loopEnabled,
    midi,
}: Props) {
    useEffect(() => {
        if (!activeMenu) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.code === "Escape") onClose();
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [activeMenu, onClose]);

    if (!activeMenu) return null;

    const accent = palette.accentHex;
    const volumePercent = Math.round(volume * 100);
    const dimPercent = Math.round(dimAmount * 100);
    const blurPct = Math.round((blurPx / 44) * 100);
    const dimPct = Math.round(((dimAmount - 0.1) / 0.65) * 100);

    // Filter out Linux ALSA virtual "Midi Through" ports so only real physical MIDI controllers show
    const physicalMidi = midi.devices.filter(d => !isVirtualMidiPort(d.name));
    const hasMidi = physicalMidi.length > 0;
    const selectedId = physicalMidi.some(d => d.id === midi.selectedId)
        ? midi.selectedId
        : physicalMidi.length === 1
          ? physicalMidi[0].id
          : midi.selectedId === "all" && physicalMidi.length > 1
            ? "all"
            : "";

    const hasValidLoop = loopA !== null && loopB !== null && loopB - loopA >= 0.25;

    const widthClass =
        activeMenu === "settings"
            ? "w-[min(560px,calc(100vw-24px))]"
            : activeMenu === "wallpaper"
              ? "w-[min(352px,calc(100vw-24px))]"
              : "w-[min(300px,calc(100vw-24px))]";

    return (
        <div className="pointer-events-none fixed inset-x-0 top-[62px] z-40 flex justify-center px-3">
            <aside
                aria-label={
                    activeMenu === "sound"
                        ? "Sonido"
                        : activeMenu === "wallpaper"
                          ? "Fondo"
                          : "Ajustes"
                }
                onPointerDown={e => e.stopPropagation()}
                className={`klem-popover pointer-events-auto flex max-h-[calc(100dvh-84px)] flex-col overflow-hidden rounded-[16px] ${widthClass}`}
            >
                {/* 1. SONIDO — Ultra-compact */}
                {activeMenu === "sound" && (
                    <div className="space-y-3 p-3.5">
                        <Field
                            label="Piano"
                            meta={
                                audioLoadState === "loading" && instrument !== "epiano" ? "Cargando..." : undefined
                            }
                        >
                            <Segmented value={instrument} options={INSTRUMENTS} onChange={onInstrument} />
                        </Field>

                        <Field label="Volumen" meta={`${volumePercent}%`}>
                            <input
                                type="range"
                                min={0}
                                max={100}
                                step={1}
                                value={volumePercent}
                                aria-label="Volumen"
                                className="klem-range"
                                style={{ "--range-color": accent, "--range-pct": `${volumePercent}%` } as CSSProperties}
                                onChange={event => onVolume(Number(event.target.value) / 100)}
                            />
                        </Field>

                        <div className="flex items-center justify-between pt-0.5">
                            <span className="text-[11.5px] font-medium text-[var(--klem-ink-soft)]">Sustain</span>
                            <button
                                type="button"
                                role="switch"
                                aria-checked={sustain}
                                aria-label="Sustain"
                                onClick={onToggleSustain}
                                className="klem-switch"
                            >
                                <span className="klem-switch-thumb" />
                            </button>
                        </div>
                    </div>
                )}

                {/* 2. FONDO — Zero subtitles, zero raw filenames */}
                {activeMenu === "wallpaper" && (
                    <div className="space-y-3 p-3.5">
                        <div className="grid grid-cols-2 gap-2">
                            {BUILTIN_WALLPAPER_ORDER.map(id => {
                                const spec = WALLPAPER_PRESETS[id];
                                const active = wallpaperId === id;
                                return (
                                    <button
                                        key={id}
                                        type="button"
                                        aria-pressed={active}
                                        onClick={() => onSelectWallpaper(id)}
                                        className="flex cursor-pointer items-center gap-2.5 rounded-[11px] border px-2.5 py-2 text-left transition-colors"
                                        style={{
                                            background: active
                                                ? "rgba(255, 255, 255, 0.085)"
                                                : "rgba(5, 7, 13, 0.36)",
                                            borderColor: active
                                                ? `color-mix(in srgb, ${accent} 66%, rgba(255,255,255,0.22))`
                                                : "rgba(255, 255, 255, 0.08)",
                                        }}
                                    >
                                        <span
                                            className="h-7 w-7 shrink-0 rounded-[8px] border border-white/20"
                                            style={{
                                                background: `radial-gradient(circle at 72% 46%, ${spec.swatchC} 0%, ${spec.swatchB} 48%, ${spec.swatchA} 100%)`,
                                            }}
                                            aria-hidden="true"
                                        />
                                        <span className="truncate text-[12px] font-medium text-[var(--klem-ink)]">
                                            {spec.label}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>

                        <div className="flex items-center gap-2">
                            <button
                                type="button"
                                onClick={onPickCustomWallpaper}
                                className="klem-btn flex-1 !h-8 text-[11.5px]"
                            >
                                <UploadIcon width={12} height={12} />
                                <span>Subir foto</span>
                            </button>

                            {hasCustomWallpaper && (
                                <div
                                    className="flex h-8 items-center gap-1.5 rounded-[10px] border pl-2.5 pr-1 transition-all"
                                    style={{
                                        background:
                                            wallpaperId === "custom"
                                                ? `color-mix(in srgb, ${accent} 24%, rgba(255, 255, 255, 0.08))`
                                                : "rgba(5, 7, 13, 0.36)",
                                        borderColor:
                                            wallpaperId === "custom"
                                                ? `color-mix(in srgb, ${accent} 78%, #ffffff)`
                                                : "rgba(255, 255, 255, 0.12)",
                                        boxShadow:
                                            wallpaperId === "custom"
                                                ? `0 2px 10px color-mix(in srgb, ${accent} 24%, transparent), inset 0 1px 0 rgba(255,255,255,0.22)`
                                                : undefined,
                                    }}
                                >
                                    <button
                                        type="button"
                                        aria-pressed={wallpaperId === "custom"}
                                        onClick={() => onSelectWallpaper("custom")}
                                        className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] font-medium"
                                        style={{
                                            color: wallpaperId === "custom" ? "#ffffff" : "var(--klem-ink-soft)",
                                        }}
                                    >
                                        <span
                                            className="h-2 w-2 shrink-0 rounded-full"
                                            style={{
                                                backgroundColor:
                                                    wallpaperId === "custom" ? accent : "rgba(255, 255, 255, 0.28)",
                                            }}
                                            aria-hidden="true"
                                        />
                                        <span>Tu foto</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={onClearCustomWallpaper}
                                        aria-label="Quitar tu foto"
                                        title="Quitar foto"
                                        className="klem-btn-ghost h-6 w-6"
                                    >
                                        <CloseIcon width={11} height={11} />
                                    </button>
                                </div>
                            )}
                        </div>

                        <div className="grid grid-cols-2 gap-3 pt-0.5">
                            <Field label="Desenfoque" meta={`${Math.round(blurPx)} px`}>
                                <input
                                    type="range"
                                    min={0}
                                    max={44}
                                    step={1}
                                    value={blurPx}
                                    aria-label="Desenfoque"
                                    className="klem-range"
                                    style={{ "--range-color": accent, "--range-pct": `${blurPct}%` } as CSSProperties}
                                    onChange={e => onBlurPx(Number(e.target.value))}
                                />
                            </Field>

                            <Field label="Oscuridad" meta={`${dimPercent}%`}>
                                <input
                                    type="range"
                                    min={10}
                                    max={75}
                                    step={1}
                                    value={dimPercent}
                                    aria-label="Oscuridad"
                                    className="klem-range"
                                    style={{ "--range-color": accent, "--range-pct": `${dimPct}%` } as CSSProperties}
                                    onChange={e => onDimAmount(Number(e.target.value) / 100)}
                                />
                            </Field>
                        </div>
                    </div>
                )}

                {/* 3. AJUSTES — Clean 2-Column Compact Layout, Zero Filler */}
                {activeMenu === "settings" && (
                    <div className="studio-scroll grid grid-cols-1 gap-3.5 overflow-y-auto p-3.5 md:grid-cols-2 md:gap-4">
                        <div className="space-y-3">
                            <Field label="Teclas">
                                <Segmented value={keyboardRange} options={RANGES} onChange={onKeyboardRange} />
                            </Field>

                            <Field label="Mapeo">
                                <div className="flex items-center gap-1.5">
                                    <div className="flex-1">
                                        <Segmented value={keyMapMode} options={KEYMAP_MODES} onChange={onKeyMapMode} />
                                    </div>
                                    {keyMapMode === "real" && (
                                        <div className="flex h-[33px] items-center gap-1 rounded-[10px] border border-white/[0.09] bg-black/40 px-1.5">
                                            <button
                                                type="button"
                                                disabled={baseOctave <= MIN_BASE_OCTAVE}
                                                onClick={() => onBaseOctave(Math.max(MIN_BASE_OCTAVE, baseOctave - 1))}
                                                className="klem-circle-btn !h-5 !w-5 text-[11px] disabled:opacity-35"
                                                aria-label="Bajar octava"
                                            >
                                                −
                                            </button>
                                            <span className="w-5 text-center font-mono text-[10.5px] text-[var(--klem-ink)]">
                                                C{baseOctave}
                                            </span>
                                            <button
                                                type="button"
                                                disabled={baseOctave >= MAX_BASE_OCTAVE}
                                                onClick={() => onBaseOctave(Math.min(MAX_BASE_OCTAVE, baseOctave + 1))}
                                                className="klem-circle-btn !h-5 !w-5 text-[11px] disabled:opacity-35"
                                                aria-label="Subir octava"
                                            >
                                                +
                                            </button>
                                        </div>
                                    )}
                                </div>
                            </Field>

                            <Field label="Etiquetas">
                                <Segmented
                                    value={labelMode}
                                    options={LABELS}
                                    onChange={onLabelMode}
                                    templateColumns="0.72fr 1.32fr 1.04fr 0.96fr"
                                />
                            </Field>

                            <Field label="Cámara">
                                <Segmented value={view} options={VIEWS} onChange={onView} />
                            </Field>
                        </div>

                        <div className="space-y-3 border-t border-white/[0.08] pt-3 md:border-t-0 md:border-l md:pt-0 md:pl-4">
                            <Field label="Velocidad" meta={`${rate}x`}>
                                <div className="klem-seg grid-cols-5">
                                    {SPEEDS.map(sp => (
                                        <button
                                            key={sp}
                                            type="button"
                                            aria-pressed={rate === sp}
                                            onClick={() => player.setRate(sp)}
                                            className={`klem-seg-opt !px-1 font-mono text-[10.5px] ${rate === sp ? "is-active" : ""}`}
                                        >
                                            {sp}x
                                        </button>
                                    ))}
                                </div>
                            </Field>

                            <Field label="Manos">
                                <div className="klem-seg grid-cols-3">
                                    <button
                                        type="button"
                                        aria-pressed={handFilter === "both"}
                                        onClick={() => player.setHandFilter("both")}
                                        className={`klem-seg-opt ${handFilter === "both" ? "is-active" : ""}`}
                                    >
                                        Ambas
                                    </button>
                                    <button
                                        type="button"
                                        aria-pressed={handFilter === "left"}
                                        onClick={() => player.setHandFilter("left")}
                                        className={`klem-seg-opt ${handFilter === "left" ? "is-active" : ""}`}
                                    >
                                        <span
                                            className="h-2 w-2 shrink-0 rounded-full"
                                            style={{ backgroundColor: palette.leftHex }}
                                        />
                                        <span>Izq</span>
                                    </button>
                                    <button
                                        type="button"
                                        aria-pressed={handFilter === "right"}
                                        onClick={() => player.setHandFilter("right")}
                                        className={`klem-seg-opt ${handFilter === "right" ? "is-active" : ""}`}
                                    >
                                        <span
                                            className="h-2 w-2 shrink-0 rounded-full"
                                            style={{ backgroundColor: palette.rightHex }}
                                        />
                                        <span>Der</span>
                                    </button>
                                </div>
                            </Field>

                            {song && (
                                <Field
                                    label="Bucle A–B"
                                    meta={
                                        loopA !== null || loopB !== null
                                            ? `${loopA !== null ? formatTime(loopA / rate) : "—"}–${loopB !== null ? formatTime(loopB / rate) : "—"}`
                                            : undefined
                                    }
                                >
                                    <div className="grid grid-cols-4 gap-1.5">
                                        <button
                                            type="button"
                                            onClick={() => player.setLoopA()}
                                            className={`klem-btn !h-[1.82rem] !px-1.5 text-[10.5px] ${loopA !== null ? "is-active" : ""}`}
                                        >
                                            A
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => player.setLoopB()}
                                            className={`klem-btn !h-[1.82rem] !px-1.5 text-[10.5px] ${loopB !== null ? "is-active" : ""}`}
                                        >
                                            B
                                        </button>
                                        <button
                                            type="button"
                                            disabled={!hasValidLoop}
                                            onClick={() => player.toggleLoop()}
                                            className={`klem-btn !h-[1.82rem] !px-1.5 text-[10.5px] disabled:opacity-35 ${loopEnabled ? "is-active" : ""}`}
                                        >
                                            <LoopIcon width={11} height={11} />
                                        </button>
                                        <button
                                            type="button"
                                            disabled={loopA === null && loopB === null}
                                            onClick={() => player.clearLoop()}
                                            className="klem-btn !h-[1.82rem] !px-1.5 text-[10.5px] disabled:opacity-35"
                                            aria-label="Limpiar bucle"
                                        >
                                            <CloseIcon width={11} height={11} />
                                        </button>
                                    </div>
                                </Field>
                            )}

                            <Field label="MIDI">
                                <div className="flex min-w-0 items-center gap-1.5">
                                    <select
                                        className="klem-select min-w-0 flex-1"
                                        aria-label="MIDI"
                                        value={selectedId}
                                        disabled={!hasMidi}
                                        onChange={event => midiManager.selectDevice(event.target.value)}
                                    >
                                        {!hasMidi && <option value="">Sin teclado MIDI</option>}
                                        {physicalMidi.length > 1 && (
                                            <option value="all">Todos ({physicalMidi.length})</option>
                                        )}
                                        {physicalMidi.map(device => (
                                            <option key={device.id} value={device.id}>
                                                {device.name}
                                            </option>
                                        ))}
                                    </select>
                                    <button
                                        type="button"
                                        className="klem-btn !h-[1.92rem] !w-[1.92rem] !px-0"
                                        onClick={() => void midiManager.scan()}
                                        aria-label="Buscar MIDI"
                                        title="Buscar MIDI"
                                    >
                                        <RefreshIcon
                                            width={12.5}
                                            height={12.5}
                                            className={midi.permission === "scanning" ? "animate-spin" : ""}
                                        />
                                    </button>
                                </div>
                            </Field>

                            <div className="flex items-center justify-between pt-0.5">
                                <span className="text-[11px] font-medium text-[var(--klem-ink-soft)]">Racha</span>
                                <button
                                    type="button"
                                    role="switch"
                                    aria-checked={showCombo}
                                    aria-label="Racha"
                                    onClick={onToggleCombo}
                                    className="klem-switch"
                                >
                                    <span className="klem-switch-thumb" />
                                </button>
                            </div>
                        </div>
                    </div>
                )}
            </aside>
        </div>
    );
}

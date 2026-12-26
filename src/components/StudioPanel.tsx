import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type { InstrumentId } from "../audio/engine";
import { midiManager, type MidiSnapshot } from "../input/webmidi";
import type { KeyLabelMode } from "../lib/keymap";
import {
    ATMOSPHERES,
    ATMOSPHERE_ACCENT,
    ATMOSPHERE_ORDER,
    KEYBOARD_RANGE_BOUNDS,
    type AtmosphereId,
    type CameraView,
    type KeyboardRange,
} from "../visual/themes";
import { RefreshIcon } from "./icons";

export type SettingsTab = "instrument" | "scene";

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

const VIEWS: readonly [CameraView, string][] = [
    ["studio", "Estudio"],
    ["cinematic", "Cinemática"],
    ["top", "Cenital"],
];

const LABELS: readonly [KeyLabelMode, string][] = [
    ["pc", "PC"],
    ["solfege", "Do-Re-Mi"],
    ["letters", "C-D-E"],
    ["off", "No"],
];

interface Props {
    open: boolean;
    onClose: () => void;
    initialTab?: SettingsTab;
    atmosphere: AtmosphereId;
    onAtmosphere: (id: AtmosphereId) => void;
    instrument: InstrumentId;
    onInstrument: (id: InstrumentId) => void;
    keyboardRange: KeyboardRange;
    onKeyboardRange: (range: KeyboardRange) => void;
    view: CameraView;
    onView: (view: CameraView) => void;
    labelMode: KeyLabelMode;
    onLabelMode: (mode: KeyLabelMode) => void;
    volume: number;
    onVolume: (volume: number) => void;
    midi: MidiSnapshot;
}

function Row({ label, meta, children }: { label: string; meta?: string; children: ReactNode }) {
    return (
        <div className="space-y-2 py-2.5 first:pt-1.5 last:pb-1.5">
            <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium tracking-[0.015em] text-white/66">{label}</span>
                {meta && <span className="font-mono text-[10px] tabular-nums text-white/40">{meta}</span>}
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
            className="pop-seg"
            style={{ gridTemplateColumns: templateColumns ?? `repeat(${options.length}, minmax(0, 1fr))` }}
        >
            {options.map(([id, label]) => (
                <button
                    key={String(id)}
                    type="button"
                    aria-pressed={value === id}
                    onClick={() => onChange(id)}
                    className={`pop-seg-opt ${value === id ? "is-active" : ""}`}
                >
                    <span className="truncate">{label}</span>
                </button>
            ))}
        </div>
    );
}

export function StudioPanel({
    open,
    onClose,
    initialTab,
    atmosphere,
    onAtmosphere,
    instrument,
    onInstrument,
    keyboardRange,
    onKeyboardRange,
    view,
    onView,
    labelMode,
    onLabelMode,
    volume,
    onVolume,
    midi,
}: Props) {
    const [tab, setTab] = useState<SettingsTab>(initialTab ?? "instrument");

    useEffect(() => {
        if (initialTab) setTab(initialTab);
    }, [initialTab]);

    useEffect(() => {
        if (!open) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.code === "Escape") onClose();
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [open, onClose]);

    if (!open) return null;

    const accent = ATMOSPHERE_ACCENT[atmosphere];
    const activeAtmos = ATMOSPHERES[atmosphere];
    const volumePercent = Math.round(volume * 100);
    const hasMidi = midi.devices.length > 0;
    const selectedId = midi.devices.some(d => d.id === midi.selectedId)
        ? midi.selectedId
        : midi.selectedId === "all" && midi.devices.length > 1
          ? "all"
          : "";

    return (
        <aside
            aria-label="Ajustes"
            onPointerDown={e => e.stopPropagation()}
            className="glass-popover absolute right-0 top-[calc(100%+8px)] z-50 flex w-[316px] max-w-[calc(100vw-24px)] flex-col rounded-[22px]"
        >
            {/* Soft Pill 2-Tab Header: Instrumento · Escena */}
            <div className="px-3.5 pt-3 pb-1.5">
                <div className="pop-seg grid-cols-2" role="tablist" aria-label="Secciones de ajustes">
                    <button
                        type="button"
                        role="tab"
                        aria-selected={tab === "instrument"}
                        onClick={() => setTab("instrument")}
                        className={`pop-seg-opt !h-7 ${tab === "instrument" ? "is-active" : ""}`}
                    >
                        Instrumento
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={tab === "scene"}
                        onClick={() => setTab("scene")}
                        className={`pop-seg-opt !h-7 ${tab === "scene" ? "is-active" : ""}`}
                    >
                        Escena
                    </button>
                </div>
            </div>

            {/* Tab Body */}
            <div className="divide-y divide-white/[0.045] px-4 py-1.5">
                {tab === "instrument" ? (
                    <>
                        <Row label="Sonido">
                            <Segmented value={instrument} options={INSTRUMENTS} onChange={onInstrument} />
                        </Row>

                        <Row label="Volumen" meta={`${volumePercent}%`}>
                            <input
                                type="range"
                                min={0}
                                max={100}
                                step={1}
                                value={volumePercent}
                                aria-label="Volumen"
                                className="matte-range"
                                style={{ "--range-color": accent, "--range-pct": `${volumePercent}%` } as CSSProperties}
                                onChange={event => onVolume(Number(event.target.value) / 100)}
                            />
                        </Row>

                        <Row label="Teclas" meta={KEYBOARD_RANGE_BOUNDS[keyboardRange].label}>
                            <Segmented value={keyboardRange} options={RANGES} onChange={onKeyboardRange} />
                        </Row>

                        <Row label="Piano MIDI" meta={hasMidi ? `${midi.devices.length} activo` : "Sin conexión"}>
                            <div className="flex min-w-0 items-center gap-1.5">
                                <select
                                    className="pop-select min-w-0 flex-1"
                                    aria-label="Piano MIDI"
                                    value={selectedId}
                                    disabled={!hasMidi}
                                    onChange={event => midiManager.selectDevice(event.target.value)}
                                >
                                    {!hasMidi && <option value="">Sin dispositivo</option>}
                                    {midi.devices.length > 1 && (
                                        <option value="all">Todos ({midi.devices.length})</option>
                                    )}
                                    {midi.devices.map(device => (
                                        <option key={device.id} value={device.id}>
                                            {device.name}
                                        </option>
                                    ))}
                                </select>
                                <button
                                    type="button"
                                    className="pop-seg-opt !h-[2.05rem] !w-[2.05rem] shrink-0 !border-white/10 !bg-white/[0.045] !px-0"
                                    onClick={() => void midiManager.scan()}
                                    aria-label="Actualizar Piano MIDI"
                                    title="Actualizar dispositivos MIDI"
                                >
                                    <RefreshIcon
                                        width={12.5}
                                        height={12.5}
                                        className={midi.permission === "scanning" ? "animate-spin" : ""}
                                    />
                                </button>
                            </div>
                        </Row>
                    </>
                ) : (
                    <>
                        <Row label="Atmósfera" meta={activeAtmos.tonePair}>
                            <div className="pop-seg grid-cols-3">
                                {ATMOSPHERE_ORDER.map(id => {
                                    const spec = ATMOSPHERES[id];
                                    const active = atmosphere === id;
                                    return (
                                        <button
                                            key={id}
                                            type="button"
                                            aria-pressed={active}
                                            title={`${spec.label} (${spec.tonePair})`}
                                            onClick={() => onAtmosphere(id)}
                                            className={`pop-seg-opt gap-1.5 ${active ? "is-active" : ""}`}
                                        >
                                            <span
                                                className="h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-white/25"
                                                style={{
                                                    background: `linear-gradient(135deg, ${spec.coolSwatch} 0%, ${spec.coolSwatch} 46%, ${spec.warmSwatch} 54%, ${spec.warmSwatch} 100%)`,
                                                    boxShadow: active ? `0 0 8px ${spec.accent}88` : "none",
                                                }}
                                                aria-hidden="true"
                                            />
                                            <span className="truncate">{spec.label}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </Row>

                        <Row label="Cámara">
                            <Segmented value={view} options={VIEWS} onChange={onView} />
                        </Row>

                        <Row label="Etiquetas">
                            <Segmented
                                value={labelMode}
                                options={LABELS}
                                onChange={onLabelMode}
                                templateColumns="0.8fr 1.35fr 1.1fr 0.72fr"
                            />
                        </Row>
                    </>
                )}
            </div>

            {/* Crisp Editorial Keyboard-Shortcut Footer */}
            <div className="flex items-center justify-between border-t border-white/[0.055] px-4 py-2 text-[10px] text-white/38">
                <span className="inline-flex items-center gap-1.5">
                    <kbd className="kbd-hint">Espacio</kbd>
                    <span>Pedal</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                    <kbd className="kbd-hint">Tab</kbd>
                    <span>Zen</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                    <kbd className="kbd-hint">Esc</kbd>
                    <span>Cerrar</span>
                </span>
            </div>
        </aside>
    );
}

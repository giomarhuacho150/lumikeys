import { useEffect, type CSSProperties, type ReactNode } from "react";
import type { InstrumentId } from "../audio/engine";
import { midiManager, type MidiSnapshot } from "../input/webmidi";
import type { KeyLabelMode } from "../lib/keymap";
import type { CameraView } from "../visual/themes";
import { CloseIcon, RefreshIcon } from "./icons";

const ACCENT = "#65d6b1";
const INSTRUMENTS: readonly [InstrumentId, string][] = [
    ["grand", "Grand"],
    ["felt", "Felt"],
    ["epiano", "Electric"],
];
const LABELS: readonly [KeyLabelMode, string][] = [
    ["pc", "PC"],
    ["solfege", "Do-Re-Mi"],
    ["off", "No"],
];
const VIEWS: readonly [CameraView, string][] = [
    ["studio", "3D"],
    ["low", "Bajo"],
    ["top", "Arriba"],
];

interface Props {
    open: boolean;
    onClose: () => void;
    instrument: InstrumentId;
    onInstrument: (id: InstrumentId) => void;
    sustain: boolean;
    onToggleSustain: () => void;
    volume: number;
    onVolume: (volume: number) => void;
    midi: MidiSnapshot;
    labelMode: KeyLabelMode;
    onLabelMode: (mode: KeyLabelMode) => void;
    view: CameraView;
    onView: (view: CameraView) => void;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
    return (
        <section className="border-t border-white/[0.08] px-4 py-4 first:border-t-0">
            <h3 className="mb-3 text-xs font-medium text-white/75">{title}</h3>
            {children}
        </section>
    );
}

function Options<T extends string>({
    value,
    options,
    onChange,
    columns,
}: {
    value: T;
    options: readonly (readonly [T, string])[];
    onChange: (value: T) => void;
    columns: number;
}) {
    return (
        <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
            {options.map(([id, label]) => (
                <button
                    key={id}
                    type="button"
                    aria-pressed={value === id}
                    onClick={() => onChange(id)}
                    className="studio-opt h-9 min-w-0 px-1.5 text-xs"
                    style={
                        value === id
                            ? { color: ACCENT, borderColor: `${ACCENT}77`, backgroundColor: `${ACCENT}18` }
                            : undefined
                    }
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
    instrument,
    onInstrument,
    sustain,
    onToggleSustain,
    volume,
    onVolume,
    midi,
    labelMode,
    onLabelMode,
    view,
    onView,
}: Props) {
    useEffect(() => {
        if (!open) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.code === "Escape") onClose();
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [open, onClose]);

    const volumePercent = Math.round(volume * 100);
    const hasMidi = midi.devices.length > 0;
    const selectedId = midi.devices.some(device => device.id === midi.selectedId) ? midi.selectedId : "";

    return (
        <aside
            aria-label="Ajustes"
            aria-hidden={!open}
            className={`studio-panel fixed bottom-0 right-0 top-24 z-40 flex w-[260px] max-w-[86vw] flex-col border-l border-white/10 bg-[#0a0b0f]/95 backdrop-blur-xl sm:top-14 ${open ? "translate-x-0" : "pointer-events-none translate-x-full"}`}
        >
            <div className="flex h-12 shrink-0 items-center justify-between border-b border-white/[0.08] px-4">
                <span className="text-sm font-medium text-white/85">Ajustes</span>
                <button
                    type="button"
                    onClick={onClose}
                    aria-label="Cerrar ajustes"
                    className="studio-opt h-9 w-9 !px-0"
                >
                    <CloseIcon width={14} height={14} />
                </button>
            </div>
            <div className="studio-scroll flex-1 overflow-y-auto overscroll-contain">
                <Section title="Sonido">
                    <Options value={instrument} options={INSTRUMENTS} onChange={onInstrument} columns={3} />
                </Section>

                <Section title="Sustain">
                    <button
                        type="button"
                        role="switch"
                        aria-checked={sustain}
                        onClick={onToggleSustain}
                        className="flex h-11 w-full items-center justify-between border border-white/10 px-3 text-sm text-white/85"
                    >
                        <span>{sustain ? "ON" : "OFF"}</span>
                        <span
                            className={`relative h-5 w-9 border transition-colors ${sustain ? "border-emerald-300/70 bg-emerald-300/25" : "border-white/20 bg-white/5"}`}
                        >
                            <span
                                className={`absolute top-0.5 h-3.5 w-3.5 transition-transform ${sustain ? "translate-x-[17px] bg-emerald-300" : "translate-x-0.5 bg-white/45"}`}
                            />
                        </span>
                    </button>
                </Section>

                <Section title="Volumen">
                    <label className="flex items-center gap-3">
                        <input
                            type="range"
                            min={0}
                            max={100}
                            step={1}
                            value={volumePercent}
                            aria-label="Volumen"
                            className="studio-range"
                            style={{ "--range-color": ACCENT, "--range-pct": `${volumePercent}%` } as CSSProperties}
                            onChange={event => onVolume(Number(event.target.value) / 100)}
                        />
                        <span className="w-9 text-right font-mono text-xs tabular-nums text-white/55">
                            {volumePercent}%
                        </span>
                    </label>
                </Section>

                <Section title="Etiquetas">
                    <Options value={labelMode} options={LABELS} onChange={onLabelMode} columns={3} />
                </Section>

                <Section title="Vista">
                    <Options value={view} options={VIEWS} onChange={onView} columns={3} />
                </Section>

                <Section title="Piano MIDI">
                    <div className="flex min-w-0 items-center gap-1.5">
                        <select
                            className="studio-select h-9 min-w-0 flex-1"
                            aria-label="Dispositivo MIDI"
                            value={selectedId}
                            disabled={!hasMidi}
                            onChange={event => midiManager.selectDevice(event.target.value)}
                        >
                            {!hasMidi && <option value="">Sin dispositivo</option>}
                            {midi.devices.length > 1 && <option value="all">Todos ({midi.devices.length})</option>}
                            {midi.devices.map(device => (
                                <option key={device.id} value={device.id}>
                                    {device.name}
                                </option>
                            ))}
                        </select>
                        <button
                            type="button"
                            className="studio-opt h-9 w-9 !px-0"
                            onClick={() => void midiManager.scan()}
                            aria-label={
                                midi.permission === "scanning"
                                    ? "Buscando dispositivos MIDI"
                                    : "Actualizar dispositivos MIDI"
                            }
                            title="Actualizar"
                        >
                            <RefreshIcon width={14} height={14} />
                        </button>
                    </div>
                </Section>
            </div>
        </aside>
    );
}

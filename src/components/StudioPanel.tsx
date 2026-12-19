import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type { InstrumentId } from "../audio/engine";
import { midiManager, type MidiSnapshot } from "../input/webmidi";
import {
    KEY_LABEL_NAME,
    KEY_LABEL_ORDER,
    type KeyLabelMode,
} from "../lib/keymap";
import {
    GENRE_ORDER,
    GENRES,
    INSTRUMENT_LABEL,
    PRACTICE_SPEEDS,
    type GenreId,
} from "../studio/genres";
import {
    PALETTES,
    PALETTE_LABEL,
    PALETTE_ORDER,
    VIEW_LABEL,
    VIEW_ORDER,
    type CameraView,
    type PaletteId,
} from "../visual/themes";
import { CheckIcon, ChevronDownIcon, RefreshIcon } from "./icons";

interface Props {
    open: boolean;
    onClose: () => void;
    palette: PaletteId;
    genre: GenreId | null;
    onGenre: (id: GenreId) => void;
    instrument: InstrumentId;
    onInstrument: (id: InstrumentId) => void;
    sustain: boolean;
    onToggleSustain: () => void;
    volume: number;
    onVolume: (v: number) => void;
    reverb: number;
    onReverb: (v: number) => void;
    midi: MidiSnapshot;
    learnMode: boolean;
    onToggleLearnMode: () => void;
    rate: number;
    onRate: (r: number) => void;
    onQuickPractice: () => void;
    labelMode: KeyLabelMode;
    onLabelMode: (m: KeyLabelMode) => void;
    view: CameraView;
    onView: (v: CameraView) => void;
    onPalette: (p: PaletteId) => void;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
    return (
        <section className="border-t border-white/[0.06] px-4 py-3.5 first:border-t-0">
            <h3 className="mb-2.5 text-[9.5px] font-medium uppercase tracking-[0.18em] text-white/38">{title}</h3>
            {children}
        </section>
    );
}

function Switch({
    checked,
    onChange,
    accent,
    label,
}: {
    checked: boolean;
    onChange: () => void;
    accent: string;
    label: string;
}) {
    return (
        <button
            type="button"
            role="switch"
            aria-checked={checked}
            aria-label={label}
            onClick={onChange}
            className="inline-flex shrink-0 items-center gap-2 focus-visible:outline focus-visible:outline-1 focus-visible:outline-white/30"
        >
            <span
                className="relative block h-[16px] w-[30px] border transition-colors duration-150"
                style={{
                    borderColor: checked ? `${accent}88` : "rgba(255,255,255,0.14)",
                    backgroundColor: checked ? `${accent}2b` : "rgba(255,255,255,0.03)",
                }}
            >
                <span
                    className="absolute left-0 top-[2px] block h-[10px] w-[10px] transition-transform duration-150"
                    style={{
                        transform: checked ? "translateX(16px)" : "translateX(2px)",
                        backgroundColor: checked ? accent : "rgba(255,255,255,0.34)",
                        boxShadow: checked ? `0 0 8px ${accent}` : undefined,
                    }}
                />
            </span>
            <span
                className="w-6 text-left text-[9.5px] font-medium uppercase tracking-[0.12em]"
                style={{ color: checked ? accent : "rgba(255,255,255,0.32)" }}
            >
                {checked ? "ON" : "OFF"}
            </span>
        </button>
    );
}

function RangeRow({
    label,
    value,
    onChange,
    accent,
}: {
    label: string;
    value: number;
    onChange: (v: number) => void;
    accent: string;
}) {
    const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
    return (
        <label className="block">
            <span className="mb-1.5 flex items-center justify-between text-[11px] text-white/60">
                <span>{label}</span>
                <span className="font-mono text-[10px] tabular-nums text-white/40">{pct}%</span>
            </span>
            <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={pct}
                aria-label={label}
                className="studio-range"
                style={
                    {
                        "--range-color": accent,
                        "--range-pct": `${pct}%`,
                    } as CSSProperties
                }
                onChange={e => onChange(Number(e.target.value) / 100)}
            />
        </label>
    );
}

export function StudioPanel(props: Props) {
    const {
        open,
        onClose,
        palette,
        genre,
        onGenre,
        instrument,
        onInstrument,
        sustain,
        onToggleSustain,
        volume,
        onVolume,
        reverb,
        onReverb,
        midi,
        learnMode,
        onToggleLearnMode,
        rate,
        onRate,
        onQuickPractice,
        labelMode,
        onLabelMode,
        view,
        onView,
        onPalette,
    } = props;
    const [guideOpen, setGuideOpen] = useState(false);
    const pal = PALETTES[palette];

    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.code === "Escape") onClose();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [open, onClose]);

    const activeStyle = (active: boolean): CSSProperties | undefined =>
        active
            ? {
                  color: pal.uiBright,
                  borderColor: `${pal.ui}66`,
                  backgroundColor: `${pal.ui}18`,
              }
            : undefined;

    const hasMidi = midi.devices.length > 0;
    const scanning = midi.permission === "scanning";

    return (
        <aside
            aria-label="Panel de estudio"
            aria-hidden={!open}
            className={`studio-panel fixed bottom-0 right-0 top-9 z-40 flex w-[310px] max-w-[86vw] flex-col border-l border-white/10 bg-[#0a0b0f]/88 backdrop-blur-xl transition-transform duration-300 ease-out ${
                open ? "translate-x-0" : "pointer-events-none translate-x-full"
            }`}
        >
            <div className="studio-scroll flex-1 overflow-y-auto overscroll-contain">
                <Section title="Géneros / Ambientes (1 clic)">
                    <div className="grid grid-cols-2 gap-1.5">
                        {GENRE_ORDER.map(id => {
                            const g = GENRES[id];
                            const active = genre === id;
                            return (
                                <button
                                    key={id}
                                    type="button"
                                    aria-pressed={active}
                                    onClick={() => onGenre(id)}
                                    className="studio-opt !h-auto flex-col !items-start !justify-center gap-0.5 px-2.5 py-2 text-left"
                                    style={activeStyle(active)}
                                >
                                    <span className="flex w-full items-center justify-between">
                                        <span className="text-[11px] font-medium tracking-tight">{g.name}</span>
                                        {active && <CheckIcon width={10} height={10} />}
                                    </span>
                                    <span className="text-[9px] text-white/35">{g.hint}</span>
                                </button>
                            );
                        })}
                    </div>
                </Section>

                <Section title="Sonido y Pedal">
                    <div className="mb-3 grid grid-cols-3 gap-1">
                        {(["grand", "felt", "epiano"] as InstrumentId[]).map(id => (
                            <button
                                key={id}
                                type="button"
                                aria-pressed={instrument === id}
                                onClick={() => onInstrument(id)}
                                className="studio-opt"
                                style={activeStyle(instrument === id)}
                            >
                                {INSTRUMENT_LABEL[id]}
                            </button>
                        ))}
                    </div>
                    <div className="mb-3.5 flex items-center justify-between border border-white/[0.07] bg-white/[0.015] px-2.5 py-2">
                        <div>
                            <p className="text-[11px] text-white/78">Sustain</p>
                            <p className="mt-0.5 text-[9px] text-white/32">Auto-sustain · Space / CC64</p>
                        </div>
                        <Switch
                            checked={sustain}
                            onChange={onToggleSustain}
                            accent={pal.ui}
                            label="Sustain"
                        />
                    </div>
                    <div className="space-y-2.5">
                        <RangeRow label="Volumen" value={volume} onChange={onVolume} accent={pal.ui} />
                        <RangeRow label="Reverb" value={reverb} onChange={onReverb} accent={pal.ui} />
                    </div>
                </Section>

                <Section title="Piano Real (MIDI) y Aprender">
                    <select
                        className="studio-select"
                        aria-label="Dispositivo MIDI"
                        value={hasMidi ? midi.selectedId : ""}
                        disabled={!hasMidi}
                        onChange={e => midiManager.selectDevice(e.target.value)}
                    >
                        {!hasMidi && <option value="">Sin piano detectado</option>}
                        {midi.devices.length > 1 && (
                            <option value="all">Todos los pianos ({midi.devices.length})</option>
                        )}
                        {midi.devices.map(d => (
                            <option key={d.id} value={d.id}>
                                {d.name}
                            </option>
                        ))}
                    </select>
                    <div className="mt-1.5 flex items-center justify-between gap-2">
                        <button
                            type="button"
                            className="studio-opt !h-7 gap-1.5"
                            onClick={() => void midiManager.scan()}
                        >
                            <RefreshIcon width={11} height={11} />
                            {scanning ? "Buscando…" : "Buscar piano USB"}
                        </button>
                        <span className="flex min-w-0 items-center gap-1.5 text-[9.5px] text-white/45">
                            <span
                                className={`h-[5px] w-[5px] shrink-0 rounded-full ${
                                    hasMidi ? "bg-emerald-400 shadow-[0_0_7px_rgba(52,211,153,0.8)]" : "bg-white/20"
                                }`}
                                aria-hidden="true"
                            />
                            <span className="truncate">{hasMidi ? "Conectado" : "Listo para conectar por USB"}</span>
                        </span>
                    </div>
                    {midi.error && (midi.permission === "denied" || midi.permission === "unsupported") && (
                        <p className="mt-2 text-[9.5px] leading-relaxed text-amber-200/55">{midi.error}</p>
                    )}

                    <div className="mt-3.5 flex items-center justify-between border border-white/[0.07] bg-white/[0.015] px-2.5 py-2">
                        <div>
                            <p className="text-[11px] text-white/78">Modo Espera</p>
                            <p className="mt-0.5 text-[9px] text-white/32">Congela la canción hasta acertar la tecla</p>
                        </div>
                        <Switch
                            checked={learnMode}
                            onChange={onToggleLearnMode}
                            accent={pal.ui}
                            label="Modo Espera"
                        />
                    </div>

                    <div className="mt-2.5">
                        <p className="mb-1.5 text-[10.5px] text-white/50">Velocidad de práctica</p>
                        <div className="grid grid-cols-4 gap-1">
                            {PRACTICE_SPEEDS.map(r => (
                                <button
                                    key={r}
                                    type="button"
                                    aria-pressed={rate === r}
                                    onClick={() => onRate(r)}
                                    className="studio-opt !px-1 font-mono"
                                    style={activeStyle(rate === r)}
                                >
                                    {r === 1 ? "1x" : `${r}x`}
                                </button>
                            ))}
                        </div>
                    </div>

                    <button
                        type="button"
                        onClick={onQuickPractice}
                        className="studio-opt mt-2.5 !h-auto w-full !flex-col !items-start gap-0.5 px-2.5 py-2 text-left"
                    >
                        <span className="text-[11px] font-medium text-white/85">Práctica rápida</span>
                        <span className="text-[9px] font-normal text-white/35">
                            Carga un ejercicio melódico corto para probar Aprender
                        </span>
                    </button>
                </Section>

                <Section title="Personalización del Teclado y 3D">
                    <p className="mb-1.5 text-[10.5px] text-white/50">Etiquetas sobre las teclas</p>
                    <div className="mb-3 grid grid-cols-2 gap-1">
                        {KEY_LABEL_ORDER.map(mode => (
                            <button
                                key={mode}
                                type="button"
                                aria-pressed={labelMode === mode}
                                onClick={() => onLabelMode(mode)}
                                className="studio-opt"
                                style={activeStyle(labelMode === mode)}
                            >
                                {KEY_LABEL_NAME[mode]}
                            </button>
                        ))}
                    </div>

                    <p className="mb-1.5 text-[10.5px] text-white/50">Cámara 3D</p>
                    <div className="mb-3 grid grid-cols-3 gap-1">
                        {VIEW_ORDER.map(v => (
                            <button
                                key={v}
                                type="button"
                                aria-pressed={view === v}
                                onClick={() => onView(v)}
                                className="studio-opt !px-1"
                                style={activeStyle(view === v)}
                            >
                                {VIEW_LABEL[v]}
                            </button>
                        ))}
                    </div>

                    <p className="mb-1.5 text-[10.5px] text-white/50">Color de notas y aura</p>
                    <div className="grid grid-cols-2 gap-1">
                        {PALETTE_ORDER.map(id => (
                            <button
                                key={id}
                                type="button"
                                aria-pressed={palette === id}
                                onClick={() => onPalette(id)}
                                className="studio-opt !justify-start !px-2"
                                style={activeStyle(palette === id)}
                            >
                                <span
                                    className="h-[6px] w-[6px] shrink-0"
                                    style={{ backgroundColor: PALETTES[id].ui }}
                                    aria-hidden="true"
                                />
                                {PALETTE_LABEL[id]}
                            </button>
                        ))}
                    </div>
                </Section>

                <section className="border-t border-white/[0.06]">
                    <button
                        type="button"
                        aria-expanded={guideOpen}
                        onClick={() => setGuideOpen(v => !v)}
                        className="flex w-full items-center justify-between px-4 py-3 text-left"
                    >
                        <span className="text-[9.5px] font-medium uppercase tracking-[0.18em] text-white/38">
                            Guía rápida
                        </span>
                        <ChevronDownIcon
                            width={12}
                            height={12}
                            className={`text-white/35 transition-transform duration-200 ${guideOpen ? "rotate-180" : ""}`}
                        />
                    </button>
                    <div
                        className="grid transition-[grid-template-rows] duration-200 ease-out"
                        style={{ gridTemplateRows: guideOpen ? "1fr" : "0fr" }}
                    >
                        <div className="overflow-hidden">
                            <ul className="space-y-2 px-4 pb-4 text-[10px] leading-relaxed text-white/42">
                                <li>
                                    <span className="text-white/72">Teclado PC:</span>{" "}
                                    <span className="text-white/65">1–M</span> teclas blancas,{" "}
                                    <span className="text-white/65">Shift</span> negras; arrastra el ratón para
                                    glissando.
                                </li>
                                <li>
                                    <span className="text-white/72">Piano USB:</span> conéctalo y pulsa{" "}
                                    <span className="text-white/65">Buscar piano USB</span> para activar Web MIDI.
                                </li>
                                <li>
                                    <span className="text-white/72">Practicar .mid:</span> arrastra tu archivo a la
                                    pantalla y activa <span className="text-white/65">Aprender</span>.
                                </li>
                            </ul>
                        </div>
                    </div>
                </section>
            </div>
        </aside>
    );
}

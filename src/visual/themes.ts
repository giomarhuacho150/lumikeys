// Transición cromática continua por registro, desde el grave profundo hasta el agudo coral.
const NOTE_STOPS: readonly [number, string][] = [
    [36, "#263caa"],
    [47, "#465fe0"],
    [48, "#176fbd"],
    [59, "#28c5e5"],
    [60, "#08a99c"],
    [71, "#54d884"],
    [72, "#c58a32"],
    [83, "#efc35a"],
    [84, "#df705f"],
    [96, "#c86c9a"],
];

const midiColor = (midi: number) => {
    const clamped = Math.max(36, Math.min(96, midi));
    let i = 0;
    while (i < NOTE_STOPS.length - 2 && clamped > NOTE_STOPS[i + 1][0]) i++;
    const [fromMidi, fromHex] = NOTE_STOPS[i];
    const [toMidi, toHex] = NOTE_STOPS[i + 1];
    const t = (clamped - fromMidi) / (toMidi - fromMidi);
    const from = [1, 3, 5].map(offset => parseInt(fromHex.slice(offset, offset + 2), 16));
    const to = [1, 3, 5].map(offset => parseInt(toHex.slice(offset, offset + 2), 16));
    return `#${from
        .map((value, channel) =>
            Math.round(value + (to[channel] - value) * t)
                .toString(16)
                .padStart(2, "0"),
        )
        .join("")}`;
};

export const NOTE_COLORS: readonly string[] = Array.from({ length: 61 }, (_, i) => midiColor(i + 36));
export const noteColor = (midi: number) => NOTE_COLORS[Math.max(0, Math.min(60, Math.round(midi) - 36))];

export type CameraView = "studio" | "low" | "top";
export const VIEW_ORDER: readonly CameraView[] = ["studio", "low", "top"] as const;
export const VIEW_LABEL: Record<CameraView, string> = {
    studio: "3D Estudio",
    low: "3D Bajo",
    top: "Cenital",
};
export function nextView(v: CameraView): CameraView {
    return VIEW_ORDER[(VIEW_ORDER.indexOf(v) + 1) % VIEW_ORDER.length];
}

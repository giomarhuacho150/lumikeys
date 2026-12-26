import { buildSong, type Song, type SongNote } from "./song";

/**
 * Mapa estándar de VirtualPiano (61 teclas, C2..C7, MIDI 36..96),
 * idéntico al mapeo QWERTY MAX de LumiKeys:
 *  - Blancas: 1..0, q..p, a..l, z..m
 *  - Negras (Shift): ! @ $ % ^ * (  y  Q W E T Y I O P S D G H J L Z C V B
 */
const VP_CHAR_TO_MIDI: Readonly<Record<string, number>> = {
    // Octava 2 & 3 (fila numérica)
    "1": 36, "!": 37,
    "2": 38, "@": 39,
    "3": 40,
    "4": 41, "$": 42,
    "5": 43, "%": 44,
    "6": 45, "^": 46,
    "7": 47,
    "8": 48, "*": 49,
    "9": 50, "(": 51,
    "0": 52,

    // Fila QWERTY (F3..A4)
    q: 53, Q: 54,
    w: 55, W: 56,
    e: 57, E: 58,
    r: 59, R: 59,
    t: 60, T: 61,
    y: 62, Y: 63,
    u: 64, U: 64,
    i: 65, I: 66,
    o: 67, O: 68,
    p: 69, P: 70,

    // Fila ASDF (B4..C6)
    a: 71, A: 71,
    s: 72, S: 73,
    d: 74, D: 75,
    f: 76, F: 76,
    g: 77, G: 78,
    h: 79, H: 80,
    j: 81, J: 82,
    k: 83, K: 83,
    l: 84, L: 85,

    // Fila ZXCV (D6..C7)
    z: 86, Z: 87,
    x: 88, X: 88,
    c: 89, C: 90,
    v: 91, V: 92,
    b: 93, B: 94,
    n: 95, N: 95,
    m: 96, M: 96,
};

const STEP_SEC = 0.22;
const CHORD_STEP_SEC = 0.32;
const ROLL_OFFSET_SEC = 0.05;
const SPACE_PAUSE_SEC = 0.20;
const EXTRA_SPACE_SEC = 0.13;
const PIPE_PAUSE_SEC = 0.38;
const LINE_PAUSE_SEC = 0.36;
const HOLD_EXTEND_SEC = 0.22;

interface RawVpEvent {
    midis: number[];
    rolled: boolean;
    time: number;
    holdBonus: number;
}

/** Cuenta cuántas notas válidas contiene una cadena en notación VirtualPiano. */
export function countVirtualPianoNotes(notation: string): number {
    let count = 0;
    for (let i = 0; i < notation.length; i++) {
        if (VP_CHAR_TO_MIDI[notation[i]] !== undefined) count++;
    }
    return count;
}

/**
 * Convierte notación estándar de VirtualPiano (ej. `wro p ya d qsr a se d ro`, `[etu]`, espacios y `|`)
 * en una `Song` lista para reproducir y aprender con barras descendentes y Modo Espera.
 */
export function parseVirtualPiano(notation: string, customTitle?: string): Song {
    const src = notation.trim();
    const events: RawVpEvent[] = [];
    let t = 0;
    let i = 0;
    let spaceRun = 0;

    const flushPause = (sec: number) => {
        if (events.length > 0) {
            t += sec;
        }
    };

    while (i < src.length) {
        const ch = src[i];

        // Acorde o arpegio entre corchetes `[etu]` / `[e t u]` (o llaves `{...}`)
        if (ch === "[" || ch === "{") {
            const closeChar = ch === "[" ? "]" : "}";
            spaceRun = 0;
            i++;
            const midis: number[] = [];
            let hasSpaceInside = false;
            while (i < src.length && src[i] !== closeChar && src[i] !== "\n") {
                const c = src[i];
                if (c === " " || c === "\t") {
                    hasSpaceInside = true;
                } else {
                    const midi = VP_CHAR_TO_MIDI[c];
                    if (midi !== undefined) midis.push(midi);
                }
                i++;
            }
            if (i < src.length && src[i] === closeChar) i++;

            if (midis.length > 0) {
                events.push({
                    midis,
                    rolled: hasSpaceInside && midis.length > 1,
                    time: t,
                    holdBonus: 0,
                });
                const rollSpan = hasSpaceInside && midis.length > 1 ? (midis.length - 1) * ROLL_OFFSET_SEC : 0;
                t += CHORD_STEP_SEC + rollSpan;
            }
            continue;
        }

        // Espacios (pausas breves de fraseo)
        if (ch === " " || ch === "\t") {
            spaceRun++;
            flushPause(spaceRun === 1 ? SPACE_PAUSE_SEC : EXTRA_SPACE_SEC);
            if (events.length > 0) {
                events[events.length - 1].holdBonus += 0.14;
            }
            i++;
            continue;
        }

        // Barras de compás o pausa explícita
        if (ch === "|" || ch === "/") {
            spaceRun = 0;
            flushPause(PIPE_PAUSE_SEC);
            if (events.length > 0) {
                events[events.length - 1].holdBonus += 0.28;
            }
            i++;
            continue;
        }

        // Guiones / puntos (prolongación de nota anterior)
        if (ch === "-" || ch === "." || ch === "_") {
            spaceRun = 0;
            flushPause(HOLD_EXTEND_SEC);
            if (events.length > 0) {
                events[events.length - 1].holdBonus += HOLD_EXTEND_SEC;
            }
            i++;
            continue;
        }

        // Saltos de línea
        if (ch === "\n" || ch === "\r") {
            if (ch === "\r" && src[i + 1] === "\n") i++;
            if (spaceRun === 0) {
                flushPause(LINE_PAUSE_SEC);
                if (events.length > 0) {
                    events[events.length - 1].holdBonus += 0.24;
                }
            }
            spaceRun = 1;
            i++;
            continue;
        }

        spaceRun = 0;
        const midi = VP_CHAR_TO_MIDI[ch];
        if (midi !== undefined) {
            events.push({
                midis: [midi],
                rolled: false,
                time: t,
                holdBonus: 0,
            });
            t += STEP_SEC;
        }
        i++;
    }

    if (events.length === 0) {
        throw new Error("empty-vp");
    }

    const rawNotes: SongNote[] = [];
    for (let idx = 0; idx < events.length; idx++) {
        const ev = events[idx];
        const nextTime = idx + 1 < events.length ? events[idx + 1].time : ev.time + 0.85;
        const gap = Math.max(0.18, nextTime - ev.time);
        const isChord = ev.midis.length > 1;

        for (let k = 0; k < ev.midis.length; k++) {
            const midi = ev.midis[k];
            const onset = ev.time + (ev.rolled ? k * ROLL_OFFSET_SEC : 0);
            const hand: 0 | 1 = midi < 60 ? 1 : 0;
            const baseDur = hand === 1 ? Math.max(0.48, gap * 1.38) : Math.max(0.32, gap * 1.12);
            const duration = Math.min(hand === 1 ? 1.85 : 1.35, baseDur + ev.holdBonus);
            const velocity = isChord
                ? k === ev.midis.length - 1
                    ? 0.82
                    : 0.68
                : hand === 1
                  ? 0.72
                  : 0.78;

            rawNotes.push({
                midi,
                time: onset,
                duration,
                velocity,
                hand,
            });
        }
    }

    const preview = src
        .replace(/\s+/g, " ")
        .slice(0, 22)
        .trim();
    const title = customTitle?.trim() || (preview ? `VP · ${preview}` : "Partitura VirtualPiano");
    return buildSong(`vp:${Date.now()}`, title, rawNotes);
}

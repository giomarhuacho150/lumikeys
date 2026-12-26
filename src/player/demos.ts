import { buildSong, parseMidiArrayBuffer, type Song, type SongNote } from "./song";

export interface DemoSpec {
    id: string;
    title: string;
    meta: string;
    build: () => Song;
}

export interface MidiDemoManifestEntry {
    id: string;
    title: string;
    composer: string;
    file: string;
}

export interface DemoCatalogItem {
    id: string;
    title: string;
    composer?: string;
    badge: string;
    source: "midi" | "builtin";
    file?: string;
}

const NOTE_MAP: Record<string, number> = {
    C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5, "F#": 6, Gb: 6,
    G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11,
};

function m(name: string): number {
    const match = /^([A-G][#b]?)(-?\d)$/.exec(name);
    if (!match) throw new Error(`Invalid note ${name}`);
    return (parseInt(match[2], 10) + 1) * 12 + NOTE_MAP[match[1]];
}

function push(
    out: SongNote[],
    note: string | number,
    beat: number,
    durBeats: number,
    bpm: number,
    vel: number,
    hand: 0 | 1,
) {
    const spb = 60 / bpm;
    out.push({
        midi: typeof note === "string" ? m(note) : note,
        time: beat * spb,
        duration: durBeats * spb,
        velocity: Math.max(0.18, Math.min(1, vel)),
        hand,
    });
}

/**
 * 1. Nocturno en Mi menor — Arpegios románticos en mano izquierda + melodía expresiva con clímax en octavas.
 */
function buildNocturneEm(): Song {
    const bpm = 78;
    const notes: SongNote[] = [];

    // Progresión de 8 compases en 6/8 (6 corcheas por compás = 3 tiempos de negra)
    const chords: readonly { lh: readonly string[]; rh: readonly [string, number, number, number][] }[] = [
        {
            lh: ["E2", "B2", "E3", "G3", "B3", "E3"],
            rh: [
                ["B4", 0, 1.5, 0.74],
                ["G5", 1.5, 1.0, 0.84],
                ["F#5", 2.5, 0.5, 0.76],
            ],
        },
        {
            lh: ["C2", "G2", "C3", "E3", "G3", "C3"],
            rh: [
                ["E5", 0, 1.5, 0.78],
                ["D5", 1.5, 0.5, 0.7],
                ["C5", 2.0, 0.5, 0.68],
                ["B4", 2.5, 0.5, 0.65],
            ],
        },
        {
            lh: ["A2", "E3", "A3", "C4", "E4", "A3"],
            rh: [
                ["C5", 0, 1.25, 0.76],
                ["E5", 1.25, 0.75, 0.8],
                ["A5", 2.0, 1.0, 0.88],
            ],
        },
        {
            lh: ["B2", "F#3", "B3", "D#4", "F#4", "B3"],
            rh: [
                ["G5", 0, 0.5, 0.84],
                ["F#5", 0.5, 1.5, 0.8],
                ["D#5", 2.0, 1.0, 0.72],
            ],
        },
        {
            lh: ["E2", "B2", "G3", "B3", "E4", "B3"],
            rh: [
                ["E5", 0, 0.5, 0.8],
                ["G5", 0.5, 0.5, 0.84],
                ["B5", 1.0, 1.5, 0.94],
                ["A5", 2.5, 0.5, 0.84],
            ],
        },
        {
            lh: ["C2", "G2", "E3", "G3", "C4", "G3"],
            rh: [
                ["G5", 0, 1.0, 0.86],
                ["F#5", 1.0, 0.5, 0.8],
                ["E5", 1.5, 1.0, 0.82],
                ["G5", 2.5, 0.5, 0.76],
            ],
        },
        {
            lh: ["D2", "A2", "F#3", "A3", "D4", "A3"],
            rh: [
                ["F#5", 0, 1.0, 0.84],
                ["E5", 1.0, 0.5, 0.78],
                ["D5", 1.5, 0.75, 0.75],
                ["A4", 2.25, 0.75, 0.7],
            ],
        },
        {
            lh: ["E2", "B2", "E3", "G3", "B3", "E4"],
            rh: [
                ["B4", 0, 2.8, 0.76],
                ["E5", 0.08, 2.7, 0.84],
                ["G5", 0.16, 2.6, 0.88],
            ],
        },
    ];

    // Dos vueltas: la segunda eleva intensidad y añade brillo en octavas
    for (let pass = 0; pass < 2; pass++) {
        chords.forEach((bar, bIdx) => {
            const barBeat = (pass * chords.length + bIdx) * 3;
            const dyn = pass === 1 ? 1.08 : 0.94;
            bar.lh.forEach((n, step) => {
                const vel = (step === 0 ? 0.72 : 0.52 + (step % 3) * 0.06) * dyn;
                push(notes, n, barBeat + step * 0.5, step === 0 ? 2.4 : 0.9, bpm, vel, 1);
            });
            for (const [n, offset, dur, v] of bar.rh) {
                push(notes, n, barBeat + offset, dur, bpm, v * dyn, 0);
                if (pass === 1 && v >= 0.82 && bIdx < 7) {
                    push(notes, m(n) - 12, barBeat + offset, dur * 0.9, bpm, v * 0.65, 0);
                }
            }
        });
    }

    // Acorde final resonante
    const endBeat = chords.length * 2 * 3;
    ["E2", "B2", "E3"].forEach((n, i) => push(notes, n, endBeat + i * 0.07, 4.5, bpm, 0.75, 1));
    ["G4", "B4", "E5", "G5", "B5"].forEach((n, i) =>
        push(notes, n, endBeat + 0.18 + i * 0.09, 4.2, bpm, 0.72 + i * 0.05, 0),
    );

    return buildSong("demo:nocturne-em", "Nocturno en Mi menor", notes);
}

/**
 * 2. Preludio Solar — Cascadas luminosas de semicorcheas entre ambas manos (ideal para torbellinos fluidos).
 */
function buildSolarPrelude(): Song {
    const bpm = 104;
    const notes: SongNote[] = [];

    const progression: readonly { bass: [string, string]; arp: readonly string[] }[] = [
        { bass: ["C3", "G3"], arp: ["C4", "E4", "G4", "B4", "C5", "E5", "G5", "E5"] },
        { bass: ["A2", "E3"], arp: ["A3", "C4", "E4", "G4", "A4", "C5", "E5", "C5"] },
        { bass: ["F2", "C3"], arp: ["F3", "A3", "C4", "E4", "F4", "A4", "C5", "A4"] },
        { bass: ["G2", "D3"], arp: ["G3", "B3", "D4", "F#4", "G4", "B4", "D5", "B4"] },
        { bass: ["E2", "B2"], arp: ["E3", "G3", "B3", "D4", "E4", "G4", "B4", "G4"] },
        { bass: ["F2", "C3"], arp: ["A3", "C4", "E4", "G4", "A4", "C5", "E5", "G5"] },
        { bass: ["D2", "A2"], arp: ["F3", "A3", "C4", "D4", "F4", "A4", "D5", "F5"] },
        { bass: ["G2", "D3"], arp: ["G3", "B3", "D4", "G4", "B4", "D5", "G5", "D5"] },
    ];

    for (let pass = 0; pass < 2; pass++) {
        progression.forEach((p, idx) => {
            const barBeat = (pass * progression.length + idx) * 4;
            const boost = pass === 1 ? 1.1 : 0.95;
            // Bajo sostenido en pulso 1 y 3
            push(notes, p.bass[0], barBeat, 3.6, bpm, 0.74 * boost, 1);
            push(notes, p.bass[1], barBeat + 0.25, 3.2, bpm, 0.62 * boost, 1);
            if (pass === 1) {
                push(notes, m(p.bass[0]) + 12, barBeat + 2.0, 1.8, bpm, 0.64, 1);
            }
            // Dos oleadas de 8 semicorcheas por compás
            for (let wave = 0; wave < 2; wave++) {
                p.arp.forEach((n, step) => {
                    const beat = barBeat + wave * 2 + step * 0.25;
                    const arch = Math.sin((step / 7) * Math.PI);
                    const midi = pass === 1 && wave === 1 && step >= 4 ? m(n) + 12 : m(n);
                    push(notes, midi, beat, 0.65, bpm, (0.56 + arch * 0.32) * boost, 0);
                });
            }
        });
    }

    const endBeat = progression.length * 2 * 4;
    ["C2", "G2", "C3"].forEach((n, i) => push(notes, n, endBeat + i * 0.08, 4.5, bpm, 0.8, 1));
    ["E4", "G4", "B4", "C5", "E5", "G5", "C6"].forEach((n, i) =>
        push(notes, n, endBeat + 0.16 + i * 0.07, 4.2, bpm, 0.74 + i * 0.035, 0),
    );

    return buildSong("demo:solar-prelude", "Preludio Solar", notes);
}

/**
 * 3. Lluvia de Medianoche — Ostinato hipnótico cinematográfico con bajos profundos en octavas (Dm).
 */
function buildMidnightRain(): Song {
    const bpm = 112;
    const notes: SongNote[] = [];

    const bars: readonly { bass: string; top: string; pulse: readonly string[] }[] = [
        { bass: "D2", top: "A5", pulse: ["A4", "D5", "F5", "A4", "D5", "F5", "A4", "E5"] },
        { bass: "Bb1", top: "G5", pulse: ["A4", "D5", "F5", "A4", "D5", "F5", "A4", "E5"] },
        { bass: "F2", top: "C6", pulse: ["A4", "C5", "F5", "A4", "C5", "F5", "A4", "E5"] },
        { bass: "C2", top: "E5", pulse: ["G4", "C5", "E5", "G4", "C5", "E5", "G4", "D5"] },
        { bass: "D2", top: "F5", pulse: ["A4", "D5", "F5", "A5", "F5", "D5", "A4", "F5"] },
        { bass: "G2", top: "Bb5", pulse: ["Bb4", "D5", "G5", "Bb5", "G5", "D5", "Bb4", "G5"] },
        { bass: "Bb2", top: "A5", pulse: ["D5", "F5", "A5", "D6", "A5", "F5", "D5", "A5"] },
        { bass: "A2", top: "G5", pulse: ["C#5", "E5", "A5", "C#6", "A5", "E5", "C#5", "G5"] },
    ];

    for (let pass = 0; pass < 2; pass++) {
        bars.forEach((b, idx) => {
            const barBeat = (pass * bars.length + idx) * 4;
            const crescendo = 0.72 + (pass * 0.22) + (idx / bars.length) * 0.14;
            const bassMidi = m(b.bass);
            // Octavas graves potentes en mano izquierda
            push(notes, bassMidi, barBeat, 3.8, bpm, Math.min(1, 0.76 * crescendo), 1);
            push(notes, bassMidi + 12, barBeat, 3.8, bpm, Math.min(1, 0.7 * crescendo), 1);
            if (pass === 1) {
                push(notes, bassMidi + 19, barBeat + 1.0, 2.5, bpm, 0.62, 1);
                push(notes, bassMidi + 12, barBeat + 2.0, 1.8, bpm, 0.66, 1);
            }
            // Ostinato cristalino en mano derecha
            b.pulse.forEach((n, step) => {
                const vel = (step % 3 === 0 ? 0.82 : 0.62) * Math.min(1.08, crescendo);
                push(notes, n, barBeat + step * 0.5, 0.55, bpm, vel, 0);
            });
            // Nota campana en registros agudos en el segundo pase
            if (pass === 1) {
                push(notes, b.top, barBeat + 0.02, 2.2, bpm, 0.9, 0);
            }
        });
    }

    const endBeat = bars.length * 2 * 4;
    ["D2", "A2", "D3"].forEach((n, i) => push(notes, n, endBeat + i * 0.06, 5.0, bpm, 0.86, 1));
    ["F4", "A4", "D5", "F5", "A5", "D6"].forEach((n, i) =>
        push(notes, n, endBeat + 0.12 + i * 0.08, 4.8, bpm, 0.78 + i * 0.03, 0),
    );

    return buildSong("demo:midnight-rain", "Lluvia de Medianoche", notes);
}

/**
 * 4. Estudio Cromático — Acordes impresionistas brillantes y vuelos rápidos de registro completo (F#m / A).
 */
function buildChromaticEtude(): Song {
    const bpm = 96;
    const notes: SongNote[] = [];

    const phrases: readonly { chord: readonly string[]; run: readonly string[] }[] = [
        { chord: ["F#2", "C#3", "F#3", "A3"], run: ["C#4", "F#4", "G#4", "A4", "C#5", "E5", "F#5", "A5", "G#5", "E5", "C#5", "A4"] },
        { chord: ["D2", "A2", "D3", "F#3"], run: ["A3", "D4", "E4", "F#4", "A4", "C#5", "D5", "F#5", "E5", "C#5", "A4", "F#4"] },
        { chord: ["A2", "E3", "A3", "C#4"], run: ["E4", "A4", "B4", "C#5", "E5", "G#5", "A5", "B5", "C#6", "A5", "E5", "C#5"] },
        { chord: ["E2", "B2", "E3", "G#3"], run: ["B3", "E4", "F#4", "G#4", "B4", "D#5", "E5", "G#5", "F#5", "E5", "B4", "G#4"] },
        { chord: ["C#2", "G#2", "C#3", "E3"], run: ["G#3", "C#4", "E4", "G#4", "B4", "C#5", "E5", "G#5", "B5", "G#5", "E5", "C#5"] },
        { chord: ["D2", "A2", "F#3", "A3"], run: ["C#4", "E4", "F#4", "A4", "C#5", "E5", "F#5", "A5", "C#6", "A5", "F#5", "E5"] },
        { chord: ["B2", "F#3", "B3", "D4"], run: ["F#4", "A4", "B4", "D5", "F#5", "A5", "B5", "D6", "B5", "A5", "F#5", "D5"] },
        { chord: ["C#2", "G#2", "C#3", "F3"], run: ["G#3", "C#4", "F4", "G#4", "B4", "C#5", "F5", "G#5", "B5", "G#5", "F5", "C#5"] },
    ];

    phrases.forEach((p, idx) => {
        const barBeat = idx * 4;
        // Arpegio rodado de mano izquierda
        p.chord.forEach((n, i) => {
            push(notes, n, barBeat + i * 0.14, 3.6 - i * 0.14, bpm, 0.72 - i * 0.04, 1);
        });
        // Vuelo de tresillos fluidos (12 notas en 4 tiempos)
        p.run.forEach((n, i) => {
            const beat = barBeat + i * (4 / 12);
            const curve = Math.sin((i / 11) * Math.PI);
            push(notes, n, beat, 0.52, bpm, 0.58 + curve * 0.36, 0);
        });
    });

    const endBeat = phrases.length * 4;
    ["F#2", "C#3", "F#3"].forEach((n, i) => push(notes, n, endBeat + i * 0.08, 4.5, bpm, 0.82, 1));
    ["A4", "C#5", "E5", "G#5", "A5", "C#6", "F#6"].forEach((n, i) =>
        push(notes, n, endBeat + 0.18 + i * 0.08, 4.4, bpm, 0.76 + i * 0.03, 0),
    );

    return buildSong("demo:chromatic-etude", "Estudio Cromático", notes);
}

export const DEMO_SPECS: readonly DemoSpec[] = [
    { id: "demo:nocturne-em", title: "Nocturno en Mi menor", meta: "Expresivo · 0:39", build: buildNocturneEm },
    { id: "demo:solar-prelude", title: "Preludio Solar", meta: "Arpegios · 0:40", build: buildSolarPrelude },
    { id: "demo:midnight-rain", title: "Lluvia de Medianoche", meta: "Cinemático · 0:38", build: buildMidnightRain },
    { id: "demo:chromatic-etude", title: "Estudio Cromático", meta: "Impresionista · 0:24", build: buildChromaticEtude },
];

export const BUILTIN_DEMO_ITEMS: readonly DemoCatalogItem[] = DEMO_SPECS.map(d => ({
    id: d.id,
    title: d.title,
    badge: d.meta.split("·").pop()?.trim() ?? "",
    source: "builtin",
}));

const demoCache = new Map<string, Song>();
const manifestEntryById = new Map<string, MidiDemoManifestEntry>();
let catalogPromise: Promise<readonly DemoCatalogItem[]> | null = null;

function resolvePublicUrl(relPath: string): string {
    const base = import.meta.env.BASE_URL || "/";
    const normalizedBase = base.endsWith("/") ? base : `${base}/`;
    const normalizedPath = relPath.replace(/^\/+/, "");
    return `${normalizedBase}${normalizedPath}`;
}

function resolveDemoMidiUrl(file: string): string {
    const trimmed = file.trim().replace(/^\/+/, "");
    const withDir = trimmed.startsWith("demos/") ? trimmed : `demos/${trimmed}`;
    const encoded = withDir
        .split("/")
        .map(seg => encodeURIComponent(seg))
        .join("/");
    return resolvePublicUrl(encoded);
}

function isManifestEntry(v: unknown): v is MidiDemoManifestEntry {
    if (!v || typeof v !== "object") return false;
    const obj = v as Record<string, unknown>;
    return (
        typeof obj.id === "string" &&
        obj.id.trim().length > 0 &&
        typeof obj.title === "string" &&
        obj.title.trim().length > 0 &&
        typeof obj.file === "string" &&
        obj.file.trim().length > 0 &&
        (obj.composer === undefined || typeof obj.composer === "string")
    );
}

/**
 * Carga `public/demos/manifest.json` usando `import.meta.env.BASE_URL`.
 * Si contiene archivos `.mid`, aparecen primero seguidos de las demos integradas;
 * si está vacío o no existe, hace fallback automático a las demos integradas.
 */
export function loadDemoCatalog(): Promise<readonly DemoCatalogItem[]> {
    if (catalogPromise) return catalogPromise;

    catalogPromise = (async () => {
        try {
            const res = await fetch(resolvePublicUrl("demos/manifest.json"), { cache: "no-cache" });
            if (!res.ok) return BUILTIN_DEMO_ITEMS;
            const data: unknown = await res.json();
            const rawSongs = Array.isArray(data)
                ? data
                : data && typeof data === "object" && Array.isArray((data as { songs?: unknown }).songs)
                  ? (data as { songs: unknown[] }).songs
                  : [];

            manifestEntryById.clear();
            const midiItems: DemoCatalogItem[] = [];
            for (const item of rawSongs) {
                if (!isManifestEntry(item)) continue;
                const entry: MidiDemoManifestEntry = {
                    id: item.id.trim(),
                    title: item.title.trim(),
                    composer: typeof item.composer === "string" ? item.composer.trim() : "",
                    file: item.file.trim(),
                };
                manifestEntryById.set(entry.id, entry);
                midiItems.push({
                    id: entry.id,
                    title: entry.title,
                    composer: entry.composer || undefined,
                    badge: ".mid",
                    source: "midi",
                    file: entry.file,
                });
            }

            return midiItems.length > 0 ? [...midiItems, ...BUILTIN_DEMO_ITEMS] : BUILTIN_DEMO_ITEMS;
        } catch {
            return BUILTIN_DEMO_ITEMS;
        }
    })();

    return catalogPromise;
}

export function getDemoSong(id: string): Song {
    let song = demoCache.get(id);
    if (!song) {
        const spec = DEMO_SPECS.find(d => d.id === id) ?? DEMO_SPECS[0];
        song = spec.build();
        demoCache.set(spec.id, song);
    }
    return song;
}

/** Carga una demo real `.mid` del manifiesto (via `@tonejs/midi`) o una demo integrada. */
export async function loadDemoSong(id: string): Promise<Song> {
    const cached = demoCache.get(id);
    if (cached) return cached;

    if (!manifestEntryById.has(id)) {
        await loadDemoCatalog();
    }
    const manifestEntry = manifestEntryById.get(id);
    if (manifestEntry) {
        const res = await fetch(resolveDemoMidiUrl(manifestEntry.file));
        if (!res.ok) {
            throw new Error(`No se pudo descargar ${manifestEntry.file} (${res.status})`);
        }
        const buf = await res.arrayBuffer();
        const song = parseMidiArrayBuffer(buf, manifestEntry.id, manifestEntry.title, true);
        demoCache.set(manifestEntry.id, song);
        return song;
    }

    return getDemoSong(id);
}

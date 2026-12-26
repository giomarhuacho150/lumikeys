import * as THREE from "three";

// ---------------------------------------------------------------------------
// Atmósferas duales armónicas de estudio (Cero arcoíris de 12 colores)
// ---------------------------------------------------------------------------
export type AtmosphereId = "nocturno" | "obsidiana" | "abismo";

export const ATMOSPHERE_ORDER: readonly AtmosphereId[] = [
    "nocturno",
    "obsidiana",
    "abismo",
] as const;

export interface AtmosphereSpec {
    id: AtmosphereId;
    label: string;
    tonePair: string;
    accent: string;
    coolSwatch: string;
    warmSwatch: string;
    vignetteGlow: string;
    chordBloomTint: string;
    chordBloomBoost: number;
    bassPrimary: string;
    bassHighlight: string;
    treblePrimary: string;
    trebleHighlight: string;
    horizonCenter: string;
    coreTint: string;
}

export const ATMOSPHERES: Record<AtmosphereId, AtmosphereSpec> = {
    nocturno: {
        id: "nocturno",
        label: "Nocturno",
        tonePair: "Zafiro · Champán",
        accent: "#8abfff",
        coolSwatch: "#66b2ff",
        warmSwatch: "#f3bd68",
        vignetteGlow: "#26190e",
        chordBloomTint: "#f6c97e",
        chordBloomBoost: 1.18,
        bassPrimary: "#66b2ff",
        bassHighlight: "#b8dcff",
        treblePrimary: "#f3bd68",
        trebleHighlight: "#ffedd2",
        horizonCenter: "#cbd6e6",
        coreTint: "#fff9ef",
    },
    obsidiana: {
        id: "obsidiana",
        label: "Obsidiana",
        tonePair: "Marfil · Cobre",
        accent: "#e69450",
        coolSwatch: "#ebe2d3",
        warmSwatch: "#dd7738",
        vignetteGlow: "#2b160a",
        chordBloomTint: "#f0944d",
        chordBloomBoost: 1.25,
        bassPrimary: "#D4C9B8",
        bassHighlight: "#F6EFE4",
        treblePrimary: "#DC7434",
        trebleHighlight: "#FFC68E",
        horizonCenter: "#e6b68e",
        coreTint: "#fff7ec",
    },
    abismo: {
        id: "abismo",
        label: "Abismo",
        tonePair: "Cian · Violeta",
        accent: "#3dd8d1",
        coolSwatch: "#20c4c7",
        warmSwatch: "#9c72f5",
        vignetteGlow: "#111824",
        chordBloomTint: "#6ec4e8",
        chordBloomBoost: 1.0,
        bassPrimary: "#18B5B9",
        bassHighlight: "#7AF2EE",
        treblePrimary: "#8E63EB",
        trebleHighlight: "#DAC5FF",
        horizonCenter: "#5ca2e0",
        coreTint: "#f2f8ff",
    },
};

export const ATMOSPHERE_ACCENT: Record<AtmosphereId, string> = {
    nocturno: ATMOSPHERES.nocturno.accent,
    obsidiana: ATMOSPHERES.obsidiana.accent,
    abismo: ATMOSPHERES.abismo.accent,
};

interface CompiledPalette {
    bassPrimary: THREE.Color;
    bassHighlight: THREE.Color;
    treblePrimary: THREE.Color;
    trebleHighlight: THREE.Color;
    horizonCenter: THREE.Color;
    coreTint: THREE.Color;
}

const COMPILED: Record<AtmosphereId, CompiledPalette> = {
    nocturno: compilePalette(ATMOSPHERES.nocturno),
    obsidiana: compilePalette(ATMOSPHERES.obsidiana),
    abismo: compilePalette(ATMOSPHERES.abismo),
};

function compilePalette(spec: AtmosphereSpec): CompiledPalette {
    return {
        bassPrimary: new THREE.Color(spec.bassPrimary),
        bassHighlight: new THREE.Color(spec.bassHighlight),
        treblePrimary: new THREE.Color(spec.treblePrimary),
        trebleHighlight: new THREE.Color(spec.trebleHighlight),
        horizonCenter: new THREE.Color(spec.horizonCenter),
        coreTint: new THREE.Color(spec.coreTint),
    };
}

// Pre-allocated scratch colors (zero runtime GC allocations)
const _tmpCool = new THREE.Color();
const _tmpWarm = new THREE.Color();
const _softWhite = new THREE.Color("#fffaf2");

export interface HorizonColors {
    left: THREE.Color;
    center: THREE.Color;
    right: THREE.Color;
    core: THREE.Color;
}

export function getHorizonColors(atmosphere: AtmosphereId): HorizonColors {
    const p = COMPILED[atmosphere];
    return {
        left: p.bassPrimary.clone(),
        center: p.horizonCenter.clone(),
        right: p.treblePrimary.clone(),
        core: p.coreTint.clone(),
    };
}

/**
 * Resuelve el tono armónico de una nota:
 * - En `Aprender` / reproducción de canción (`hand` definido: `1` = mano izquierda, `0` = mano derecha):
 *   separa limpiamente el tono frío (bajo/izquierda) y el tono cálido (agudo/derecha).
 * - En `Tocar` (Free Play, `hand === undefined`):
 *   funde suavemente desde el registro grave frío hasta el registro agudo cálido a lo largo del teclado,
 *   con un sutil brillo armónico en acordes (`chordShimmer` 0..1) para que cualquier acorde luzca cohesivo.
 * Cero asignaciones por fotograma: escribe directamente en `out`.
 */
export function resolveNoteColor(
    out: THREE.Color,
    atmosphere: AtmosphereId,
    midi: number,
    hand?: 0 | 1,
    chordShimmer = 0,
): THREE.Color {
    const p = COMPILED[atmosphere];

    if (hand !== undefined) {
        if (hand === 1) {
            const reg = Math.max(0, Math.min(1, (midi - 24) / 42));
            return out.copy(p.bassPrimary).lerp(p.bassHighlight, reg * 0.52);
        }
        const reg = Math.max(0, Math.min(1, (midi - 54) / 42));
        return out.copy(p.treblePrimary).lerp(p.trebleHighlight, reg * 0.48);
    }

    // Free Play ("Tocar"): transición continua grave -> agudo con brillo armónico sutil en acordes
    const rawT = Math.max(0, Math.min(1, (midi - 34) / (86 - 34)));
    let s = rawT * rawT * (3 - 2 * rawT);

    if (chordShimmer > 0.001) {
        // Desfase armónico delicado por intervalos (terceras/quintas) sin salir de la paleta dual
        const harmonicPhase = Math.sin(midi * 2.0943951) * 0.085 * chordShimmer;
        s = Math.max(0, Math.min(1, s + harmonicPhase));
    }

    const coolLift = Math.min(1, s * 0.72 + chordShimmer * 0.14);
    const warmLift = Math.min(1, Math.max(0, (s - 0.32) / 0.68) * 0.56 + chordShimmer * 0.16);

    _tmpCool.copy(p.bassPrimary).lerp(p.bassHighlight, coolLift);
    _tmpWarm.copy(p.treblePrimary).lerp(p.trebleHighlight, warmLift);

    return out.copy(_tmpCool).lerp(_tmpWarm, s);
}

/**
 * Núcleo luminoso cálido-perlado tintado por la nota (evita saturación blanca en acordes).
 */
export function resolveCoreColor(out: THREE.Color, noteColor: THREE.Color): THREE.Color {
    return out.copy(noteColor).lerp(_softWhite, 0.52);
}

/** Tono para motas de polvo luminoso y bordes especulares. */
export function resolveSparkColor(out: THREE.Color, noteColor: THREE.Color): THREE.Color {
    return out.copy(noteColor).lerp(_softWhite, 0.34);
}

export function resolveNoteHex(atmosphere: AtmosphereId, midi: number, hand?: 0 | 1): string {
    const c = resolveNoteColor(new THREE.Color(), atmosphere, midi, hand);
    return `#${c.getHexString()}`;
}

// ---------------------------------------------------------------------------
// Rangos de teclado (61 por defecto / 76 / 88 teclas)
// ---------------------------------------------------------------------------
export type KeyboardRange = 61 | 76 | 88;
export const KEYBOARD_RANGES: readonly KeyboardRange[] = [61, 76, 88] as const;

export const KEYBOARD_RANGE_BOUNDS: Record<KeyboardRange, { lo: number; hi: number; label: string }> = {
    61: { lo: 36, hi: 96, label: "C2–C7" },
    76: { lo: 28, hi: 103, label: "E1–G7" },
    88: { lo: 21, hi: 108, label: "A0–C8" },
};

// ---------------------------------------------------------------------------
// Presets de cámara
// ---------------------------------------------------------------------------
export type CameraView = "studio" | "cinematic" | "top";
export const VIEW_ORDER: readonly CameraView[] = ["studio", "cinematic", "top"] as const;
export const VIEW_LABEL: Record<CameraView, string> = {
    studio: "Estudio",
    cinematic: "Cinemática",
    top: "Cenital",
};
export function nextView(v: CameraView): CameraView {
    return VIEW_ORDER[(VIEW_ORDER.indexOf(v) + 1) % VIEW_ORDER.length];
}

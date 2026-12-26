import * as THREE from "three";

// ---------------------------------------------------------------------------
// Adaptive Wallpaper Palette & Presets (Klementine-style calm optical craft)
// ---------------------------------------------------------------------------

export type BuiltinWallpaperId = "dusk-window" | "forest-teal" | "lamp-study" | "twilight-indigo";
export type WallpaperId = BuiltinWallpaperId | "custom";

export const BUILTIN_WALLPAPER_ORDER: readonly BuiltinWallpaperId[] = [
    "dusk-window",
    "forest-teal",
    "lamp-study",
    "twilight-indigo",
] as const;

export interface AdaptivePalette {
    /** Cool / secondary tone for left hand & lower register */
    leftHex: string;
    leftHighlightHex: string;
    /** Warm / primary tone for right hand & upper register */
    rightHex: string;
    rightHighlightHex: string;
    /** Luminous HUD accent for active pills & playback progress */
    accentHex: string;
    /** Ambient sky/bounce light color for 3D keyboard integration */
    ambientHex: string;
    /** Smoked-glass dark base RGB ("r, g, b") tinted subtly from wallpaper mood */
    hudSurfaceRgb: string;
    /** Secondary deeper smoked-glass RGB ("r, g, b") for popovers & wells */
    hudDeepRgb: string;
    /** Subtle ambient border highlight RGB ("r, g, b") */
    hudBorderRgb: string;
}

export interface WallpaperPresetSpec {
    id: BuiltinWallpaperId;
    label: string;
    swatchA: string;
    swatchB: string;
    swatchC: string;
    fallbackPalette: AdaptivePalette;
}

export const WALLPAPER_PRESETS: Record<BuiltinWallpaperId, WallpaperPresetSpec> = {
    "dusk-window": {
        id: "dusk-window",
        label: "Atardecer",
        swatchA: "#2c243b",
        swatchB: "#7a4d5c",
        swatchC: "#d99662",
        fallbackPalette: {
            leftHex: "#5bb8f5",
            leftHighlightHex: "#c9ebff",
            rightHex: "#f7a44c",
            rightHighlightHex: "#ffe6c4",
            accentHex: "#f7aa56",
            ambientHex: "#b89088",
            hudSurfaceRgb: "24, 21, 31",
            hudDeepRgb: "16, 14, 22",
            hudBorderRgb: "238, 214, 198",
        },
    },
    "forest-teal": {
        id: "forest-teal",
        label: "Bosque",
        swatchA: "#0f2027",
        swatchB: "#1e4449",
        swatchC: "#4d8a7e",
        fallbackPalette: {
            leftHex: "#42d9c8",
            leftHighlightHex: "#c4fff6",
            rightHex: "#f5b856",
            rightHighlightHex: "#ffecc4",
            accentHex: "#4edcc9",
            ambientHex: "#6fb3ac",
            hudSurfaceRgb: "15, 27, 30",
            hudDeepRgb: "10, 19, 22",
            hudBorderRgb: "194, 232, 226",
        },
    },
    "lamp-study": {
        id: "lamp-study",
        label: "Estudio",
        swatchA: "#1c1715",
        swatchB: "#4e3422",
        swatchC: "#c48440",
        fallbackPalette: {
            leftHex: "#7aa2f5",
            leftHighlightHex: "#d6e4ff",
            rightHex: "#f6c453",
            rightHighlightHex: "#fff0c4",
            accentHex: "#f4be4c",
            ambientHex: "#b89678",
            hudSurfaceRgb: "26, 21, 18",
            hudDeepRgb: "18, 14, 12",
            hudBorderRgb: "242, 222, 196",
        },
    },
    "twilight-indigo": {
        id: "twilight-indigo",
        label: "Índigo",
        swatchA: "#10162b",
        swatchB: "#242c54",
        swatchC: "#5c5b9e",
        fallbackPalette: {
            leftHex: "#6ed6ff",
            leftHighlightHex: "#d6f4ff",
            rightHex: "#e3a1ff",
            rightHighlightHex: "#f7e3ff",
            accentHex: "#7cdbff",
            ambientHex: "#96a8de",
            hudSurfaceRgb: "16, 20, 34",
            hudDeepRgb: "11, 14, 25",
            hudBorderRgb: "204, 218, 248",
        },
    },
};

export function getPresetPalette(id: BuiltinWallpaperId): AdaptivePalette {
    return WALLPAPER_PRESETS[id].fallbackPalette;
}

export interface CompiledAdaptivePalette {
    left: THREE.Color;
    leftHighlight: THREE.Color;
    right: THREE.Color;
    rightHighlight: THREE.Color;
    accent: THREE.Color;
    ambient: THREE.Color;
}

export function createCompiledPalette(p: AdaptivePalette): CompiledAdaptivePalette {
    return {
        left: new THREE.Color(p.leftHex),
        leftHighlight: new THREE.Color(p.leftHighlightHex),
        right: new THREE.Color(p.rightHex),
        rightHighlight: new THREE.Color(p.rightHighlightHex),
        accent: new THREE.Color(p.accentHex),
        ambient: new THREE.Color(p.ambientHex),
    };
}

export function copyPaletteInto(target: CompiledAdaptivePalette, p: AdaptivePalette) {
    target.left.set(p.leftHex);
    target.leftHighlight.set(p.leftHighlightHex);
    target.right.set(p.rightHex);
    target.rightHighlight.set(p.rightHighlightHex);
    target.accent.set(p.accentHex);
    target.ambient.set(p.ambientHex);
}

export function lerpCompiledPalette(
    cur: CompiledAdaptivePalette,
    tgt: CompiledAdaptivePalette,
    alpha: number,
) {
    cur.left.lerp(tgt.left, alpha);
    cur.leftHighlight.lerp(tgt.leftHighlight, alpha);
    cur.right.lerp(tgt.right, alpha);
    cur.rightHighlight.lerp(tgt.rightHighlight, alpha);
    cur.accent.lerp(tgt.accent, alpha);
    cur.ambient.lerp(tgt.ambient, alpha);
}

// Pre-allocated scratch colors (zero runtime GC allocations)
const _tmpLeft = new THREE.Color();
const _tmpRight = new THREE.Color();
const _pureCoreWhite = new THREE.Color("#ffffff");

/**
 * Resuelve el color adaptativo de una nota a partir de la paleta extraída del fondo:
 * - En modo canción / aprendizaje (`hand` definido):
 *     - Mano izquierda (`hand === 1`): tono secundario de la paleta
 *     - Mano derecha (`hand === 0`): tono primario de la paleta
 * - En interpretación libre (`hand === undefined`):
 *     - Fundido continuo izquierda -> derecha según registro, con leve matiz armónico en acordes.
 */
export function resolveAdaptiveNoteColor(
    out: THREE.Color,
    palette: CompiledAdaptivePalette,
    midi: number,
    hand?: 0 | 1,
    chordShimmer = 0,
): THREE.Color {
    if (hand !== undefined) {
        if (hand === 1) {
            const reg = Math.max(0, Math.min(1, (midi - 28) / 40));
            return out.copy(palette.left).lerp(palette.leftHighlight, reg * 0.22);
        }
        const reg = Math.max(0, Math.min(1, (midi - 54) / 40));
        return out.copy(palette.right).lerp(palette.rightHighlight, reg * 0.22);
    }

    const rawT = Math.max(0, Math.min(1, (midi - 36) / (86 - 36)));
    let s = rawT * rawT * (3 - 2 * rawT);

    if (chordShimmer > 0.001) {
        s = Math.max(0, Math.min(1, s + Math.sin(midi * 2.0943951) * 0.06 * chordShimmer));
    }

    _tmpLeft.copy(palette.left).lerp(palette.leftHighlight, Math.min(1, s * 0.24 + chordShimmer * 0.1));
    _tmpRight.copy(palette.right).lerp(palette.rightHighlight, Math.min(1, Math.max(0, (s - 0.35) / 0.65) * 0.22));

    return out.copy(_tmpLeft).lerp(_tmpRight, s);
}

/** Núcleo óptico luminoso tintado suavemente por la nota sin amarillear tonos fríos. */
export function resolveCoreColor(out: THREE.Color, noteColor: THREE.Color): THREE.Color {
    return out.copy(noteColor).lerp(_pureCoreWhite, 0.42);
}

export function resolveAdaptiveHex(
    palette: CompiledAdaptivePalette,
    midi: number,
    hand?: 0 | 1,
): string {
    const c = resolveAdaptiveNoteColor(new THREE.Color(), palette, midi, hand);
    return `#${c.getHexString()}`;
}

// ---------------------------------------------------------------------------
// Rangos de teclado (61 / 76 / 88 teclas)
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

// ---------------------------------------------------------------------------
// Estilo de carcasa del piano 3D (Cristal acrílico / Ébano clásico)
// ---------------------------------------------------------------------------
export type ChassisStyle = "crystal" | "ebony";
export const CHASSIS_STYLES: readonly ChassisStyle[] = ["crystal", "ebony"] as const;

import { useCallback, useEffect, useRef, type CSSProperties } from "react";
import type { AdaptivePalette } from "../visual/themes";

export const INTRO_EXIT_MS = 650;

type NoteGlyph = "eighth" | "beamed" | "quarter" | "treble";
type DepthPlane = "near" | "far";

interface FloatingNoteSpec {
    id: string;
    glyph: NoteGlyph;
    plane: DepthPlane;
    /** Horizontal center in viewport % */
    left: number;
    /** Vertical center in viewport % (kept <= 55% so the 3D piano keys remain unobstructed) */
    top: number;
    /** Visual size in px */
    size: number;
    /** Subtle static base tilt (deg) */
    rot: number;
    /** Sway amplitude around base tilt (deg) */
    sway: number;
    /** Gentle vertical float amplitude (px) */
    floatY: number;
    /** Subtle horizontal drift amplitude (px) */
    floatX: number;
    /** Keyframe duration (s) */
    dur: number;
    /** Negative delay (s) so notes begin organically mid-motion */
    delay: number;
    /** Parallax depth factor */
    depth: number;
    /** Outward & upward exit drift vector (px) */
    exitX: number;
    exitY: number;
    /** Base opacity tinting for depth hierarchy */
    opacity: number;
    /** Optional responsive visibility classes so narrow viewports stay uncluttered */
    responsiveClass?: string;
}

interface BokehMoteSpec {
    id: string;
    left: number;
    top: number;
    size: number;
    riseY: number;
    driftX: number;
    dur: number;
    delay: number;
    depth: number;
    exitX: number;
    exitY: number;
    opacity: number;
    tint: "left" | "right" | "ice";
    responsiveClass?: string;
}

/**
 * 14 sculpted crystal musical symbols arranged across 2 depth planes (near crisp + distant soft)
 * around the left, right, and upper periphery — leaving the central liquid-crystal Play orb
 * and the 3D piano keys completely clear.
 */
const FLOATING_NOTES: readonly FloatingNoteSpec[] = [
    // Left flank — Near plane (crisp, larger sculpted crystal)
    {
        id: "l-treble-near",
        glyph: "treble",
        plane: "near",
        left: 7.5,
        top: 16,
        size: 62,
        rot: -9,
        sway: 5,
        floatY: 16,
        floatX: 6,
        dur: 8.6,
        delay: -1.8,
        depth: 1.05,
        exitX: -115,
        exitY: -68,
        opacity: 0.96,
    },
    {
        id: "l-beamed-near",
        glyph: "beamed",
        plane: "near",
        left: 16.5,
        top: 31,
        size: 48,
        rot: 8,
        sway: 6,
        floatY: 13,
        floatX: -5,
        dur: 7.4,
        delay: -3.9,
        depth: 0.92,
        exitX: -94,
        exitY: -54,
        opacity: 0.92,
        responsiveClass: "hidden sm:block",
    },
    {
        id: "l-eighth-near",
        glyph: "eighth",
        plane: "near",
        left: 11,
        top: 52,
        size: 46,
        rot: -10,
        sway: 5.5,
        floatY: 12,
        floatX: 5,
        dur: 7.9,
        delay: -2.4,
        depth: 0.96,
        exitX: -108,
        exitY: -36,
        opacity: 0.92,
    },

    // Left flank — Distant plane (smaller, airier crystal notes)
    {
        id: "l-quarter-far",
        glyph: "quarter",
        plane: "far",
        left: 23.5,
        top: 46,
        size: 27,
        rot: 12,
        sway: 5,
        floatY: 9,
        floatX: -4,
        dur: 6.8,
        delay: -4.6,
        depth: 0.46,
        exitX: -72,
        exitY: -44,
        opacity: 0.66,
        responsiveClass: "hidden md:block",
    },
    {
        id: "l-eighth-far",
        glyph: "eighth",
        plane: "far",
        left: 6.5,
        top: 36,
        size: 29,
        rot: -14,
        sway: 6,
        floatY: 10,
        floatX: 4,
        dur: 6.5,
        delay: -0.7,
        depth: 0.5,
        exitX: -84,
        exitY: -48,
        opacity: 0.68,
        responsiveClass: "hidden sm:block",
    },

    // Upper periphery — Distant airy accents
    {
        id: "t-eighth-l-far",
        glyph: "eighth",
        plane: "far",
        left: 24,
        top: 9.5,
        size: 26,
        rot: 13,
        sway: 6,
        floatY: 8,
        floatX: 3,
        dur: 6.4,
        delay: -5.1,
        depth: 0.44,
        exitX: -62,
        exitY: -76,
        opacity: 0.68,
    },
    {
        id: "t-quarter-l-far",
        glyph: "quarter",
        plane: "far",
        left: 35.5,
        top: 6.5,
        size: 22,
        rot: -11,
        sway: 5,
        floatY: 7,
        floatX: -3,
        dur: 7.5,
        delay: -1.3,
        depth: 0.36,
        exitX: -36,
        exitY: -82,
        opacity: 0.58,
        responsiveClass: "hidden sm:block",
    },
    {
        id: "t-eighth-r-far",
        glyph: "eighth",
        plane: "far",
        left: 64.5,
        top: 6.8,
        size: 23,
        rot: 10,
        sway: 5,
        floatY: 8,
        floatX: 3,
        dur: 7.0,
        delay: -3.2,
        depth: 0.38,
        exitX: 36,
        exitY: -82,
        opacity: 0.58,
        responsiveClass: "hidden sm:block",
    },
    {
        id: "t-quarter-r-far",
        glyph: "quarter",
        plane: "far",
        left: 76,
        top: 10,
        size: 27,
        rot: -13,
        sway: 6,
        floatY: 9,
        floatX: -3,
        dur: 6.6,
        delay: -0.9,
        depth: 0.46,
        exitX: 64,
        exitY: -74,
        opacity: 0.68,
    },

    // Right flank — Near plane (crisp, larger sculpted crystal)
    {
        id: "r-beamed-near",
        glyph: "beamed",
        plane: "near",
        left: 88.5,
        top: 17,
        size: 54,
        rot: 10,
        sway: 5,
        floatY: 14,
        floatX: -6,
        dur: 8.3,
        delay: -4.4,
        depth: 1.0,
        exitX: 112,
        exitY: -66,
        opacity: 0.94,
    },
    {
        id: "r-treble-near",
        glyph: "treble",
        plane: "near",
        left: 91,
        top: 40,
        size: 62,
        rot: 7,
        sway: 4.5,
        floatY: 16,
        floatX: -6,
        dur: 8.9,
        delay: -5.7,
        depth: 1.1,
        exitX: 118,
        exitY: -42,
        opacity: 0.96,
    },
    {
        id: "r-eighth-near",
        glyph: "eighth",
        plane: "near",
        left: 81.5,
        top: 53,
        size: 44,
        rot: 12,
        sway: 5.5,
        floatY: 12,
        floatX: -5,
        dur: 7.7,
        delay: -3.6,
        depth: 0.9,
        exitX: 98,
        exitY: -36,
        opacity: 0.9,
        responsiveClass: "hidden sm:block",
    },

    // Right flank — Distant plane (smaller, softer translucent notes)
    {
        id: "r-eighth-far",
        glyph: "eighth",
        plane: "far",
        left: 78.5,
        top: 28.5,
        size: 30,
        rot: -11,
        sway: 6.5,
        floatY: 10,
        floatX: 4,
        dur: 7.2,
        delay: -2.1,
        depth: 0.52,
        exitX: 82,
        exitY: -54,
        opacity: 0.68,
        responsiveClass: "hidden sm:block",
    },
    {
        id: "r-quarter-far",
        glyph: "quarter",
        plane: "far",
        left: 75.5,
        top: 46,
        size: 26,
        rot: -9,
        sway: 5.5,
        floatY: 9,
        floatX: 3,
        dur: 6.7,
        delay: -1.5,
        depth: 0.44,
        exitX: 74,
        exitY: -44,
        opacity: 0.64,
        responsiveClass: "hidden md:block",
    },
];

/**
 * 12 softly drifting translucent water-drop bokeh pearls / light motes
 * rising slowly along the outer sides (pure GPU transform + opacity, ZERO backdrop-filter).
 */
const BOKEH_MOTES: readonly BokehMoteSpec[] = [
    // Left side motes
    { id: "m-l1", left: 5, top: 26, size: 11, riseY: 42, driftX: 8, dur: 9.2, delay: -2.1, depth: 0.6, exitX: -72, exitY: -64, opacity: 0.62, tint: "ice" },
    { id: "m-l2", left: 13.5, top: 18, size: 7, riseY: 34, driftX: -6, dur: 7.8, delay: -5.4, depth: 0.45, exitX: -58, exitY: -78, opacity: 0.54, tint: "left" },
    { id: "m-l3", left: 19.5, top: 39, size: 14, riseY: 48, driftX: 9, dur: 10.6, delay: -1.3, depth: 0.78, exitX: -68, exitY: -54, opacity: 0.56, tint: "ice", responsiveClass: "hidden sm:block" },
    { id: "m-l4", left: 9, top: 48, size: 8, riseY: 38, driftX: -7, dur: 8.4, delay: -4.2, depth: 0.52, exitX: -84, exitY: -48, opacity: 0.64, tint: "right" },
    { id: "m-l5", left: 26, top: 21, size: 6, riseY: 30, driftX: 5, dur: 7.1, delay: -3.0, depth: 0.38, exitX: -48, exitY: -72, opacity: 0.52, tint: "ice", responsiveClass: "hidden md:block" },
    { id: "m-l6", left: 16, top: 55, size: 10, riseY: 40, driftX: 6, dur: 9.8, delay: -6.5, depth: 0.64, exitX: -76, exitY: -40, opacity: 0.55, tint: "left", responsiveClass: "hidden sm:block" },

    // Right side motes
    { id: "m-r1", left: 94.5, top: 27, size: 12, riseY: 44, driftX: -8, dur: 9.5, delay: -3.7, depth: 0.66, exitX: 78, exitY: -64, opacity: 0.62, tint: "ice" },
    { id: "m-r2", left: 84, top: 14, size: 7, riseY: 34, driftX: 6, dur: 7.6, delay: -1.1, depth: 0.42, exitX: 62, exitY: -78, opacity: 0.54, tint: "right" },
    { id: "m-r3", left: 81.5, top: 38, size: 13, riseY: 46, driftX: -9, dur: 10.2, delay: -5.9, depth: 0.76, exitX: 70, exitY: -54, opacity: 0.58, tint: "ice", responsiveClass: "hidden sm:block" },
    { id: "m-r4", left: 90, top: 51, size: 8, riseY: 38, driftX: 7, dur: 8.6, delay: -2.6, depth: 0.54, exitX: 86, exitY: -46, opacity: 0.64, tint: "left" },
    { id: "m-r5", left: 73.5, top: 20, size: 6, riseY: 32, driftX: -5, dur: 7.3, delay: -4.8, depth: 0.36, exitX: 50, exitY: -72, opacity: 0.52, tint: "ice", responsiveClass: "hidden md:block" },
    { id: "m-r6", left: 85.5, top: 56, size: 10, riseY: 42, driftX: -6, dur: 9.4, delay: -0.6, depth: 0.62, exitX: 78, exitY: -38, opacity: 0.56, tint: "right", responsiveClass: "hidden sm:block" },
];

// Single-contour seamless crystal paths (zero overlapping internal seams)
const EIGHTH_PATH =
    "M 30.5 10.6 C 30.5 9.2 33.8 9.2 33.8 10.6 C 37.2 14.4 48.2 18.8 48.6 29.0 C 48.9 34.4 45.2 38.4 42.4 39.6 C 44.5 35.8 45.1 32.0 43.9 28.4 C 42.5 24.2 37.8 21.8 33.8 20.6 L 33.8 46.2 C 34.5 51.6 28.8 56.6 21.8 56.8 C 15.2 57.0 11.4 53.0 12.6 47.8 C 13.8 42.6 20.0 38.8 26.8 39.5 C 28.4 39.7 29.7 40.3 30.5 41.2 Z";

const BEAMED_PATH =
    "M 22.0 14.5 L 53.5 8.5 L 53.5 42.5 C 54.0 47.4 48.8 52.0 42.2 52.2 C 36.2 52.4 33.0 48.8 34.0 44.2 C 35.0 39.4 40.6 36.2 46.8 36.8 C 48.2 37.0 49.4 37.5 50.2 38.2 L 50.2 16.0 L 25.3 20.8 L 25.3 48.5 C 25.8 53.4 20.6 58.0 14.0 58.2 C 8.0 58.4 4.8 54.8 5.8 50.2 C 6.8 45.4 12.4 42.2 18.6 42.8 C 20.0 43.0 21.2 43.5 22.0 44.2 Z";

const QUARTER_PATH =
    "M 34.5 11.2 C 34.5 9.8 38.0 9.8 38.0 11.2 L 38.0 46.5 C 38.6 52.0 32.8 57.0 25.6 57.2 C 18.8 57.4 15.2 53.2 16.4 48.0 C 17.6 42.8 24.0 39.0 30.8 39.8 C 32.4 40.0 33.6 40.6 34.5 41.4 Z";

const TREBLE_PATH =
    "M 23.5 75.5 C 24.5 81.5 35.6 82.2 35.5 74.5 L 31.2 18.5 C 30.8 11.2 34.8 6.5 38.2 7.5 C 42.2 8.7 42.5 16.8 37.5 24.5 C 32.5 32.0 21.5 38.5 17.2 46.8 C 13.5 54.0 17.5 63.5 29.2 64.5 C 40.5 65.5 48.2 58.2 47.6 49.0 C 47.0 41.2 40.0 37.2 33.2 38.8 C 26.8 40.3 24.0 46.5 27.2 52.2 C 29.2 55.6 33.4 56.8 36.2 55.4";

interface NoteSvgProps {
    id: string;
    glyph: NoteGlyph;
    plane: DepthPlane;
    size: number;
    accentHex: string;
    tintHex: string;
}

/**
 * Luminous sculpted Frutiger Aero glass musical symbol (pure SVG, ZERO backdrop-filter).
 * Multi-layered pearlescent body gradient, crisp white specular top-edge strokes,
 * and glossy liquid-crystal highlights.
 */
function CrystalNoteSvg({ id, glyph, plane, size, accentHex, tintHex }: NoteSvgProps) {
    const fillId = `intro-gf-${id}`;
    const glossId = `intro-gg-${id}`;
    const rimId = `intro-gr-${id}`;
    const isNear = plane === "near";

    if (glyph === "treble") {
        const maskId = `intro-gm-${id}`;
        const width = Math.round(size * (64 / 88));
        return (
            <svg
                width={width}
                height={size}
                viewBox="0 0 64 88"
                fill="none"
                aria-hidden="true"
                className={`block overflow-visible ${isNear ? "intro-note-svg-near" : "intro-note-svg-far"}`}
            >
                <defs>
                    <linearGradient id={fillId} x1="8%" y1="4%" x2="92%" y2="96%">
                        <stop offset="0%" stopColor="#ffffff" stopOpacity="0.98" />
                        <stop offset="46%" stopColor={tintHex} stopOpacity="0.92" />
                        <stop offset="100%" stopColor={accentHex} stopOpacity="0.96" />
                    </linearGradient>
                    <linearGradient id={rimId} x1="0%" y1="0%" x2="80%" y2="100%">
                        <stop offset="0%" stopColor="#ffffff" stopOpacity="0.96" />
                        <stop offset="55%" stopColor="#e8f7ff" stopOpacity="0.62" />
                        <stop offset="100%" stopColor={tintHex} stopOpacity="0.46" />
                    </linearGradient>
                    <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="88">
                        <path
                            d={TREBLE_PATH}
                            stroke="#ffffff"
                            strokeWidth="8.6"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        />
                        <circle cx="23.5" cy="75.5" r="4.9" fill="#ffffff" />
                        <path
                            d={TREBLE_PATH}
                            stroke="#000000"
                            strokeWidth="5.2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                        />
                        <circle cx="23.5" cy="75.5" r="3.0" fill="#000000" />
                    </mask>
                </defs>

                {/* Unified pearlescent crystal body */}
                <g opacity={isNear ? "0.42" : "0.30"}>
                    <path
                        d={TREBLE_PATH}
                        stroke={`url(#${fillId})`}
                        strokeWidth="6.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                    />
                    <circle cx="23.5" cy="75.5" r="4.0" fill={`url(#${fillId})`} />
                </g>

                {/* Crisp luminous outer crystal rim traced cleanly around merged silhouette */}
                <g mask={`url(#${maskId})`}>
                    <rect x="0" y="0" width="64" height="88" fill={`url(#${rimId})`} />
                </g>

                {/* Liquid-crystal top-left specular glints */}
                <path
                    d="M 32.0 14.5 C 33.0 9.4 36.2 7.6 38.8 9.2"
                    stroke="rgba(255, 255, 255, 0.92)"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                />
                <path
                    d="M 20.4 44.4 C 15.8 50.8 17.8 58.8 25.8 61.6"
                    stroke="rgba(255, 255, 255, 0.78)"
                    strokeWidth="1.45"
                    strokeLinecap="round"
                />
                <circle cx="22.4" cy="74.4" r="1.4" fill="rgba(255, 255, 255, 0.85)" />
            </svg>
        );
    }

    const path = glyph === "beamed" ? BEAMED_PATH : glyph === "quarter" ? QUARTER_PATH : EIGHTH_PATH;

    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 64 64"
            fill="none"
            aria-hidden="true"
            className={`block overflow-visible ${isNear ? "intro-note-svg-near" : "intro-note-svg-far"}`}
        >
            <defs>
                <linearGradient id={fillId} x1="8%" y1="6%" x2="92%" y2="94%">
                    <stop offset="0%" stopColor="#ffffff" stopOpacity={isNear ? "0.52" : "0.38"} />
                    <stop offset="48%" stopColor={tintHex} stopOpacity={isNear ? "0.36" : "0.24"} />
                    <stop offset="100%" stopColor={accentHex} stopOpacity={isNear ? "0.44" : "0.28"} />
                </linearGradient>
                <linearGradient id={glossId} x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="#ffffff" stopOpacity="0.96" />
                    <stop offset="100%" stopColor="#ffffff" stopOpacity="0.16" />
                </linearGradient>
                <linearGradient id={rimId} x1="0%" y1="0%" x2="90%" y2="100%">
                    <stop offset="0%" stopColor="rgba(255, 255, 255, 0.94)" />
                    <stop offset="55%" stopColor="rgba(232, 248, 255, 0.68)" />
                    <stop offset="100%" stopColor={tintHex} stopOpacity="0.58" />
                </linearGradient>
            </defs>

            {/* Luminous glass body + crisp crystal edge stroke */}
            <path
                d={path}
                fill={`url(#${fillId})`}
                stroke={`url(#${rimId})`}
                strokeWidth={isNear ? "1.65" : "1.35"}
                strokeLinecap="round"
                strokeLinejoin="round"
            />

            {/* Liquid-glass specular highlights on noteheads, stems & flags */}
            {glyph === "eighth" && (
                <>
                    <path
                        d="M 15.8 48.0 C 17.2 43.6 22.2 41.2 27.6 41.8"
                        stroke={`url(#${glossId})`}
                        strokeWidth="1.9"
                        strokeLinecap="round"
                    />
                    <path
                        d="M 34.4 13.0 C 39.4 16.4 44.8 20.6 45.6 27.4"
                        stroke="rgba(255, 255, 255, 0.78)"
                        strokeWidth="1.4"
                        strokeLinecap="round"
                    />
                    <ellipse cx="19.6" cy="45.2" rx="2.6" ry="1.35" transform="rotate(-24 19.6 45.2)" fill="rgba(255, 255, 255, 0.56)" />
                </>
            )}

            {glyph === "beamed" && (
                <>
                    <path
                        d="M 24.2 16.2 L 51.2 11.1"
                        stroke={`url(#${glossId})`}
                        strokeWidth="1.95"
                        strokeLinecap="round"
                    />
                    <path
                        d="M 8.8 50.2 C 10.2 46.2 14.8 44.2 19.4 44.8"
                        stroke={`url(#${glossId})`}
                        strokeWidth="1.75"
                        strokeLinecap="round"
                    />
                    <path
                        d="M 37.0 44.2 C 38.4 40.2 43.0 38.2 47.6 38.8"
                        stroke={`url(#${glossId})`}
                        strokeWidth="1.75"
                        strokeLinecap="round"
                    />
                    <ellipse cx="12.6" cy="47.4" rx="2.2" ry="1.15" transform="rotate(-24 12.6 47.4)" fill="rgba(255, 255, 255, 0.55)" />
                    <ellipse cx="40.8" cy="41.4" rx="2.2" ry="1.15" transform="rotate(-24 40.8 41.4)" fill="rgba(255, 255, 255, 0.55)" />
                </>
            )}

            {glyph === "quarter" && (
                <>
                    <path
                        d="M 19.6 48.2 C 21.0 43.8 26.2 41.6 31.4 42.2"
                        stroke={`url(#${glossId})`}
                        strokeWidth="1.85"
                        strokeLinecap="round"
                    />
                    <ellipse cx="23.6" cy="45.4" rx="2.5" ry="1.25" transform="rotate(-24 23.6 45.4)" fill="rgba(255, 255, 255, 0.52)" />
                </>
            )}
        </svg>
    );
}

interface Props {
    exiting: boolean;
    palette: AdaptivePalette;
    onEnter: () => void;
    onExited: () => void;
}

/**
 * High-craft Frutiger Aero / liquid-crystal welcome overlay:
 * - Zero opaque dark backdrop curtain & zero full-screen blur so live wallpaper/GIF & 3D crystal piano shine through.
 * - backdrop-filter is restricted strictly to the static central liquid-crystal Play orb.
 * - Sculpted 2-plane crystal musical notes & rising bokeh pearls are pure GPU transform + opacity (zero backdrop-filter).
 * - Completely unmounted after the 650ms wake-up exit so 0 DOM/CSS overhead remains during gameplay.
 */
export function IntroOverlay({ exiting, palette, onEnter, onExited }: Props) {
    const parallaxLayerRef = useRef<HTMLDivElement>(null);
    const enteredRef = useRef(false);

    const triggerEnter = useCallback(() => {
        if (enteredRef.current || exiting) return;
        enteredRef.current = true;
        onEnter();
    }, [exiting, onEnter]);

    // Keyboard activation: Enter or Space enters cleanly without scrolling or double-firing
    useEffect(() => {
        if (exiting) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.code === "Enter" || e.code === "Space") {
                e.preventDefault();
                e.stopPropagation();
                if (!e.repeat) triggerEnter();
            }
        };
        window.addEventListener("keydown", onKeyDown, true);
        return () => window.removeEventListener("keydown", onKeyDown, true);
    }, [exiting, triggerEnter]);

    // Unmount timer once exit begins (650ms cinematic wake-up transition)
    useEffect(() => {
        if (!exiting) return;
        const timer = window.setTimeout(onExited, INTRO_EXIT_MS);
        return () => window.clearTimeout(timer);
    }, [exiting, onExited]);

    // Subtle damped mouse-move parallax (±12px) for both depth planes; disabled under prefers-reduced-motion
    useEffect(() => {
        if (exiting) return;
        const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        if (reduced) return;

        let targetX = 0;
        let targetY = 0;
        let curX = 0;
        let curY = 0;
        let rafId = 0;

        const step = () => {
            rafId = 0;
            curX += (targetX - curX) * 0.085;
            curY += (targetY - curY) * 0.085;
            const el = parallaxLayerRef.current;
            if (el) {
                el.style.setProperty("--px", `${curX.toFixed(2)}px`);
                el.style.setProperty("--py", `${curY.toFixed(2)}px`);
            }
            if (Math.abs(targetX - curX) > 0.04 || Math.abs(targetY - curY) > 0.04) {
                rafId = window.requestAnimationFrame(step);
            }
        };

        const schedule = () => {
            if (!rafId) rafId = window.requestAnimationFrame(step);
        };

        const onMove = (e: PointerEvent) => {
            if (e.pointerType !== "mouse") return;
            const w = Math.max(1, window.innerWidth);
            const h = Math.max(1, window.innerHeight);
            const nx = (e.clientX / w - 0.5) * 2;
            const ny = (e.clientY / h - 0.5) * 2;
            targetX = Math.max(-12, Math.min(12, -nx * 12));
            targetY = Math.max(-12, Math.min(12, -ny * 12));
            schedule();
        };

        const onLeave = () => {
            targetX = 0;
            targetY = 0;
            schedule();
        };

        window.addEventListener("pointermove", onMove, { passive: true });
        document.addEventListener("mouseleave", onLeave);
        return () => {
            window.removeEventListener("pointermove", onMove);
            document.removeEventListener("mouseleave", onLeave);
            if (rafId) window.cancelAnimationFrame(rafId);
        };
    }, [exiting]);

    const overlayStyle = {
        "--intro-accent": palette.accentHex,
        "--intro-left": palette.leftHex,
        "--intro-left-hi": palette.leftHighlightHex,
        "--intro-right": palette.rightHex,
        "--intro-right-hi": palette.rightHighlightHex,
    } as CSSProperties;

    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-label="Bienvenida a LumiKeys"
            style={overlayStyle}
            className={`intro-overlay fixed inset-0 z-40 flex select-none items-center justify-center overflow-hidden ${
                exiting ? "is-exiting pointer-events-none" : "pointer-events-auto"
            }`}
        >
            {/* 2-depth-plane crystal notes + rising water-drop bokeh pearls (pure GPU transform/opacity, ZERO backdrop-filter) */}
            <div ref={parallaxLayerRef} aria-hidden="true" className="intro-notes-layer pointer-events-none absolute inset-0">
                {/* Rising translucent water-drop bokeh pearls near the sides */}
                {BOKEH_MOTES.map(mote => {
                    const moteColor =
                        mote.tint === "left"
                            ? palette.leftHighlightHex
                            : mote.tint === "right"
                              ? palette.rightHighlightHex
                              : "#e6f8ff";
                    return (
                        <div
                            key={mote.id}
                            className={`intro-mote-slot ${mote.responsiveClass ?? ""}`}
                            style={
                                {
                                    left: `${mote.left}%`,
                                    top: `${mote.top}%`,
                                    "--exit-x": `${mote.exitX}px`,
                                    "--exit-y": `${mote.exitY}px`,
                                    "--mote-opacity": mote.opacity,
                                } as CSSProperties
                            }
                        >
                            <div
                                className="intro-note-parallax"
                                style={{ "--depth": mote.depth } as CSSProperties}
                            >
                                <div
                                    className="intro-mote-orb"
                                    style={
                                        {
                                            width: `${mote.size}px`,
                                            height: `${mote.size}px`,
                                            "--mote-color": moteColor,
                                            "--rise-y": `${-mote.riseY}px`,
                                            "--drift-x": `${mote.driftX}px`,
                                            "--mote-dur": `${mote.dur}s`,
                                            "--mote-delay": `${mote.delay}s`,
                                        } as CSSProperties
                                    }
                                />
                            </div>
                        </div>
                    );
                })}

                {/* Sculpted translucent crystal musical notes (2 depth planes) */}
                {FLOATING_NOTES.map((note, idx) => {
                    const tintHex = idx % 2 === 0 ? palette.leftHighlightHex : palette.rightHighlightHex;
                    const accentHex = idx % 2 === 0 ? palette.leftHex : palette.rightHex;
                    return (
                        <div
                            key={note.id}
                            className={`intro-note-slot intro-plane-${note.plane} ${note.responsiveClass ?? ""}`}
                            style={
                                {
                                    left: `${note.left}%`,
                                    top: `${note.top}%`,
                                    "--exit-x": `${note.exitX}px`,
                                    "--exit-y": `${note.exitY}px`,
                                    "--note-opacity": note.opacity,
                                } as CSSProperties
                            }
                        >
                            <div
                                className="intro-note-parallax"
                                style={{ "--depth": note.depth } as CSSProperties}
                            >
                                <div
                                    className="intro-note-float"
                                    style={
                                        {
                                            "--rot-from": `${note.rot - note.sway}deg`,
                                            "--rot-to": `${note.rot + note.sway}deg`,
                                            "--float-y": `${-note.floatY}px`,
                                            "--float-x": `${note.floatX}px`,
                                            "--float-dur": `${note.dur}s`,
                                            "--float-delay": `${note.delay}s`,
                                        } as CSSProperties
                                    }
                                >
                                    <CrystalNoteSvg
                                        id={note.id}
                                        glyph={note.glyph}
                                        plane={note.plane}
                                        size={note.size}
                                        accentHex={accentHex}
                                        tintHex={tintHex}
                                    />
                                </div>
                            </div>
                        </div>
                    );
                })}
            </div>

            {/* Central emblem anchored cleanly in the open upper-center sky above the 3D piano keys */}
            <div className="intro-hero relative z-10 flex flex-col items-center px-6 text-center">
                {/* Whisper-light radial center aura behind the emblem only (sides remain 100% transparent) */}
                <div aria-hidden="true" className="intro-center-glow pointer-events-none" />

                {/* Sculptural Brand Lockup + frosted micro-pill badge */}
                <div className="intro-header mb-6 flex flex-col items-center gap-3 sm:mb-7">
                    <h1 className="intro-wordmark text-5xl font-extrabold leading-[1.04] tracking-[-0.03em] sm:text-6xl">
                        LumiKeys
                    </h1>
                    <span className="intro-badge inline-flex items-center rounded-full border border-white/25 bg-white/10 px-3.5 py-1 text-[10px] font-semibold uppercase tracking-[0.22em] text-white/95">
                        PIANO 3D · STUDIO INTERACTIVO
                    </span>
                </div>

                {/* Sculpted Liquid-Crystal Play Orb + Iridescent Rotating Conic Ring + Ripple Halos */}
                <div className="intro-orb-stage relative flex items-center justify-center">
                    <span aria-hidden="true" className="intro-orb-ring intro-orb-ring-outer" />
                    <span aria-hidden="true" className="intro-orb-ring intro-orb-ring-inner" />
                    <span aria-hidden="true" className="intro-orb-conic-aura" />
                    <span aria-hidden="true" className="intro-orb-conic-ring" />
                    {exiting && <span aria-hidden="true" className="intro-exit-ripple" />}

                    <button
                        type="button"
                        onClick={triggerEnter}
                        aria-label="Entrar a LumiKeys"
                        className="intro-play-orb relative z-10 inline-flex cursor-pointer items-center justify-center rounded-full"
                    >
                        {/* Curved top-left Frutiger Aero liquid-glass dome highlight */}
                        <span aria-hidden="true" className="intro-orb-dome-gloss" />
                        {/* Delicate bottom inner caustic bounce glow */}
                        <span aria-hidden="true" className="intro-orb-caustic" />
                        {/* Crisp centered luminous Play triangle */}
                        <svg
                            width={36}
                            height={36}
                            viewBox="0 0 24 24"
                            fill="none"
                            aria-hidden="true"
                            className="intro-play-triangle relative z-10"
                        >
                            <path
                                d="M7.6 4.75c0-1.08 1.18-1.74 2.1-1.18l10.22 6.25a1.38 1.38 0 0 1 0 2.36L9.7 18.43c-.92.56-2.1-.1-2.1-1.18V4.75Z"
                                fill="#ffffff"
                            />
                        </svg>
                    </button>
                </div>

                {/* Clean minimal prompt + subtle Space keycap hint */}
                <p className="intro-hint mt-6 inline-flex items-center gap-2 text-[12.5px] font-medium tracking-[0.02em] text-white/90">
                    <span>Pulsa para entrar</span>
                    <kbd className="intro-kbd">Space</kbd>
                </p>
            </div>
        </div>
    );
}

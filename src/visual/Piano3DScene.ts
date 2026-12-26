import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { audio } from "../audio/engine";
import { notes as noteBus } from "../input/noteBus";
import type { KeyLabelMode } from "../lib/keymap";
import { noteName, type KeyboardLayout } from "../lib/notes";
import { player, type PracticeHitEvent } from "../player/player";
import type { Song, SongNote } from "../player/song";
import { OpticalParticles } from "./OpticalParticles";
import {
    createContactGlowMaterial,
    createSleekNoteBarMaterial,
    createWallpaperBackdropMaterial,
} from "./shaders";
import {
    WALLPAPER_PRESETS,
    copyPaletteInto,
    createCompiledPalette,
    lerpCompiledPalette,
    resolveAdaptiveHex,
    resolveAdaptiveNoteColor,
    resolveCoreColor,
    type AdaptivePalette,
    type CameraView,
    type ChassisStyle,
    type CompiledAdaptivePalette,
} from "./themes";

// ---------------------------------------------------------------------------
// Physical dimensions (1 unit = 1 white key pitch)
// ---------------------------------------------------------------------------
const WHITE_W = 0.90;
const WHITE_L = 6.18;
const WHITE_H = 0.86;
const BLACK_W = 0.54;
const BLACK_L = 3.96;
const BLACK_H = 0.66;
const BLACK_Y = WHITE_H - 0.11;
export const PRESS_ANGLE_WHITE = 0.058;
export const PRESS_ANGLE_BLACK = 0.068;
const PRESS_SINK_WHITE = 0.028;
const PRESS_SINK_BLACK = 0.032;
const KEY_ATTACK_SPEED = 36;
const KEY_RELEASE_SPEED = 22;

/**
 * Unconditionally stable critically-damped exponential key depression update.
 * Monotonically approaches target in [0, maxAngle] with zero wobble or overshoot
 * for any positive dt (including multi-hundred-millisecond lag spikes).
 */
export function stepKeyDepressionAngle(
    currentAngle: number,
    pressed: boolean,
    maxAngle: number,
    dt: number,
): number {
    const safeDt = Math.max(0, Number.isFinite(dt) ? dt : 0);
    const cur = Math.max(0, Math.min(maxAngle, Number.isFinite(currentAngle) ? currentAngle : 0));
    const target = pressed ? maxAngle : 0;
    const speed = target > cur ? KEY_ATTACK_SPEED : KEY_RELEASE_SPEED;
    const alpha = 1 - Math.exp(-speed * safeDt);
    const next = cur + (target - cur) * alpha;
    if (Math.abs(target - next) < 1e-4) return target;
    return Math.max(0, Math.min(maxAngle, next));
}

// Clean edge-to-edge keyboard with slim top contact strip (no bulky cabinet)
const DECK_Y = 0.94;
const RAIL_DEPTH = 1.24;
const HIT_Z = -0.26;
const CONTACT_MAX_Z = 1.85;

const SONG_LOOKAHEAD_SEC = 2.75;
const FREE_RISE_SEC = 3.0;

const MAX_NOTES = 640;
const MAX_GLOWS = 88;
const MAX_SIDE_SHADOWS = 104;
const LIGHT_POOL = 6;
const ACTIVITY_TEX_WIDTH = 128;

const LABEL_GRID = 10; // 10x10 = 100 cells (61, 76, 88 keys)
const LABEL_CANVAS_SIZE = 2048;

const RELEASE_FADE_SEC = 0.26;
const SUSTAIN_DECAY_SEC = 1.5;
const MICRO_CALLOUT_COOLDOWN_SEC = 1.5;
const MILESTONE_HOLD_COOLDOWN_SEC = 1.85;
const MICRO_CALLOUT_WORDS = ["Bien", "Fino", "Perfecto"] as const;

const VIEW_SPECS: Record<CameraView, { elev: number; fov: number }> = {
    studio: { elev: 26.8, fov: 33.5 },
    cinematic: { elev: 18.5, fov: 35.5 },
    top: { elev: 57.5, fov: 32.0 },
};
const FOV = 33.5;

// Tactile satin ivory & chamfered satin-ebony palette (zero per-frame allocations)
const WHITE_IVORY_BASE = new THREE.Color(0xf6f2ea);
const WHITE_IVORY_SHADOW = new THREE.Color(0xb8afa2);
const BLACK_EBONY_BASE = new THREE.Color(0x1b202b);
const BLACK_EBONY_PRESSED = new THREE.Color(0x0a0d13);
const BLACK_LABEL_IDLE = new THREE.Color(0xb6c2d4);
const BLACK_LABEL_BRIGHT = new THREE.Color(0xffffff);
const KEY_TINT_LIFT = new THREE.Color(0xffffff);
const CRYSTAL_BASE_TINT = new THREE.Color(0xf0f8ff);
const CRYSTAL_RIM_WHITE = new THREE.Color(0xf6fbff);

interface Key3D {
    midi: number;
    black: boolean;
    x: number;
    xNorm: number;
    length: number;
    pressAngle: number;
    restShade: number;
    hasLeftBlack: boolean;
    hasRightBlack: boolean;
    cutKey: string;
    group: THREE.Group;
    mesh: THREE.Mesh;
    mat: THREE.MeshPhysicalMaterial;
    label: THREE.Mesh | null;
    labelMat: THREE.MeshBasicMaterial | null;
    angle: number;
    level: number;
    flash: number;
    activeHand: 0 | 1 | undefined;
    emberAccum: number;
    mistAccum: number;
    color: THREE.Color;
}

interface FreeBar {
    midi: number;
    start: number;
    end: number | null;
}

interface KeyFade {
    start: number;
    duration: number;
    fromAlpha: number;
    fromSustain: boolean;
    hand: 0 | 1 | undefined;
}

interface FallingNoteLabel {
    midi: number;
    x: number;
    sLow: number;
    len: number;
    width: number;
    fade: number;
    active: boolean;
}

interface RewardToast {
    active: boolean;
    text: string;
    color: string;
    x: number;
    age: number;
    duration: number;
    milestone: boolean;
    /** Tilt direction for the elastic pop-in micro-kick (alternates per callout). */
    tilt: number;
}

interface CamParams {
    elev: number;
    fov: number;
    dist: number;
    tz: number;
}

const smooth = (a: number, b: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
};

function makeCanvas(w: number, h: number) {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return [c, c.getContext("2d")!] as const;
}

function makeSolidTexture(hex: string): THREE.CanvasTexture {
    const [c, ctx] = makeCanvas(4, 4);
    ctx.fillStyle = hex;
    ctx.fillRect(0, 0, 4, 4);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.minFilter = THREE.LinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = false;
    return t;
}

function makeGroundShadowTexture(): THREE.CanvasTexture {
    const [c, ctx] = makeCanvas(64, 128);
    const g = ctx.createLinearGradient(0, 0, 0, 128);
    g.addColorStop(0, "rgba(4, 6, 12, 0)");
    g.addColorStop(0.55, "rgba(4, 6, 12, 0.12)");
    g.addColorStop(0.86, "rgba(4, 6, 12, 0.22)");
    g.addColorStop(1, "rgba(4, 6, 12, 0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 128);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
}

/** Deterministic PRNG for organic ivory & satin-ebony micro-grain (zero reload jitter). */
function mulberry32(seed: number) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/**
 * Generates a high-res procedural satin-ivory albedo texture per white-key cutout shape:
 *  - Subtle longitudinal ivory micro-grain & warm front-to-back tonal depth
 *  - Soft rear contact occlusion under the crimson felt strip
 *  - Subtle recessed gap bevel darkening along left & right edges
 *  - Realistic soft contact & directional studio cast shadows from adjacent black keys
 */
function makeWhiteKeyAlbedoTexture(cutL: number, cutR: number, anisotropy: number): THREE.CanvasTexture {
    const W = 192;
    const H = 512;
    const [c, ctx] = makeCanvas(W, H);

    // Base warm-neutral ivory luminance gradient (slightly cooler/shaded at rear, bright creamy ivory at front lip)
    const baseGrad = ctx.createLinearGradient(0, 0, 0, H);
    baseGrad.addColorStop(0.0, "#e6e0d7");
    baseGrad.addColorStop(0.14, "#f4f0e9");
    baseGrad.addColorStop(0.76, "#fcfaf6");
    baseGrad.addColorStop(0.95, "#ffffff");
    baseGrad.addColorStop(1.0, "#f5f1ea");
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, 0, W, H);

    // Delicate organic ivory micro-grain (longitudinal brushed striations)
    const rand = mulberry32(Math.round((cutL + 2) * 1000) * 31 + Math.round((cutR + 2) * 1000));
    for (let i = 0; i < 96; i++) {
        const gx = rand() * W;
        const gw = 0.8 + rand() * 2.4;
        const warm = rand() > 0.45;
        ctx.fillStyle = warm
            ? `rgba(176, 162, 142, ${(0.014 + rand() * 0.022).toFixed(3)})`
            : `rgba(255, 255, 255, ${(0.018 + rand() * 0.028).toFixed(3)})`;
        ctx.fillRect(gx, 0, gw, H);
    }

    // Soft contact occlusion tucked under the rear crimson felt strip
    const feltH = Math.round((0.58 / WHITE_L) * H);
    const feltGrad = ctx.createLinearGradient(0, 0, 0, feltH);
    feltGrad.addColorStop(0.0, "rgba(18, 12, 16, 0.38)");
    feltGrad.addColorStop(0.45, "rgba(20, 15, 19, 0.14)");
    feltGrad.addColorStop(1.0, "rgba(20, 15, 19, 0)");
    ctx.fillStyle = feltGrad;
    ctx.fillRect(0, 0, W, feltH);

    // Subtle left & right bevel darkening to accentuate crisp dark gaps between adjacent white keys
    const edgeW = 12;
    const leftEdge = ctx.createLinearGradient(0, 0, edgeW, 0);
    leftEdge.addColorStop(0, "rgba(12, 14, 22, 0.22)");
    leftEdge.addColorStop(0.55, "rgba(12, 14, 22, 0.06)");
    leftEdge.addColorStop(1, "rgba(12, 14, 22, 0)");
    ctx.fillStyle = leftEdge;
    ctx.fillRect(0, 0, edgeW, H);

    const rightEdge = ctx.createLinearGradient(W, 0, W - edgeW, 0);
    rightEdge.addColorStop(0, "rgba(12, 14, 22, 0.22)");
    rightEdge.addColorStop(0.55, "rgba(12, 14, 22, 0.06)");
    rightEdge.addColorStop(1, "rgba(12, 14, 22, 0)");
    ctx.fillStyle = rightEdge;
    ctx.fillRect(W - edgeW, 0, edgeW, H);

    // Realistic soft contact & directional studio cast shadows from adjacent black keys
    // (Overhead studio key light sits slightly left-rear-top, throwing a gentle shadow rightward & forward)
    const half = WHITE_W * 0.5;
    const hasLeftBlack = cutL > -half + 0.04;
    const hasRightBlack = cutR < half - 0.04;
    const blackEndY = (BLACK_L / WHITE_L) * H;

    if (hasLeftBlack) {
        const cutX = Math.max(0, Math.min(W, ((cutL + half) / WHITE_W) * W));

        // 1. Directional soft studio penumbra cast rightward and slightly past the black key front nose
        const castW = W * 0.44;
        const castYEnd = blackEndY + H * 0.058;
        ctx.save();
        ctx.beginPath();
        ctx.rect(cutX - 4, 0, castW + 12, castYEnd);
        ctx.clip();
        const castGrad = ctx.createLinearGradient(cutX, 0, cutX + castW, 0);
        castGrad.addColorStop(0.0, "rgba(14, 16, 26, 0.23)");
        castGrad.addColorStop(0.34, "rgba(15, 18, 28, 0.13)");
        castGrad.addColorStop(0.70, "rgba(16, 19, 30, 0.045)");
        castGrad.addColorStop(1.0, "rgba(16, 19, 30, 0)");
        ctx.fillStyle = castGrad;
        ctx.fillRect(cutX - 4, 0, castW + 6, blackEndY + 4);

        // Soft rounded shadow tongue wrapping slightly past the front tip of the left black key
        const tipGrad = ctx.createRadialGradient(
            cutX + castW * 0.14,
            blackEndY - 4,
            4,
            cutX + castW * 0.16,
            blackEndY + 8,
            castW * 0.88,
        );
        tipGrad.addColorStop(0.0, "rgba(14, 16, 26, 0.20)");
        tipGrad.addColorStop(0.45, "rgba(15, 18, 28, 0.08)");
        tipGrad.addColorStop(1.0, "rgba(15, 18, 28, 0)");
        ctx.fillStyle = tipGrad;
        ctx.fillRect(cutX - 4, blackEndY - 26, castW + 12, H * 0.095);
        ctx.restore();

        // 2. Tight velvety dark contact AO directly hugging the left black-key base skirt
        const aoW = W * 0.15;
        const aoGrad = ctx.createLinearGradient(cutX, 0, cutX + aoW, 0);
        aoGrad.addColorStop(0.0, "rgba(8, 10, 18, 0.30)");
        aoGrad.addColorStop(0.45, "rgba(10, 12, 20, 0.10)");
        aoGrad.addColorStop(1.0, "rgba(10, 12, 20, 0)");
        ctx.fillStyle = aoGrad;
        ctx.fillRect(cutX - 2, 0, aoW + 2, blackEndY + 6);
    }

    if (hasRightBlack) {
        const cutX = Math.max(0, Math.min(W, ((cutR + half) / WHITE_W) * W));

        // 1. Soft ambient bounce-occlusion shadow along the right black-key skirt
        const penW = W * 0.25;
        const penGrad = ctx.createLinearGradient(cutX, 0, cutX - penW, 0);
        penGrad.addColorStop(0.0, "rgba(12, 14, 24, 0.19)");
        penGrad.addColorStop(0.45, "rgba(14, 17, 26, 0.07)");
        penGrad.addColorStop(1.0, "rgba(14, 17, 26, 0)");
        ctx.fillStyle = penGrad;
        ctx.fillRect(cutX - penW, 0, penW + 4, blackEndY + 4);

        // Soft corner feathering around front tip of right black key
        const tipGrad = ctx.createRadialGradient(
            cutX - penW * 0.08,
            blackEndY - 2,
            2,
            cutX - penW * 0.08,
            blackEndY + 5,
            penW * 0.85,
        );
        tipGrad.addColorStop(0.0, "rgba(12, 14, 24, 0.15)");
        tipGrad.addColorStop(0.5, "rgba(14, 17, 26, 0.05)");
        tipGrad.addColorStop(1.0, "rgba(14, 17, 26, 0)");
        ctx.fillStyle = tipGrad;
        ctx.fillRect(cutX - penW, blackEndY - 18, penW + 6, H * 0.075);

        // 2. Tight contact AO along right cutout edge
        const aoW = W * 0.13;
        const aoGrad = ctx.createLinearGradient(cutX, 0, cutX - aoW, 0);
        aoGrad.addColorStop(0.0, "rgba(8, 10, 18, 0.26)");
        aoGrad.addColorStop(0.5, "rgba(10, 12, 20, 0.08)");
        aoGrad.addColorStop(1.0, "rgba(10, 12, 20, 0)");
        ctx.fillStyle = aoGrad;
        ctx.fillRect(cutX - aoW, 0, aoW + 2, blackEndY + 4);
    }

    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = anisotropy;
    tex.needsUpdate = true;
    return tex;
}

/** Shared subtle satin-ivory roughness map (fine grain + smoother glossy front lip bevel). */
function makeWhiteRoughnessTexture(): THREE.CanvasTexture {
    const W = 128;
    const H = 256;
    const [c, ctx] = makeCanvas(W, H);
    ctx.fillStyle = "rgb(72, 72, 72)"; // ~0.28 satin ivory
    ctx.fillRect(0, 0, W, H);

    const rand = mulberry32(4217);
    for (let i = 0; i < 84; i++) {
        const v = Math.round(58 + rand() * 28);
        ctx.fillStyle = `rgb(${v}, ${v}, ${v})`;
        ctx.fillRect(rand() * W, 0, 1 + rand() * 2.2, H);
    }

    // Smoother polished front overhanging lip for crisp warm studio highlight
    const lipGrad = ctx.createLinearGradient(0, H * 0.88, 0, H);
    lipGrad.addColorStop(0, "rgba(44, 44, 44, 0)");
    lipGrad.addColorStop(1, "rgba(44, 44, 44, 0.85)");
    ctx.fillStyle = lipGrad;
    ctx.fillRect(0, H * 0.88, W, H * 0.12);

    const tex = new THREE.CanvasTexture(c);
    tex.needsUpdate = true;
    return tex;
}

/** Shared satin-ebony roughness map: velvety matte-satin crown + glossier micro-bevel edges. */
function makeBlackRoughnessTexture(): THREE.CanvasTexture {
    const W = 128;
    const H = 256;
    const [c, ctx] = makeCanvas(W, H);
    ctx.fillStyle = "rgb(94, 94, 94)"; // ~0.37 velvety satin ebony crown
    ctx.fillRect(0, 0, W, H);

    const rand = mulberry32(8831);
    for (let i = 0; i < 72; i++) {
        const v = Math.round(80 + rand() * 28);
        ctx.fillStyle = `rgb(${v}, ${v}, ${v})`;
        ctx.fillRect(rand() * W, 0, 0.8 + rand() * 1.8, H);
    }

    // Glossier chamfered left/right & front bevel zones (~0.15 roughness) for crisp specular sheen
    const bevelW = Math.round(W * 0.22);
    const lGrad = ctx.createLinearGradient(0, 0, bevelW, 0);
    lGrad.addColorStop(0, "rgb(36, 36, 36)");
    lGrad.addColorStop(1, "rgba(36, 36, 36, 0)");
    ctx.fillStyle = lGrad;
    ctx.fillRect(0, 0, bevelW, H);

    const rGrad = ctx.createLinearGradient(W, 0, W - bevelW, 0);
    rGrad.addColorStop(0, "rgb(36, 36, 36)");
    rGrad.addColorStop(1, "rgba(36, 36, 36, 0)");
    ctx.fillStyle = rGrad;
    ctx.fillRect(W - bevelW, 0, bevelW, H);

    const fGrad = ctx.createLinearGradient(0, H, 0, H * 0.82);
    fGrad.addColorStop(0, "rgb(38, 38, 38)");
    fGrad.addColorStop(1, "rgba(38, 38, 38, 0)");
    ctx.fillStyle = fGrad;
    ctx.fillRect(0, H * 0.82, W, H * 0.18);

    const tex = new THREE.CanvasTexture(c);
    tex.needsUpdate = true;
    return tex;
}

/** Instanced recessed sidewall shadow shader for depressed white keys next to standing neighbors. */
function createSideShadowMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: /* glsl */ `
            attribute float aAlpha;
            attribute float aFlip;
            varying vec2 vUv;
            varying float vAlpha;
            varying float vFlip;
            void main() {
                vUv = uv;
                vAlpha = aAlpha;
                vFlip = aFlip;
                gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
            }
        `,
        fragmentShader: /* glsl */ `
            varying vec2 vUv;
            varying float vAlpha;
            varying float vFlip;
            void main() {
                if (vAlpha <= 0.004) discard;
                float u = mix(vUv.x, 1.0 - vUv.x, vFlip);
                float edgeGrad = pow(1.0 - clamp(u, 0.0, 1.0), 1.9);
                float endFade = smoothstep(0.0, 0.08, vUv.y) * smoothstep(1.0, 0.92, vUv.y);
                float a = edgeGrad * endFade * vAlpha;
                if (a <= 0.003) discard;
                gl_FragColor = vec4(0.03, 0.04, 0.07, clamp(a, 0.0, 0.68));
            }
        `,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
    });
}

function disposeObjectTree(root: THREE.Object3D, preserveMats?: Set<THREE.Material>) {
    const geos = new Set<THREE.BufferGeometry>();
    const mats = new Set<THREE.Material>();
    root.traverse(o => {
        const mesh = o as THREE.Mesh;
        if (mesh.geometry) geos.add(mesh.geometry);
        const m = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (m) {
            (Array.isArray(m) ? m : [m]).forEach(x => {
                if (!preserveMats?.has(x)) mats.add(x);
            });
        }
    });
    geos.forEach(g => g.dispose());
    mats.forEach(m => m.dispose());
    root.clear();
}

/**
 * Builds a single seamless monolithic frosted-crystal outer chassis shell
 * (top rail + left/right cheeks + stepped-down front lip) with 45° outer chamfers,
 * zero coplanar overlapping faces, and zero internal divider walls.
 */
function createCrystalFrameGeometry(
    ox: number,
    ix: number,
    zRear: number,
    zRailFront: number,
    zLipBack: number,
    zFront: number,
    yTop: number,
    yLip: number,
    yBedBot: number,
    yBot: number,
    b: number,
    bi: number,
): THREE.BufferGeometry {
    const positions: number[] = [];
    const normals: number[] = [];
    const S2 = Math.SQRT1_2;
    const S3 = 1 / Math.sqrt(3);

    type Vec3 = readonly [number, number, number];

    const pushTri = (a: Vec3, p: Vec3, c: Vec3, nx: number, ny: number, nz: number) => {
        const abx = p[0] - a[0];
        const aby = p[1] - a[1];
        const abz = p[2] - a[2];
        const acx = c[0] - a[0];
        const acy = c[1] - a[1];
        const acz = c[2] - a[2];
        const cx = aby * acz - abz * acy;
        const cy = abz * acx - abx * acz;
        const cz = abx * acy - aby * acx;
        const flip = cx * nx + cy * ny + cz * nz < 0;
        const v1 = flip ? c : p;
        const v2 = flip ? p : c;
        positions.push(a[0], a[1], a[2], v1[0], v1[1], v1[2], v2[0], v2[1], v2[2]);
        normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
    };

    const pushQuad = (a: Vec3, p: Vec3, c: Vec3, d: Vec3, nx: number, ny: number, nz: number) => {
        pushTri(a, p, c, nx, ny, nz);
        pushTri(a, c, d, nx, ny, nz);
    };

    // 1. Continuous U-shaped top deck (y = yTop) — shared vertices, zero corner seams
    pushQuad(
        [-ox + b, yTop, zRear + b],
        [ox - b, yTop, zRear + b],
        [ox - b, yTop, zRailFront - bi],
        [-ox + b, yTop, zRailFront - bi],
        0, 1, 0,
    );
    pushQuad(
        [-ox + b, yTop, zRailFront - bi],
        [-ix - bi, yTop, zRailFront - bi],
        [-ix - bi, yTop, zFront - b],
        [-ox + b, yTop, zFront - b],
        0, 1, 0,
    );
    pushQuad(
        [ix + bi, yTop, zRailFront - bi],
        [ox - b, yTop, zRailFront - bi],
        [ox - b, yTop, zFront - b],
        [ix + bi, yTop, zFront - b],
        0, 1, 0,
    );

    // 2. Outer perimeter 45° top chamfers + 4 outer corner miters
    pushQuad(
        [-ox + b, yTop, zRear + b],
        [ox - b, yTop, zRear + b],
        [ox - b, yTop - b, zRear],
        [-ox + b, yTop - b, zRear],
        0, S2, -S2,
    );
    pushQuad(
        [-ox + b, yTop, zRear + b],
        [-ox + b, yTop, zFront - b],
        [-ox, yTop - b, zFront - b],
        [-ox, yTop - b, zRear + b],
        -S2, S2, 0,
    );
    pushQuad(
        [ox - b, yTop, zRear + b],
        [ox - b, yTop, zFront - b],
        [ox, yTop - b, zFront - b],
        [ox, yTop - b, zRear + b],
        S2, S2, 0,
    );
    pushQuad(
        [-ox + b, yTop, zFront - b],
        [-ix - bi, yTop, zFront - b],
        [-ix, yTop - b, zFront],
        [-ox + b, yTop - b, zFront],
        0, S2, S2,
    );
    pushQuad(
        [ix + bi, yTop, zFront - b],
        [ox - b, yTop, zFront - b],
        [ox - b, yTop - b, zFront],
        [ix, yTop - b, zFront],
        0, S2, S2,
    );

    // Outer top corner miters
    pushTri(
        [-ox + b, yTop, zFront - b],
        [-ox, yTop - b, zFront - b],
        [-ox + b, yTop - b, zFront],
        -S3, S3, S3,
    );
    pushTri(
        [ox - b, yTop, zFront - b],
        [ox - b, yTop - b, zFront],
        [ox, yTop - b, zFront - b],
        S3, S3, S3,
    );
    pushTri(
        [-ox + b, yTop, zRear + b],
        [-ox + b, yTop - b, zRear],
        [-ox, yTop - b, zRear + b],
        -S3, S3, -S3,
    );
    pushTri(
        [ox - b, yTop, zRear + b],
        [ox, yTop - b, zRear + b],
        [ox - b, yTop - b, zRear],
        S3, S3, -S3,
    );

    // 3. Inner keywell top chamfers + front-inner cheek corner transitions
    pushQuad(
        [-ix - bi, yTop, zRailFront - bi],
        [ix + bi, yTop, zRailFront - bi],
        [ix, yTop - bi, zRailFront],
        [-ix, yTop - bi, zRailFront],
        0, S2, S2,
    );
    pushQuad(
        [-ix - bi, yTop, zRailFront - bi],
        [-ix - bi, yTop, zFront - b],
        [-ix, yTop - bi, zFront - b],
        [-ix, yTop - bi, zRailFront],
        S2, S2, 0,
    );
    pushQuad(
        [ix + bi, yTop, zRailFront - bi],
        [ix + bi, yTop, zFront - b],
        [ix, yTop - bi, zFront - b],
        [ix, yTop - bi, zRailFront],
        -S2, S2, 0,
    );
    pushTri(
        [-ix - bi, yTop, zFront - b],
        [-ix, yTop - bi, zFront - b],
        [-ix, yTop - b, zFront],
        S3, S3, S3,
    );
    pushTri(
        [ix + bi, yTop, zFront - b],
        [ix, yTop - b, zFront],
        [ix, yTop - bi, zFront - b],
        -S3, S3, S3,
    );

    // 4. Stepped-down front lip (seamless into cheeks at x = ±ix, zero side end-caps)
    pushQuad(
        [-ix, yLip, zLipBack],
        [ix, yLip, zLipBack],
        [ix, yLip, zFront - b],
        [-ix, yLip, zFront - b],
        0, 1, 0,
    );
    pushQuad(
        [-ix, yLip, zFront - b],
        [ix, yLip, zFront - b],
        [ix, yLip - b, zFront],
        [-ix, yLip - b, zFront],
        0, S2, S2,
    );

    // 5. Unbroken front apron wall (single continuous lower band across full width + cheek upper fronts)
    pushQuad(
        [-ox + b, yBot, zFront],
        [ox - b, yBot, zFront],
        [ox - b, yLip - b, zFront],
        [-ox + b, yLip - b, zFront],
        0, 0, 1,
    );
    pushQuad(
        [-ox + b, yLip - b, zFront],
        [-ix, yLip - b, zFront],
        [-ix, yTop - b, zFront],
        [-ox + b, yTop - b, zFront],
        0, 0, 1,
    );
    pushQuad(
        [ix, yLip - b, zFront],
        [ox - b, yLip - b, zFront],
        [ox - b, yTop - b, zFront],
        [ix, yTop - b, zFront],
        0, 0, 1,
    );

    // Front vertical outer corner chamfers
    pushQuad(
        [-ox, yBot, zFront - b],
        [-ox + b, yBot, zFront],
        [-ox + b, yTop - b, zFront],
        [-ox, yTop - b, zFront - b],
        -S2, 0, S2,
    );
    pushQuad(
        [ox - b, yBot, zFront],
        [ox, yBot, zFront - b],
        [ox, yTop - b, zFront - b],
        [ox - b, yTop - b, zFront],
        S2, 0, S2,
    );

    // 6. Inner keywell walls (terminate cleanly at yBedBot along keywell & yLip above front lip — zero internal walls)
    pushQuad(
        [-ix, yBedBot, zRailFront],
        [ix, yBedBot, zRailFront],
        [ix, yTop - bi, zRailFront],
        [-ix, yTop - bi, zRailFront],
        0, 0, 1,
    );
    // Left cheek inner wall (+X)
    pushQuad(
        [-ix, yBedBot, zRailFront],
        [-ix, yBedBot, zLipBack],
        [-ix, yTop - bi, zLipBack],
        [-ix, yTop - bi, zRailFront],
        1, 0, 0,
    );
    pushQuad(
        [-ix, yLip, zLipBack],
        [-ix, yLip, zFront - b],
        [-ix, yTop - bi, zFront - b],
        [-ix, yTop - bi, zLipBack],
        1, 0, 0,
    );
    pushQuad(
        [-ix, yLip, zFront - b],
        [-ix, yLip - b, zFront],
        [-ix, yTop - b, zFront],
        [-ix, yTop - bi, zFront - b],
        1, 0, 0,
    );
    // Right cheek inner wall (-X)
    pushQuad(
        [ix, yBedBot, zRailFront],
        [ix, yBedBot, zLipBack],
        [ix, yTop - bi, zLipBack],
        [ix, yTop - bi, zRailFront],
        -1, 0, 0,
    );
    pushQuad(
        [ix, yLip, zLipBack],
        [ix, yLip, zFront - b],
        [ix, yTop - bi, zFront - b],
        [ix, yTop - bi, zLipBack],
        -1, 0, 0,
    );
    pushQuad(
        [ix, yLip, zFront - b],
        [ix, yLip - b, zFront],
        [ix, yTop - b, zFront],
        [ix, yTop - bi, zFront - b],
        -1, 0, 0,
    );

    // 7. Outer back-facing exterior walls (culled by FrontSide from player cameras, watertight envelope)
    pushQuad(
        [-ox, yBot, zRear + b],
        [-ox, yBot, zFront - b],
        [-ox, yTop - b, zFront - b],
        [-ox, yTop - b, zRear + b],
        -1, 0, 0,
    );
    pushQuad(
        [ox, yBot, zRear + b],
        [ox, yBot, zFront - b],
        [ox, yTop - b, zFront - b],
        [ox, yTop - b, zRear + b],
        1, 0, 0,
    );
    pushQuad(
        [-ox + b, yBot, zRear],
        [ox - b, yBot, zRear],
        [ox - b, yTop - b, zRear],
        [-ox + b, yTop - b, zRear],
        0, 0, -1,
    );
    pushQuad(
        [-ox, yBot, zRear + b],
        [-ox + b, yBot, zRear],
        [-ox + b, yTop - b, zRear],
        [-ox, yTop - b, zRear + b],
        -S2, 0, -S2,
    );
    pushQuad(
        [ox - b, yBot, zRear],
        [ox, yBot, zRear + b],
        [ox, yTop - b, zRear + b],
        [ox - b, yTop - b, zRear],
        S2, 0, -S2,
    );
    pushQuad(
        [-ix, yBot, zLipBack],
        [ix, yBot, zLipBack],
        [ix, yLip, zLipBack],
        [-ix, yLip, zLipBack],
        0, 0, -1,
    );

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
    geo.computeBoundingSphere();
    return geo;
}

/**
 * Klementine-Style 60 FPS Three.js Piano Visualizer:
 *  - Pre-blurred static wallpaper backdrop with GPU crossfade + soft reactive rising chord light columns
 *  - Luminous adaptive 2-color palette automatically extracted from the wallpaper
 *  - Expressive living glass note bars (incandescent leading edge, glowing core, silky tail taper)
 *  - Lush 6,000-particle GPU optical system (rising soft light mist plumes + curling fine embers while holding keys)
 *  - Crisp large keycap labels + native-DPR 2D overlay for sharp labels directly on falling notes & bold Wait Mode badges
 *  - Direct MSAA rendering with zero UnrealBloomPass
 */
export class Piano3DScene {
    onTime: ((t: number) => void) | null = null;
    fps = 60;

    private container: HTMLElement;
    private renderer: THREE.WebGLRenderer;
    private overlayCanvas: HTMLCanvasElement;
    private overlayCtx: CanvasRenderingContext2D;
    private viewW = 1280;
    private viewH = 720;
    private overlayDpr = 1;

    private scene = new THREE.Scene();
    private camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 400);
    private raycaster = new THREE.Raycaster();
    private pmrem: THREE.PMREMGenerator;
    private envTex: THREE.Texture;

    private layout: KeyboardLayout;
    private halfWidth: number;

    // Smoothly interpolated adaptive palette extracted from wallpaper
    private curPalette: CompiledAdaptivePalette;
    private tgtPalette: CompiledAdaptivePalette;
    private horizonEnergy = 0;

    // 1D active-key color/energy DataTexture driving soft rising light columns on the blurred backdrop
    private activityData = new Uint8Array(ACTIVITY_TEX_WIDTH * 4);
    private actAccumR = new Float32Array(ACTIVITY_TEX_WIDTH);
    private actAccumG = new Float32Array(ACTIVITY_TEX_WIDTH);
    private actAccumB = new Float32Array(ACTIVITY_TEX_WIDTH);
    private actAccumA = new Float32Array(ACTIVITY_TEX_WIDTH);
    private activityTex: THREE.DataTexture;

    // Wallpaper crossfade textures
    private bgPrevTex: THREE.Texture;
    private bgCurrTex: THREE.Texture;
    private bgMix = 1.0;
    private backdropMesh!: THREE.Mesh;
    private backdropMat!: THREE.ShaderMaterial;
    private groundShadowTex: THREE.CanvasTexture;
    private groundShadowMat: THREE.MeshBasicMaterial;
    private feltMat: THREE.MeshStandardMaterial;
    private crystalShellMat: THREE.MeshPhysicalMaterial;
    private keybedBackplateMat: THREE.MeshStandardMaterial;
    private ebonyKeybedMat: THREE.MeshStandardMaterial;
    private ebonyRailMat: THREE.MeshStandardMaterial;
    private ebonyFrameMat: THREE.MeshStandardMaterial;
    private crystalTrimMat: THREE.MeshPhysicalMaterial;
    private crystalTrimCoreMat: THREE.MeshBasicMaterial;
    private crystalRimMat: THREE.MeshBasicMaterial;
    private crystalSubtleRimMat: THREE.MeshBasicMaterial;
    private chassisStyle: ChassisStyle;

    // HUD top fade-in clearance (px from top edge)
    private targetHudReservedPx = 62;
    private curHudReservedPx = 62;

    // Adaptive keyboard lighting rig
    private hemiLight!: THREE.HemisphereLight;
    private studioSpot!: THREE.SpotLight;
    private studioSpotTarget = new THREE.Object3D();
    private keyLight!: THREE.DirectionalLight;
    private lipLight!: THREE.DirectionalLight;
    private rimLightL!: THREE.DirectionalLight;
    private rimLightR!: THREE.DirectionalLight;

    // Shared procedural ivory / satin-ebony textures, pooled key geometries/materials & sidewall shadow pool
    private whiteTexCache = new Map<string, THREE.CanvasTexture>();
    private whiteGeoCache = new Map<string, THREE.BufferGeometry>();
    private blackGeo!: THREE.BufferGeometry;
    private whiteBaseMat!: THREE.MeshPhysicalMaterial;
    private blackBaseMat!: THREE.MeshPhysicalMaterial;
    private whiteRoughTex: THREE.CanvasTexture;
    private blackRoughTex: THREE.CanvasTexture;
    private sideShadowMesh!: THREE.InstancedMesh;
    private sideShadowMat!: THREE.ShaderMaterial;
    private sideShadowAlphaAttr!: THREE.InstancedBufferAttribute;
    private sideShadowFlipAttr!: THREE.InstancedBufferAttribute;

    private chassisGroup = new THREE.Group();
    private keysGroup = new THREE.Group();
    private keyPool = new Map<number, Key3D>();
    private keys: Key3D[] = [];
    private keyByMidi = new Map<number, Key3D>();
    private keyMeshes: THREE.Mesh[] = [];

    private labelCanvas: HTMLCanvasElement;
    private labelTex: THREE.CanvasTexture;
    private labelMat: THREE.MeshBasicMaterial;
    private blackLabelMat: THREE.MeshBasicMaterial;
    private labelOrder: number[] = [];
    private labelMode: KeyLabelMode = "pc";
    private labelVisible = true;
    private labelAtlasDirty = false;
    private currentLabels = new Map<number, string>();
    private pcLabels = new Map<number, string>();
    private shiftHeld = false;
    private shiftLevel = 0;

    private noteBarMesh!: THREE.InstancedMesh;
    private noteBarMat!: THREE.ShaderMaterial;
    private noteColorAttr!: THREE.InstancedBufferAttribute;
    private noteCoreAttr!: THREE.InstancedBufferAttribute;
    private noteDimsAttr!: THREE.InstancedBufferAttribute;
    private noteMetaAttr!: THREE.InstancedBufferAttribute;

    private contactGlowMesh!: THREE.InstancedMesh;
    private contactGlowMat!: THREE.ShaderMaterial;
    private glowColorAttr!: THREE.InstancedBufferAttribute;
    private glowCoreAttr!: THREE.InstancedBufferAttribute;
    private glowStrAttr!: THREE.InstancedBufferAttribute;

    private particles: OpticalParticles;
    private lights: THREE.PointLight[] = [];

    // Pre-allocated falling note label pool & practice callout pool for razor-sharp 2D native-DPR overlay
    private fallingLabels: FallingNoteLabel[] = [];
    private fallingLabelCount = 0;
    private rewards: RewardToast[] = [];
    private comboFeedbackEnabled = true;
    private lastRewardAt = -999;
    private lastMilestoneAt = -999;
    private lastRewardWord = "";

    private freeBars: FreeBar[] = [];
    private keyFades = new Map<number, KeyFade>();
    private prevSongActive = new Map<number, 0 | 1>();
    private songActive = new Map<number, 0 | 1>();
    private prevSustain = audio.sustain;
    private prevSongTime = 0;
    private songRef: Song | null = null;
    private maxDur = 1;
    private lastCrowdScale = 1.0;
    private chordShimmer = 0;
    private wakeWaveStart = -1;
    private wakeWaveBurstMask = 0;

    private view: CameraView;
    private camCur: CamParams;
    private camTargets: Record<CameraView, CamParams>;

    private raf = 0;
    private lastFrame = performance.now();
    private lastRenderTs = 0;
    private transcribing = false;
    private ro: ResizeObserver;
    private unsubNotes: () => void;
    private pointers = new Map<number, number>();
    private pixelRatio: number;
    private slowFrames = 0;
    private disposed = false;

    // Pre-allocated scratch variables (zero per-frame GC allocations)
    private tmpM = new THREE.Matrix4();
    private barRotMat = new THREE.Matrix4();
    private barQuat = new THREE.Quaternion();
    private flatQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
    private tmpP = new THREE.Vector3();
    private tmpS = new THREE.Vector3();
    private tmpFwd = new THREE.Vector3();
    private tmpProj = new THREE.Vector3();
    private trackUy = 0.85;
    private trackUz = -0.52;
    private trackFy = -0.52;
    private trackFz = -0.85;
    private trackTopS = 16.0;
    private waterfallPxPerUnit = 32.0;
    private tmpC1 = new THREE.Color();
    private tmpC2 = new THREE.Color();
    private tmpCore = new THREE.Color();
    private tmpKeyTint = new THREE.Color();
    private tmpRestColor = new THREE.Color();
    private tmpPalMix = 0;
    private tmpPalLift = 0;
    private tmpKeyQuat = new THREE.Quaternion();
    private tmpSideQuat = new THREE.Quaternion();
    private tmpXAxis = new THREE.Vector3(1, 0, 0);
    private ndc = new THREE.Vector2();
    private lightOrder: Key3D[] = [];
    private spillR = new Float32Array(128);
    private spillG = new Float32Array(128);
    private spillB = new Float32Array(128);
    private spillW = new Float32Array(128);
    private depressNorm = new Float32Array(128);

    constructor(
        container: HTMLElement,
        layout: KeyboardLayout,
        opts: {
            view?: CameraView;
            chassisStyle?: ChassisStyle;
            initialPalette?: AdaptivePalette;
            showLabels?: boolean;
            labels?: Map<number, string>;
        } = {},
    ) {
        this.container = container;
        this.layout = layout;
        this.view = opts.view ?? "studio";
        this.chassisStyle = opts.chassisStyle ?? "crystal";
        this.halfWidth = layout.whiteCount / 2;
        this.labelVisible = opts.showLabels ?? true;

        const initPal = opts.initialPalette ?? WALLPAPER_PRESETS["dusk-window"].fallbackPalette;
        this.curPalette = createCompiledPalette(initPal);
        this.tgtPalette = createCompiledPalette(initPal);

        // Pre-allocate falling note label pool & reward toast pool (zero runtime allocations)
        for (let i = 0; i < MAX_NOTES; i++) {
            this.fallingLabels.push({ midi: 0, x: 0, sLow: 0, len: 0, width: 0, fade: 0, active: false });
        }
        for (let i = 0; i < 3; i++) {
            this.rewards.push({
                active: false,
                text: "",
                color: "#ffffff",
                x: 0,
                age: 0,
                duration: 1,
                milestone: false,
                tilt: 1,
            });
        }

        // Native MSAA WebGL renderer — zero UnrealBloomPass, locked 60 FPS.
        // alpha:true only so live GIF/video wallpapers can show through when the opaque backdrop quad is hidden;
        // with the backdrop visible every pixel stays alpha=1 (identical look to the opaque canvas).
        this.renderer = new THREE.WebGLRenderer({
            antialias: true,
            powerPreference: "high-performance",
            alpha: true,
            stencil: false,
        });
        this.pixelRatio = Math.min(window.devicePixelRatio || 1, 1.5);
        this.renderer.setPixelRatio(this.pixelRatio);
        this.renderer.outputColorSpace = THREE.SRGBColorSpace;
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = 1.03;
        this.renderer.setClearColor(0x0c0e16, 1);

        const canvas = this.renderer.domElement;
        canvas.style.display = "block";
        canvas.style.width = "100%";
        canvas.style.height = "100%";
        canvas.style.touchAction = "none";
        container.appendChild(canvas);

        // Razor-sharp native-DPR 2D overlay canvas for falling-note labels & bold Wait Mode key badges
        this.overlayCanvas = document.createElement("canvas");
        this.overlayCanvas.style.position = "absolute";
        this.overlayCanvas.style.inset = "0";
        this.overlayCanvas.style.width = "100%";
        this.overlayCanvas.style.height = "100%";
        this.overlayCanvas.style.pointerEvents = "none";
        this.overlayCanvas.style.zIndex = "1";
        this.overlayCtx = this.overlayCanvas.getContext("2d")!;
        container.appendChild(this.overlayCanvas);

        this.pmrem = new THREE.PMREMGenerator(this.renderer);
        const room = new RoomEnvironment();
        this.envTex = this.pmrem.fromScene(room, 0.045).texture;
        room.traverse(o => {
            const m = o as THREE.Mesh;
            if (m.isMesh) {
                m.geometry.dispose();
                (m.material as THREE.Material).dispose();
            }
        });
        this.scene.environment = this.envTex;
        this.scene.environmentIntensity = 0.44;

        // Shared procedural roughness maps for satin ivory & chamfered satin-ebony keys
        this.whiteRoughTex = makeWhiteRoughnessTexture();
        this.blackRoughTex = makeBlackRoughnessTexture();

        // 1D active-key color map for soft warm rising light columns on the blurred wallpaper
        this.activityTex = new THREE.DataTexture(
            this.activityData,
            ACTIVITY_TEX_WIDTH,
            1,
            THREE.RGBAFormat,
            THREE.UnsignedByteType,
        );
        this.activityTex.magFilter = THREE.LinearFilter;
        this.activityTex.minFilter = THREE.LinearFilter;
        this.activityTex.wrapS = THREE.ClampToEdgeWrapping;
        this.activityTex.wrapT = THREE.ClampToEdgeWrapping;
        this.activityTex.needsUpdate = true;

        // Pre-blurred static wallpaper backdrop plane with crossfade & reactive rising light columns
        this.bgPrevTex = makeSolidTexture("#141320");
        this.bgCurrTex = makeSolidTexture("#141320");
        this.backdropMat = createWallpaperBackdropMaterial(this.bgPrevTex, this.bgCurrTex, this.activityTex);
        this.backdropMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.backdropMat);
        this.backdropMesh.frustumCulled = false;
        this.backdropMesh.renderOrder = -100;
        this.scene.add(this.backdropMesh);

        this.groundShadowTex = makeGroundShadowTexture();
        this.groundShadowMat = new THREE.MeshBasicMaterial({
            map: this.groundShadowTex,
            transparent: true,
            depthWrite: false,
            depthTest: true,
        });

        this.feltMat = new THREE.MeshStandardMaterial({
            color: 0x7a1626,
            roughness: 0.86,
            metalness: 0.04,
            emissive: new THREE.Color(0x28050b),
            emissiveIntensity: 0.25,
        });

        // Persistent chassis materials (reused across 61/76/88 layout & chassis switches — zero shader recompiles)
        this.keybedBackplateMat = new THREE.MeshStandardMaterial({
            color: 0x0b1019,
            roughness: 0.78,
            metalness: 0.06,
            envMapIntensity: 0.52,
        });
        this.crystalShellMat = new THREE.MeshPhysicalMaterial({
            color: 0xf0f8ff,
            transparent: true,
            opacity: 0.35,
            roughness: 0.16,
            metalness: 0.04,
            clearcoat: 1.0,
            clearcoatRoughness: 0.07,
            reflectivity: 0.92,
            ior: 1.46,
            envMapIntensity: 1.25,
            side: THREE.FrontSide,
            depthWrite: false,
        });
        this.ebonyKeybedMat = new THREE.MeshStandardMaterial({
            color: 0x040508,
            roughness: 0.96,
            metalness: 0,
        });
        this.ebonyRailMat = new THREE.MeshStandardMaterial({
            color: 0x161922,
            roughness: 0.24,
            metalness: 0.22,
            envMapIntensity: 1.28,
        });
        this.ebonyFrameMat = new THREE.MeshStandardMaterial({
            color: 0x10131a,
            roughness: 0.30,
            metalness: 0.20,
            envMapIntensity: 1.05,
        });

        // Persistent key prototype materials & black-key geometry (pooled across 61/76/88 switches)
        this.blackGeo = this.blackKeyGeometry();
        this.whiteBaseMat = new THREE.MeshPhysicalMaterial({
            color: WHITE_IVORY_BASE,
            roughness: 1.0,
            roughnessMap: this.whiteRoughTex,
            metalness: 0.0,
            clearcoat: 0.28,
            clearcoatRoughness: 0.22,
            envMapIntensity: 0.92,
            vertexColors: true,
        });
        this.blackBaseMat = new THREE.MeshPhysicalMaterial({
            color: BLACK_EBONY_BASE,
            roughness: 1.0,
            roughnessMap: this.blackRoughTex,
            metalness: 0.08,
            clearcoat: 0.48,
            clearcoatRoughness: 0.19,
            envMapIntensity: 1.48,
            vertexColors: true,
        });

        // Adaptive translucent crystal light-trim (replaces crimson felt in crystal chassis mode)
        this.crystalTrimMat = new THREE.MeshPhysicalMaterial({
            color: 0xf0f8ff,
            transparent: true,
            opacity: 0.56,
            roughness: 0.14,
            metalness: 0.04,
            clearcoat: 1.0,
            clearcoatRoughness: 0.06,
            reflectivity: 0.94,
            ior: 1.46,
            envMapIntensity: 1.32,
            emissive: new THREE.Color(initPal.accentHex),
            emissiveIntensity: 0.28,
            side: THREE.FrontSide,
            depthWrite: false,
        });
        this.crystalTrimCoreMat = new THREE.MeshBasicMaterial({
            color: 0xf6fbff,
            transparent: true,
            opacity: 0.50,
            depthWrite: false,
        });
        // Crisp slim specular bevel highlights along ONLY the outer crystal silhouette
        this.crystalRimMat = new THREE.MeshBasicMaterial({
            color: 0xf6fbff,
            transparent: true,
            opacity: 0.42,
            depthWrite: false,
        });
        this.crystalSubtleRimMat = new THREE.MeshBasicMaterial({
            color: 0xf0f8ff,
            transparent: true,
            opacity: 0.30,
            depthWrite: false,
        });

        // High-contrast, large, razor-sharp 2048px keycap label atlas
        [this.labelCanvas] = makeCanvas(LABEL_CANVAS_SIZE, LABEL_CANVAS_SIZE);
        this.labelTex = new THREE.CanvasTexture(this.labelCanvas);
        this.labelTex.colorSpace = THREE.SRGBColorSpace;
        this.labelTex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
        this.labelMat = new THREE.MeshBasicMaterial({
            map: this.labelTex,
            color: 0x14171f,
            transparent: true,
            opacity: 0.88,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2,
        });
        this.blackLabelMat = new THREE.MeshBasicMaterial({
            map: this.labelTex,
            color: 0xf8fafc,
            transparent: true,
            opacity: 0.92,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2,
        });

        this.scene.add(this.chassisGroup);
        this.scene.add(this.keysGroup);

        this.buildLights();
        this.buildChassis();
        this.buildKeys();
        this.buildNotesAndGlows();

        this.particles = new OpticalParticles();
        this.scene.add(this.particles.points);

        this.syncAdaptiveLighting();
        if (opts.labels) this.setLabels(opts.labels);
        this.setLabelsVisible(this.labelVisible);

        this.camTargets = {
            studio: this.solveCam("studio"),
            cinematic: this.solveCam("cinematic"),
            top: this.solveCam("top"),
        };
        this.camCur = { ...this.camTargets[this.view] };

        this.ro = new ResizeObserver(() => this.resize());
        this.ro.observe(container);
        this.resize();

        canvas.addEventListener("pointerdown", this.onPointerDown);
        canvas.addEventListener("pointermove", this.onPointerHover);
        canvas.addEventListener("contextmenu", this.onContextMenu);
        window.addEventListener("pointermove", this.onPointerMove);
        window.addEventListener("pointerup", this.onPointerUp);
        window.addEventListener("pointercancel", this.onPointerUp);
        window.addEventListener("keydown", this.onShiftKey);
        window.addEventListener("keyup", this.onShiftKey);
        window.addEventListener("blur", this.onWindowBlur);

        this.unsubNotes = noteBus.on((midi, on, vel) => this.onUserNote(midi, on, vel));
        player.onPracticeHit = ev => this.handlePracticeHit(ev);

        this.raf = requestAnimationFrame(this.frame);
    }

    private onShiftKey = (e: KeyboardEvent) => {
        if (e.key === "Shift") {
            this.shiftHeld = e.type === "keydown";
        } else {
            this.shiftHeld = e.shiftKey;
        }
    };

    private onWindowBlur = () => {
        this.shiftHeld = false;
    };

    // =========================================================================
    // ADAPTIVE KEYBOARD LIGHTING & CLEAN EDGE-TO-EDGE CHASSIS (NO CABINET)
    // =========================================================================

    private buildLights() {
        this.hemiLight = new THREE.HemisphereLight(0xf0eae0, 0x090b10, 0.46);
        this.scene.add(this.hemiLight);

        // Warm-neutral overhead studio softbox with natural center-to-edge falloff across the octaves
        this.studioSpotTarget.position.set(0, 0.35, 2.75);
        this.scene.add(this.studioSpotTarget);
        this.studioSpot = new THREE.SpotLight(0xfff4e6, 2.35, 92, Math.PI / 3, 0.90, 0.55);
        this.studioSpot.position.set(-2.2, 24.0, 11.2);
        this.studioSpot.target = this.studioSpotTarget;
        this.scene.add(this.studioSpot);
        this.syncStudioLightBounds();

        // Angled directional sculpting key light (matches directional black-key shadow cast slightly rightward)
        this.keyLight = new THREE.DirectionalLight(0xfff6ea, 0.66);
        this.keyLight.position.set(-9.5, 17.5, 12.0);
        this.scene.add(this.keyLight);

        // Front-lip grazing studio fill catching overhanging white-key lips & sloped black-key noses
        this.lipLight = new THREE.DirectionalLight(0xf5efe6, 0.40);
        this.lipLight.position.set(3.5, 3.0, 24);
        this.scene.add(this.lipLight);

        // Adaptive left & right wallpaper bounce rim lights catching chamfered satin-ebony micro-bevels
        this.rimLightL = new THREE.DirectionalLight(0x5bb8f5, 0.56);
        this.rimLightL.position.set(-16, 10.5, -13);
        this.scene.add(this.rimLightL);

        this.rimLightR = new THREE.DirectionalLight(0xf7a44c, 0.56);
        this.rimLightR.position.set(16, 10.5, -13);
        this.scene.add(this.rimLightR);

        // Rich dynamic radial light spill pool illuminating struck keys, adjacent keys & crimson felt
        for (let i = 0; i < LIGHT_POOL; i++) {
            const l = new THREE.PointLight(0xffffff, 0, 10.8, 1.85);
            l.position.set(0, 1.65, 0.35);
            this.lights.push(l);
            this.scene.add(l);
        }
    }

    private syncStudioLightBounds() {
        if (!this.studioSpot) return;
        this.studioSpot.angle = Math.min(Math.PI * 0.44, Math.atan2(this.halfWidth * 1.18, 22.0));
        this.studioSpot.distance = Math.max(76, this.halfWidth * 3.6);
    }

    private syncAdaptiveLighting() {
        this.hemiLight.color.setRGB(0.93, 0.90, 0.87).lerp(this.curPalette.ambient, 0.22);
        this.rimLightL.color.copy(this.curPalette.left);
        this.rimLightR.color.copy(this.curPalette.right);

        // Sync translucent crystal light-trim & beveled glass rim accents with active wallpaper accent
        this.crystalTrimMat.color.copy(CRYSTAL_BASE_TINT).lerp(this.curPalette.accent, 0.46);
        this.crystalTrimMat.emissive.copy(this.curPalette.accent);
        this.crystalTrimCoreMat.color.copy(this.curPalette.accent).lerp(KEY_TINT_LIFT, 0.56);
        this.crystalRimMat.color.copy(CRYSTAL_RIM_WHITE).lerp(this.curPalette.accent, 0.14);
        this.crystalSubtleRimMat.color.copy(CRYSTAL_BASE_TINT).lerp(this.curPalette.accent, 0.16);

        const bu = this.backdropMat.uniforms;
        bu.uGlowLeft.value.copy(this.curPalette.left);
        bu.uGlowRight.value.copy(this.curPalette.right);

        this.particles.setPalette(this.curPalette);
    }

    private computeParticlePalette(midi: number, hand?: 0 | 1) {
        if (hand !== undefined) {
            if (hand === 1) {
                this.tmpPalMix = 0;
                this.tmpPalLift = Math.max(0, Math.min(1, (midi - 28) / 40)) * 0.22;
            } else {
                this.tmpPalMix = 1;
                this.tmpPalLift = Math.max(0, Math.min(1, (midi - 54) / 40)) * 0.22;
            }
            return;
        }
        const rawT = Math.max(0, Math.min(1, (midi - 36) / (86 - 36)));
        let s = rawT * rawT * (3 - 2 * rawT);
        if (this.chordShimmer > 0.001) {
            s = Math.max(0, Math.min(1, s + Math.sin(midi * 2.0943951) * 0.06 * this.chordShimmer));
        }
        this.tmpPalMix = s;
        this.tmpPalLift = Math.min(1, s * 0.22 + this.chordShimmer * 0.1);
    }

    private buildChassis() {
        const preserve = new Set<THREE.Material>([
            this.groundShadowMat,
            this.feltMat,
            this.keybedBackplateMat,
            this.crystalShellMat,
            this.ebonyKeybedMat,
            this.ebonyRailMat,
            this.ebonyFrameMat,
            this.crystalTrimMat,
            this.crystalTrimCoreMat,
            this.crystalRimMat,
            this.crystalSubtleRimMat,
        ]);
        disposeObjectTree(this.chassisGroup, preserve);

        const hw = this.halfWidth;

        // Ultra-soft ambient contact shadow right behind the rail
        this.groundShadowMat.opacity = this.chassisStyle === "crystal" ? 0.45 : 1.0;
        const shadowGeo = new THREE.PlaneGeometry(hw * 2 + 3.2, 1.5);
        shadowGeo.rotateX(-Math.PI / 2);
        const shadowMesh = new THREE.Mesh(shadowGeo, this.groundShadowMat);
        shadowMesh.position.set(0, DECK_Y - 0.05, -0.10 - RAIL_DEPTH - 0.62);
        shadowMesh.renderOrder = 1;
        this.chassisGroup.add(shadowMesh);

        if (this.chassisStyle === "crystal") {
            const ox = hw + 0.92;
            const ix = hw + 0.02;
            const zRear = -0.10 - RAIL_DEPTH;
            const zRailFront = -0.11;
            const zLipBack = WHITE_L + 0.02;
            const zFront = WHITE_L + 0.44;
            const yTop = DECK_Y;
            const yLip = 0.03;
            const yBedBot = -0.07;
            const yBot = -0.68;
            const bevelOuter = 0.048;
            const bevelInner = 0.024;

            // Opaque dark-frosted keybed backplate sized precisely to sit flush beneath the
            // white/black key footprint (recessed inward from crystal cheeks & front lip so no
            // dark edge juts into the translucent border, while sealing every key gap and rear slit).
            const backplateW = hw * 2 - 0.06; // recessed 0.05 inward from inner cheek edge (±(hw + 0.02))
            const bedRearZ = -0.105;
            const bedFrontZ = WHITE_L - 0.10; // recessed cleanly under white key front undercut (6.104)
            const bedFloorDepth = bedFrontZ - bedRearZ;
            const bedFloorH = 0.06; // y ∈ [-0.07, -0.01]

            const bedFloor = new THREE.Mesh(
                new THREE.BoxGeometry(backplateW, bedFloorH, bedFloorDepth),
                this.keybedBackplateMat,
            );
            bedFloor.position.set(0, -0.01 - bedFloorH * 0.5, (bedRearZ + bedFrontZ) * 0.5);
            bedFloor.renderOrder = 0;
            this.chassisGroup.add(bedFloor);

            // Rear vertical keybed riser extending cleanly behind white & black key rear ends (z = 0)
            // up to WHITE_H so zero background wallpaper bleeds through gaps behind/beside black keys.
            const rearRiserDepth = 0.09; // z ∈ [-0.105, -0.015], 0.015 clear of keys at z = 0
            const rearRiserH = WHITE_H + 0.01; // y ∈ [-0.01, WHITE_H]
            const bedRearRiser = new THREE.Mesh(
                new THREE.BoxGeometry(backplateW, rearRiserH, rearRiserDepth),
                this.keybedBackplateMat,
            );
            bedRearRiser.position.set(0, -0.01 + rearRiserH * 0.5, bedRearZ + rearRiserDepth * 0.5);
            bedRearRiser.renderOrder = 0;
            this.chassisGroup.add(bedRearRiser);

            // Monolithic frosted ice-white crystal outer frame (NO MeshPhysicalMaterial.transmission —
            // preserves live DOM GIF/video backdrop at locked 60 FPS with zero coplanar overlap or internal seams).
            const crystalFrame = new THREE.Mesh(
                createCrystalFrameGeometry(
                    ox,
                    ix,
                    zRear,
                    zRailFront,
                    zLipBack,
                    zFront,
                    yTop,
                    yLip,
                    yBedBot,
                    yBot,
                    bevelOuter,
                    bevelInner,
                ),
                this.crystalShellMat,
            );
            crystalFrame.renderOrder = 2;
            this.chassisGroup.add(crystalFrame);

            // Adaptive crystal light-trim seated cleanly ON TOP OF the inner keybed edge (y = WHITE_H..DECK_Y)
            // with 0.014 clearance behind z = 0 so it never clips or detaches the rear of the black keys.
            const trimH = Math.max(0.06, yTop - WHITE_H - 0.002);
            const trimDepth = 0.092;
            const trimZ = bedRearZ + trimDepth * 0.5;
            const crystalTrim = new THREE.Mesh(
                new RoundedBoxGeometry(hw * 2 + 0.02, trimH, trimDepth, 2, 0.018),
                this.crystalTrimMat,
            );
            crystalTrim.position.set(0, WHITE_H + trimH * 0.5, trimZ);
            crystalTrim.renderOrder = 3;
            this.chassisGroup.add(crystalTrim);

            const trimCore = new THREE.Mesh(
                new THREE.BoxGeometry(hw * 2 - 0.04, 0.016, 0.026),
                this.crystalTrimCoreMat,
            );
            trimCore.position.set(0, WHITE_H + trimH - 0.002, trimZ + 0.004);
            trimCore.renderOrder = 4;
            this.chassisGroup.add(trimCore);

            // Crisp slim specular bevel lines strictly along the OUTER silhouette only (zero internal seams)
            const rimW = 0.024;
            const rimThick = 0.018;
            const outerSpanX = (ox - bevelOuter) * 2 - rimW;
            const outerSpanZ = zFront - zRear - bevelOuter * 2;
            const outerCenterZ = (zRear + zFront) * 0.5;
            const cheekFrontRimW = ox - bevelOuter - rimW * 0.5 - (ix + bevelInner);
            const cheekFrontRimX = (ox - bevelOuter - rimW * 0.5 + (ix + bevelInner)) * 0.5;

            const rearSilhouetteRim = new THREE.Mesh(
                new THREE.BoxGeometry(outerSpanX, rimThick, rimW),
                this.crystalSubtleRimMat,
            );
            rearSilhouetteRim.position.set(0, yTop + 0.002, zRear + bevelOuter);
            rearSilhouetteRim.renderOrder = 4;
            this.chassisGroup.add(rearSilhouetteRim);

            const cheekOuterRimGeo = new THREE.BoxGeometry(rimW, rimThick, outerSpanZ);
            const cheekFrontRimGeo = new THREE.BoxGeometry(cheekFrontRimW, rimThick, rimW);
            for (const s of [-1, 1]) {
                const outerRim = new THREE.Mesh(cheekOuterRimGeo, this.crystalRimMat);
                outerRim.position.set(s * (ox - bevelOuter), yTop + 0.002, outerCenterZ);
                outerRim.renderOrder = 4;
                this.chassisGroup.add(outerRim);

                const frontRim = new THREE.Mesh(cheekFrontRimGeo, this.crystalRimMat);
                frontRim.position.set(s * cheekFrontRimX, yTop + 0.002, zFront - bevelOuter);
                frontRim.renderOrder = 4;
                this.chassisGroup.add(frontRim);
            }

            const lipFrontRim = new THREE.Mesh(
                new THREE.BoxGeometry(ix * 2, rimThick, rimW),
                this.crystalRimMat,
            );
            lipFrontRim.position.set(0, yLip + 0.002, zFront - bevelOuter);
            lipFrontRim.renderOrder = 4;
            this.chassisGroup.add(lipFrontRim);
            return;
        }

        // Classic satin-black 'ebony' chassis & crimson felt strip (reuses persistent materials)
        // Crimson felt strip behind keys that catches warm radial key light spill
        const felt = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 0.14, 0.20, 0.18), this.feltMat);
        felt.position.set(0, WHITE_H - 0.01, -0.07);
        this.chassisGroup.add(felt);

        // Slim dark satin top contact rail
        const topRail = new THREE.Mesh(
            new RoundedBoxGeometry(hw * 2 + 1.84, 1.10, RAIL_DEPTH, 4, 0.11),
            this.ebonyRailMat,
        );
        topRail.position.set(0, DECK_Y - 0.55, -0.10 - RAIL_DEPTH * 0.5);
        this.chassisGroup.add(topRail);

        // Recessed pitch-black keybed
        const bed = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 0.36, 0.44, WHITE_L + 0.52), this.ebonyKeybedMat);
        bed.position.set(0, -0.23, WHITE_L * 0.5);
        this.chassisGroup.add(bed);

        // Slim modern cheek ends
        const cheekLen = WHITE_L + RAIL_DEPTH + 0.54;
        const cheekGeo = new RoundedBoxGeometry(0.88, 1.42, cheekLen, 4, 0.12);
        for (const s of [-1, 1]) {
            const cheek = new THREE.Mesh(cheekGeo, this.ebonyFrameMat);
            cheek.position.set(s * (hw + 0.48), 0.24, (WHITE_L + 0.40 - (RAIL_DEPTH + 0.12)) * 0.5);
            this.chassisGroup.add(cheek);
        }

        // Front keyslip
        const keyslip = new THREE.Mesh(
            new RoundedBoxGeometry(hw * 2 + 1.84, 0.66, 0.44, 4, 0.11),
            this.ebonyFrameMat,
        );
        keyslip.position.set(0, -0.30, WHITE_L + 0.24);
        this.chassisGroup.add(keyslip);

        const base = new THREE.Mesh(
            new THREE.BoxGeometry(hw * 2 + 1.88, 1.8, WHITE_L + RAIL_DEPTH + 0.68),
            this.ebonyFrameMat,
        );
        base.position.set(0, -1.36, (WHITE_L + 0.38 - RAIL_DEPTH) * 0.5);
        this.chassisGroup.add(base);
    }

    private getWhiteKeyTexture(cutL: number, cutR: number): THREE.CanvasTexture {
        const id = `${cutL.toFixed(3)}|${cutR.toFixed(3)}`;
        const hit = this.whiteTexCache.get(id);
        if (hit) return hit;
        const aniso = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
        const tex = makeWhiteKeyAlbedoTexture(cutL, cutR, aniso);
        this.whiteTexCache.set(id, tex);
        return tex;
    }

    private whiteKeyGeometry(cutL: number, cutR: number) {
        const id = `${cutL.toFixed(3)}|${cutR.toFixed(3)}`;
        const hit = this.whiteGeoCache.get(id);
        if (hit) return hit;

        const bs = 0.022;
        const bt = 0.026;
        const hw = WHITE_W / 2 - bs;
        const l = Math.max(-hw, cutL + bs);
        const r = Math.min(hw, cutR - bs);
        const zc = BLACK_L + 0.09;
        const z0 = bs;
        const z1 = WHITE_L - bs - 0.04;

        const s = new THREE.Shape();
        s.moveTo(l, -z0);
        s.lineTo(r, -z0);
        s.lineTo(r, -zc);
        s.lineTo(hw, -zc);
        s.lineTo(hw, -z1);
        s.lineTo(-hw, -z1);
        s.lineTo(-hw, -zc);
        s.lineTo(l, -zc);
        s.closePath();

        const g = new THREE.ExtrudeGeometry(s, {
            depth: WHITE_H - bt * 2,
            steps: 4,
            bevelEnabled: true,
            bevelThickness: bt,
            bevelSize: bs,
            bevelSegments: 3,
            curveSegments: 1,
        });
        g.rotateX(-Math.PI / 2);
        g.translate(0, bt, 0);

        const pos = g.attributes.position as THREE.BufferAttribute;
        const frontThreshold = WHITE_L - 0.14;
        const lipCutY = WHITE_H * 0.72;

        for (let i = 0; i < pos.count; i++) {
            const y = pos.getY(i);
            const z = pos.getZ(i);
            if (z >= frontThreshold) {
                const frontMask = smooth(frontThreshold, WHITE_L - 0.05, z);
                if (y >= lipCutY) {
                    const lipProfile = smooth(lipCutY, lipCutY + 0.075, y);
                    pos.setZ(i, z + 0.086 * frontMask * lipProfile);
                } else {
                    pos.setZ(i, z - 0.036 * frontMask);
                }
            }
        }

        g.computeVertexNormals();
        const norm = g.attributes.normal as THREE.BufferAttribute;
        const uv = g.attributes.uv as THREE.BufferAttribute;
        const colors = new Float32Array(pos.count * 3);

        for (let i = 0; i < pos.count; i++) {
            const x = pos.getX(i);
            const y = pos.getY(i);
            const z = pos.getZ(i);
            const nx = norm.getX(i);
            const ny = norm.getY(i);
            const nz = norm.getZ(i);

            // Normalized top-down UVs so procedural ivory grain & soft black-key shadows map cleanly
            const uCoord = Math.max(0, Math.min(1, (x + WHITE_W * 0.5) / WHITE_W));
            const vCoord = Math.max(0, Math.min(1, 1 - z / WHITE_L));
            uv.setXY(i, uCoord, vCoord);

            const yRatio = Math.max(0, Math.min(1, y / WHITE_H));
            let shade = 1.0;

            // Deep dark recessed vertical sidewalls between adjacent keys
            const sideFactor = Math.abs(nx);
            if (sideFactor > 0.32) {
                const gapAo = 0.18 + 0.50 * Math.pow(yRatio, 1.85);
                shade *= 1.0 - (1.0 - gapAo) * smooth(0.32, 0.84, sideFactor);
            }

            // Crisp overhanging front keytop lip & shadowed vertical front undercut
            if (z > frontThreshold && nz > 0.22) {
                if (y < lipCutY) {
                    const underLipDist = (lipCutY - y) / lipCutY;
                    shade *= 0.36 + 0.36 * smooth(0.05, 0.72, underLipDist);
                } else {
                    shade *= 1.04;
                }
            }

            if (ny > 0.6) {
                if (z < 0.42) shade *= 0.90 + 0.10 * (z / 0.42);
                if (z < zc + 0.16) {
                    if (l > -hw + 0.03 && x < l + 0.12) shade *= 0.92 + 0.08 * smooth(l, l + 0.12, x);
                    if (r < hw - 0.03 && x > r - 0.12) shade *= 0.92 + 0.08 * smooth(r, r - 0.12, x);
                }
            }

            const c3 = i * 3;
            colors[c3] = shade;
            colors[c3 + 1] = shade * (0.992 + 0.008 * shade);
            colors[c3 + 2] = shade * (0.976 + 0.024 * shade);
        }

        uv.needsUpdate = true;
        g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
        g.computeBoundingSphere();
        this.whiteGeoCache.set(id, g);
        return g;
    }

    private blackKeyGeometry() {
        const bs = 0.036;
        const bt = 0.036;
        const bw = BLACK_W / 2 - bs;
        const tw = BLACK_W * 0.355 - bs;
        const h = BLACK_H - bs * 2;
        const s = new THREE.Shape();
        s.moveTo(-bw, 0);
        s.lineTo(bw, 0);
        s.lineTo(tw, h);
        s.lineTo(-tw, h);
        s.closePath();

        const g = new THREE.ExtrudeGeometry(s, {
            depth: BLACK_L - bt * 2,
            bevelEnabled: true,
            bevelThickness: bt,
            bevelSize: bs,
            bevelSegments: 4,
            curveSegments: 1,
        });
        g.translate(0, bs, bt);

        const pos = g.attributes.position as THREE.BufferAttribute;
        const front = BLACK_L - bt - 1e-4;
        for (let i = 0; i < pos.count; i++) {
            const z = pos.getZ(i);
            if (z >= front) pos.setZ(i, z - (0.40 * Math.max(0, pos.getY(i))) / BLACK_H);
        }
        g.computeVertexNormals();

        const norm = g.attributes.normal as THREE.BufferAttribute;
        const uv = g.attributes.uv as THREE.BufferAttribute;
        const colors = new Float32Array(pos.count * 3);
        for (let i = 0; i < pos.count; i++) {
            const x = pos.getX(i);
            const y = pos.getY(i);
            const z = pos.getZ(i);
            const rawNx = norm.getX(i);
            const nx = Math.abs(rawNx);
            const ny = norm.getY(i);
            const nz = Math.abs(norm.getZ(i));
            const yNorm = Math.max(0, Math.min(1, y / BLACK_H));

            uv.setXY(
                i,
                Math.max(0, Math.min(1, (x + BLACK_W * 0.5) / BLACK_W)),
                Math.max(0, Math.min(1, 1 - z / BLACK_L)),
            );

            // Sculpted tapered vertical walls + crisp micro-bevel specular edge highlight + calm satin crown
            const isChamfer = (nx > 0.20 && ny > 0.20) || (nz > 0.20 && ny > 0.20);
            let shade = 0.42 + 0.56 * Math.pow(yNorm, 0.85);
            if (nx > 0.45 && ny < 0.55) {
                shade *= rawNx < 0 ? 1.12 : 0.84;
            }
            if (isChamfer) shade *= 1.62;
            else if (ny > 0.90) shade *= 0.86 + 0.08 * smooth(0.15, 0.90, z / BLACK_L);

            const c3 = i * 3;
            colors[c3] = shade;
            colors[c3 + 1] = shade * 1.01;
            colors[c3 + 2] = shade * 1.04;
        }
        uv.needsUpdate = true;
        g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
        g.computeBoundingSphere();
        return g;
    }

    private buildKeys() {
        this.keys = [];
        this.keyByMidi.clear();
        this.keyMeshes = [];
        this.labelOrder = [];

        const { layout } = this;
        const N = layout.whiteCount;
        const hw = this.halfWidth;
        const is88 = layout.keys.length >= 80;
        const blackLabelScaleX = is88 ? 0.33 / 0.36 : 1;
        const blackLabelScaleZ = is88 ? 0.42 / 0.46 : 1;

        const centerOf = (m: number) => {
            const k = layout.byMidi.get(m);
            return k ? (k.x + k.w / 2) * N - hw : null;
        };

        const applyCellUV = (geo: THREE.PlaneGeometry, cell: number) => {
            const cx = cell % LABEL_GRID;
            const cy = Math.floor(cell / LABEL_GRID);
            const uv = geo.attributes.uv as THREE.BufferAttribute;
            for (let i = 0; i < uv.count; i++) {
                uv.setXY(i, (cx + uv.getX(i)) / LABEL_GRID, 1 - (cy + 1 - uv.getY(i)) / LABEL_GRID);
            }
        };

        // Hide pooled keys outside the active layout range without destroying their materials/geometries
        this.keyPool.forEach((pooled, midi) => {
            if (!layout.byMidi.has(midi)) {
                pooled.group.visible = false;
                pooled.angle = 0;
                pooled.level = 0;
                pooled.flash = 0;
                pooled.emberAccum = 0;
                pooled.mistAccum = 0;
                pooled.group.rotation.x = 0;
                pooled.group.position.y = pooled.black ? BLACK_Y : 0;
            }
        });

        for (const k of layout.keys) {
            const xNorm = k.x + k.w / 2;
            const x = xNorm * N - hw;
            // Subtle warm studio center-to-edge vignette across the octaves
            const edgeDist = (xNorm - 0.5) * 2;
            const restShade = 1.0 - 0.125 * edgeDist * edgeDist;

            let cutL = 0;
            let cutR = 0;
            let cutKey = "";
            let hasLeftBlack = false;
            let hasRightBlack = false;
            if (!k.black) {
                const lb = layout.byMidi.get(k.midi - 1);
                const rb = layout.byMidi.get(k.midi + 1);
                const half = (k.w * N) / 2;
                cutL = -half;
                cutR = half;
                hasLeftBlack = !!lb?.black;
                hasRightBlack = !!rb?.black;
                if (lb?.black) cutL = (centerOf(lb.midi) ?? 0) + (lb.w * N) / 2 + 0.052 - x;
                if (rb?.black) cutR = (centerOf(rb.midi) ?? 0) - (rb.w * N) / 2 - 0.052 - x;
                cutKey = `${cutL.toFixed(3)}|${cutR.toFixed(3)}`;
            }

            let key = this.keyPool.get(k.midi);
            if (key) {
                key.x = x;
                key.xNorm = xNorm;
                key.restShade = restShade;
                key.hasLeftBlack = hasLeftBlack;
                key.hasRightBlack = hasRightBlack;
                key.group.position.x = x;
                key.group.visible = true;

                if (key.black) {
                    if (key.label) {
                        key.label.scale.set(blackLabelScaleX, 1, blackLabelScaleZ);
                        key.label.visible = this.labelVisible;
                    }
                } else if (key.cutKey !== cutKey) {
                    key.cutKey = cutKey;
                    key.mesh.geometry = this.whiteKeyGeometry(cutL, cutR);
                    key.mat.map = this.getWhiteKeyTexture(cutL, cutR);
                    key.mat.needsUpdate = true;
                }
                if (!key.black && key.label) {
                    key.label.visible = this.labelVisible;
                }
            } else {
                // Fixed atlas cell per MIDI key (21..108 -> 0..87 in 10x10 grid): never rebuild UVs on layout change
                const cell = Math.max(0, Math.min(LABEL_GRID * LABEL_GRID - 1, k.midi - 21));
                const group = new THREE.Group();
                let mesh: THREE.Mesh;
                let mat: THREE.MeshPhysicalMaterial;
                let label: THREE.Mesh | null = null;
                let labelMat: THREE.MeshBasicMaterial | null = null;

                if (k.black) {
                    mat = this.blackBaseMat.clone();
                    mesh = new THREE.Mesh(this.blackGeo, mat);
                    group.position.set(x, BLACK_Y, 0);

                    // Cleanly centered inside the black key's flat satin crown
                    const lg = new THREE.PlaneGeometry(0.36, 0.46);
                    applyCellUV(lg, cell);
                    lg.rotateX(-Math.PI / 2);
                    labelMat = this.blackLabelMat.clone();
                    label = new THREE.Mesh(lg, labelMat);
                    label.scale.set(blackLabelScaleX, 1, blackLabelScaleZ);
                    label.position.set(0, BLACK_H + 0.006, BLACK_L - 0.88);
                    label.renderOrder = 2;
                    label.visible = this.labelVisible;
                    group.add(label);
                } else {
                    mat = this.whiteBaseMat.clone();
                    mat.map = this.getWhiteKeyTexture(cutL, cutR);
                    mesh = new THREE.Mesh(this.whiteKeyGeometry(cutL, cutR), mat);
                    group.position.set(x, 0, 0);

                    // Large, unmistakable white-key label plane
                    const lg = new THREE.PlaneGeometry(0.78, 0.78);
                    applyCellUV(lg, cell);
                    lg.rotateX(-Math.PI / 2);
                    label = new THREE.Mesh(lg, this.labelMat);
                    label.position.set(0, WHITE_H + 0.005, WHITE_L - 0.96);
                    label.renderOrder = 2;
                    label.visible = this.labelVisible;
                    group.add(label);
                }

                mesh.userData.midi = k.midi;
                group.add(mesh);
                this.keysGroup.add(group);

                const color = resolveAdaptiveNoteColor(new THREE.Color(), this.curPalette, k.midi);
                mat.emissive.copy(color);
                mat.emissiveIntensity = 0;

                key = {
                    midi: k.midi,
                    black: k.black,
                    x,
                    xNorm,
                    length: k.black ? BLACK_L : WHITE_L,
                    pressAngle: k.black ? PRESS_ANGLE_BLACK : PRESS_ANGLE_WHITE,
                    restShade,
                    hasLeftBlack,
                    hasRightBlack,
                    cutKey,
                    group,
                    mesh,
                    mat,
                    label,
                    labelMat,
                    angle: 0,
                    level: 0,
                    flash: 0,
                    activeHand: undefined,
                    emberAccum: 0,
                    mistAccum: 0,
                    color,
                };
                this.keyPool.set(k.midi, key);
            }

            this.labelOrder.push(k.midi);
            this.keys.push(key);
            this.keyByMidi.set(k.midi, key);
            this.keyMeshes.push(key.mesh);
        }

        if (this.currentLabels.size) this.labelAtlasDirty = true;
    }

    private buildNotesAndGlows() {
        // Dynamic recessed sidewall shadows cast by standing white keys onto pressed neighbors
        const sideGeo = new THREE.PlaneGeometry(1, 1);
        this.sideShadowAlphaAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_SIDE_SHADOWS), 1);
        this.sideShadowFlipAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_SIDE_SHADOWS), 1);
        this.sideShadowAlphaAttr.setUsage(THREE.DynamicDrawUsage);
        this.sideShadowFlipAttr.setUsage(THREE.DynamicDrawUsage);
        sideGeo.setAttribute("aAlpha", this.sideShadowAlphaAttr);
        sideGeo.setAttribute("aFlip", this.sideShadowFlipAttr);

        this.sideShadowMat = createSideShadowMaterial();
        this.sideShadowMesh = new THREE.InstancedMesh(sideGeo, this.sideShadowMat, MAX_SIDE_SHADOWS);
        this.sideShadowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.sideShadowMesh.frustumCulled = false;
        this.sideShadowMesh.renderOrder = 3;
        this.sideShadowMesh.count = 0;
        this.scene.add(this.sideShadowMesh);

        const barGeo = new THREE.PlaneGeometry(1, 1);
        this.noteColorAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_NOTES * 3), 3);
        this.noteCoreAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_NOTES * 3), 3);
        this.noteDimsAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_NOTES * 2), 2);
        this.noteMetaAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_NOTES * 4), 4);
        this.noteColorAttr.setUsage(THREE.DynamicDrawUsage);
        this.noteCoreAttr.setUsage(THREE.DynamicDrawUsage);
        this.noteDimsAttr.setUsage(THREE.DynamicDrawUsage);
        this.noteMetaAttr.setUsage(THREE.DynamicDrawUsage);
        barGeo.setAttribute("aColor", this.noteColorAttr);
        barGeo.setAttribute("aCoreColor", this.noteCoreAttr);
        barGeo.setAttribute("aDims", this.noteDimsAttr);
        barGeo.setAttribute("aMeta", this.noteMetaAttr);

        this.noteBarMat = createSleekNoteBarMaterial();
        this.noteBarMesh = new THREE.InstancedMesh(barGeo, this.noteBarMat, MAX_NOTES);
        this.noteBarMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.noteBarMesh.frustumCulled = false;
        this.noteBarMesh.renderOrder = 6;
        this.noteBarMesh.count = 0;
        this.scene.add(this.noteBarMesh);

        const glowGeo = new THREE.PlaneGeometry(1, 1);
        this.glowColorAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_GLOWS * 3), 3);
        this.glowCoreAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_GLOWS * 3), 3);
        this.glowStrAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_GLOWS), 1);
        this.glowColorAttr.setUsage(THREE.DynamicDrawUsage);
        this.glowCoreAttr.setUsage(THREE.DynamicDrawUsage);
        this.glowStrAttr.setUsage(THREE.DynamicDrawUsage);
        glowGeo.setAttribute("aColor", this.glowColorAttr);
        glowGeo.setAttribute("aCoreColor", this.glowCoreAttr);
        glowGeo.setAttribute("aStrength", this.glowStrAttr);

        this.contactGlowMat = createContactGlowMaterial();
        this.contactGlowMat.uniforms.uMaxZ.value = CONTACT_MAX_Z;
        this.contactGlowMesh = new THREE.InstancedMesh(glowGeo, this.contactGlowMat, MAX_GLOWS);
        this.contactGlowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.contactGlowMesh.frustumCulled = false;
        this.contactGlowMesh.renderOrder = 5;
        this.contactGlowMesh.count = 0;
        this.scene.add(this.contactGlowMesh);
    }

    // =========================================================================
    // PUBLIC API
    // =========================================================================

    private applyPaletteImmediate(palette: AdaptivePalette) {
        copyPaletteInto(this.tgtPalette, palette);
        copyPaletteInto(this.curPalette, palette);
        this.syncAdaptiveLighting();
        for (let i = 0; i < this.keys.length; i++) {
            const k = this.keys[i];
            resolveAdaptiveNoteColor(
                k.color,
                this.curPalette,
                k.midi,
                k.activeHand,
                k.activeHand === undefined ? this.chordShimmer : 0,
            );
        }
    }

    setWallpaper(canvas: HTMLCanvasElement, palette: AdaptivePalette, aspect = 16 / 9) {
        const nextTex = new THREE.CanvasTexture(canvas);
        nextTex.colorSpace = THREE.SRGBColorSpace;
        nextTex.minFilter = THREE.LinearFilter;
        nextTex.magFilter = THREE.LinearFilter;
        nextTex.generateMipmaps = false;
        nextTex.needsUpdate = true;

        const oldPrev = this.bgPrevTex;
        this.bgPrevTex = this.bgCurrTex;
        this.bgCurrTex = nextTex;
        if (oldPrev && oldPrev !== this.bgPrevTex) oldPrev.dispose();

        const bu = this.backdropMat.uniforms;
        bu.uTexPrev.value = this.bgPrevTex;
        bu.uTexCurr.value = this.bgCurrTex;
        bu.uTexAspect.value = aspect;
        this.bgMix = 0.0;
        bu.uMix.value = 0.0;

        this.applyPaletteImmediate(palette);
    }

    /**
     * Live (DOM-rendered) GIF/video wallpaper mode: hides the opaque pre-blurred backdrop quad and clears to
     * transparent so the animated `<img>`/`<video>` behind the canvas shows through. Lighting/materials untouched.
     */
    setLiveBackdrop(enabled: boolean) {
        this.backdropMesh.visible = !enabled;
        this.renderer.setClearColor(0x0c0e16, enabled ? 0 : 1);
    }

    /** Immediately applies an externally extracted adaptive palette (live images/GIFs/videos) to notes, keys & particles. */
    setAdaptivePalette(palette: AdaptivePalette) {
        this.applyPaletteImmediate(palette);
    }

    /** Clears any custom adaptive palette override and immediately applies a built-in preset's canonical palette. */
    resetPresetPalette(palette: AdaptivePalette) {
        this.applyPaletteImmediate(palette);
    }

    setHudReservedPx(px: number) {
        this.targetHudReservedPx = Math.max(8, px);
    }

    setComboFeedbackEnabled(enabled: boolean) {
        this.comboFeedbackEnabled = enabled;
        if (!enabled) {
            for (const r of this.rewards) r.active = false;
        }
    }

    /**
     * Triggers a lightweight sweeping adaptive-light ripple across 7 center keys
     * as the welcome intro clears (purely visual, zero timers or audio).
     */
    triggerWakeUpWave() {
        this.wakeWaveStart = performance.now() / 1000;
        this.wakeWaveBurstMask = 0;
    }

    setTranscribing(active: boolean) {
        if (this.transcribing === active) return;
        this.transcribing = active;
        if (!active) {
            this.lastFrame = performance.now();
            this.lastRenderTs = 0;
        }
    }

    setLayout(layout: KeyboardLayout) {
        if (layout.lo === this.layout.lo && layout.hi === this.layout.hi) return;
        this.layout = layout;
        this.halfWidth = layout.whiteCount / 2;

        // Only release active pointer presses for keys no longer present in the new range
        this.pointers.forEach((m, pointerId) => {
            if (!layout.byMidi.has(m)) {
                noteBus.noteOff(m);
                this.pointers.delete(pointerId);
            }
        });

        this.syncStudioLightBounds();
        this.buildChassis();
        this.buildKeys();

        this.camTargets = {
            studio: this.solveCam("studio"),
            cinematic: this.solveCam("cinematic"),
            top: this.solveCam("top"),
        };
        this.syncParticleMetrics();

        // Immediately re-bind active falling notes to the new key X-positions (zero blank frame)
        this.updateCamera(0);
        this.updateNotes(player.song, player.time, performance.now() / 1000);
    }

    setView(view: CameraView) {
        this.view = view;
    }

    setChassisStyle(style: ChassisStyle) {
        if (this.chassisStyle === style) return;
        this.chassisStyle = style;
        this.buildChassis();
        this.syncAdaptiveLighting();
    }

    setLabelsVisible(on: boolean) {
        this.labelVisible = on;
        for (const k of this.keys) if (k.label) k.label.visible = on;
    }

    setLabels(labels: Map<number, string>) {
        this.currentLabels = labels;
        this.labelAtlasDirty = true;
    }

    /** Strips cramped ⇧ prefix from black-key PC labels so only the crisp single character renders. */
    private formatKeycapText(raw: string, isBlack: boolean): string {
        if (isBlack && raw.startsWith("⇧")) return raw.slice(1);
        return raw;
    }

    /**
     * Crisp, large, bold high-contrast keycap typography rendered onto a 2048x2048 atlas.
     * Uses fixed MIDI-indexed cells (midi - 21) so 61/76/88 switches never rebuild label UVs.
     */
    private redrawLabelAtlas() {
        const ctx = this.labelCanvas.getContext("2d")!;
        const cell = LABEL_CANVAS_SIZE / LABEL_GRID;
        const is88 = this.layout.keys.length >= 80;
        ctx.clearRect(0, 0, LABEL_CANVAS_SIZE, LABEL_CANVAS_SIZE);
        ctx.fillStyle = "#ffffff";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        for (let idx = 0; idx < this.labelOrder.length; idx++) {
            const midi = this.labelOrder[idx];
            const raw = this.currentLabels.get(midi);
            if (!raw) continue;
            const isBlack = this.keyByMidi.get(midi)?.black ?? false;
            const txt = this.formatKeycapText(raw, isBlack);
            if (!txt) continue;
            const cellIdx = Math.max(0, Math.min(LABEL_GRID * LABEL_GRID - 1, midi - 21));
            const cx = (cellIdx % LABEL_GRID) * cell + cell / 2;
            const cy = Math.floor(cellIdx / LABEL_GRID) * cell + cell / 2;
            const n = txt.length;
            let size: number;
            let maxW: number;
            if (isBlack) {
                // Single-char PC labels (1, 2, Q, W) render slightly larger & cleanly centered;
                // Do-Re-Mi (Do#, Sol#) and C-D-E (C#, G#) remain crisp & unclipped across 61/76/88 keys
                size = is88
                    ? n <= 1
                        ? 128
                        : n === 2
                          ? 86
                          : n === 3
                            ? 60
                            : 48
                    : n <= 1
                      ? 138
                      : n === 2
                        ? 94
                        : n === 3
                          ? 68
                          : 54;
                maxW = cell * (is88 ? 0.78 : 0.84);
            } else {
                size = n <= 1 ? 118 : n === 2 ? 92 : n === 3 ? 72 : 56;
                maxW = cell * 0.88;
            }
            ctx.font = `700 ${size}px Inter, ui-sans-serif, system-ui, sans-serif`;
            ctx.fillText(txt, cx, cy + 2, maxW);
        }
        this.labelTex.needsUpdate = true;
    }

    setLearnLabelInfo(mode: KeyLabelMode, pcLabels: Map<number, string>) {
        const modeChanged = this.labelMode !== mode;
        this.labelMode = mode;
        this.pcLabels = pcLabels;
        if (modeChanged && this.currentLabels.size) this.labelAtlasDirty = true;
    }

    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        cancelAnimationFrame(this.raf);
        this.ro.disconnect();

        const canvas = this.renderer.domElement;
        canvas.removeEventListener("pointerdown", this.onPointerDown);
        canvas.removeEventListener("pointermove", this.onPointerHover);
        canvas.removeEventListener("contextmenu", this.onContextMenu);
        window.removeEventListener("pointermove", this.onPointerMove);
        window.removeEventListener("pointerup", this.onPointerUp);
        window.removeEventListener("pointercancel", this.onPointerUp);
        window.removeEventListener("keydown", this.onShiftKey);
        window.removeEventListener("keyup", this.onShiftKey);
        window.removeEventListener("blur", this.onWindowBlur);

        this.pointers.forEach(m => noteBus.noteOff(m));
        this.pointers.clear();
        this.unsubNotes();
        if (player.onPracticeHit) player.onPracticeHit = null;
        this.onTime = null;

        this.particles.dispose();

        const geos = new Set<THREE.BufferGeometry>();
        const mats = new Set<THREE.Material>();
        const texs = new Set<THREE.Texture>();
        this.scene.traverse(o => {
            const any = o as THREE.Mesh;
            if (any.geometry) geos.add(any.geometry);
            const m = any.material as THREE.Material | THREE.Material[] | undefined;
            if (m) (Array.isArray(m) ? m : [m]).forEach(x => mats.add(x));
            if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).dispose();
        });
        mats.add(this.groundShadowMat);
        mats.add(this.feltMat);
        mats.add(this.keybedBackplateMat);
        mats.add(this.crystalShellMat);
        mats.add(this.ebonyKeybedMat);
        mats.add(this.ebonyRailMat);
        mats.add(this.ebonyFrameMat);
        mats.add(this.whiteBaseMat);
        mats.add(this.blackBaseMat);
        mats.add(this.crystalTrimMat);
        mats.add(this.crystalTrimCoreMat);
        mats.add(this.crystalRimMat);
        mats.add(this.crystalSubtleRimMat);
        this.whiteGeoCache.forEach(g => geos.add(g));
        geos.add(this.blackGeo);
        this.keyPool.clear();
        this.whiteGeoCache.clear();
        mats.forEach(m => {
            for (const v of Object.values(m)) if (v instanceof THREE.Texture) texs.add(v);
            m.dispose();
        });
        geos.forEach(g => g.dispose());
        texs.forEach(t => t.dispose());

        this.whiteTexCache.forEach(t => t.dispose());
        this.whiteTexCache.clear();
        this.whiteRoughTex.dispose();
        this.blackRoughTex.dispose();
        this.activityTex.dispose();
        this.bgPrevTex.dispose();
        this.bgCurrTex.dispose();
        this.groundShadowTex.dispose();
        this.labelTex.dispose();
        this.envTex.dispose();
        this.pmrem.dispose();

        this.scene.clear();
        this.renderer.renderLists.dispose();
        this.renderer.dispose();
        this.renderer.forceContextLoss();
        canvas.remove();
        this.overlayCanvas.remove();
    }

    // =========================================================================
    // CAMERA FRAMING & VIEWPORT SCALING
    // =========================================================================

    private placeCamera(cam: THREE.PerspectiveCamera, p: CamParams) {
        const e = THREE.MathUtils.degToRad(p.elev);
        if (Math.abs(cam.fov - p.fov) > 1e-3) {
            cam.fov = p.fov;
            cam.updateProjectionMatrix();
        }
        cam.position.set(0, DECK_Y + p.dist * Math.sin(e), p.tz + p.dist * Math.cos(e));
        cam.lookAt(0, DECK_Y, p.tz);
        cam.updateMatrixWorld(true);
    }

    private solveCam(preset: CameraView): CamParams {
        const spec = VIEW_SPECS[preset];
        const aspect = Math.max(0.5, this.camera.aspect || 1.6);
        const isTop = preset === "top";
        const isCompactTop = isTop && this.layout.whiteCount < 50;
        // Subtle forward tilt in Cenital (54°..58°) reveals overhanging white lips & sculpted black sides
        const elev = isTop
            ? this.layout.whiteCount <= 40
                ? 54.0
                : this.layout.whiteCount < 50
                  ? 56.0
                  : 58.0
            : spec.elev;
        const effectiveFov = aspect < 1 ? Math.max(45, spec.fov + 9) : spec.fov;
        const cam = this.camera;
        const prevFov = cam.fov;
        const p: CamParams = {
            elev,
            fov: effectiveFov,
            dist: Math.max(36, this.halfWidth * 2.2),
            tz: -8,
        };
        const corner = new THREE.Vector3();
        const rear = new THREE.Vector3();
        const targetY = isTop ? -0.94 : spec.elev < 24 ? -0.94 : -0.93;
        const marginX = 0.992;
        // Cap Cenital keyboard vertical height to ~28.5% of viewport (0.57 NDC) → ~69–71% vertical runway
        const maxTopSpanY = 0.57;

        for (let i = 0; i < 68; i++) {
            this.placeCamera(cam, p);
            corner.set(this.halfWidth + 0.92, -0.22, WHITE_L + 0.44).project(cam);
            const maxX = Math.max(0.05, corner.x);
            if (isCompactTop) {
                rear.set(0, DECK_Y, -0.10 - RAIL_DEPTH).project(cam);
                const spanY = Math.max(0.05, rear.y - corner.y);
                const scale = Math.max(maxX / marginX, spanY / maxTopSpanY);
                p.dist *= 1 + (scale - 1) * 0.72;
            } else {
                p.dist *= 1 + (maxX / marginX - 1) * 0.78;
            }
            p.tz += (targetY - corner.y) * p.dist * 0.12;
        }
        cam.fov = prevFov;
        cam.updateProjectionMatrix();
        return p;
    }

    private syncParticleMetrics() {
        const h = Math.max(1, this.container.clientHeight);
        const drawH = h * this.pixelRatio;
        const projScale = drawH / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5)));
        this.particles.setViewportMetrics(projScale, this.pixelRatio, h, this.halfWidth);
    }

    private resize() {
        const w = Math.max(1, this.container.clientWidth);
        const h = Math.max(1, this.container.clientHeight);
        this.viewW = w;
        this.viewH = h;
        this.overlayDpr = Math.min(window.devicePixelRatio || 1, 2);

        this.renderer.setPixelRatio(this.pixelRatio);
        this.renderer.setSize(w, h, false);

        this.overlayCanvas.width = Math.max(1, Math.round(w * this.overlayDpr));
        this.overlayCanvas.height = Math.max(1, Math.round(h * this.overlayDpr));

        this.backdropMat.uniforms.uScreenAspect.value = w / h;
        this.noteBarMat.uniforms.uViewportHeight.value = h;

        this.camera.aspect = w / h;
        this.camera.fov = w / h < 1 ? 45 : FOV;
        this.camera.updateProjectionMatrix();

        this.camTargets = {
            studio: this.solveCam("studio"),
            cinematic: this.solveCam("cinematic"),
            top: this.solveCam("top"),
        };
        if (!this.camCur) this.camCur = { ...this.camTargets[this.view] };
        this.syncParticleMetrics();
    }

    // =========================================================================
    // POINTER INTERACTION (Raycaster + Glissando)
    // =========================================================================

    private pick(clientX: number, clientY: number): { midi: number; vel: number } | null {
        const r = this.renderer.domElement.getBoundingClientRect();
        this.ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
        this.raycaster.setFromCamera(this.ndc, this.camera);
        const hits = this.raycaster.intersectObjects(this.keyMeshes, false);
        if (!hits.length) return null;
        const mesh = hits[0].object as THREE.Mesh;
        const midi = mesh.userData.midi as number;
        const key = this.keyByMidi.get(midi);
        if (!key) return null;
        const rel = Math.min(1, Math.max(0, hits[0].point.z / key.length));
        return { midi, vel: 0.48 + rel * 0.5 };
    }

    private onContextMenu = (e: Event) => e.preventDefault();

    private onPointerDown = (e: PointerEvent) => {
        if (e.pointerType === "mouse" && e.button !== 0) return;
        const hit = this.pick(e.clientX, e.clientY);
        if (!hit) return;
        e.preventDefault();
        void audio.unlock();
        try {
            this.renderer.domElement.setPointerCapture(e.pointerId);
        } catch {
            /* ignore */
        }
        this.pointers.set(e.pointerId, hit.midi);
        noteBus.noteOn(hit.midi, hit.vel, "pointer");
    };

    private onPointerMove = (e: PointerEvent) => {
        const cur = this.pointers.get(e.pointerId);
        if (cur === undefined) return;
        const hit = this.pick(e.clientX, e.clientY);
        if (!hit || hit.midi === cur) return;
        e.preventDefault();
        noteBus.noteOff(cur);
        this.pointers.set(e.pointerId, hit.midi);
        noteBus.noteOn(hit.midi, hit.vel, "pointer");
    };

    private onPointerHover = (e: PointerEvent) => {
        if (e.pointerType !== "mouse" || this.pointers.size) return;
        const over = this.pick(e.clientX, e.clientY) !== null;
        this.renderer.domElement.style.cursor = over ? "pointer" : "default";
    };

    private onPointerUp = (e: PointerEvent) => {
        const cur = this.pointers.get(e.pointerId);
        if (cur === undefined) return;
        this.pointers.delete(e.pointerId);
        noteBus.noteOff(cur);
    };

    // =========================================================================
    // MUSICAL EVENTS & LUSH OPTICAL PARTICLE TRIGGERS
    // =========================================================================

    private onUserNote(midi: number, on: boolean, vel: number) {
        const now = performance.now() / 1000;
        const inSong = player.song !== null;
        if (on) {
            this.keyFades.delete(midi);
            if (!inSong) this.freeBars.push({ midi, start: now, end: null });
            const hand: 0 | 1 | undefined = inSong ? (midi >= 60 ? 0 : 1) : undefined;
            const activeUserNotes = noteBus.active.size;
            if (!inSong) {
                this.chordShimmer = activeUserNotes >= 2 ? Math.min(1, (activeUserNotes - 1) * 0.32) : 0;
            }
            this.triggerImpact(midi, 0.74 + vel * 0.44, hand);
        } else {
            for (const b of this.freeBars) if (b.midi === midi && b.end === null) b.end = now;
            this.keyFades.set(midi, {
                start: now,
                duration: audio.sustain ? SUSTAIN_DECAY_SEC : RELEASE_FADE_SEC,
                fromAlpha: 0.88,
                fromSustain: audio.sustain,
                hand: this.keyByMidi.get(midi)?.activeHand,
            });
        }
    }

    private triggerImpact(midi: number, strength: number, hand?: 0 | 1) {
        const key = this.keyByMidi.get(midi);
        if (!key) return;
        key.activeHand = hand;
        resolveAdaptiveNoteColor(
            key.color,
            this.curPalette,
            midi,
            hand,
            hand === undefined ? this.chordShimmer : 0,
        );
        key.flash = Math.max(key.flash, Math.min(1.1, strength));

        this.computeParticlePalette(midi, hand);
        this.particles.spawnImpactBurst(
            key.x,
            DECK_Y + 0.02,
            HIT_Z,
            key.black ? BLACK_W : WHITE_W,
            this.trackUy,
            this.trackUz,
            this.tmpPalMix,
            this.tmpPalLift,
            strength,
            this.lastCrowdScale,
        );
    }

    private handlePracticeHit(ev: PracticeHitEvent) {
        if (!this.comboFeedbackEnabled || !player.song) return;
        const key = this.keyByMidi.get(ev.midi);
        if (!key) return;

        const now = performance.now() / 1000;
        const isMilestone = ev.milestone !== null;

        if (!isMilestone) {
            if (ev.combo < 3) return;
            if (now - this.lastMilestoneAt < MILESTONE_HOLD_COOLDOWN_SEC) return;
            if (now - this.lastRewardAt < MICRO_CALLOUT_COOLDOWN_SEC) return;
            // Never stack overlapping micro-callouts during fast runs or chords
            for (let i = 0; i < this.rewards.length; i++) {
                if (this.rewards[i].active) return;
            }
        }

        let text: string;
        if (ev.milestone) {
            text = ev.milestone;
            this.lastMilestoneAt = now;
        } else {
            if (ev.combo >= 10 || ev.chordSize >= 2 || ev.timingErrorMs <= 75) {
                text = "Perfecto";
            } else if (ev.combo >= 6 || ev.timingErrorMs <= 145) {
                text = "Fino";
            } else {
                text = "Bien";
            }
            if (text === this.lastRewardWord) {
                const idx = MICRO_CALLOUT_WORDS.indexOf(text as (typeof MICRO_CALLOUT_WORDS)[number]);
                text = MICRO_CALLOUT_WORDS[(idx + 1) % MICRO_CALLOUT_WORDS.length];
            }
            this.lastRewardWord = text;
        }
        this.lastRewardAt = now;

        // Keep at most one floating word visible so chords or milestones never overlap
        for (let i = 0; i < this.rewards.length; i++) {
            this.rewards[i].active = false;
        }

        const r = this.rewards[0];
        r.active = true;
        r.text = isMilestone ? `${text} ×${ev.combo}` : `¡${text}!`;
        r.tilt = -r.tilt || 1;
        r.milestone = isMilestone;
        r.color = resolveAdaptiveHex(this.curPalette, ev.midi, ev.midi >= 60 ? 0 : 1);
        r.x = Math.max(-this.halfWidth + 2.4, Math.min(this.halfWidth - 2.4, key.x));
        r.age = 0;
        r.duration = isMilestone ? 1.55 : 1.05;
    }

    // =========================================================================
    // RENDER LOOP (LOCKED 60 FPS + RAZOR-SHARP 2D OVERLAY)
    // =========================================================================

    private frame = (ts: number) => {
        if (this.disposed) return;
        this.raf = requestAnimationFrame(this.frame);
        // Cap 3D render cadence to ~15 FPS while audio transcription runs so UI/worker stay responsive
        if (this.transcribing && this.lastRenderTs > 0 && ts - this.lastRenderTs < 1000 / 15) {
            return;
        }
        this.lastRenderTs = ts;
        const rawDt = (ts - this.lastFrame) / 1000;
        const dt = Math.min(0.033, Math.max(0.001, rawDt));
        this.lastFrame = ts;
        if (!this.transcribing) {
            if (rawDt > 0 && rawDt < 0.5) this.fps += (1 / rawDt - this.fps) * 0.05;
            this.adaptResolution(rawDt);
        }

        try {
            if (this.labelAtlasDirty && this.labelVisible) {
                this.labelAtlasDirty = false;
                this.redrawLabelAtlas();
            }
            this.update(dt, ts / 1000);
            this.renderer.render(this.scene, this.camera);
            this.renderOverlay(dt, ts / 1000);
        } catch (e) {
            console.error(e);
        }
    };

    private adaptResolution(rawDt: number) {
        if (document.hidden || rawDt <= 0 || rawDt > 0.25) return;
        if (rawDt > 1 / 46) this.slowFrames++;
        else this.slowFrames = Math.max(0, this.slowFrames - 2);
        if (this.slowFrames > 75 && this.pixelRatio > 1) {
            this.pixelRatio = Math.max(1, this.pixelRatio - 0.25);
            this.resize();
            this.slowFrames = 0;
        }
    }

    private update(dt: number, now: number) {
        this.noteBarMat.uniforms.uTime.value = now;

        if (this.bgMix < 1.0) {
            this.bgMix = Math.min(1.0, this.bgMix + dt * 2.15);
            const eased = this.bgMix * this.bgMix * (3 - 2 * this.bgMix);
            this.backdropMat.uniforms.uMix.value = eased;
        }

        const palK = 1 - Math.exp(-dt * 8.0);
        lerpCompiledPalette(this.curPalette, this.tgtPalette, palK);
        this.syncAdaptiveLighting();

        this.curHudReservedPx += (this.targetHudReservedPx - this.curHudReservedPx) * (1 - Math.exp(-dt * 8.0));
        const fadeStart = Math.max(0, this.curHudReservedPx - 4);
        const fadeEnd = this.curHudReservedPx + 72;
        this.noteBarMat.uniforms.uTopFadeStartPx.value = fadeStart;
        this.noteBarMat.uniforms.uTopFadeEndPx.value = fadeEnd;
        this.particles.setHudFade(fadeStart, fadeEnd);

        player.tick();
        const song = player.song;
        if (song !== this.songRef) {
            this.songRef = song;
            this.maxDur = song ? song.notes.reduce((m, n) => Math.max(m, n.duration), 1) : 1;
            this.freeBars = [];
            this.prevSongTime = 0;
            this.prevSongActive.clear();
            this.lastRewardAt = -999;
            this.lastMilestoneAt = -999;
            for (const r of this.rewards) r.active = false;
        }
        if (!song || !this.comboFeedbackEnabled) {
            for (const r of this.rewards) r.active = false;
        }

        const t = player.time;
        this.onTime?.(t);

        if (this.prevSustain && !audio.sustain) {
            this.keyFades.forEach((kf, midi) => {
                if (!kf.fromSustain) return;
                const p = Math.min(1, (now - kf.start) / kf.duration);
                const rem = kf.fromAlpha * Math.pow(1 - p, 1.5);
                if (rem > 0.04) {
                    this.keyFades.set(midi, {
                        start: now,
                        duration: 0.18,
                        fromAlpha: rem,
                        fromSustain: false,
                        hand: kf.hand,
                    });
                } else {
                    this.keyFades.delete(midi);
                }
            });
        }
        this.prevSustain = audio.sustain;

        this.songActive.clear();
        if (song) this.collectSongState(song, t);
        this.prevSongActive.forEach((hand, midi) => {
            if (!this.songActive.has(midi) && !noteBus.isDown(midi)) {
                this.keyFades.set(midi, {
                    start: now,
                    duration: audio.sustain ? SUSTAIN_DECAY_SEC * 0.72 : RELEASE_FADE_SEC,
                    fromAlpha: 0.88,
                    fromSustain: audio.sustain,
                    hand,
                });
            }
        });
        this.prevSongActive.clear();
        this.songActive.forEach((hand, midi) => this.prevSongActive.set(midi, hand));

        this.updateCamera(dt);
        this.updateKeysGlowAndParticles(dt, now);
        this.updateActivityMap();
        this.updateLights();
        this.updateNotes(song, t, now);
        this.particles.update(dt, now, this.trackUy, this.trackUz);
        this.prevSongTime = t;
    }

    private updateCamera(dt: number) {
        const tgt = this.camTargets[this.view];
        const k = 1 - Math.exp(-dt * 4.6);
        const c = this.camCur;
        c.elev += (tgt.elev - c.elev) * k;
        c.fov += (tgt.fov - c.fov) * k;
        c.dist += (tgt.dist - c.dist) * k;
        c.tz += (tgt.tz - c.tz) * k;
        this.placeCamera(this.camera, c);

        this.camera.getWorldDirection(this.tmpFwd);
        const fy = this.tmpFwd.y;
        const fz = this.tmpFwd.z;
        const fLen = Math.hypot(fy, fz) || 1;
        const nFy = fy / fLen;
        const nFz = fz / fLen;
        const uy = -nFz;
        const uz = nFy;

        this.trackFy = nFy;
        this.trackFz = nFz;
        this.trackUy = uy;
        this.trackUz = uz;

        const cp = this.camera.position;
        const dy = DECK_Y - cp.y;
        const dz = HIT_Z - cp.z;
        const dHit = Math.max(4, dy * nFy + dz * nFz);
        const yvHit = dy * uy + dz * uz;
        const halfH = dHit * Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5));
        this.trackTopS = Math.max(8, halfH - yvHit);
        this.waterfallPxPerUnit = (this.viewH * 0.5) / Math.max(1, halfH);

        this.barRotMat.set(
            1, 0, 0, 0,
            0, uy, -nFy, 0,
            0, uz, -nFz, 0,
            0, 0, 0, 1,
        );
        this.barQuat.setFromRotationMatrix(this.barRotMat);
    }

    private collectSongState(song: Song, t: number) {
        if (player.learnMode) return;
        const ns = song.notes;
        const lo = this.firstIndex(ns, t - this.maxDur);
        const onsetCheck = player.playing && t > this.prevSongTime && t - this.prevSongTime < 0.5;
        for (let i = lo; i < ns.length; i++) {
            const n = ns[i];
            if (n.time > t) break;
            if (!player.matchesHand(n.hand)) continue;
            if (n.time + n.duration < t) continue;
            this.songActive.set(n.midi, n.hand);
            if (onsetCheck && n.time > this.prevSongTime) {
                this.triggerImpact(n.midi, 0.74 + n.velocity * 0.42, n.hand);
            }
        }
    }

    private firstIndex(ns: SongNote[], from: number) {
        let lo = 0;
        let hi = ns.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (ns[mid].time < from) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    }

    private updateKeysGlowAndParticles(dt: number, now: number) {
        const pulse = 0.5 + 0.5 * Math.sin(now * 5.2);
        const song = player.song;
        const inSong = song !== null;
        const waiting = player.learnMode ? player.waitingFor : null;
        const keyCount = this.keys.length;

        let activeCount = 0;
        let liveDownCount = 0;
        for (let idx = 0; idx < keyCount; idx++) {
            if (noteBus.isDown(this.keys[idx].midi) || this.songActive.has(this.keys[idx].midi)) {
                liveDownCount++;
            }
        }

        const targetShimmer = !inSong && liveDownCount >= 2 ? Math.min(1, (liveDownCount - 1) * 0.30) : 0;
        this.chordShimmer += (targetShimmer - this.chordShimmer) * (1 - Math.exp(-dt * 8.0));

        const shiftTarget = this.shiftHeld ? 1 : 0;
        const shiftRate = shiftTarget > this.shiftLevel ? 28.0 : 13.0;
        this.shiftLevel += (shiftTarget - this.shiftLevel) * (1 - Math.exp(-dt * shiftRate));

        // Optional lightweight wake-up light wave sweeping across 7 center keys (B3..A4)
        const WAKE_WAVE_KEYS = [59, 60, 62, 64, 65, 67, 69] as const;
        const wakeElapsed = this.wakeWaveStart >= 0 ? now - this.wakeWaveStart : -1;
        if (wakeElapsed > 1.15) {
            this.wakeWaveStart = -1;
        }

        for (let idx = 0; idx < keyCount; idx++) {
            const k = this.keys[idx];
            const songHand = this.songActive.get(k.midi);
            const userDown = noteBus.isDown(k.midi);
            const down = userDown || songHand !== undefined;
            const kf = this.keyFades.get(k.midi);

            let level = 0;
            if (down) {
                level = 0.94;
                if (songHand !== undefined) {
                    k.activeHand = songHand;
                } else {
                    k.activeHand = inSong ? (k.midi >= 60 ? 0 : 1) : undefined;
                }
                resolveAdaptiveNoteColor(
                    k.color,
                    this.curPalette,
                    k.midi,
                    k.activeHand,
                    k.activeHand === undefined ? this.chordShimmer : 0,
                );
            } else if (kf) {
                const p = (now - kf.start) / kf.duration;
                if (p < 1) {
                    level = kf.fromAlpha * Math.pow(1 - p, 1.55);
                    resolveAdaptiveNoteColor(
                        k.color,
                        this.curPalette,
                        k.midi,
                        kf.hand,
                        kf.hand === undefined ? this.chordShimmer : 0,
                    );
                } else {
                    this.keyFades.delete(k.midi);
                }
            }

            if (wakeElapsed >= 0 && wakeElapsed <= 1.15) {
                const wIdx = WAKE_WAVE_KEYS.indexOf(k.midi as (typeof WAKE_WAVE_KEYS)[number]);
                if (wIdx >= 0) {
                    const localT = wakeElapsed - wIdx * 0.058;
                    if (localT >= 0 && localT <= 0.56) {
                        const u = localT / 0.56;
                        const env = Math.sin(u * Math.PI);
                        const waveLevel = env * env * 0.68;
                        if (waveLevel > level) {
                            level = waveLevel;
                            resolveAdaptiveNoteColor(k.color, this.curPalette, k.midi, undefined, 0.25);
                        }
                        const bit = 1 << wIdx;
                        if (u >= 0.28 && (this.wakeWaveBurstMask & bit) === 0) {
                            this.wakeWaveBurstMask |= bit;
                            k.flash = Math.max(k.flash, 0.42);
                            this.computeParticlePalette(k.midi, undefined);
                            this.particles.spawnMistPlume(
                                k.x,
                                DECK_Y + 0.03,
                                HIT_Z,
                                WHITE_W,
                                this.trackUy,
                                this.trackUz,
                                this.tmpPalMix,
                                this.tmpPalLift,
                                0.55,
                                0.85,
                            );
                        }
                    }
                }
            }

            const isTarget = !!waiting && waiting.has(k.midi);
            if (isTarget) {
                level = Math.max(level, 0.88 + 0.32 * pulse);
                const targetHand: 0 | 1 = k.activeHand ?? (k.midi >= 60 ? 0 : 1);
                resolveAdaptiveNoteColor(k.color, this.curPalette, k.midi, targetHand, 0);
            }

            k.flash = Math.max(0, k.flash - dt * 4.2);
            k.level = level + k.flash * 0.36;
            if (k.level > 0.1) activeCount++;

            k.angle = stepKeyDepressionAngle(k.angle, down, k.pressAngle, dt);
            const dep = Math.max(0, Math.min(1, k.angle / k.pressAngle));
            k.group.rotation.x = k.angle;
            k.group.position.y = (k.black ? BLACK_Y : 0) - dep * (k.black ? PRESS_SINK_BLACK : PRESS_SINK_WHITE);
            this.depressNorm[idx] = dep;

            this.spillR[idx] = 0;
            this.spillG[idx] = 0;
            this.spillB[idx] = 0;
            this.spillW[idx] = 0;
        }

        const crowdScale = 1.0 / Math.sqrt(Math.max(1, activeCount * 0.38));
        this.lastCrowdScale = crowdScale;

        // Warm adaptive backdrop horizon breath + felt / adaptive crystal trim subtle lift
        const targetEnergy = activeCount === 0 ? 0 : Math.min(1, 0.30 + (activeCount - 1) * 0.22);
        this.horizonEnergy +=
            (targetEnergy - this.horizonEnergy) * (1 - Math.exp(-dt * (targetEnergy > this.horizonEnergy ? 6.2 : 2.1)));
        this.backdropMat.uniforms.uGlowEnergy.value = this.horizonEnergy;
        this.feltMat.emissiveIntensity = 0.22 + this.horizonEnergy * 0.55;
        this.crystalTrimMat.emissiveIntensity = 0.24 + this.horizonEnergy * 0.46;

        // Lush, dense continuous stream of fine embers + rising light mist plumes while holding keys / Sustain
        for (let idx = 0; idx < keyCount; idx++) {
            const k = this.keys[idx];
            const isTarget = !!waiting && waiting.has(k.midi);
            const down = noteBus.isDown(k.midi) || this.songActive.has(k.midi);
            const kf = this.keyFades.get(k.midi);
            const sustaining = !down && !!kf?.fromSustain && k.level > 0.12;

            let emberRate = 0;
            let mistRate = 0;
            let emitStrength = 0.78;

            if (down) {
                emberRate = 108.0 * crowdScale;
                mistRate = 16.0 * crowdScale;
                emitStrength = 0.94;
            } else if (isTarget) {
                emberRate = 36.0 * crowdScale;
                mistRate = 8.0 * crowdScale;
                emitStrength = 0.76;
            } else if (sustaining) {
                const lv = Math.min(1, k.level);
                emberRate = 44.0 * lv * crowdScale;
                mistRate = 7.5 * lv * crowdScale;
                emitStrength = 0.65 * lv;
            } else {
                k.emberAccum = 0;
                k.mistAccum = 0;
                continue;
            }

            k.emberAccum += dt * emberRate;
            k.mistAccum += dt * mistRate;
            const spawnEmbers = Math.min(8, Math.floor(k.emberAccum));
            const spawnMists = Math.min(2, Math.floor(k.mistAccum));

            if (spawnEmbers > 0 || spawnMists > 0) {
                k.emberAccum -= spawnEmbers;
                k.mistAccum -= spawnMists;
                this.computeParticlePalette(k.midi, k.activeHand);
                const kw = k.black ? BLACK_W : WHITE_W;

                for (let s = 0; s < spawnEmbers; s++) {
                    this.particles.spawnEmber(
                        k.x,
                        DECK_Y + 0.02,
                        HIT_Z,
                        kw,
                        this.trackUy,
                        this.trackUz,
                        this.tmpPalMix,
                        this.tmpPalLift,
                        emitStrength,
                        crowdScale,
                    );
                }
                for (let m = 0; m < spawnMists; m++) {
                    this.particles.spawnMistPlume(
                        k.x,
                        DECK_Y + 0.03,
                        HIT_Z,
                        kw,
                        this.trackUy,
                        this.trackUz,
                        this.tmpPalMix,
                        this.tmpPalLift,
                        emitStrength,
                        crowdScale,
                    );
                }
            }
        }

        // Strong radial adaptive light spill across struck & adjacent keys
        for (let i = 0; i < keyCount; i++) {
            const src = this.keys[i];
            if (src.level < 0.04) continue;
            const energy = Math.min(1.15, src.level);
            const start = Math.max(0, i - 4);
            const end = Math.min(keyCount - 1, i + 4);
            for (let j = start; j <= end; j++) {
                if (i === j) continue;
                const dst = this.keys[j];
                const dx = Math.abs(dst.x - src.x);
                if (dx > 2.4) continue;
                const falloff = Math.exp(-dx * dx * 1.15) * energy * (dst.black ? 0.58 : 0.28);
                this.spillR[j] += src.color.r * falloff;
                this.spillG[j] += src.color.g * falloff;
                this.spillB[j] += src.color.b * falloff;
                this.spillW[j] += falloff;
            }
        }

        let glowCount = 0;
        let sideShadowCount = 0;
        const glowColArr = this.glowColorAttr.array as Float32Array;
        const glowCoreArr = this.glowCoreAttr.array as Float32Array;
        const glowStrArr = this.glowStrAttr.array as Float32Array;
        const sideAlphaArr = this.sideShadowAlphaAttr.array as Float32Array;
        const sideFlipArr = this.sideShadowFlipAttr.array as Float32Array;

        for (let i = 0; i < keyCount; i++) {
            const k = this.keys[i];
            const isTarget = !!waiting && waiting.has(k.midi);
            const myDep = this.depressNorm[i];

            // Hide static 3D label only while Wait Mode renders the integrated target character directly on the key
            if (k.label) k.label.visible = this.labelVisible && !isTarget;

            // Black-key label contrast: subtly muted while idle in PC mode, brightening sharply on Shift / press / target
            if (k.black && k.labelMat) {
                if (this.labelMode === "pc") {
                    const boost = Math.max(this.shiftLevel, isTarget ? 1.0 : 0, Math.min(1, k.level * 1.15));
                    k.labelMat.opacity = 0.44 + 0.56 * boost;
                    k.labelMat.color.copy(BLACK_LABEL_IDLE).lerp(BLACK_LABEL_BRIGHT, boost);
                } else {
                    const boost = Math.max(isTarget ? 1.0 : 0, Math.min(1, k.level));
                    k.labelMat.opacity = 0.80 + 0.20 * boost;
                    k.labelMat.color.copy(BLACK_LABEL_IDLE).lerp(BLACK_LABEL_BRIGHT, 0.55 + 0.45 * boost);
                }
            }

            // Preserve vivid extracted wallpaper hue on active keys with only a subtle luminous lift on deep tones
            const lum = 0.2126 * k.color.r + 0.7152 * k.color.g + 0.0722 * k.color.b;
            const liftAmt = lum < 0.22 ? 0.16 + (0.22 - lum) * 0.45 : 0.10;
            this.tmpKeyTint.copy(k.color).lerp(KEY_TINT_LIFT, Math.min(0.28, liftAmt));

            if (!k.black) {
                let leftDep = 0;
                let rightDep = 0;
                let hasLeftNeighbor = false;
                let hasRightNeighbor = false;
                for (let l = i - 1; l >= Math.max(0, i - 2); l--) {
                    if (!this.keys[l].black) {
                        leftDep = this.depressNorm[l];
                        hasLeftNeighbor = true;
                        break;
                    }
                }
                for (let r = i + 1; r <= Math.min(keyCount - 1, i + 2); r++) {
                    if (!this.keys[r].black) {
                        rightDep = this.depressNorm[r];
                        hasRightNeighbor = true;
                        break;
                    }
                }
                const leftUnpressed = hasLeftNeighbor ? 1.0 - leftDep : 1.0;
                const rightUnpressed = hasRightNeighbor ? 1.0 - rightDep : 1.0;
                const neighborCover = 0.5 * (leftUnpressed + rightUnpressed);
                const neighborDrop = 1.0 - neighborCover;
                const shadowAmt = Math.min(1, myDep * (0.48 + 0.50 * neighborCover) + neighborDrop * 0.10);
                this.tmpRestColor.copy(WHITE_IVORY_BASE).multiplyScalar(k.restShade);
                k.mat.color.copy(this.tmpRestColor).lerp(WHITE_IVORY_SHADOW, shadowAmt);
                if (k.level > 0.04) {
                    const tintAmt = isTarget
                        ? Math.min(0.72, 0.48 + 0.22 * pulse)
                        : Math.min(0.58, k.level * 0.48);
                    k.mat.color.lerp(this.tmpKeyTint, tintAmt);
                }

                // Dynamic recessed sidewall shadows cast by standing neighbor white keys onto depressed key edges
                if (myDep > 0.04) {
                    const leftHigher = hasLeftNeighbor ? Math.max(0, myDep - leftDep) : myDep * 0.55;
                    const rightHigher = hasRightNeighbor ? Math.max(0, myDep - rightDep) : myDep * 0.55;
                    const ca = Math.cos(k.angle);
                    const sa = Math.sin(k.angle);
                    const ly = WHITE_H + 0.004;
                    this.tmpKeyQuat.setFromAxisAngle(this.tmpXAxis, k.angle);
                    this.tmpSideQuat.copy(this.tmpKeyQuat).multiply(this.flatQuat);
                    const stripW = 0.22;

                    if (leftHigher > 0.04 && sideShadowCount < MAX_SIDE_SHADOWS) {
                        const z0 = k.hasLeftBlack ? BLACK_L + 0.08 : 0.10;
                        const z1 = WHITE_L - 0.05;
                        const zMid = (z0 + z1) * 0.5;
                        this.tmpP.set(
                            k.x - WHITE_W * 0.5 + stripW * 0.5,
                            k.group.position.y + ly * ca - zMid * sa,
                            ly * sa + zMid * ca,
                        );
                        this.tmpS.set(stripW, z1 - z0, 1);
                        this.tmpM.compose(this.tmpP, this.tmpSideQuat, this.tmpS);
                        this.sideShadowMesh.setMatrixAt(sideShadowCount, this.tmpM);
                        sideAlphaArr[sideShadowCount] = Math.min(0.50, leftHigher * 0.48);
                        sideFlipArr[sideShadowCount] = 0.0;
                        sideShadowCount++;
                    }
                    if (rightHigher > 0.04 && sideShadowCount < MAX_SIDE_SHADOWS) {
                        const z0 = k.hasRightBlack ? BLACK_L + 0.08 : 0.10;
                        const z1 = WHITE_L - 0.05;
                        const zMid = (z0 + z1) * 0.5;
                        this.tmpP.set(
                            k.x + WHITE_W * 0.5 - stripW * 0.5,
                            k.group.position.y + ly * ca - zMid * sa,
                            ly * sa + zMid * ca,
                        );
                        this.tmpS.set(stripW, z1 - z0, 1);
                        this.tmpM.compose(this.tmpP, this.tmpSideQuat, this.tmpS);
                        this.sideShadowMesh.setMatrixAt(sideShadowCount, this.tmpM);
                        sideAlphaArr[sideShadowCount] = Math.min(0.50, rightHigher * 0.48);
                        sideFlipArr[sideShadowCount] = 1.0;
                        sideShadowCount++;
                    }
                }
            } else {
                this.tmpRestColor.copy(BLACK_EBONY_BASE).multiplyScalar(0.90 + 0.10 * k.restShade);
                k.mat.color.copy(this.tmpRestColor).lerp(BLACK_EBONY_PRESSED, myDep * 0.65);
                if (k.level > 0.04) {
                    const bTint = isTarget ? 0.52 + 0.24 * pulse : Math.min(0.42, k.level * 0.34);
                    k.mat.color.lerp(this.tmpKeyTint, bTint);
                }
            }

            const directWeight = isTarget
                ? (0.78 + 0.32 * pulse) * (k.black ? 1.08 : 0.78)
                : Math.min(1.05, k.level) * (k.black ? 0.88 : 0.52);

            const sw = this.spillW[i];
            const cappedSpill = sw > 0.001 ? Math.min(0.44, 0.46 * (1 - Math.exp(-sw * 1.25))) : 0;
            const sr = sw > 0.001 ? (this.spillR[i] / sw) * cappedSpill : 0;
            const sg = sw > 0.001 ? (this.spillG[i] / sw) * cappedSpill : 0;
            const sb = sw > 0.001 ? (this.spillB[i] / sw) * cappedSpill : 0;

            const er = this.tmpKeyTint.r * directWeight + sr;
            const eg = this.tmpKeyTint.g * directWeight + sg;
            const eb = this.tmpKeyTint.b * directWeight + sb;
            const maxE = Math.max(er, eg, eb);
            const capE = isTarget ? 1.04 : k.black ? 0.92 : 0.66;

            if (maxE > 0.003) {
                k.mat.emissive.setRGB(er / maxE, eg / maxE, eb / maxE);
                k.mat.emissiveIntensity = Math.min(capE, maxE);
            } else if (k.mat.emissiveIntensity !== 0) {
                k.mat.emissiveIntensity = 0;
            }

            // Lush radial contact glow across struck key, adjacent keys & crimson felt strip
            const rawGlow = (k.flash * 0.78 + Math.min(0.95, k.level) * (isTarget ? 0.78 : 0.56)) * crowdScale;
            if (rawGlow > 0.04 && glowCount < MAX_GLOWS) {
                const szX = (k.black ? 1.65 : 2.35) + rawGlow * 0.85;
                const szZ = 1.65 + rawGlow * 0.75;
                this.tmpP.set(k.x, DECK_Y + 0.016, HIT_Z + 0.16);
                this.tmpS.set(szX, szZ, 1);
                this.tmpM.compose(this.tmpP, this.flatQuat, this.tmpS);
                this.contactGlowMesh.setMatrixAt(glowCount, this.tmpM);

                resolveCoreColor(this.tmpCore, k.color);
                const g3 = glowCount * 3;
                glowColArr[g3] = k.color.r;
                glowColArr[g3 + 1] = k.color.g;
                glowColArr[g3 + 2] = k.color.b;
                glowCoreArr[g3] = this.tmpCore.r;
                glowCoreArr[g3 + 1] = this.tmpCore.g;
                glowCoreArr[g3 + 2] = this.tmpCore.b;
                glowStrArr[glowCount] = Math.min(0.92, rawGlow);
                glowCount++;
            }
        }

        this.sideShadowMesh.count = sideShadowCount;
        this.sideShadowMesh.instanceMatrix.needsUpdate = true;
        this.sideShadowAlphaAttr.needsUpdate = true;
        this.sideShadowFlipAttr.needsUpdate = true;

        this.contactGlowMesh.count = glowCount;
        this.contactGlowMesh.instanceMatrix.needsUpdate = true;
        this.glowColorAttr.needsUpdate = true;
        this.glowCoreAttr.needsUpdate = true;
        this.glowStrAttr.needsUpdate = true;
    }

    /** Updates 1D active-key color/energy map driving subtle warm rising light columns on the blurred backdrop. */
    private updateActivityMap() {
        this.actAccumR.fill(0);
        this.actAccumG.fill(0);
        this.actAccumB.fill(0);
        this.actAccumA.fill(0);

        for (let i = 0; i < this.keys.length; i++) {
            const k = this.keys[i];
            if (k.level < 0.04) continue;
            const surge = Math.min(1.0, k.level * 0.7 + k.flash * 0.55);
            const center = k.xNorm * (ACTIVITY_TEX_WIDTH - 1);
            const radius = 3.5 + surge * 2.0;
            const lo = Math.max(0, Math.floor(center - radius));
            const hi = Math.min(ACTIVITY_TEX_WIDTH - 1, Math.ceil(center + radius));
            for (let tx = lo; tx <= hi; tx++) {
                const d = (tx - center) / (radius * 0.48);
                const w = Math.exp(-d * d) * surge;
                this.actAccumR[tx] += k.color.r * w;
                this.actAccumG[tx] += k.color.g * w;
                this.actAccumB[tx] += k.color.b * w;
                this.actAccumA[tx] += w;
            }
        }

        for (let tx = 0; tx < ACTIVITY_TEX_WIDTH; tx++) {
            const sumW = this.actAccumA[tx];
            const o = tx * 4;
            if (sumW > 0.002) {
                const a = 1.0 - Math.exp(-sumW * 0.85);
                const nr = Math.min(1, (this.actAccumR[tx] / sumW) * a);
                const ng = Math.min(1, (this.actAccumG[tx] / sumW) * a);
                const nb = Math.min(1, (this.actAccumB[tx] / sumW) * a);
                this.activityData[o] = Math.round(nr * 255);
                this.activityData[o + 1] = Math.round(ng * 255);
                this.activityData[o + 2] = Math.round(nb * 255);
                this.activityData[o + 3] = Math.round(a * 255);
            } else {
                this.activityData[o] = 0;
                this.activityData[o + 1] = 0;
                this.activityData[o + 2] = 0;
                this.activityData[o + 3] = 0;
            }
        }
        this.activityTex.needsUpdate = true;
    }

    private updateLights() {
        const order = this.lightOrder;
        order.length = 0;
        for (const k of this.keys) if (k.level > 0.06) order.push(k);
        order.sort((a, b) => b.level - a.level);

        const intensityScale = 3.8 * this.lastCrowdScale;
        for (let i = 0; i < LIGHT_POOL; i++) {
            const l = this.lights[i];
            const k = order[i];
            if (!k) {
                l.intensity = 0;
                continue;
            }
            l.position.set(k.x, DECK_Y + 0.72, HIT_Z + 0.45);
            l.color.copy(k.color);
            l.intensity = Math.min(1.15, k.level) * intensityScale;
        }
    }

    private pushNoteBar(
        i: number,
        midi: number,
        x: number,
        sLow: number,
        sHigh: number,
        black: boolean,
        color: THREE.Color,
        active: boolean,
        fade: number,
        seed: number,
        minLen: number,
        recordLabel: boolean,
    ) {
        const w = black ? BLACK_W * 0.88 : WHITE_W * 0.78;
        const len = Math.max(minLen, sHigh - sLow);
        const sMid = sLow + len * 0.5;
        const depthOffset = black ? 0.05 : 0.02;

        const baseY = DECK_Y + 0.02 + sMid * this.trackUy;
        const baseZ = HIT_Z + sMid * this.trackUz;

        this.tmpP.set(
            x,
            baseY - this.trackFy * depthOffset,
            baseZ - this.trackFz * depthOffset,
        );
        this.tmpS.set(1, 1, 1);
        this.tmpM.compose(this.tmpP, this.barQuat, this.tmpS);
        this.noteBarMesh.setMatrixAt(i, this.tmpM);

        resolveCoreColor(this.tmpC1, color);
        const i3 = i * 3;
        const i2 = i * 2;
        const i4 = i * 4;
        const colArr = this.noteColorAttr.array as Float32Array;
        const coreArr = this.noteCoreAttr.array as Float32Array;
        const dimsArr = this.noteDimsAttr.array as Float32Array;
        const metaArr = this.noteMetaAttr.array as Float32Array;

        colArr[i3] = color.r;
        colArr[i3 + 1] = color.g;
        colArr[i3 + 2] = color.b;

        coreArr[i3] = this.tmpC1.r;
        coreArr[i3 + 1] = this.tmpC1.g;
        coreArr[i3 + 2] = this.tmpC1.b;

        dimsArr[i2] = w;
        dimsArr[i2 + 1] = len;

        metaArr[i4] = active ? 0.96 : 0.0;
        metaArr[i4 + 1] = fade;
        metaArr[i4 + 2] = seed;
        metaArr[i4 + 3] = black ? 1.0 : 0.0;

        if (recordLabel && this.fallingLabelCount < MAX_NOTES) {
            const slot = this.fallingLabels[this.fallingLabelCount++];
            slot.midi = midi;
            slot.x = x;
            slot.sLow = sLow;
            slot.len = len;
            slot.width = w;
            slot.fade = fade;
            slot.active = active;
        }
    }

    private updateNotes(song: Song | null, t: number, now: number) {
        let n = 0;
        this.fallingLabelCount = 0;
        const topS = this.trackTopS;
        const maxS = topS * 1.12;
        const songSpeed = topS / SONG_LOOKAHEAD_SEC;
        const freeSpeed = topS / FREE_RISE_SEC;
        this.noteBarMat.uniforms.uIsFreePlay.value = song ? 0.0 : 1.0;

        if (song) {
            const ns = song.notes;
            const lo = this.firstIndex(ns, t - this.maxDur);
            const ahead = SONG_LOOKAHEAD_SEC * 1.12;
            const waiting = player.learnMode ? player.waitingFor : null;

            for (let i = lo; i < ns.length && n < MAX_NOTES; i++) {
                const note = ns[i];
                if (note.time > t + ahead) break;
                if (!player.matchesHand(note.hand)) continue;
                const end = note.time + note.duration;
                if (end < t) continue;
                const key = this.keyByMidi.get(note.midi);
                if (!key) continue;

                const isWaiting = !!waiting && waiting.has(note.midi) && Math.abs(note.time - t) < 0.08;
                const active = (note.time <= t && end > t) || isWaiting;
                const sLow = Math.max(0, (note.time - t) * songSpeed);
                const sHigh = Math.min(maxS + 1.2, Math.max(sLow + 0.14, (end - t) * songSpeed));
                if (sLow >= maxS) continue;

                const endDissolve = note.time < t ? smooth(0, 0.075, end - t) : 1;
                const fade = smooth(maxS + 0.4, topS * 0.92, sLow) * endDissolve;
                const minLen = note.time < t ? 0.16 : 0.26;
                resolveAdaptiveNoteColor(this.tmpC2, this.curPalette, note.midi, note.hand, 0);
                const seed = (note.midi * 0.137 + note.time * 0.29) % 1;
                this.pushNoteBar(
                    n++,
                    note.midi,
                    key.x,
                    sLow,
                    sHigh,
                    key.black,
                    this.tmpC2,
                    active,
                    fade,
                    seed,
                    minLen,
                    this.labelVisible,
                );
            }
        } else {
            const keep: FreeBar[] = [];
            for (const b of this.freeBars) {
                const sLow = b.end === null ? 0 : (now - b.end) * freeSpeed;
                if (sLow > maxS + 0.8) continue;
                keep.push(b);
                if (n >= MAX_NOTES) continue;
                const key = this.keyByMidi.get(b.midi);
                if (!key) continue;

                const sHigh = Math.min(maxS + 1.2, Math.max(sLow + 0.14, (now - b.start) * freeSpeed));
                const riseAge = Math.max(0, now - b.start);
                const riseIn = b.end === null ? smooth(0, 0.04, riseAge) : 1;
                const fade = smooth(maxS + 0.4, topS * 0.88, sLow) * riseIn;
                // Graceful staccato ribbon height: short taps rise as slender light ribbons rather than stubby squares
                const ribbonMin = key.black ? 1.05 : 1.38;
                const minLen = b.end === null ? 0.42 + (ribbonMin - 0.42) * smooth(0, 0.09, riseAge) : ribbonMin;
                resolveAdaptiveNoteColor(this.tmpC2, this.curPalette, b.midi, undefined, this.chordShimmer);
                const seed = (b.midi * 0.173 + b.start * 0.31) % 1;
                this.pushNoteBar(
                    n++,
                    b.midi,
                    key.x,
                    sLow,
                    sHigh,
                    key.black,
                    this.tmpC2,
                    b.end === null,
                    fade,
                    seed,
                    minLen,
                    false,
                );
            }
            this.freeBars = keep.length > 500 ? keep.slice(-500) : keep;
        }

        this.noteBarMesh.count = n;
        this.noteBarMesh.instanceMatrix.needsUpdate = true;
        this.noteColorAttr.needsUpdate = true;
        this.noteCoreAttr.needsUpdate = true;
        this.noteDimsAttr.needsUpdate = true;
        this.noteMetaAttr.needsUpdate = true;
    }

    // =========================================================================
    // RAZOR-SHARP NATIVE-DPR 2D OVERLAY (Falling-Note Labels + Wait Mode Badges)
    // =========================================================================

    private resolveDisplayLabel(midi: number): string {
        const isBlack = this.keyByMidi.get(midi)?.black ?? false;
        if (this.labelMode === "pc") {
            const raw = this.pcLabels.get(midi) ?? noteName(midi, "letters", false);
            return this.formatKeycapText(raw, isBlack);
        }
        if (this.labelMode === "solfege") {
            return noteName(midi, "solfege", false);
        }
        return noteName(midi, "letters", true);
    }

    private projectToPx(wx: number, wy: number, wz: number): [number, number] | null {
        this.tmpProj.set(wx, wy, wz).project(this.camera);
        if (this.tmpProj.z > 1) return null;
        return [
            (this.tmpProj.x * 0.5 + 0.5) * this.viewW,
            (1 - (this.tmpProj.y * 0.5 + 0.5)) * this.viewH,
        ];
    }

    private renderOverlay(dt: number, now: number) {
        const ctx = this.overlayCtx;
        const w = this.viewW;
        const h = this.viewH;
        const dpr = this.overlayDpr;

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);

        const fadeStart = Math.max(0, this.curHudReservedPx - 4);
        const fadeEnd = this.curHudReservedPx + 72;

        // 1. Crisp, high-contrast labels on falling note bars (fading cleanly before HIT_Z to avoid keycap stacking)
        if (this.labelVisible && this.fallingLabelCount > 0) {
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.lineJoin = "round";

            for (let i = 0; i < this.fallingLabelCount; i++) {
                const nl = this.fallingLabels[i];
                if (nl.active || nl.sLow < 0.22) continue;

                const barPxW = nl.width * this.waterfallPxPerUnit;
                const barPxH = nl.len * this.waterfallPxPerUnit;
                if (barPxH < 16 || barPxW < 10) continue;

                const txt = this.resolveDisplayLabel(nl.midi);
                if (!txt) continue;

                const sLabel = nl.sLow + Math.min(nl.len * 0.45, Math.max(0.28, nl.width * 0.52));
                const wy = DECK_Y + 0.02 + sLabel * this.trackUy - this.trackFy * 0.06;
                const wz = HIT_Z + sLabel * this.trackUz - this.trackFz * 0.06;
                const pt = this.projectToPx(nl.x, wy, wz);
                if (!pt) continue;

                const [sx, sy] = pt;
                if (sy < fadeStart + 6 || sy > h - 20) continue;

                const topMask = smooth(fadeStart, fadeEnd, sy);
                const contactFade = smooth(0.22, 1.45, nl.sLow);
                const alpha = Math.min(1, nl.fade * topMask * contactFade);
                if (alpha <= 0.04) continue;

                const lenFactor = txt.length <= 1 ? 0.66 : txt.length === 2 ? 0.50 : txt.length === 3 ? 0.39 : 0.32;
                const fontSize = Math.max(9.5, Math.min(15.5, barPxW * lenFactor));

                ctx.globalAlpha = alpha;
                ctx.font = `700 ${fontSize.toFixed(1)}px Inter, ui-sans-serif, system-ui, sans-serif`;
                ctx.lineWidth = 3.2;
                ctx.strokeStyle = "rgba(8, 10, 16, 0.86)";
                ctx.strokeText(txt, sx, sy);
                ctx.fillStyle = "#f7faff";
                ctx.fillText(txt, sx, sy);
            }
            ctx.globalAlpha = 1;
        }

        // 2. Integrated Wait Mode target highlight: crisp character directly on the pulsing keycap (zero black box)
        const waiting = player.learnMode && player.song ? player.waitingFor : null;
        if (waiting && waiting.size > 0) {
            const pulse = 0.5 + 0.5 * Math.sin(now * 5.2);
            const is88 = this.layout.keys.length >= 80;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.lineJoin = "round";

            for (const midi of waiting) {
                const key = this.keyByMidi.get(midi);
                if (!key) continue;

                const hand: 0 | 1 = key.activeHand ?? (midi >= 60 ? 0 : 1);
                const hex = resolveAdaptiveHex(this.curPalette, midi, hand);

                const wy = key.black ? BLACK_Y + BLACK_H + 0.02 : WHITE_H + 0.02;
                const wz = key.black ? BLACK_L - 0.88 : WHITE_L - 0.96;
                const pt = this.projectToPx(key.x, wy, wz);
                if (!pt) continue;

                const [kx, ky] = pt;
                const pc = this.pcLabels.get(midi);
                const rawLabel =
                    this.labelMode === "solfege"
                        ? noteName(midi, "solfege", false)
                        : this.labelMode === "letters" || this.labelMode === "off"
                          ? noteName(midi, "letters", false)
                          : (pc ?? noteName(midi, "letters", false));
                const labelTxt = this.formatKeycapText(rawLabel, key.black);

                const keyPxW = (key.black ? BLACK_W * 0.78 : WHITE_W * 0.88) * this.waterfallPxPerUnit;
                const baseScale =
                    labelTxt.length <= 1 ? 0.74 : labelTxt.length === 2 ? 0.54 : labelTxt.length === 3 ? 0.40 : 0.34;
                const fontSize = Math.max(
                    key.black ? 10.5 : 12,
                    Math.min(key.black ? (is88 ? 13.0 : 15.0) : 18.5, keyPxW * baseScale * (1.06 + 0.08 * pulse)),
                );

                // Soft luminous radial shimmer right on the keycap face (no boxy pill!)
                ctx.save();
                const glowR = Math.max(12, keyPxW * (0.72 + 0.16 * pulse));
                const grad = ctx.createRadialGradient(kx, ky, 0, kx, ky, glowR);
                grad.addColorStop(0, key.black ? `${hex}70` : "rgba(255, 255, 255, 0.55)");
                grad.addColorStop(1, "rgba(255, 255, 255, 0)");
                ctx.fillStyle = grad;
                ctx.beginPath();
                ctx.arc(kx, ky, glowR, 0, Math.PI * 2);
                ctx.fill();

                ctx.font = `800 ${fontSize.toFixed(1)}px Inter, ui-sans-serif, system-ui, sans-serif`;
                if (key.black) {
                    ctx.shadowColor = hex;
                    ctx.shadowBlur = 10 + pulse * 6;
                    ctx.lineWidth = 2.6;
                    ctx.strokeStyle = "rgba(8, 10, 18, 0.78)";
                    ctx.strokeText(labelTxt, kx, ky, keyPxW * 1.05);
                    ctx.fillStyle = "#ffffff";
                    ctx.fillText(labelTxt, kx, ky, keyPxW * 1.05);
                } else {
                    ctx.shadowColor = "rgba(255, 255, 255, 0.85)";
                    ctx.shadowBlur = 6 + pulse * 4;
                    ctx.lineWidth = 2.6;
                    ctx.strokeStyle = "rgba(255, 255, 255, 0.72)";
                    ctx.strokeText(labelTxt, kx, ky, keyPxW * 1.08);
                    ctx.fillStyle = "#0e121a";
                    ctx.fillText(labelTxt, kx, ky, keyPxW * 1.08);
                }
                ctx.restore();
            }
        }

        // 3. Joyful kinetic floating callouts (elastic pop-in + smooth drift-up fade, max one on screen)
        for (let i = 0; i < this.rewards.length; i++) {
            const r = this.rewards[i];
            if (!r.active) continue;
            r.age += dt;
            const p = r.age / r.duration;
            if (p >= 1) {
                r.active = false;
                continue;
            }
            const drift = 1 - Math.pow(1 - p, 3);
            const lift = r.milestone ? 2.2 : 1.6;
            const s = 2.0 + drift * lift;
            const wy = DECK_Y + 0.35 + s * this.trackUy;
            const wz = HIT_Z - 0.25 + s * this.trackUz;
            const pt = this.projectToPx(r.x, wy, wz);
            if (!pt) continue;
            const sx = Math.max(96, Math.min(w - 96, pt[0]));
            const sy = Math.max(fadeStart + 34, pt[1]);

            const fadeInEnd = 0.08;
            const holdEnd = r.milestone ? 0.62 : 0.52;
            const alpha =
                p < fadeInEnd
                    ? p / fadeInEnd
                    : p < holdEnd
                      ? 1
                      : Math.pow(1 - (p - holdEnd) / (1 - holdEnd), 1.6);

            // Elastic overshoot pop-in (scale) + tiny tilt micro-kick that settles to 0
            const popDur = r.milestone ? 0.24 : 0.2;
            const k = Math.min(1, p / popDur);
            const elastic = k >= 1 ? 1 : 1 - Math.pow(2, -9 * k) * Math.cos(k * Math.PI * 2.6);
            const base = r.milestone ? 0.5 : 0.6;
            const popScale = base + (1 - base) * elastic;
            const tilt = (1 - elastic) * (r.milestone ? 0.11 : 0.07) * r.tilt;

            ctx.save();
            ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
            ctx.translate(sx, sy);
            ctx.rotate(tilt);
            ctx.scale(popScale, popScale);
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.lineJoin = "round";

            const size = r.milestone ? 31 : 22;
            ctx.font = `${r.milestone ? 900 : 800} ${size}px Inter, ui-sans-serif, system-ui, sans-serif`;

            // a) Soft dark contact halo so text stays razor-readable over both bright and dark wallpapers
            ctx.lineWidth = r.milestone ? 6 : 4.5;
            ctx.strokeStyle = "rgba(6, 10, 18, 0.4)";
            ctx.strokeText(r.text, 0, 1);

            // b) Luminous vertical gloss gradient + soft colored glow (clean Frutiger-Aero studio energy)
            const grad = ctx.createLinearGradient(0, -size * 0.55, 0, size * 0.55);
            if (r.milestone) {
                grad.addColorStop(0, "#ffffff");
                grad.addColorStop(0.45, "#fff8eb");
                grad.addColorStop(1, r.color);
            } else {
                grad.addColorStop(0, "#ffffff");
                grad.addColorStop(1, "#e8f8ff");
            }
            ctx.shadowColor = r.color;
            ctx.shadowBlur = r.milestone ? 26 : 16;
            ctx.fillStyle = grad;
            ctx.fillText(r.text, 0, 0);

            // c) Extra crisp luminous bloom core on milestones (aligned at 0,0 — zero ghosting)
            if (r.milestone) {
                ctx.shadowBlur = 0;
                ctx.globalAlpha *= 0.35;
                ctx.fillStyle = "#ffffff";
                ctx.fillText(r.text, 0, 0);
            }
            ctx.restore();
        }
    }
}

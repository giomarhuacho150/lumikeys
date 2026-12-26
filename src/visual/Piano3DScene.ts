import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { audio } from "../audio/engine";
import { notes as noteBus } from "../input/noteBus";
import type { KeyLabelMode } from "../lib/keymap";
import { noteName, type KeyboardLayout } from "../lib/notes";
import { player } from "../player/player";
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
const BLACK_H = 0.64;
const BLACK_Y = WHITE_H - 0.12;
const PRESS_ANGLE_WHITE = 0.084;
const PRESS_ANGLE_BLACK = 0.090;

// Clean edge-to-edge keyboard with slim top contact strip (no bulky cabinet)
const DECK_Y = 0.94;
const RAIL_DEPTH = 1.24;
const HIT_Z = -0.26;
const CONTACT_MAX_Z = 1.85;

const SONG_LOOKAHEAD_SEC = 2.75;
const FREE_RISE_SEC = 3.0;

const MAX_NOTES = 640;
const MAX_GLOWS = 88;
const LIGHT_POOL = 6;
const ACTIVITY_TEX_WIDTH = 128;

const LABEL_GRID = 10; // 10x10 = 100 cells (61, 76, 88 keys)
const LABEL_CANVAS_SIZE = 2048;

const RELEASE_FADE_SEC = 0.26;
const SUSTAIN_DECAY_SEC = 1.5;
const REWARD_COOLDOWN_SEC = 3.8;
const REWARD_WORDS = ["¡Bien!", "¡Preciso!", "¡Perfecto!"] as const;

const VIEW_SPECS: Record<CameraView, { elev: number; fov: number }> = {
    studio: { elev: 31.5, fov: 33.5 },
    cinematic: { elev: 18.5, fov: 35.5 },
    top: { elev: 74.0, fov: 32.0 },
};
const FOV = 33.5;

// Satin ivory & chamfered ebony palette (zero per-frame allocations)
const WHITE_IVORY_BASE = new THREE.Color(0xf3efe8);
const WHITE_IVORY_SHADOW = new THREE.Color(0xc7bfb2);
const BLACK_EBONY_BASE = new THREE.Color(0x11141b);
const BLACK_EBONY_PRESSED = new THREE.Color(0x090b10);
const KEY_TINT_LIFT = new THREE.Color(0xffffff);

interface Key3D {
    midi: number;
    black: boolean;
    x: number;
    xNorm: number;
    length: number;
    pressAngle: number;
    group: THREE.Group;
    mesh: THREE.Mesh;
    mat: THREE.MeshStandardMaterial;
    label: THREE.Mesh | null;
    angle: number;
    vel: number;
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

    // HUD top fade-in clearance (px from top edge)
    private targetHudReservedPx = 62;
    private curHudReservedPx = 62;

    // Adaptive keyboard lighting rig
    private hemiLight!: THREE.HemisphereLight;
    private keyLight!: THREE.DirectionalLight;
    private lipLight!: THREE.DirectionalLight;
    private rimLightL!: THREE.DirectionalLight;
    private rimLightR!: THREE.DirectionalLight;

    private chassisGroup = new THREE.Group();
    private keysGroup = new THREE.Group();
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
    private currentLabels = new Map<number, string>();
    private pcLabels = new Map<number, string>();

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

    // Pre-allocated falling note label pool for razor-sharp 2D native-DPR overlay
    private fallingLabels: FallingNoteLabel[] = [];
    private fallingLabelCount = 0;
    private rewards: RewardToast[] = [];
    private lastRewardAt = -999;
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

    private view: CameraView;
    private camCur: CamParams;
    private camTargets: Record<CameraView, CamParams>;

    private raf = 0;
    private lastFrame = performance.now();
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
            initialPalette?: AdaptivePalette;
            showLabels?: boolean;
            labels?: Map<number, string>;
        } = {},
    ) {
        this.container = container;
        this.layout = layout;
        this.view = opts.view ?? "studio";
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
            this.rewards.push({ active: false, text: "", color: "#ffffff", x: 0, age: 0, duration: 1 });
        }

        // Native MSAA WebGL renderer — zero UnrealBloomPass, locked 60 FPS
        this.renderer = new THREE.WebGLRenderer({
            antialias: true,
            powerPreference: "high-performance",
            alpha: false,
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
        this.scene.environmentIntensity = 0.36;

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

        this.unsubNotes = noteBus.on((midi, on, vel) => this.onUserNote(midi, on, vel));
        player.onLearnHit = (midi, streak, chordSize) => this.handleLearnHit(midi, streak, chordSize);

        this.raf = requestAnimationFrame(this.frame);
    }

    // =========================================================================
    // ADAPTIVE KEYBOARD LIGHTING & CLEAN EDGE-TO-EDGE CHASSIS (NO CABINET)
    // =========================================================================

    private buildLights() {
        this.hemiLight = new THREE.HemisphereLight(0xdce2ec, 0x0a0c12, 0.56);
        this.scene.add(this.hemiLight);

        this.keyLight = new THREE.DirectionalLight(0xfff7ed, 1.22);
        this.keyLight.position.set(-5, 22, 14);
        this.scene.add(this.keyLight);

        this.lipLight = new THREE.DirectionalLight(0xeeeae3, 0.30);
        this.lipLight.position.set(2, 4.2, 22);
        this.scene.add(this.lipLight);

        // Adaptive left & right wallpaper bounce rim lights catching chamfered ebony bevels
        this.rimLightL = new THREE.DirectionalLight(0x5bb8f5, 0.62);
        this.rimLightL.position.set(-16, 10.5, -13);
        this.scene.add(this.rimLightL);

        this.rimLightR = new THREE.DirectionalLight(0xf7a44c, 0.62);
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

    private syncAdaptiveLighting() {
        this.hemiLight.color.setRGB(0.85, 0.87, 0.92).lerp(this.curPalette.ambient, 0.38);
        this.rimLightL.color.copy(this.curPalette.left);
        this.rimLightR.color.copy(this.curPalette.right);

        const bu = this.backdropMat.uniforms;
        bu.uGlowLeft.value.copy(this.curPalette.left);
        bu.uGlowRight.value.copy(this.curPalette.right);
    }

    private buildChassis() {
        const preserve = new Set<THREE.Material>([this.groundShadowMat, this.feltMat]);
        disposeObjectTree(this.chassisGroup, preserve);

        const hw = this.halfWidth;

        const keybedMat = new THREE.MeshStandardMaterial({
            color: 0x040508,
            roughness: 0.96,
            metalness: 0,
        });

        const railMat = new THREE.MeshStandardMaterial({
            color: 0x161922,
            roughness: 0.24,
            metalness: 0.22,
            envMapIntensity: 1.28,
        });

        const frameMat = new THREE.MeshStandardMaterial({
            color: 0x10131a,
            roughness: 0.30,
            metalness: 0.20,
            envMapIntensity: 1.05,
        });

        // Crimson felt strip behind keys that catches warm radial key light spill
        const felt = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 0.14, 0.20, 0.18), this.feltMat);
        felt.position.set(0, WHITE_H - 0.01, -0.07);
        this.chassisGroup.add(felt);

        // Slim dark satin top contact rail
        const topRail = new THREE.Mesh(
            new RoundedBoxGeometry(hw * 2 + 1.84, 1.10, RAIL_DEPTH, 4, 0.11),
            railMat,
        );
        topRail.position.set(0, DECK_Y - 0.55, -0.10 - RAIL_DEPTH * 0.5);
        this.chassisGroup.add(topRail);

        // Ultra-soft ambient contact shadow right behind the rail (no dark band across Estudio wallpaper)
        const shadowGeo = new THREE.PlaneGeometry(hw * 2 + 3.2, 1.5);
        shadowGeo.rotateX(-Math.PI / 2);
        const shadowMesh = new THREE.Mesh(shadowGeo, this.groundShadowMat);
        shadowMesh.position.set(0, DECK_Y - 0.05, -0.10 - RAIL_DEPTH - 0.62);
        shadowMesh.renderOrder = 1;
        this.chassisGroup.add(shadowMesh);

        // Recessed pitch-black keybed
        const bed = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 0.36, 0.44, WHITE_L + 0.52), keybedMat);
        bed.position.set(0, -0.23, WHITE_L * 0.5);
        this.chassisGroup.add(bed);

        // Slim modern cheek ends
        const cheekLen = WHITE_L + RAIL_DEPTH + 0.54;
        const cheekGeo = new RoundedBoxGeometry(0.88, 1.42, cheekLen, 4, 0.12);
        for (const s of [-1, 1]) {
            const cheek = new THREE.Mesh(cheekGeo, frameMat);
            cheek.position.set(s * (hw + 0.48), 0.24, (WHITE_L + 0.40 - (RAIL_DEPTH + 0.12)) * 0.5);
            this.chassisGroup.add(cheek);
        }

        // Front keyslip
        const keyslip = new THREE.Mesh(
            new RoundedBoxGeometry(hw * 2 + 1.84, 0.66, 0.44, 4, 0.11),
            frameMat,
        );
        keyslip.position.set(0, -0.30, WHITE_L + 0.24);
        this.chassisGroup.add(keyslip);

        const base = new THREE.Mesh(
            new THREE.BoxGeometry(hw * 2 + 1.88, 1.8, WHITE_L + RAIL_DEPTH + 0.68),
            frameMat,
        );
        base.position.set(0, -1.36, (WHITE_L + 0.38 - RAIL_DEPTH) * 0.5);
        this.chassisGroup.add(base);
    }

    private whiteKeyGeometry(cutL: number, cutR: number, cache: Map<string, THREE.BufferGeometry>) {
        const id = `${cutL.toFixed(3)}|${cutR.toFixed(3)}`;
        const hit = cache.get(id);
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
        const lipCutY = WHITE_H * 0.75;

        for (let i = 0; i < pos.count; i++) {
            const y = pos.getY(i);
            const z = pos.getZ(i);
            if (z >= frontThreshold) {
                const frontMask = smooth(frontThreshold, WHITE_L - 0.05, z);
                if (y >= lipCutY) {
                    const lipProfile = smooth(lipCutY, lipCutY + 0.08, y);
                    pos.setZ(i, z + 0.062 * frontMask * lipProfile);
                } else {
                    pos.setZ(i, z - 0.02 * frontMask);
                }
            }
        }

        g.computeVertexNormals();
        const norm = g.attributes.normal as THREE.BufferAttribute;
        const colors = new Float32Array(pos.count * 3);

        for (let i = 0; i < pos.count; i++) {
            const x = pos.getX(i);
            const y = pos.getY(i);
            const z = pos.getZ(i);
            const nx = norm.getX(i);
            const ny = norm.getY(i);
            const nz = norm.getZ(i);

            const yRatio = Math.max(0, Math.min(1, y / WHITE_H));
            let shade = 1.0;

            const sideFactor = Math.abs(nx);
            if (sideFactor > 0.35) {
                const gapAo = 0.44 + 0.52 * Math.pow(yRatio, 1.3);
                shade *= 1.0 - (1.0 - gapAo) * smooth(0.35, 0.85, sideFactor);
            }

            if (z > frontThreshold && nz > 0.25) {
                if (y < lipCutY) {
                    const underLipDist = (lipCutY - y) / lipCutY;
                    shade *= 0.60 + 0.28 * smooth(0.04, 0.68, underLipDist);
                } else {
                    shade *= 1.03;
                }
            }

            if (ny > 0.6) {
                if (z < 0.42) shade *= 0.90 + 0.10 * (z / 0.42);
                if (z < zc + 0.16) {
                    if (l > -hw + 0.03 && x < l + 0.12) shade *= 0.94 + 0.06 * smooth(l, l + 0.12, x);
                    if (r < hw - 0.03 && x > r - 0.12) shade *= 0.94 + 0.06 * smooth(r, r - 0.12, x);
                }
            }

            const c3 = i * 3;
            colors[c3] = shade;
            colors[c3 + 1] = shade * (0.990 + 0.010 * shade);
            colors[c3 + 2] = shade * (0.972 + 0.028 * shade);
        }

        g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
        g.computeBoundingSphere();
        cache.set(id, g);
        return g;
    }

    private blackKeyGeometry() {
        const bs = 0.038;
        const bt = 0.038;
        const bw = BLACK_W / 2 - bs;
        const tw = BLACK_W * 0.34 - bs;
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
            bevelSegments: 3,
            curveSegments: 1,
        });
        g.translate(0, bs, bt);

        const pos = g.attributes.position as THREE.BufferAttribute;
        const front = BLACK_L - bt - 1e-4;
        for (let i = 0; i < pos.count; i++) {
            const z = pos.getZ(i);
            if (z >= front) pos.setZ(i, z - (0.36 * Math.max(0, pos.getY(i))) / BLACK_H);
        }
        g.computeVertexNormals();

        const norm = g.attributes.normal as THREE.BufferAttribute;
        const colors = new Float32Array(pos.count * 3);
        for (let i = 0; i < pos.count; i++) {
            const y = pos.getY(i);
            const nx = Math.abs(norm.getX(i));
            const ny = norm.getY(i);
            const nz = Math.abs(norm.getZ(i));
            const yNorm = Math.max(0, Math.min(1, y / BLACK_H));

            const isChamfer = (nx > 0.22 && ny > 0.22) || (nz > 0.22 && ny > 0.22);
            let shade = 0.58 + 0.42 * yNorm;
            if (isChamfer) shade *= 1.40;
            else if (ny > 0.9) shade *= 0.95;

            const c3 = i * 3;
            colors[c3] = shade;
            colors[c3 + 1] = shade * 1.01;
            colors[c3 + 2] = shade * 1.04;
        }
        g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
        g.computeBoundingSphere();
        return g;
    }

    private buildKeys() {
        const preserve = new Set<THREE.Material>([this.labelMat, this.blackLabelMat]);
        disposeObjectTree(this.keysGroup, preserve);
        this.keys = [];
        this.keyByMidi.clear();
        this.keyMeshes = [];
        this.labelOrder = [];

        const { layout } = this;
        const N = layout.whiteCount;
        const hw = this.halfWidth;
        const cache = new Map<string, THREE.BufferGeometry>();
        const blackGeo = this.blackKeyGeometry();

        const whiteBase = new THREE.MeshStandardMaterial({
            color: WHITE_IVORY_BASE,
            roughness: 0.22,
            metalness: 0.01,
            envMapIntensity: 0.96,
            vertexColors: true,
        });
        const blackBase = new THREE.MeshStandardMaterial({
            color: BLACK_EBONY_BASE,
            roughness: 0.18,
            metalness: 0.16,
            envMapIntensity: 1.50,
            vertexColors: true,
        });

        const centerOf = (m: number) => {
            const k = layout.byMidi.get(m);
            return k ? (k.x + k.w / 2) * N - hw : null;
        };

        let cellIdx = 0;
        const applyCellUV = (geo: THREE.PlaneGeometry, cell: number) => {
            const cx = cell % LABEL_GRID;
            const cy = Math.floor(cell / LABEL_GRID);
            const uv = geo.attributes.uv as THREE.BufferAttribute;
            for (let i = 0; i < uv.count; i++) {
                uv.setXY(i, (cx + uv.getX(i)) / LABEL_GRID, 1 - (cy + 1 - uv.getY(i)) / LABEL_GRID);
            }
        };

        const is88 = layout.keys.length >= 80;
        for (const k of layout.keys) {
            const xNorm = k.x + k.w / 2;
            const x = xNorm * N - hw;
            const group = new THREE.Group();
            let mesh: THREE.Mesh;
            let mat: THREE.MeshStandardMaterial;
            let label: THREE.Mesh | null = null;
            const cell = cellIdx++;

            if (k.black) {
                mat = blackBase.clone();
                mesh = new THREE.Mesh(blackGeo, mat);
                group.position.set(x, BLACK_Y, 0);

                // Sized cleanly inside the black key's flat crown (tighter on 88 keys so Do#/Sol#/⇧T never clip)
                const lg = new THREE.PlaneGeometry(is88 ? 0.35 : 0.40, is88 ? 0.42 : 0.45);
                applyCellUV(lg, cell);
                lg.rotateX(-Math.PI / 2);
                label = new THREE.Mesh(lg, this.blackLabelMat);
                label.position.set(0, BLACK_H + 0.006, BLACK_L - 0.78);
                label.renderOrder = 2;
                label.visible = this.labelVisible;
                group.add(label);
            } else {
                const lb = layout.byMidi.get(k.midi - 1);
                const rb = layout.byMidi.get(k.midi + 1);
                const half = (k.w * N) / 2;
                let cutL = -half;
                let cutR = half;
                if (lb?.black) cutL = (centerOf(lb.midi) ?? 0) + (lb.w * N) / 2 + 0.052 - x;
                if (rb?.black) cutR = (centerOf(rb.midi) ?? 0) - (rb.w * N) / 2 - 0.052 - x;
                mat = whiteBase.clone();
                mesh = new THREE.Mesh(this.whiteKeyGeometry(cutL, cutR, cache), mat);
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

            this.labelOrder.push(k.midi);
            mesh.userData.midi = k.midi;
            group.add(mesh);
            this.keysGroup.add(group);

            const color = resolveAdaptiveNoteColor(new THREE.Color(), this.curPalette, k.midi);
            mat.emissive.copy(color);
            mat.emissiveIntensity = 0;

            const key: Key3D = {
                midi: k.midi,
                black: k.black,
                x,
                xNorm,
                length: k.black ? BLACK_L : WHITE_L,
                pressAngle: k.black ? PRESS_ANGLE_BLACK : PRESS_ANGLE_WHITE,
                group,
                mesh,
                mat,
                label,
                angle: 0,
                vel: 0,
                level: 0,
                flash: 0,
                activeHand: undefined,
                emberAccum: 0,
                mistAccum: 0,
                color,
            };
            this.keys.push(key);
            this.keyByMidi.set(k.midi, key);
            this.keyMeshes.push(mesh);
        }

        whiteBase.dispose();
        blackBase.dispose();

        if (this.currentLabels.size) this.redrawLabelAtlas();
    }

    private buildNotesAndGlows() {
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

        copyPaletteInto(this.tgtPalette, palette);
    }

    setHudReservedPx(px: number) {
        this.targetHudReservedPx = Math.max(8, px);
    }

    setLayout(layout: KeyboardLayout) {
        if (layout.lo === this.layout.lo && layout.hi === this.layout.hi) return;
        this.layout = layout;
        this.halfWidth = layout.whiteCount / 2;

        this.pointers.forEach(m => noteBus.noteOff(m));
        this.pointers.clear();

        this.buildChassis();
        this.buildKeys();

        this.camTargets = {
            studio: this.solveCam("studio"),
            cinematic: this.solveCam("cinematic"),
            top: this.solveCam("top"),
        };
        this.syncParticleMetrics();
    }

    setView(view: CameraView) {
        this.view = view;
    }

    setLabelsVisible(on: boolean) {
        this.labelVisible = on;
        for (const k of this.keys) if (k.label) k.label.visible = on;
    }

    setLabels(labels: Map<number, string>) {
        this.currentLabels = labels;
        this.redrawLabelAtlas();
    }

    /**
     * Crisp, large, bold high-contrast keycap typography rendered onto a 2048x2048 atlas.
     */
    private redrawLabelAtlas() {
        const ctx = this.labelCanvas.getContext("2d")!;
        const cell = LABEL_CANVAS_SIZE / LABEL_GRID;
        const is88 = this.layout.keys.length >= 80;
        ctx.clearRect(0, 0, LABEL_CANVAS_SIZE, LABEL_CANVAS_SIZE);
        ctx.fillStyle = "#ffffff";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        this.labelOrder.forEach((midi, i) => {
            const txt = this.currentLabels.get(midi);
            if (!txt) return;
            const cx = (i % LABEL_GRID) * cell + cell / 2;
            const cy = Math.floor(i / LABEL_GRID) * cell + cell / 2;
            const n = txt.length;
            const isBlack = this.keyByMidi.get(midi)?.black ?? false;
            let size: number;
            let maxW: number;
            if (isBlack) {
                size = is88
                    ? n <= 1
                        ? 96
                        : n === 2
                          ? 74
                          : n === 3
                            ? 56
                            : 44
                    : n <= 1
                      ? 104
                      : n === 2
                        ? 82
                        : n === 3
                          ? 64
                          : 50;
                maxW = cell * (is88 ? 0.72 : 0.80);
            } else {
                size = n <= 1 ? 116 : n === 2 ? 92 : n === 3 ? 72 : 56;
                maxW = cell * 0.88;
            }
            ctx.font = `700 ${size}px Inter, ui-sans-serif, system-ui, sans-serif`;
            ctx.fillText(txt, cx, cy + 3, maxW);
        });
        this.labelTex.needsUpdate = true;
    }

    setLearnLabelInfo(mode: KeyLabelMode, pcLabels: Map<number, string>) {
        this.labelMode = mode;
        this.pcLabels = pcLabels;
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

        this.pointers.forEach(m => noteBus.noteOff(m));
        this.pointers.clear();
        this.unsubNotes();
        if (player.onLearnHit) player.onLearnHit = null;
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
        mats.forEach(m => {
            for (const v of Object.values(m)) if (v instanceof THREE.Texture) texs.add(v);
            m.dispose();
        });
        geos.forEach(g => g.dispose());
        texs.forEach(t => t.dispose());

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
        const isCompactTop = preset === "top" && this.layout.whiteCount < 50;
        const elev = isCompactTop ? (this.layout.whiteCount <= 40 ? 66.0 : 70.0) : spec.elev;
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
        const targetY = isCompactTop ? -0.92 : spec.elev > 66 ? -0.86 : spec.elev < 24 ? -0.94 : -0.92;
        const marginX = 0.992;
        // On 61/76 Cenital, cap keyboard vertical height to ~28% of viewport (0.56 NDC units) for spacious note runway
        const maxTopSpanY = 0.56;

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

        resolveCoreColor(this.tmpCore, key.color);
        this.particles.spawnImpactBurst(
            key.x,
            DECK_Y + 0.02,
            HIT_Z,
            key.black ? BLACK_W : WHITE_W,
            this.trackUy,
            this.trackUz,
            key.color,
            this.tmpCore,
            strength,
            this.lastCrowdScale,
        );
    }

    private handleLearnHit(midi: number, streak: number, chordSize: number) {
        if (!player.learnMode || !player.song) return;
        const now = performance.now() / 1000;
        if (now - this.lastRewardAt < REWARD_COOLDOWN_SEC) return;
        if (streak < 4 && !(chordSize >= 2 && streak >= 3)) return;
        const key = this.keyByMidi.get(midi);
        if (!key) return;

        let text: string;
        if (streak >= 10 || (chordSize >= 2 && streak >= 5)) text = "¡Perfecto!";
        else if (streak >= 6) text = "¡Preciso!";
        else text = "¡Bien!";
        if (text === this.lastRewardWord && streak >= 6) {
            const idx = REWARD_WORDS.indexOf(text as (typeof REWARD_WORDS)[number]);
            text = REWARD_WORDS[(idx + 1) % REWARD_WORDS.length];
        }
        this.lastRewardAt = now;
        this.lastRewardWord = text;

        const r = this.rewards.find(x => !x.active) ?? this.rewards.reduce((a, b) => (a.age > b.age ? a : b));
        r.active = true;
        r.text = text;
        r.color = resolveAdaptiveHex(this.curPalette, midi, midi >= 60 ? 0 : 1);
        r.x = Math.max(-this.halfWidth + 2, Math.min(this.halfWidth - 2, key.x));
        r.age = 0;
        r.duration = 0.95;
    }

    // =========================================================================
    // RENDER LOOP (LOCKED 60 FPS + RAZOR-SHARP 2D OVERLAY)
    // =========================================================================

    private frame = (ts: number) => {
        if (this.disposed) return;
        this.raf = requestAnimationFrame(this.frame);
        const rawDt = (ts - this.lastFrame) / 1000;
        const dt = Math.min(0.05, Math.max(0.001, rawDt));
        this.lastFrame = ts;
        if (rawDt > 0 && rawDt < 0.5) this.fps += (1 / rawDt - this.fps) * 0.05;
        this.adaptResolution(rawDt);

        try {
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

        const palK = 1 - Math.exp(-dt * 5.2);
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
            for (const r of this.rewards) r.active = false;
        }
        if (!player.learnMode || !song) {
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
        const stiffness = 920;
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

            const isTarget = !!waiting && waiting.has(k.midi);
            if (isTarget) {
                level = Math.max(level, 0.88 + 0.32 * pulse);
                const targetHand: 0 | 1 = k.activeHand ?? (k.midi >= 60 ? 0 : 1);
                resolveAdaptiveNoteColor(k.color, this.curPalette, k.midi, targetHand, 0);
            }

            k.flash = Math.max(0, k.flash - dt * 4.2);
            k.level = level + k.flash * 0.36;
            if (k.level > 0.1) activeCount++;

            const target = down ? k.pressAngle : 0;
            const damping = down ? 2 * Math.sqrt(stiffness) * 0.95 : 2 * Math.sqrt(stiffness) * 0.68;
            const acc = stiffness * (target - k.angle) - damping * k.vel;
            k.vel += acc * dt;
            k.angle += k.vel * dt;
            if (k.angle < -0.008) {
                k.angle = -0.008;
                k.vel = 0;
            }
            k.group.rotation.x = k.angle;
            this.depressNorm[idx] = Math.max(0, Math.min(1, k.angle / k.pressAngle));

            this.spillR[idx] = 0;
            this.spillG[idx] = 0;
            this.spillB[idx] = 0;
            this.spillW[idx] = 0;
        }

        const crowdScale = 1.0 / Math.sqrt(Math.max(1, activeCount * 0.38));
        this.lastCrowdScale = crowdScale;

        // Warm adaptive backdrop horizon breath + crimson felt strip warm lift
        const targetEnergy = activeCount === 0 ? 0 : Math.min(1, 0.30 + (activeCount - 1) * 0.22);
        this.horizonEnergy +=
            (targetEnergy - this.horizonEnergy) * (1 - Math.exp(-dt * (targetEnergy > this.horizonEnergy ? 6.2 : 2.1)));
        this.backdropMat.uniforms.uGlowEnergy.value = this.horizonEnergy;
        this.feltMat.emissiveIntensity = 0.22 + this.horizonEnergy * 0.55;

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
                resolveCoreColor(this.tmpCore, k.color);
                const kw = k.black ? BLACK_W : WHITE_W;

                for (let s = 0; s < spawnEmbers; s++) {
                    this.particles.spawnEmber(
                        k.x,
                        DECK_Y + 0.02,
                        HIT_Z,
                        kw,
                        this.trackUy,
                        this.trackUz,
                        k.color,
                        this.tmpCore,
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
                        k.color,
                        this.tmpCore,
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
        const glowColArr = this.glowColorAttr.array as Float32Array;
        const glowCoreArr = this.glowCoreAttr.array as Float32Array;
        const glowStrArr = this.glowStrAttr.array as Float32Array;

        for (let i = 0; i < keyCount; i++) {
            const k = this.keys[i];
            const isTarget = !!waiting && waiting.has(k.midi);
            const myDep = this.depressNorm[i];

            // Hide static 3D label only while Wait Mode renders the integrated target character directly on the key
            if (k.label) k.label.visible = this.labelVisible && !isTarget;

            // Lift pressed/target key tint perceptually so dark indigo/blue/violet hues stay luminous (never muddy navy/maroon)
            const lum = 0.2126 * k.color.r + 0.7152 * k.color.g + 0.0722 * k.color.b;
            const liftAmt = lum < 0.38 ? 0.36 + (0.38 - lum) * 0.58 : 0.28;
            this.tmpKeyTint.copy(k.color).lerp(KEY_TINT_LIFT, Math.min(0.62, liftAmt));

            if (!k.black) {
                let leftUnpressed = 1.0;
                let rightUnpressed = 1.0;
                for (let l = i - 1; l >= Math.max(0, i - 2); l--) {
                    if (!this.keys[l].black) {
                        leftUnpressed = 1.0 - this.depressNorm[l];
                        break;
                    }
                }
                for (let r = i + 1; r <= Math.min(keyCount - 1, i + 2); r++) {
                    if (!this.keys[r].black) {
                        rightUnpressed = 1.0 - this.depressNorm[r];
                        break;
                    }
                }
                const neighborCover = 0.5 * (leftUnpressed + rightUnpressed);
                const neighborDrop = 1.0 - neighborCover;
                const shadowAmt = Math.min(1, myDep * (0.44 + 0.50 * neighborCover) + neighborDrop * 0.12);
                k.mat.color.copy(WHITE_IVORY_BASE).lerp(WHITE_IVORY_SHADOW, shadowAmt);
                if (k.level > 0.04) {
                    const tintAmt = isTarget
                        ? Math.min(0.68, 0.44 + 0.22 * pulse)
                        : Math.min(0.46, k.level * 0.36);
                    k.mat.color.lerp(this.tmpKeyTint, tintAmt);
                }
            } else {
                k.mat.color.copy(BLACK_EBONY_BASE).lerp(BLACK_EBONY_PRESSED, myDep * 0.55);
                if (k.level > 0.04) {
                    const bTint = isTarget ? 0.46 + 0.24 * pulse : Math.min(0.32, k.level * 0.26);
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
        if (this.labelMode === "pc") {
            return this.pcLabels.get(midi) ?? noteName(midi, "letters", false);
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
                const wz = key.black ? BLACK_L - 0.78 : WHITE_L - 0.96;
                const pt = this.projectToPx(key.x, wy, wz);
                if (!pt) continue;

                const [kx, ky] = pt;
                const pc = this.pcLabels.get(midi);
                const labelTxt =
                    this.labelMode === "solfege"
                        ? noteName(midi, "solfege", false)
                        : this.labelMode === "letters" || this.labelMode === "off"
                          ? noteName(midi, "letters", false)
                          : (pc ?? noteName(midi, "letters", false));

                const keyPxW = (key.black ? BLACK_W * 0.76 : WHITE_W * 0.88) * this.waterfallPxPerUnit;
                const baseScale =
                    labelTxt.length <= 1 ? 0.66 : labelTxt.length === 2 ? 0.52 : labelTxt.length === 3 ? 0.40 : 0.34;
                const fontSize = Math.max(
                    key.black ? 9.5 : 12,
                    Math.min(key.black ? (is88 ? 11.5 : 13.5) : 18.5, keyPxW * baseScale * (1.06 + 0.08 * pulse)),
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

        // 3. Crisp floating Learn Mode streak praise
        for (let i = 0; i < this.rewards.length; i++) {
            const r = this.rewards[i];
            if (!r.active) continue;
            r.age += dt;
            const p = r.age / r.duration;
            if (p >= 1) {
                r.active = false;
                continue;
            }
            const ease = 1 - Math.pow(1 - p, 2.2);
            const pt = this.projectToPx(r.x, DECK_Y + 1.65 + ease * 1.15, HIT_Z - 0.5);
            if (!pt) continue;
            const alpha = p < 0.14 ? p / 0.14 : p < 0.5 ? 1 : Math.pow(1 - (p - 0.5) / 0.5, 1.45);

            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.font = "600 18px Inter, ui-sans-serif, system-ui, sans-serif";
            ctx.shadowColor = r.color;
            ctx.shadowBlur = 12;
            ctx.fillStyle = "#ffffff";
            ctx.fillText(r.text, pt[0], pt[1]);
            ctx.restore();
        }
    }
}

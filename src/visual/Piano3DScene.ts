import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { audio } from "../audio/engine";
import { notes as noteBus } from "../input/noteBus";
import type { KeyLabelMode } from "../lib/keymap";
import { noteName, type KeyboardLayout } from "../lib/notes";
import { player } from "../player/player";
import type { Song, SongNote } from "../player/song";
import {
    createHorizonMaterial,
    createImpactFlareMaterial,
    createLacquerFallboardMaterial,
    createNoteBarMaterial,
    createStudioAmbienceMaterial,
} from "./shaders";
import {
    ATMOSPHERES,
    getHorizonColors,
    resolveCoreColor,
    resolveNoteColor,
    resolveNoteHex,
    resolveSparkColor,
    type AtmosphereId,
    type CameraView,
} from "./themes";
import { VortexSystem } from "./VortexSystem";

// ---------------------------------------------------------------------------
// Physical dimensions (1 unit = 1 white key pitch)
// ---------------------------------------------------------------------------
const WHITE_W = 0.892; // Crisp dark inter-key gaps over ebony keybed
const WHITE_L = 6.18;
const WHITE_H = 0.86;
const BLACK_W = 0.54;
const BLACK_L = 3.96;
const BLACK_H = 0.64;
const BLACK_Y = WHITE_H - 0.12;
const PRESS_ANGLE_WHITE = 0.086;
const PRESS_ANGLE_BLACK = 0.092;

const DECK_Y = 0.98;
const HIT_Z = -0.22;
const LACQUER_DEPTH = 34;
const SONG_LOOKAHEAD_SEC = 2.65;
const FREE_RISE_SEC = 2.95;
const NOTE_H = 0.24;

const REFL_LAYER = 1;
const REFL_SCALE = 0.38;

const MAX_NOTES = 640;
const MAX_FLARES = 88;
const LIGHT_POOL = 6;
const WORD_POOL = 3;
const TARGET_TAG_POOL = 12;
const FLARE_TEX_WIDTH = 128;

const LABEL_GRID = 10; // 10x10 = 100 cells (61, 76, and 88 keys)
const LABEL_CANVAS_SIZE = 1280;

// Restrained cinematic HDR Bloom — lush upward chord glow without white flashbangs
const BLOOM_STRENGTH = 0.35;
const BLOOM_RADIUS = 0.52;
const BLOOM_THRESHOLD = 0.98;

const RELEASE_FADE_SEC = 0.28;
const SUSTAIN_DECAY_SEC = 1.5;
const REWARD_COOLDOWN_SEC = 3.8;
const REWARD_WORDS = ["¡Bien!", "¡Preciso!", "¡Perfecto!"] as const;

const VIEW_SPECS: Record<CameraView, { elev: number; fov: number }> = {
    studio: { elev: 31.5, fov: 34.5 },
    cinematic: { elev: 17.5, fov: 36.5 },
    top: { elev: 76.0, fov: 32.5 },
};
const FOV = 34.5;

// Pre-allocated base & shadow colors for sculptural key shading (zero per-frame GC)
const WHITE_IVORY_BASE = new THREE.Color(0xf2ede2);
const WHITE_IVORY_SHADOW = new THREE.Color(0xc5bdb0);
const BLACK_EBONY_BASE = new THREE.Color(0x0c0d11);
const BLACK_EBONY_PRESSED = new THREE.Color(0x08090c);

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

interface Word {
    sprite: THREE.Sprite;
    canvas: HTMLCanvasElement;
    tex: THREE.CanvasTexture;
    age: number;
    duration: number;
    x: number;
    active: boolean;
}

interface TargetTag {
    sprite: THREE.Sprite;
    canvas: HTMLCanvasElement;
    tex: THREE.CanvasTexture;
    midi: number;
    active: boolean;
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

function makeSoftBarTexture(): THREE.CanvasTexture {
    const W = 64;
    const H = 256;
    const [c, ctx] = makeCanvas(W, H);
    const img = ctx.createImageData(W, H);
    for (let y = 0; y < H; y++) {
        const v = y / (H - 1);
        const sy = smooth(0, 0.16, v) * smooth(1, 0.84, v);
        for (let x = 0; x < W; x++) {
            const u = (x / (W - 1)) * 2 - 1;
            const sx = Math.exp(-u * u * 4.8);
            const a = sx * sy;
            const i = (y * W + x) * 4;
            img.data[i] = 255;
            img.data[i + 1] = 255;
            img.data[i + 2] = 255;
            img.data[i + 3] = Math.round(a * 255);
        }
    }
    ctx.putImageData(img, 0, 0);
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
 * Flagship 60 FPS Three.js Concert Grand Piano Engine:
 *  - Pure #000000 darkroom void + glossy black piano-lacquer fallboard reflection (Fresnel planar Layer-1 pass)
 *  - Harmonic Dual-Tone Atmospheres (Nocturno, Obsidiana, Abismo) — zero rainbow chaos
 *  - Sculptural warm satin-ivory keys with overhanging front lips, crisp dark gaps & neighbor depression shadows
 *  - Chamfered matte-satin ebony keys catching studio rim lighting & active neighbor light spill
 *  - Tall, silky ascending curl-noise light filaments + ultra-fine drifting luminous dust motes
 */
export class Piano3DScene {
    onTime: ((t: number) => void) | null = null;
    fps = 60;

    private container: HTMLElement;
    private renderer: THREE.WebGLRenderer;
    private composer: EffectComposer;
    private renderTarget: THREE.WebGLRenderTarget;
    private reflTarget: THREE.WebGLRenderTarget;
    private reflCam = new THREE.PerspectiveCamera(FOV, 1, 0.1, 400);
    private reflViewProj = new THREE.Matrix4();
    private bloomPass: UnrealBloomPass;
    private outputPass: OutputPass;

    private scene = new THREE.Scene();
    private camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 400);
    private raycaster = new THREE.Raycaster();
    private pmrem: THREE.PMREMGenerator;
    private envTex: THREE.Texture;

    private layout: KeyboardLayout;
    private atmosphere: AtmosphereId;
    private halfWidth: number;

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

    private horizonMesh: THREE.Mesh | null = null;
    private horizonMat: THREE.ShaderMaterial;
    private lacquerMat: THREE.ShaderMaterial;
    private ambienceMat: THREE.ShaderMaterial;
    private chordBloomLevel = 0;
    private flareData = new Uint8Array(FLARE_TEX_WIDTH * 4);
    private flareAccumR = new Float32Array(FLARE_TEX_WIDTH);
    private flareAccumG = new Float32Array(FLARE_TEX_WIDTH);
    private flareAccumB = new Float32Array(FLARE_TEX_WIDTH);
    private flareAccumA = new Float32Array(FLARE_TEX_WIDTH);
    private flareTex: THREE.DataTexture;

    private noteBarMesh!: THREE.InstancedMesh;
    private noteBarMat!: THREE.ShaderMaterial;
    private noteColorAttr!: THREE.InstancedBufferAttribute;
    private noteCoreAttr!: THREE.InstancedBufferAttribute;
    private noteMetaAttr!: THREE.InstancedBufferAttribute;
    private haloMesh!: THREE.InstancedMesh;
    private haloTex!: THREE.CanvasTexture;

    private flareMesh!: THREE.InstancedMesh;
    private flareMat!: THREE.ShaderMaterial;
    private flareColorAttr!: THREE.InstancedBufferAttribute;
    private flareCoreAttr!: THREE.InstancedBufferAttribute;
    private flareStrAttr!: THREE.InstancedBufferAttribute;

    private vortex: VortexSystem;
    private lights: THREE.PointLight[] = [];

    private targetTags: TargetTag[] = [];
    private activeTargets: number[] = [];
    private tagsDirty = true;
    private words: Word[] = [];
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
    private tmpQ = new THREE.Quaternion();
    private tmpP = new THREE.Vector3();
    private tmpS = new THREE.Vector3();
    private tmpFwd = new THREE.Vector3();
    private trackUy = 0.85;
    private trackUz = -0.52;
    private trackFy = -0.52;
    private trackFz = -0.85;
    private trackTopS = 16.0;
    private tmpC1 = new THREE.Color();
    private tmpC2 = new THREE.Color();
    private tmpC3 = new THREE.Color();
    private tmpCore = new THREE.Color();
    private tmpSpark = new THREE.Color();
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
            atmosphere?: AtmosphereId;
            showLabels?: boolean;
            labels?: Map<number, string>;
        } = {},
    ) {
        this.container = container;
        this.layout = layout;
        this.view = opts.view ?? "studio";
        this.atmosphere = opts.atmosphere ?? "nocturno";
        this.halfWidth = layout.whiteCount / 2;
        this.labelVisible = opts.showLabels ?? true;

        // Cap pixelRatio at 1.5 so WebGL never starves Web Audio on high-DPI Firefox Linux monitors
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
        this.renderer.toneMappingExposure = 1.04;
        this.renderer.setClearColor(0x000000, 1);

        const canvas = this.renderer.domElement;
        canvas.style.display = "block";
        canvas.style.width = "100%";
        canvas.style.height = "100%";
        canvas.style.touchAction = "none";
        container.appendChild(canvas);

        // Pure Pitch-Black Darkroom Void (#000000)
        this.scene.background = new THREE.Color(0x000000);

        // Studio environment reflections for polished Steinway lacquer, chamfered ebony & satin ivory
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
        this.scene.environmentIntensity = 0.28;

        const initW = Math.max(1, container.clientWidth);
        const initH = Math.max(1, container.clientHeight);

        // Lightweight Layer-1 planar reflection target for glossy piano-lacquer fallboard shelf
        const reflW = Math.max(64, Math.round(initW * this.pixelRatio * REFL_SCALE));
        const reflH = Math.max(64, Math.round(initH * this.pixelRatio * REFL_SCALE));
        this.reflTarget = new THREE.WebGLRenderTarget(reflW, reflH, {
            type: THREE.HalfFloatType,
            minFilter: THREE.LinearFilter,
            magFilter: THREE.LinearFilter,
            depthBuffer: true,
            stencilBuffer: false,
            samples: 0,
        });
        this.reflCam.layers.set(REFL_LAYER);

        // Lightweight HDR Post-Processing (samples: 0 avoids HalfFloat MSAA stalls on Firefox Linux)
        this.renderTarget = new THREE.WebGLRenderTarget(
            Math.max(1, Math.round(initW * this.pixelRatio)),
            Math.max(1, Math.round(initH * this.pixelRatio)),
            {
                type: THREE.HalfFloatType,
                samples: 0,
            },
        );
        this.composer = new EffectComposer(this.renderer, this.renderTarget);
        this.composer.setPixelRatio(this.pixelRatio);
        this.composer.addPass(new RenderPass(this.scene, this.camera));
        this.bloomPass = new UnrealBloomPass(
            new THREE.Vector2(Math.max(1, Math.round(initW * 0.5)), Math.max(1, Math.round(initH * 0.5))),
            BLOOM_STRENGTH,
            BLOOM_RADIUS,
            BLOOM_THRESHOLD,
        );
        this.composer.addPass(this.bloomPass);
        this.outputPass = new OutputPass();
        this.composer.addPass(this.outputPass);

        // Laser-etched 10x10 keycap label atlas (refined, thin, low-opacity typography)
        [this.labelCanvas] = makeCanvas(LABEL_CANVAS_SIZE, LABEL_CANVAS_SIZE);
        this.labelTex = new THREE.CanvasTexture(this.labelCanvas);
        this.labelTex.colorSpace = THREE.SRGBColorSpace;
        this.labelTex.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
        this.labelMat = new THREE.MeshBasicMaterial({
            map: this.labelTex,
            color: 0x3a352e,
            transparent: true,
            opacity: 0.27,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2,
        });
        this.blackLabelMat = new THREE.MeshBasicMaterial({
            map: this.labelTex,
            color: 0xb4bcc9,
            transparent: true,
            opacity: 0.31,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2,
        });

        // 1D Horizon Flare DataTexture
        this.flareTex = new THREE.DataTexture(
            this.flareData,
            FLARE_TEX_WIDTH,
            1,
            THREE.RGBAFormat,
            THREE.UnsignedByteType,
        );
        this.flareTex.magFilter = THREE.LinearFilter;
        this.flareTex.minFilter = THREE.LinearFilter;
        this.flareTex.wrapS = THREE.ClampToEdgeWrapping;
        this.flareTex.wrapT = THREE.ClampToEdgeWrapping;
        this.flareTex.needsUpdate = true;

        this.horizonMat = createHorizonMaterial(this.flareTex);
        this.lacquerMat = createLacquerFallboardMaterial(this.reflTarget.texture, this.flareTex);
        this.lacquerMat.uniforms.uTexelSize.value.set(1 / reflW, 1 / reflH);
        this.ambienceMat = createStudioAmbienceMaterial(this.flareTex);

        this.scene.add(this.chassisGroup);
        this.scene.add(this.keysGroup);

        this.buildLights();
        this.buildChassisAndHorizon();
        this.buildKeys();
        this.buildNotesAndFlares();

        this.vortex = new VortexSystem();
        this.vortex.ribbonMesh.layers.enable(REFL_LAYER);
        this.vortex.sparkPoints.layers.enable(REFL_LAYER);
        this.scene.add(this.vortex.ribbonMesh);
        this.scene.add(this.vortex.sparkPoints);

        this.buildWords();
        this.buildTargetTags();

        this.applyAtmosphereUniforms();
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
    // STUDIO LIGHTING RIG & CONCERT GRAND ARCHITECTURE
    // =========================================================================

    private buildLights() {
        // Warm intimate studio darkroom fill so shadows stay deep & velvety, never grey
        this.scene.add(new THREE.HemisphereLight(0xf3ece4, 0x040303, 0.24));

        // Soft warm tungsten/champagne overhead key light sculpting key tops, bevels, and front ivory lips
        const keyLight = new THREE.DirectionalLight(0xfff1de, 1.36);
        keyLight.position.set(-7, 21, 13);
        this.scene.add(keyLight);

        // Grazing front lip fill light so overhanging ivory lips & keyslip rail catch a crisp edge
        const lipLight = new THREE.DirectionalLight(0xebe7df, 0.29);
        lipLight.position.set(3, 3.6, 22);
        this.scene.add(lipLight);

        // Cool sapphire left-rear studio rim light catching ebony chamfers & left cheek lacquer
        const coolRim = new THREE.DirectionalLight(0x6fb2ff, 0.44);
        coolRim.position.set(-18, 9.5, -13);
        this.scene.add(coolRim);

        // Warm amber-champagne right-rear studio rim light catching treble chamfers & lacquer rail
        const warmRim = new THREE.DirectionalLight(0xf5bc68, 0.44);
        warmRim.position.set(18, 8.8, -12);
        this.scene.add(warmRim);

        for (let i = 0; i < LIGHT_POOL; i++) {
            const l = new THREE.PointLight(0xffffff, 0, 9.2, 2);
            l.position.set(0, 1.85, 0.72);
            this.lights.push(l);
            this.scene.add(l);
        }
    }

    private buildChassisAndHorizon() {
        const preserve = new Set<THREE.Material>([this.horizonMat, this.lacquerMat, this.ambienceMat]);
        disposeObjectTree(this.chassisGroup, preserve);
        this.horizonMesh = null;

        const hw = this.halfWidth;
        this.lacquerMat.uniforms.uHalfWidth.value = hw;
        this.lacquerMat.uniforms.uDeckY.value = DECK_Y;
        this.lacquerMat.uniforms.uHitZ.value = HIT_Z;

        // High-gloss Steinway polyester ebony lacquer for cabinet, cheek blocks & fallboard rail
        const glossEbonyMat = new THREE.MeshStandardMaterial({
            color: 0x050507,
            roughness: 0.16,
            metalness: 0.12,
            envMapIntensity: 1.45,
        });

        // Matte pitch-black recessed keybed so gaps between white keys look razor-sharp and deep
        const keybedMat = new THREE.MeshStandardMaterial({
            color: 0x010102,
            roughness: 0.96,
            metalness: 0,
        });

        // Subtle satin dark-brass / champagne nameboard inlay hairline
        const brassTrimMat = new THREE.MeshStandardMaterial({
            color: 0x5c482e,
            roughness: 0.32,
            metalness: 0.82,
            envMapIntensity: 1.2,
        });

        // Deep crimson-burgundy Steinway nameboard felt strip tucked flush behind the keys (below horizon line)
        const feltMat = new THREE.MeshStandardMaterial({
            color: 0x5c0a1a,
            roughness: 0.94,
            metalness: 0,
        });
        const felt = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 0.14, 0.22, 0.22), feltMat);
        felt.position.set(0, WHITE_H - 0.01, -0.09);
        this.chassisGroup.add(felt);

        // Sculpted glossy ebony fallboard rail directly behind the crimson-burgundy felt strip
        const fallboardRail = new THREE.Mesh(
            new RoundedBoxGeometry(hw * 2 + 2.86, 0.36, 0.34, 4, 0.09),
            glossEbonyMat,
        );
        fallboardRail.position.set(0, DECK_Y - 0.20, HIT_Z - 0.06);
        this.chassisGroup.add(fallboardRail);

        // Subtle champagne-brass inlay hairline along the nameboard lip
        const brassInlay = new THREE.Mesh(
            new THREE.BoxGeometry(hw * 2 + 0.1, 0.02, 0.028),
            brassTrimMat,
        );
        brassInlay.position.set(0, WHITE_H + 0.095, -0.185);
        this.chassisGroup.add(brassInlay);

        // Dark glossy piano-lacquer fallboard / mirror shelf grounding the grand piano in space
        const lacquerGeo = new THREE.PlaneGeometry(hw * 2 + 2.6, LACQUER_DEPTH);
        lacquerGeo.rotateX(-Math.PI / 2);
        const lacquerShelf = new THREE.Mesh(lacquerGeo, this.lacquerMat);
        lacquerShelf.position.set(0, DECK_Y - 0.006, HIT_Z - LACQUER_DEPTH / 2);
        lacquerShelf.renderOrder = 1;
        this.chassisGroup.add(lacquerShelf);

        // Recessed dark keybed
        const bed = new THREE.Mesh(new THREE.BoxGeometry(hw * 2 + 0.4, 0.48, WHITE_L + 0.6), keybedMat);
        bed.position.set(0, -0.25, WHITE_L / 2);
        this.chassisGroup.add(bed);

        // Sculpted Steinway cheek blocks flanking the keyboard & meeting the fallboard
        const cheekLen = WHITE_L + 2.4;
        const cheekGeo = new RoundedBoxGeometry(1.3, 1.98, cheekLen, 4, 0.18);
        for (const s of [-1, 1]) {
            const cheek = new THREE.Mesh(cheekGeo, glossEbonyMat);
            cheek.position.set(s * (hw + 0.72), -0.06, (WHITE_L + 0.48 - 1.55) / 2);
            this.chassisGroup.add(cheek);
        }

        // Front keyslip rail below the overhanging white key lips
        const keyslip = new THREE.Mesh(
            new RoundedBoxGeometry(hw * 2 + 2.74, 0.74, 0.48, 4, 0.13),
            glossEbonyMat,
        );
        keyslip.position.set(0, -0.34, WHITE_L + 0.28);
        this.chassisGroup.add(keyslip);

        // Lower ebony concert grand keyframe plinth
        const body = new THREE.Mesh(
            new RoundedBoxGeometry(hw * 2 + 2.9, 2.3, WHITE_L + 3.4, 3, 0.22),
            glossEbonyMat,
        );
        body.position.set(0, -1.72, (WHITE_L + 0.3 - 2.3) / 2);
        this.chassisGroup.add(body);

        // Razor-sharp luminous horizon bar tilted gently toward camera (also reflected in Layer 1)
        const horizonGeo = new THREE.PlaneGeometry(hw * 2 + 0.2, 0.76);
        horizonGeo.rotateX(-Math.PI / 2 + 0.22);
        this.horizonMesh = new THREE.Mesh(horizonGeo, this.horizonMat);
        this.horizonMesh.position.set(0, DECK_Y + 0.024, HIT_Z);
        this.horizonMesh.renderOrder = 5;
        this.horizonMesh.layers.enable(REFL_LAYER);
        this.chassisGroup.add(this.horizonMesh);

        // Subtle warm-amber/obsidian darkroom vignette + upward chord bloom veil behind the waterfall plane
        const ambienceW = (hw * 2 + 6.0) / 0.72;
        const ambienceH = 26.0;
        const ambienceGeo = new THREE.PlaneGeometry(ambienceW, ambienceH);
        ambienceGeo.rotateX(-0.32);
        const ambienceMesh = new THREE.Mesh(ambienceGeo, this.ambienceMat);
        ambienceMesh.position.set(0, DECK_Y + ambienceH * 0.46, HIT_Z - 11.5);
        ambienceMesh.renderOrder = 0;
        this.chassisGroup.add(ambienceMesh);
    }

    /**
     * Sculpted Steinway satin-ivory white key geometry:
     *  - Crisp top/side bevels
     *  - Defined overhanging front ivory lip (top plate projects +0.062 forward over recessed lower front face)
     *  - Baked vertex-color ambient occlusion in inter-key side walls, under-lip shadow crease, and rear felt pocket
     */
    private whiteKeyGeometry(cutL: number, cutR: number, cache: Map<string, THREE.BufferGeometry>) {
        const id = `${cutL.toFixed(3)}|${cutR.toFixed(3)}`;
        const hit = cache.get(id);
        if (hit) return hit;

        const bs = 0.024;
        const bt = 0.028;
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

        // steps: 4 creates vertical subdivisions along Y (after rotateX) so we can sculpt a physical overhanging front ivory lip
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
                    // Defined overhanging upper ivory key lip
                    const lipProfile = smooth(lipCutY, lipCutY + 0.08, y);
                    pos.setZ(i, z + 0.064 * frontMask * lipProfile);
                } else {
                    // Recessed wooden/ivory key front beneath the lip
                    pos.setZ(i, z - 0.022 * frontMask);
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

            // Crisp dark gap occlusion along vertical side walls between keys
            const sideFactor = Math.abs(nx);
            if (sideFactor > 0.35) {
                const gapAo = 0.42 + 0.54 * Math.pow(yRatio, 1.35);
                shade *= 1.0 - (1.0 - gapAo) * smooth(0.35, 0.85, sideFactor);
            }

            // Sculptural shadow crease directly underneath the overhanging front key lip
            if (z > frontThreshold && nz > 0.25) {
                if (y < lipCutY) {
                    const underLipDist = (lipCutY - y) / lipCutY;
                    const crease = 0.58 + 0.30 * smooth(0.04, 0.68, underLipDist);
                    shade *= crease;
                } else {
                    // Crisp catchlight along the overhanging ivory lip bevel
                    shade *= 1.03;
                }
            }

            // Subtle rear felt contact occlusion & black-key cutout pocket shading on top deck
            if (ny > 0.6) {
                if (z < 0.45) {
                    shade *= 0.89 + 0.11 * (z / 0.45);
                }
                if (z < zc + 0.18) {
                    const hasLeftCut = l > -hw + 0.03;
                    const hasRightCut = r < hw - 0.03;
                    if (hasLeftCut && x < l + 0.12) {
                        shade *= 0.93 + 0.07 * smooth(l, l + 0.12, x);
                    }
                    if (hasRightCut && x > r - 0.12) {
                        shade *= 0.93 + 0.07 * smooth(r, r - 0.12, x);
                    }
                }
            }

            const c3 = i * 3;
            // Warm ivory subtle temperature shift in AO creases
            colors[c3] = shade;
            colors[c3 + 1] = shade * (0.985 + 0.015 * shade);
            colors[c3 + 2] = shade * (0.96 + 0.04 * shade);
        }

        g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
        g.computeBoundingSphere();
        cache.set(id, g);
        return g;
    }

    /**
     * Matte-satin ebony black key geometry with chamfered top/side specular ridges
     * and classic Steinway sloped front nose.
     */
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

            // Accentuate chamfered top/side bevel ridges while keeping base grounded in shadow
            const isChamfer = (nx > 0.22 && ny > 0.22) || (nz > 0.22 && ny > 0.22);
            let shade = 0.56 + 0.44 * yNorm;
            if (isChamfer) shade *= 1.32;
            else if (ny > 0.9) shade *= 0.94;

            const c3 = i * 3;
            colors[c3] = shade;
            colors[c3 + 1] = shade;
            colors[c3 + 2] = shade * 1.03;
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
            roughness: 0.23,
            metalness: 0.01,
            envMapIntensity: 1.05,
            vertexColors: true,
        });
        const blackBase = new THREE.MeshStandardMaterial({
            color: BLACK_EBONY_BASE,
            roughness: 0.28,
            metalness: 0.14,
            envMapIntensity: 1.42,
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

                const lg = new THREE.PlaneGeometry(0.3, 0.3);
                applyCellUV(lg, cell);
                lg.rotateX(-Math.PI / 2);
                label = new THREE.Mesh(lg, this.blackLabelMat);
                label.position.set(0, BLACK_H + 0.005, BLACK_L - 0.68);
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

                const lg = new THREE.PlaneGeometry(0.46, 0.46);
                applyCellUV(lg, cell);
                lg.rotateX(-Math.PI / 2);
                label = new THREE.Mesh(lg, this.labelMat);
                label.position.set(0, WHITE_H + 0.004, WHITE_L - 0.84);
                label.renderOrder = 2;
                label.visible = this.labelVisible;
                group.add(label);
            }

            this.labelOrder.push(k.midi);
            mesh.userData.midi = k.midi;
            group.add(mesh);
            this.keysGroup.add(group);

            const color = resolveNoteColor(new THREE.Color(), this.atmosphere, k.midi);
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

    private buildNotesAndFlares() {
        const barGeo = new RoundedBoxGeometry(1, 1, 1, 2, 0.14);
        this.noteColorAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_NOTES * 3), 3);
        this.noteCoreAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_NOTES * 3), 3);
        this.noteMetaAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_NOTES * 4), 4);
        this.noteColorAttr.setUsage(THREE.DynamicDrawUsage);
        this.noteCoreAttr.setUsage(THREE.DynamicDrawUsage);
        this.noteMetaAttr.setUsage(THREE.DynamicDrawUsage);
        barGeo.setAttribute("aColor", this.noteColorAttr);
        barGeo.setAttribute("aCoreColor", this.noteCoreAttr);
        barGeo.setAttribute("aMeta", this.noteMetaAttr);

        this.noteBarMat = createNoteBarMaterial();
        this.noteBarMesh = new THREE.InstancedMesh(barGeo, this.noteBarMat, MAX_NOTES);
        this.noteBarMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.noteBarMesh.frustumCulled = false;
        this.noteBarMesh.renderOrder = 3;
        this.noteBarMesh.layers.enable(REFL_LAYER);
        this.noteBarMesh.count = 0;
        this.scene.add(this.noteBarMesh);

        const haloGeo = new THREE.PlaneGeometry(1, 1);
        haloGeo.rotateX(-Math.PI / 2);
        this.haloTex = makeSoftBarTexture();
        const haloMat = new THREE.MeshBasicMaterial({
            map: this.haloTex,
            color: 0xffffff,
            transparent: true,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            toneMapped: false,
        });
        this.haloMesh = new THREE.InstancedMesh(haloGeo, haloMat, MAX_NOTES);
        this.haloMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.haloMesh.setColorAt(0, new THREE.Color(0, 0, 0));
        this.haloMesh.instanceColor!.setUsage(THREE.DynamicDrawUsage);
        this.haloMesh.frustumCulled = false;
        this.haloMesh.renderOrder = 2;
        this.haloMesh.count = 0;
        this.scene.add(this.haloMesh);

        const flareGeo = new THREE.PlaneGeometry(1, 1);
        this.flareColorAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_FLARES * 3), 3);
        this.flareCoreAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_FLARES * 3), 3);
        this.flareStrAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_FLARES), 1);
        this.flareColorAttr.setUsage(THREE.DynamicDrawUsage);
        this.flareCoreAttr.setUsage(THREE.DynamicDrawUsage);
        this.flareStrAttr.setUsage(THREE.DynamicDrawUsage);
        flareGeo.setAttribute("aColor", this.flareColorAttr);
        flareGeo.setAttribute("aCoreColor", this.flareCoreAttr);
        flareGeo.setAttribute("aStrength", this.flareStrAttr);

        this.flareMat = createImpactFlareMaterial();
        this.flareMesh = new THREE.InstancedMesh(flareGeo, this.flareMat, MAX_FLARES);
        this.flareMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        this.flareMesh.frustumCulled = false;
        this.flareMesh.renderOrder = 8;
        this.flareMesh.layers.enable(REFL_LAYER);
        this.flareMesh.count = 0;
        this.scene.add(this.flareMesh);
    }

    private buildWords() {
        for (let i = 0; i < WORD_POOL; i++) {
            const [canvas] = makeCanvas(512, 128);
            const tex = new THREE.CanvasTexture(canvas);
            tex.colorSpace = THREE.SRGBColorSpace;
            const mat = new THREE.SpriteMaterial({
                map: tex,
                transparent: true,
                depthTest: false,
                depthWrite: false,
                opacity: 0,
                fog: false,
            });
            const sprite = new THREE.Sprite(mat);
            sprite.scale.set(3.2, 0.8, 1);
            sprite.visible = false;
            sprite.renderOrder = 10;
            this.scene.add(sprite);
            this.words.push({ sprite, canvas, tex, age: 0, duration: 1, x: 0, active: false });
        }
    }

    private buildTargetTags() {
        for (let i = 0; i < TARGET_TAG_POOL; i++) {
            const [canvas] = makeCanvas(512, 192);
            const tex = new THREE.CanvasTexture(canvas);
            tex.colorSpace = THREE.SRGBColorSpace;
            tex.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
            const mat = new THREE.SpriteMaterial({
                map: tex,
                transparent: true,
                depthTest: false,
                depthWrite: false,
                opacity: 0,
                fog: false,
            });
            const sprite = new THREE.Sprite(mat);
            sprite.scale.set(1.78, 0.66, 1);
            sprite.visible = false;
            sprite.renderOrder = 12;
            this.scene.add(sprite);
            this.targetTags.push({ sprite, canvas, tex, midi: -1, active: false });
        }
    }

    // =========================================================================
    // PUBLIC API
    // =========================================================================

    setAtmosphere(atmosphere: AtmosphereId) {
        if (this.atmosphere === atmosphere) return;
        this.atmosphere = atmosphere;
        this.applyAtmosphereUniforms();
        const isSong = player.song !== null;
        for (const k of this.keys) {
            resolveNoteColor(
                k.color,
                this.atmosphere,
                k.midi,
                isSong ? k.activeHand : undefined,
                isSong ? 0 : this.chordShimmer,
            );
        }
        this.tagsDirty = true;
    }

    private applyAtmosphereUniforms() {
        const h = getHorizonColors(this.atmosphere);
        const spec = ATMOSPHERES[this.atmosphere];
        const hu = this.horizonMat.uniforms;
        hu.uLeftColor.value.copy(h.left);
        hu.uCenterColor.value.copy(h.center);
        hu.uRightColor.value.copy(h.right);
        hu.uCoreColor.value.copy(h.core);

        const lu = this.lacquerMat.uniforms;
        lu.uLeftColor.value.copy(h.left);
        lu.uCenterColor.value.copy(h.center);
        lu.uRightColor.value.copy(h.right);

        const au = this.ambienceMat.uniforms;
        au.uVignetteColor.value.set(spec.vignetteGlow);
        au.uBloomTint.value.set(spec.chordBloomTint);
        au.uLeftColor.value.copy(h.left);
        au.uRightColor.value.copy(h.right);
    }

    setLayout(layout: KeyboardLayout) {
        if (layout.lo === this.layout.lo && layout.hi === this.layout.hi) return;
        this.layout = layout;
        this.halfWidth = layout.whiteCount / 2;

        this.pointers.forEach(m => noteBus.noteOff(m));
        this.pointers.clear();

        this.buildChassisAndHorizon();
        this.buildKeys();
        this.tagsDirty = true;

        this.camTargets = {
            studio: this.solveCam("studio"),
            cinematic: this.solveCam("cinematic"),
            top: this.solveCam("top"),
        };
        this.syncVortexMetrics();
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
        this.tagsDirty = true;
    }

    /**
     * Laser-etched keycap typography: light weight, delicate proportions, refined tracking.
     */
    private redrawLabelAtlas() {
        const ctx = this.labelCanvas.getContext("2d")!;
        const cell = LABEL_CANVAS_SIZE / LABEL_GRID;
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
            const size = n <= 1 ? 45 : n === 2 ? 36 : n === 3 ? 28 : 22;
            ctx.font = `400 ${size}px Inter, ui-sans-serif, system-ui, sans-serif`;
            ctx.fillText(txt, cx, cy + 2);
        });
        this.labelTex.needsUpdate = true;
    }

    setLearnLabelInfo(mode: KeyLabelMode, pcLabels: Map<number, string>) {
        this.labelMode = mode;
        this.pcLabels = pcLabels;
        this.tagsDirty = true;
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

        this.vortex.dispose();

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

        this.labelTex.dispose();
        this.flareTex.dispose();
        this.haloTex.dispose();
        this.envTex.dispose();
        this.pmrem.dispose();

        this.bloomPass.dispose();
        this.outputPass.dispose();
        this.reflTarget.dispose();
        this.renderTarget.dispose();
        this.composer.dispose();

        this.scene.clear();
        this.renderer.renderLists.dispose();
        this.renderer.dispose();
        this.renderer.forceContextLoss();
        canvas.remove();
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
        // Strictly centered camera (x = 0) so keyboard & falling note columns have zero horizontal skew/shear
        cam.position.set(0, DECK_Y + p.dist * Math.sin(e), p.tz + p.dist * Math.cos(e));
        cam.lookAt(0, DECK_Y, p.tz);
        cam.updateMatrixWorld(true);
    }

    private solveCam(preset: CameraView): CamParams {
        const spec = VIEW_SPECS[preset];
        const aspect = Math.max(0.5, this.camera.aspect || 1.6);
        const effectiveFov = aspect < 1 ? Math.max(45, spec.fov + 9) : spec.fov;
        const cam = this.camera;
        const prevFov = cam.fov;
        const p: CamParams = {
            elev: spec.elev,
            fov: effectiveFov,
            dist: Math.max(36, this.halfWidth * 2.2),
            tz: -8,
        };
        const corner = new THREE.Vector3();
        const targetY = spec.elev > 68 ? -0.80 : spec.elev < 22 ? -0.885 : -0.865;
        const marginX = 0.988;

        for (let i = 0; i < 68; i++) {
            this.placeCamera(cam, p);
            corner.set(this.halfWidth + 1.38, -0.16, WHITE_L + 0.58).project(cam);
            const maxX = Math.max(0.05, corner.x);
            p.dist *= 1 + (maxX / marginX - 1) * 0.78;
            p.tz += (targetY - corner.y) * p.dist * 0.12;
        }
        cam.fov = prevFov;
        cam.updateProjectionMatrix();
        return p;
    }

    private syncVortexMetrics() {
        const w = Math.max(1, this.container.clientWidth);
        const h = Math.max(1, this.container.clientHeight);
        const drawH = h * this.pixelRatio;
        const projScale = drawH / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)));
        this.vortex.setViewportMetrics(projScale, this.pixelRatio, w, w / h, this.halfWidth);
    }

    private resize() {
        const w = Math.max(1, this.container.clientWidth);
        const h = Math.max(1, this.container.clientHeight);
        this.renderer.setPixelRatio(this.pixelRatio);
        this.renderer.setSize(w, h, false);
        this.composer.setPixelRatio(this.pixelRatio);
        this.composer.setSize(w, h);
        this.bloomPass.resolution.set(Math.max(1, Math.round(w * 0.5)), Math.max(1, Math.round(h * 0.5)));

        const reflW = Math.max(64, Math.round(w * this.pixelRatio * REFL_SCALE));
        const reflH = Math.max(64, Math.round(h * this.pixelRatio * REFL_SCALE));
        this.reflTarget.setSize(reflW, reflH);
        this.lacquerMat.uniforms.uTexelSize.value.set(1 / reflW, 1 / reflH);

        this.camera.aspect = w / h;
        this.camera.fov = w / h < 1 ? 46 : FOV;
        this.camera.updateProjectionMatrix();

        this.camTargets = {
            studio: this.solveCam("studio"),
            cinematic: this.solveCam("cinematic"),
            top: this.solveCam("top"),
        };
        if (!this.camCur) this.camCur = { ...this.camTargets[this.view] };
        this.syncVortexMetrics();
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
    // MUSICAL EVENTS & FILAMENT TRIGGERS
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
                this.chordShimmer = activeUserNotes >= 2 ? Math.min(1, (activeUserNotes - 1) * 0.34) : 0;
            }
            this.triggerImpact(midi, 0.7 + vel * 0.45, hand);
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
        resolveNoteColor(
            key.color,
            this.atmosphere,
            midi,
            hand,
            hand === undefined ? this.chordShimmer : 0,
        );
        key.flash = Math.max(key.flash, Math.min(1.1, strength));

        resolveCoreColor(this.tmpCore, key.color);
        resolveSparkColor(this.tmpSpark, key.color);
        this.vortex.spawnImpact(
            key.x,
            DECK_Y + 0.03,
            HIT_Z,
            key.black ? BLACK_W : WHITE_W,
            key.color,
            this.tmpCore,
            this.tmpSpark,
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

        const w = this.words.find(x => !x.active) ?? this.words.reduce((a, b) => (a.age > b.age ? a : b));
        const ctx = w.canvas.getContext("2d")!;
        ctx.clearRect(0, 0, 512, 128);
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = "500 52px Inter, ui-sans-serif, system-ui, sans-serif";
        const color = resolveNoteHex(this.atmosphere, midi, midi >= 60 ? 0 : 1);
        ctx.shadowColor = color;
        ctx.shadowBlur = 16;
        ctx.fillStyle = "#ffffff";
        ctx.fillText(text, 256, 66);
        w.tex.needsUpdate = true;
        w.x = Math.max(-this.halfWidth + 2, Math.min(this.halfWidth - 2, key.x));
        w.age = 0;
        w.duration = 1.0;
        w.active = true;
        w.sprite.visible = true;
    }

    // =========================================================================
    // RENDER LOOP (LOCKED 60 FPS + PLANAR LACQUER REFLECTION)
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
            this.renderLacquerReflection();
            this.composer.render();
        } catch (e) {
            console.error(e);
        }
    };

    /**
     * Renders ONLY Layer 1 (horizon line, note bars, contact flares, ascending light filaments & dust motes)
     * from a camera mirrored across `y = DECK_Y` into the low-res `reflTarget`.
     * Cost: 5 instanced/single draw calls at ~14% pixel fillrate, zero allocations.
     */
    private renderLacquerReflection() {
        const cp = this.camera.position;
        if (cp.y <= DECK_Y + 0.05) return;

        this.reflCam.fov = this.camera.fov;
        this.reflCam.aspect = this.camera.aspect;
        this.reflCam.near = this.camera.near;
        this.reflCam.far = this.camera.far;
        this.reflCam.updateProjectionMatrix();

        this.reflCam.position.set(cp.x, DECK_Y * 2 - cp.y, cp.z);
        this.reflCam.up.set(0, 1, 0);
        this.reflCam.lookAt(0, DECK_Y, this.camCur.tz);
        this.reflCam.updateMatrixWorld(true);

        this.reflViewProj.multiplyMatrices(this.reflCam.projectionMatrix, this.reflCam.matrixWorldInverse);
        this.lacquerMat.uniforms.uReflViewProj.value.copy(this.reflViewProj);

        const prevTarget = this.renderer.getRenderTarget();
        this.renderer.setRenderTarget(this.reflTarget);
        this.renderer.setClearColor(0x000000, 1);
        this.renderer.clear(true, true, false);
        this.renderer.render(this.scene, this.reflCam);
        this.renderer.setRenderTarget(prevTarget);
    }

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
        this.horizonMat.uniforms.uTime.value = now;
        this.noteBarMat.uniforms.uTime.value = now;

        player.tick();
        const song = player.song;
        if (song !== this.songRef) {
            this.songRef = song;
            this.maxDur = song ? song.notes.reduce((m, n) => Math.max(m, n.duration), 1) : 1;
            this.freeBars = [];
            this.prevSongTime = 0;
            this.prevSongActive.clear();
            this.lastRewardAt = -999;
            this.tagsDirty = true;
            for (const w of this.words) {
                w.active = false;
                w.sprite.visible = false;
            }
        }
        if (!player.learnMode || !song) {
            for (const w of this.words) {
                if (w.active) {
                    w.active = false;
                    w.sprite.visible = false;
                }
            }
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
                    fromAlpha: 0.86,
                    fromSustain: audio.sustain,
                    hand,
                });
            }
        });
        this.prevSongActive.clear();
        this.songActive.forEach((hand, midi) => this.prevSongActive.set(midi, hand));

        this.updateCamera(dt);
        this.updateKeysAndSpill(dt, now);
        this.updateHorizonFlares();
        this.updateLights();
        this.updateNotes(song, t, now);
        this.vortex.update(dt, now, this.camera.position);
        this.updateTargetTags(now);
        this.updateWords(dt);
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

        // Compute camera-perpendicular vertical waterfall basis U = (0, -Fz, Fy) anchored at (0, DECK_Y, HIT_Z).
        // Because U is orthogonal to camera forward F and camera.position.x === 0, every point along P(s) = P_hit + s * U
        // has constant view-space depth dHit — guaranteeing 100% strictly vertical screen alignment over every key column!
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

        // Right-handed prism basis: +X = key width, +Y = prism crown facing viewer (-F), +Z = leading tip (-U toward key)
        this.barRotMat.set(
            1, 0, 0, 0,
            0, -nFy, -uy, 0,
            0, -nFz, -uz, 0,
            0, 0, 0, 1,
        );
        this.barQuat.setFromRotationMatrix(this.barRotMat);

        this.noteBarMat.uniforms.uFogNear.value = dHit * 2.4;
        this.noteBarMat.uniforms.uFogFar.value = dHit * 4.0;
    }

    private collectSongState(song: Song, t: number) {
        if (player.learnMode) return;
        const ns = song.notes;
        const lo = this.firstIndex(ns, t - this.maxDur);
        const onsetCheck = player.playing && t > this.prevSongTime && t - this.prevSongTime < 0.5;
        for (let i = lo; i < ns.length; i++) {
            const n = ns[i];
            if (n.time > t) break;
            if (n.time + n.duration < t) continue;
            this.songActive.set(n.midi, n.hand);
            if (onsetCheck && n.time > this.prevSongTime) {
                this.triggerImpact(n.midi, 0.68 + n.velocity * 0.42, n.hand);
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

    /**
     * Updates damped-spring key depression, neighbor shadow pockets, dual-tone color harmony,
     * chamfered ebony neighbor light spill, and restrained horizon contact flares.
     */
    private updateKeysAndSpill(dt: number, now: number) {
        const pulse = 0.5 + 0.5 * Math.sin(now * 4.4);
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

        // Smooth harmonic chord shimmer in Free Play ("Tocar")
        const targetShimmer = !inSong && liveDownCount >= 2 ? Math.min(1, (liveDownCount - 1) * 0.32) : 0;
        this.chordShimmer += (targetShimmer - this.chordShimmer) * (1 - Math.exp(-dt * 8.0));

        for (let idx = 0; idx < keyCount; idx++) {
            const k = this.keys[idx];
            const songHand = this.songActive.get(k.midi);
            const userDown = noteBus.isDown(k.midi);
            const down = userDown || songHand !== undefined;

            let level = 0;
            if (down) {
                level = 0.9;
                if (songHand !== undefined) {
                    k.activeHand = songHand;
                } else {
                    k.activeHand = inSong ? (k.midi >= 60 ? 0 : 1) : undefined;
                }
                resolveNoteColor(
                    k.color,
                    this.atmosphere,
                    k.midi,
                    k.activeHand,
                    k.activeHand === undefined ? this.chordShimmer : 0,
                );
            } else {
                const kf = this.keyFades.get(k.midi);
                if (kf) {
                    const p = (now - kf.start) / kf.duration;
                    if (p < 1) {
                        level = kf.fromAlpha * Math.pow(1 - p, 1.65);
                    } else {
                        this.keyFades.delete(k.midi);
                    }
                }
            }

            const isTarget = !!waiting && waiting.has(k.midi);
            if (isTarget) {
                level = Math.max(level, 0.76 + 0.32 * pulse);
                const targetHand: 0 | 1 = k.activeHand ?? (k.midi >= 60 ? 0 : 1);
                resolveNoteColor(k.color, this.atmosphere, k.midi, targetHand, 0);
            }

            k.flash = Math.max(0, k.flash - dt * 4.2);
            k.level = level + k.flash * 0.36;
            if (k.level > 0.1) activeCount++;

            // Smooth damped-spring physical key depression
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

        // Smooth crowd-damping so dense stacked chords stay richly saturated without blowing out
        const crowdScale = 1.0 / Math.sqrt(Math.max(1, activeCount * 0.48));
        this.lastCrowdScale = crowdScale;

        // Subtle upward light bloom on notes & stacked chords (boosted warmly in Nocturno & Obsidiana)
        const bloomBoost = ATMOSPHERES[this.atmosphere].chordBloomBoost;
        const rawChordTarget =
            activeCount === 0
                ? 0
                : Math.min(1, (0.18 + Math.max(0, activeCount - 1) * 0.24) * bloomBoost);
        const bloomRate = rawChordTarget > this.chordBloomLevel ? 6.5 : 2.4;
        this.chordBloomLevel += (rawChordTarget - this.chordBloomLevel) * (1 - Math.exp(-dt * bloomRate));
        this.ambienceMat.uniforms.uChordEnergy.value = this.chordBloomLevel;

        // Continuous delicate silk wisps while keys are held
        for (let idx = 0; idx < keyCount; idx++) {
            const k = this.keys[idx];
            const isTarget = !!waiting && waiting.has(k.midi);
            const down = noteBus.isDown(k.midi) || this.songActive.has(k.midi);
            if ((down || isTarget) && Math.random() < dt * (isTarget ? 4.2 : 6.4) * crowdScale) {
                resolveCoreColor(this.tmpCore, k.color);
                resolveSparkColor(this.tmpSpark, k.color);
                this.vortex.spawnSustainWisp(
                    k.x,
                    DECK_Y + 0.03,
                    HIT_Z,
                    k.black ? BLACK_W : WHITE_W,
                    k.color,
                    this.tmpCore,
                    this.tmpSpark,
                    isTarget ? 0.52 : 0.7,
                    crowdScale,
                );
            }
        }

        // Neighbor-key colored light spill (chamfered ebony edges catch adjacent note glow cleanly)
        for (let i = 0; i < keyCount; i++) {
            const src = this.keys[i];
            if (src.level < 0.04) continue;
            const energy = Math.min(1.0, src.level);
            const start = Math.max(0, i - 4);
            const end = Math.min(keyCount - 1, i + 4);
            for (let j = start; j <= end; j++) {
                if (i === j) continue;
                const dst = this.keys[j];
                const dx = Math.abs(dst.x - src.x);
                if (dx > 2.0) continue;
                const falloff = Math.exp(-dx * dx * 1.32) * energy * (dst.black ? 0.52 : 0.22);
                this.spillR[j] += src.color.r * falloff;
                this.spillG[j] += src.color.g * falloff;
                this.spillB[j] += src.color.b * falloff;
                this.spillW[j] += falloff;
            }
        }

        let flareCount = 0;
        const flareColorArr = this.flareColorAttr.array as Float32Array;
        const flareCoreArr = this.flareCoreAttr.array as Float32Array;
        const flareStrArr = this.flareStrAttr.array as Float32Array;
        this.tmpQ.copy(this.camera.quaternion);

        for (let i = 0; i < keyCount; i++) {
            const k = this.keys[i];
            const isTarget = !!waiting && waiting.has(k.midi);
            const myDep = this.depressNorm[i];

            // Subtle physical shadow pocket when a key sinks below unpressed neighbors (and neighbor edge occlusion)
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
                // Also cast a subtle contact shadow onto unpressed white key when an adjacent key depresses
                const neighborDrop = 1.0 - neighborCover;
                const shadowAmt = Math.min(1, myDep * (0.45 + 0.55 * neighborCover) + neighborDrop * 0.16);
                k.mat.color.copy(WHITE_IVORY_BASE).lerp(WHITE_IVORY_SHADOW, shadowAmt);
            } else {
                k.mat.color.copy(BLACK_EBONY_BASE).lerp(BLACK_EBONY_PRESSED, myDep * 0.7);
            }

            // Controlled direct key illumination + chamfered neighbor spill
            const directWeight = isTarget
                ? (0.54 + 0.32 * pulse) * (k.black ? 0.86 : 0.54)
                : Math.min(1.0, k.level) * (k.black ? 0.72 : 0.38);

            const sw = this.spillW[i];
            const cappedSpill = sw > 0.001 ? Math.min(0.38, 0.4 * (1 - Math.exp(-sw * 1.25))) : 0;
            const sr = sw > 0.001 ? (this.spillR[i] / sw) * cappedSpill : 0;
            const sg = sw > 0.001 ? (this.spillG[i] / sw) * cappedSpill : 0;
            const sb = sw > 0.001 ? (this.spillB[i] / sw) * cappedSpill : 0;

            const er = k.color.r * directWeight + sr;
            const eg = k.color.g * directWeight + sg;
            const eb = k.color.b * directWeight + sb;
            const maxE = Math.max(er, eg, eb);
            const capE = k.black ? 0.82 : 0.56;

            if (maxE > 0.003) {
                k.mat.emissive.setRGB(er / maxE, eg / maxE, eb / maxE);
                k.mat.emissiveIntensity = Math.min(capE, maxE);
            } else if (k.mat.emissiveIntensity !== 0) {
                k.mat.emissiveIntensity = 0;
            }

            // Restrained localized contact flare at the horizon
            const rawFlare = (k.flash * 0.58 + Math.min(0.82, k.level) * (isTarget ? 0.42 : 0.24)) * crowdScale;
            if (rawFlare > 0.04 && flareCount < MAX_FLARES) {
                const szX = (k.black ? 1.32 : 1.68) + rawFlare * 0.85;
                const szY = 0.38 + rawFlare * 0.36;
                this.tmpP.set(k.x, DECK_Y + 0.11, HIT_Z);
                this.tmpS.set(szX, szY, 1);
                this.tmpM.compose(this.tmpP, this.tmpQ, this.tmpS);
                this.flareMesh.setMatrixAt(flareCount, this.tmpM);

                resolveCoreColor(this.tmpCore, k.color);
                const f3 = flareCount * 3;
                flareColorArr[f3] = k.color.r;
                flareColorArr[f3 + 1] = k.color.g;
                flareColorArr[f3 + 2] = k.color.b;
                flareCoreArr[f3] = this.tmpCore.r;
                flareCoreArr[f3 + 1] = this.tmpCore.g;
                flareCoreArr[f3 + 2] = this.tmpCore.b;
                flareStrArr[flareCount] = Math.min(0.78, rawFlare);
                flareCount++;
            }
        }

        this.flareMesh.count = flareCount;
        this.flareMesh.instanceMatrix.needsUpdate = true;
        this.flareColorAttr.needsUpdate = true;
        this.flareCoreAttr.needsUpdate = true;
        this.flareStrAttr.needsUpdate = true;
    }

    private updateHorizonFlares() {
        this.flareAccumR.fill(0);
        this.flareAccumG.fill(0);
        this.flareAccumB.fill(0);
        this.flareAccumA.fill(0);

        for (let i = 0; i < this.keys.length; i++) {
            const k = this.keys[i];
            if (k.level < 0.03) continue;
            const surge = Math.min(1.0, k.level * 0.58 + k.flash * 0.62);
            const center = k.xNorm * (FLARE_TEX_WIDTH - 1);
            const radius = 3.0 + surge * 1.3;
            const lo = Math.max(0, Math.floor(center - radius));
            const hi = Math.min(FLARE_TEX_WIDTH - 1, Math.ceil(center + radius));
            for (let tx = lo; tx <= hi; tx++) {
                const d = (tx - center) / (radius * 0.45);
                const w = Math.exp(-d * d) * surge;
                this.flareAccumR[tx] += k.color.r * w;
                this.flareAccumG[tx] += k.color.g * w;
                this.flareAccumB[tx] += k.color.b * w;
                this.flareAccumA[tx] += w;
            }
        }

        for (let tx = 0; tx < FLARE_TEX_WIDTH; tx++) {
            const sumW = this.flareAccumA[tx];
            const o = tx * 4;
            if (sumW > 0.002) {
                const nr = this.flareAccumR[tx] / sumW;
                const ng = this.flareAccumG[tx] / sumW;
                const nb = this.flareAccumB[tx] / sumW;
                const a = 1.0 - Math.exp(-sumW * 0.88);
                this.flareData[o] = Math.min(255, Math.round(nr * 255));
                this.flareData[o + 1] = Math.min(255, Math.round(ng * 255));
                this.flareData[o + 2] = Math.min(255, Math.round(nb * 255));
                this.flareData[o + 3] = Math.min(255, Math.round(a * 255));
            } else {
                this.flareData[o] = 0;
                this.flareData[o + 1] = 0;
                this.flareData[o + 2] = 0;
                this.flareData[o + 3] = 0;
            }
        }
        this.flareTex.needsUpdate = true;
    }

    private updateLights() {
        const order = this.lightOrder;
        order.length = 0;
        for (const k of this.keys) if (k.level > 0.05) order.push(k);
        order.sort((a, b) => b.level - a.level);

        const intensityScale = 3.4 * this.lastCrowdScale;
        for (let i = 0; i < LIGHT_POOL; i++) {
            const l = this.lights[i];
            const k = order[i];
            if (!k) {
                l.intensity = 0;
                continue;
            }
            l.position.set(k.x, DECK_Y + 0.85, 0.72);
            l.color.copy(k.color);
            l.intensity = Math.min(1.0, k.level) * intensityScale;
        }
    }

    /**
     * Places a 3D prism note bar along the strictly vertical waterfall track P(s) = (x, DECK_Y, HIT_Z) + s * U.
     * `sLow` (>= 0) is the end closer to the keyboard; `sHigh` (> sLow) is the upper end toward top of screen.
     */
    private pushNoteBar(
        i: number,
        x: number,
        sLow: number,
        sHigh: number,
        black: boolean,
        color: THREE.Color,
        active: boolean,
        fade: number,
        seed: number,
    ) {
        const len = Math.max(0.16, sHigh - sLow);
        const sMid = (sLow + sHigh) * 0.5;
        // Sleek prism widths matched cleanly to key columns
        const w = black ? 0.42 : 0.68;
        const crownOffset = NOTE_H * 0.5 + 0.025;

        const baseY = DECK_Y + 0.03 + sMid * this.trackUy;
        const baseZ = HIT_Z + sMid * this.trackUz;

        this.tmpP.set(
            x,
            baseY - this.trackFy * crownOffset,
            baseZ - this.trackFz * crownOffset,
        );
        this.tmpS.set(w, NOTE_H, len);
        this.tmpM.compose(this.tmpP, this.barQuat, this.tmpS);
        this.noteBarMesh.setMatrixAt(i, this.tmpM);

        resolveCoreColor(this.tmpC1, color);
        const i3 = i * 3;
        const colArr = this.noteColorAttr.array as Float32Array;
        const coreArr = this.noteCoreAttr.array as Float32Array;
        const metaArr = this.noteMetaAttr.array as Float32Array;

        colArr[i3] = color.r;
        colArr[i3 + 1] = color.g;
        colArr[i3 + 2] = color.b;

        coreArr[i3] = this.tmpC1.r;
        coreArr[i3 + 1] = this.tmpC1.g;
        coreArr[i3 + 2] = this.tmpC1.b;

        const i4 = i * 4;
        metaArr[i4] = active ? 0.82 : 0.0;
        metaArr[i4 + 1] = fade;
        metaArr[i4 + 2] = seed;
        metaArr[i4 + 3] = len;

        // Subtle colored halo nestled right behind each prism bar on the waterfall plane
        this.tmpP.set(
            x,
            baseY - this.trackFy * 0.008,
            baseZ - this.trackFz * 0.008,
        );
        this.tmpS.set(w * 2.1, 1, len + 0.75);
        this.tmpM.compose(this.tmpP, this.barQuat, this.tmpS);
        this.haloMesh.setMatrixAt(i, this.tmpM);
        this.tmpC3.copy(color).multiplyScalar((active ? 0.24 : 0.1) * fade);
        this.haloMesh.setColorAt(i, this.tmpC3);
    }

    private updateNotes(song: Song | null, t: number, now: number) {
        let n = 0;
        const topS = this.trackTopS;
        const maxS = topS * 1.06;
        const songSpeed = topS / SONG_LOOKAHEAD_SEC;
        const freeSpeed = topS / FREE_RISE_SEC;
        this.noteBarMat.uniforms.uFlowDir.value = song ? 1.0 : -1.0;

        if (song) {
            const ns = song.notes;
            const lo = this.firstIndex(ns, t - this.maxDur);
            const ahead = SONG_LOOKAHEAD_SEC * 1.08;
            const waiting = player.learnMode ? player.waitingFor : null;

            for (let i = lo; i < ns.length && n < MAX_NOTES; i++) {
                const note = ns[i];
                if (note.time > t + ahead) break;
                const end = note.time + note.duration;
                if (end < t) continue;
                const key = this.keyByMidi.get(note.midi);
                if (!key) continue;

                const isWaiting = !!waiting && waiting.has(note.midi) && Math.abs(note.time - t) < 0.08;
                const active = (note.time <= t && end > t) || isWaiting;
                const sLow = Math.max(0, (note.time - t) * songSpeed);
                const sHigh = Math.min(maxS + 0.8, Math.max(sLow + 0.16, (end - t) * songSpeed));
                if (sLow >= maxS) continue;

                const fade = smooth(maxS, topS * 0.84, sLow);
                resolveNoteColor(this.tmpC2, this.atmosphere, note.midi, note.hand, 0);
                const seed = (note.midi * 0.137 + note.time * 0.29) % 1;
                this.pushNoteBar(n++, key.x, sLow, sHigh, key.black, this.tmpC2, active, fade, seed);
            }
        } else {
            const keep: FreeBar[] = [];
            for (const b of this.freeBars) {
                const sLow = b.end === null ? 0 : (now - b.end) * freeSpeed;
                if (sLow > maxS + 0.5) continue;
                keep.push(b);
                if (n >= MAX_NOTES) continue;
                const key = this.keyByMidi.get(b.midi);
                if (!key) continue;

                const sHigh = Math.min(maxS + 0.8, Math.max(sLow + 0.16, (now - b.start) * freeSpeed));
                const fade = smooth(maxS, topS * 0.78, sLow);
                resolveNoteColor(this.tmpC2, this.atmosphere, b.midi, undefined, this.chordShimmer);
                const seed = (b.midi * 0.173 + b.start * 0.31) % 1;
                this.pushNoteBar(n++, key.x, sLow, sHigh, key.black, this.tmpC2, b.end === null, fade, seed);
            }
            this.freeBars = keep.length > 500 ? keep.slice(-500) : keep;
        }

        this.noteBarMesh.count = n;
        this.noteBarMesh.instanceMatrix.needsUpdate = true;
        this.noteColorAttr.needsUpdate = true;
        this.noteCoreAttr.needsUpdate = true;
        this.noteMetaAttr.needsUpdate = true;

        this.haloMesh.count = n;
        this.haloMesh.instanceMatrix.needsUpdate = true;
        if (this.haloMesh.instanceColor) this.haloMesh.instanceColor.needsUpdate = true;
    }

    // =========================================================================
    // LEARN MODE FLOATING TAGS & REWARD WORDS
    // =========================================================================

    private drawTargetTag(tag: TargetTag, midi: number) {
        const ctx = tag.canvas.getContext("2d")!;
        const W = 512;
        const H = 192;
        const hand: 0 | 1 = midi >= 60 ? 0 : 1;
        const color = resolveNoteHex(this.atmosphere, midi, hand);
        const pc = this.pcLabels.get(midi);
        const letters = noteName(midi, "letters", true);
        const solfege = noteName(midi, "solfege", true);

        let primary: string;
        let secondary: string;
        if (this.labelMode === "solfege") {
            primary = solfege;
            secondary = pc ?? letters;
        } else if (this.labelMode === "letters" || this.labelMode === "off") {
            primary = letters;
            secondary = pc ?? "";
        } else {
            primary = pc ?? letters;
            secondary = letters;
        }

        ctx.clearRect(0, 0, W, H);
        const pad = 12;
        const r = 26;
        ctx.beginPath();
        ctx.roundRect(pad, pad, W - pad * 2, H - pad * 2, r);
        ctx.fillStyle = "rgba(10, 10, 14, 0.86)";
        ctx.fill();
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = color;
        ctx.shadowColor = color;
        ctx.shadowBlur = 14;
        ctx.stroke();
        ctx.shadowBlur = 0;

        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const n = primary.length;
        const size = n <= 1 ? 88 : n === 2 ? 74 : n === 3 ? 56 : 44;
        const mainY = secondary ? 78 : 98;
        ctx.font = `600 ${size}px Inter, ui-sans-serif, system-ui, sans-serif`;
        ctx.fillStyle = "#ffffff";
        ctx.fillText(primary, W / 2, mainY);
        if (secondary) {
            ctx.font = "500 36px Inter, ui-sans-serif, system-ui, sans-serif";
            ctx.fillStyle = color;
            ctx.fillText(secondary, W / 2, 144);
        }
        tag.tex.needsUpdate = true;
    }

    private updateTargetTags(now: number) {
        const waiting = player.learnMode && player.song ? player.waitingFor : null;
        const count = waiting ? waiting.size : 0;
        let changed = this.tagsDirty;
        if (count !== this.activeTargets.length) changed = true;
        else if (waiting && count > 0) {
            let idx = 0;
            for (const m of waiting) {
                if (this.activeTargets[idx] !== m) {
                    changed = true;
                    break;
                }
                idx++;
            }
        }
        if (changed) {
            this.tagsDirty = false;
            this.activeTargets = waiting && count ? Array.from(waiting) : [];
            for (const t of this.targetTags) {
                t.active = false;
                t.midi = -1;
                t.sprite.visible = false;
                (t.sprite.material as THREE.SpriteMaterial).opacity = 0;
            }
            const limit = Math.min(this.activeTargets.length, this.targetTags.length);
            for (let i = 0; i < limit; i++) {
                const midi = this.activeTargets[i];
                const tag = this.targetTags[i];
                tag.active = true;
                tag.midi = midi;
                tag.sprite.visible = true;
                this.drawTargetTag(tag, midi);
            }
        }
        if (!this.activeTargets.length) return;
        const pulse = 0.5 + 0.5 * Math.sin(now * 4.8);
        for (let i = 0; i < this.targetTags.length; i++) {
            const tag = this.targetTags[i];
            if (!tag.active) continue;
            const key = this.keyByMidi.get(tag.midi);
            if (!key) {
                tag.sprite.visible = false;
                continue;
            }
            const bob = Math.sin(now * 2.8 + i * 1.6) * 0.025;
            const stagger = this.activeTargets.length > 1 ? (i % 2) * 0.54 + Math.floor(i / 2) * 0.38 : 0;
            const y = (key.black ? 2.0 : 1.54) + stagger + bob;
            const z = key.black ? BLACK_L * 0.72 : WHITE_L * 0.76;
            tag.sprite.position.set(key.x, y, z);
            const sc = 1 + 0.02 * pulse;
            tag.sprite.scale.set(1.78 * sc, 0.66 * sc, 1);
            (tag.sprite.material as THREE.SpriteMaterial).opacity = 0.9 + 0.08 * pulse;
        }
    }

    private updateWords(dt: number) {
        for (const w of this.words) {
            if (!w.active) continue;
            w.age += dt;
            const p = w.age / w.duration;
            if (p >= 1) {
                w.active = false;
                w.sprite.visible = false;
                continue;
            }
            const ease = 1 - Math.pow(1 - p, 2.2);
            w.sprite.position.set(w.x, DECK_Y + 1.65 + ease * 1.1, HIT_Z - 0.6);
            const a = p < 0.14 ? p / 0.14 : p < 0.5 ? 1 : Math.pow(1 - (p - 0.5) / 0.5, 1.45);
            (w.sprite.material as THREE.SpriteMaterial).opacity = a;
        }
    }
}

import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { audio } from "../audio/engine";
import { notes as noteBus } from "../input/noteBus";
import type { KeyLabelMode } from "../lib/keymap";
import { noteName, type KeyboardLayout } from "../lib/notes";
import { player } from "../player/player";
import type { Song, SongNote } from "../player/song";
import { noteColor, type CameraView } from "./themes";

// ---------------------------------------------------------------------------
// Dimensiones físicas (1 unidad = paso de una tecla blanca ≈ 2.3 cm)
// ---------------------------------------------------------------------------
const WHITE_W = 0.92;
const WHITE_L = 6.2;
const WHITE_H = 0.85;
const BLACK_W = 0.56;
const BLACK_L = 4.0;
const BLACK_H = 0.62;
const BLACK_Y = WHITE_H - 0.12;
const PRESS_ANGLE_WHITE = 0.085;
const PRESS_ANGLE_BLACK = 0.09;

const DECK_Y = 1.0; // altura de referencia de la pista de notas
const HIT_Z = -0.55; // línea de impacto justo detrás del fieltro
const TRACK_L = 40; // longitud visible de la pista
const SONG_SPEED = 9; // unidades/seg (canción .mid / Modo Aprender)
const FREE_SPEED = 7; // unidades/seg (modo libre, notas que emergen)
const NOTE_H = 0.26;

const MAX_NOTES = 640;
const MAX_SPARKS = 600;
const LIGHT_POOL = 6;
const WORD_POOL = 3;
const TARGET_TAG_POOL = 12;

const RELEASE_FADE_SEC = 0.28;
const SUSTAIN_DECAY_SEC = 1.48;
const REWARD_COOLDOWN_SEC = 3.6;
const REWARD_WORDS = ["¡Bien!", "¡Wow!", "¡Perfecto!"] as const;

const VIEW_ELEV: Record<CameraView, number> = { studio: 36, low: 22, top: 82 };
const FOV = 34;

interface Key3D {
    midi: number;
    black: boolean;
    x: number;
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
}

interface Ribbon {
    midi: number;
    start: number;
    end: number | null;
}

interface KeyFade {
    start: number;
    duration: number;
    fromAlpha: number;
    fromSustain: boolean;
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

/** Textura suave tipo "rectángulo difuso" para halos bajo las notas. */
function makeSoftBarTexture(): THREE.CanvasTexture {
    const W = 64;
    const H = 256;
    const [c, ctx] = makeCanvas(W, H);
    const img = ctx.createImageData(W, H);
    for (let y = 0; y < H; y++) {
        const v = y / (H - 1);
        const sy = smooth(0, 0.18, v) * smooth(1, 0.82, v);
        for (let x = 0; x < W; x++) {
            const u = (x / (W - 1)) * 2 - 1;
            const sx = Math.exp(-u * u * 4.2);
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

function makeRadialTexture(): THREE.CanvasTexture {
    const S = 128;
    const [c, ctx] = makeCanvas(S, S);
    const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.25, "rgba(255,255,255,0.55)");
    g.addColorStop(0.6, "rgba(255,255,255,0.14)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
}

function makeSoftHorizonTexture(): THREE.CanvasTexture {
    const W = 8;
    const H = 64;
    const [canvas, ctx] = makeCanvas(W, H);
    const image = ctx.createImageData(W, H);
    for (let y = 0; y < H; y++) {
        const v = y / (H - 1);
        const alpha = Math.exp(-Math.pow((v - 0.5) / 0.28, 2)) * 150;
        for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4;
            image.data[i] = 255;
            image.data[i + 1] = 255;
            image.data[i + 2] = 255;
            image.data[i + 3] = Math.round(alpha);
        }
    }
    ctx.putImageData(image, 0, 0);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
}

const MIST_VERTEX_SHADER = /* glsl */ `
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.999, 1.0);
}
`;

const MIST_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform float uAspect;
uniform vec3 uNoteColor;
uniform float uNoteMix;
varying vec2 vUv;

float hash(vec2 p) {
    p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
    return fract(sin(p.x + p.y) * 43758.5453);
}

float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
        mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
        mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
        f.y
    );
}

float fbm(vec2 p) {
    float value = 0.0;
    float amplitude = 0.5;
    mat2 rotation = mat2(1.6, 1.2, -1.2, 1.6);
    for (int octave = 0; octave < 4; octave++) {
        value += amplitude * noise(p);
        p = rotation * p + vec2(17.3, 9.2);
        amplitude *= 0.5;
    }
    return value;
}

void main() {
    float time = uTime * 0.035;
    vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0) * 2.2;
    vec2 warp = vec2(
        fbm(p * 0.72 + vec2(time * 0.55, -time * 0.22)),
        fbm(p * 0.72 + vec2(8.7 - time * 0.18, 3.4 + time * 0.38))
    );
    float field = fbm(p * 1.28 + warp * 1.7 + vec2(-time * 0.16, time * 0.11));
    float clouds = smoothstep(0.45, 0.70, field);

    vec2 edge = min(vUv, 1.0 - vUv);
    float vignette = smoothstep(0.0, 0.13, edge.x) * smoothstep(0.0, 0.11, edge.y);
    float pianoHorizon = exp(-pow((vUv.y - 0.28) / 0.15, 2.0));
    float alpha = (clouds * 0.14 + clouds * pianoHorizon * 0.025) * vignette;
    vec3 pearl = vec3(0.78, 0.82, 0.88);
    pearl = mix(pearl, uNoteColor, uNoteMix * pianoHorizon * 0.14);

    gl_FragColor = vec4(pearl, min(alpha, 0.17));
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
}
`;

/** Parchea MeshStandardMaterial para que el emissive se module por instanceColor. */
function patchInstancedEmissive(mat: THREE.MeshStandardMaterial) {
    mat.onBeforeCompile = shader => {
        shader.fragmentShader = shader.fragmentShader.replace(
            "vec3 totalEmissiveRadiance = emissive;",
            "#ifdef USE_COLOR\n vec3 totalEmissiveRadiance = emissive * vColor.rgb;\n#else\n vec3 totalEmissiveRadiance = emissive;\n#endif",
        );
    };
    mat.customProgramCacheKey = () => "lumi-instanced-emissive";
}

/**
 * Escena 3D de LumiKeys: piano lacado de 61 teclas, pista de notas en perspectiva,
 * iluminación reactiva y micro-chispas. Totalmente desacoplada del ciclo de React.
 */
export class Piano3DScene {
    onTime: ((t: number) => void) | null = null;

    /** FPS medidos (media móvil). */
    fps = 60;

    private container: HTMLElement;
    private renderer: THREE.WebGLRenderer;
    private scene = new THREE.Scene();
    private camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 400);
    private raycaster = new THREE.Raycaster();
    private pmrem: THREE.PMREMGenerator;
    private envTex: THREE.Texture;

    private layout: KeyboardLayout;
    private noteColors = new Map<number, THREE.Color>();
    private keys: Key3D[] = [];
    private keyByMidi = new Map<number, Key3D>();
    private keyMeshes: THREE.Mesh[] = [];
    private halfWidth: number;

    // Etiquetas sobre teclas (atlas 8x8: 61 celdas para las 61 teclas)
    private labelCanvas: HTMLCanvasElement;
    private labelTex: THREE.CanvasTexture;
    private labelMat: THREE.MeshBasicMaterial;
    private blackLabelMat: THREE.MeshBasicMaterial;
    private labelOrder: number[] = [];
    private labelMode: KeyLabelMode = "pc";
    private pcLabels = new Map<number, string>();

    // Etiquetas flotantes de objetivo (Modo Aprender)
    private targetTags: TargetTag[] = [];
    private activeTargets: number[] = [];
    private tagsDirty = true;

    // Notas instanciadas
    private shell!: THREE.InstancedMesh;
    private core!: THREE.InstancedMesh;
    private halo!: THREE.InstancedMesh;
    private keyHalo!: THREE.InstancedMesh;
    private hitLineMat!: THREE.MeshBasicMaterial;
    private mistMat!: THREE.ShaderMaterial;

    // Luces dinámicas reciclables
    private lights: THREE.PointLight[] = [];

    // Chispas
    private sparkGeo!: THREE.BufferGeometry;
    private sparkMat!: THREE.ShaderMaterial;
    private sp = {
        x: new Float32Array(MAX_SPARKS),
        y: new Float32Array(MAX_SPARKS),
        z: new Float32Array(MAX_SPARKS),
        cx: new Float32Array(MAX_SPARKS),
        cz: new Float32Array(MAX_SPARKS),
        ang: new Float32Array(MAX_SPARKS),
        angVel: new Float32Array(MAX_SPARKS),
        rad: new Float32Array(MAX_SPARKS),
        radVel: new Float32Array(MAX_SPARKS),
        vy: new Float32Array(MAX_SPARKS),
        age: new Float32Array(MAX_SPARKS),
        life: new Float32Array(MAX_SPARKS),
        cr: new Float32Array(MAX_SPARKS),
        cg: new Float32Array(MAX_SPARKS),
        cb: new Float32Array(MAX_SPARKS),
    };
    private sparkCursor = 0;

    // Palabras del Modo Aprender
    private words: Word[] = [];
    private lastRewardAt = -999;
    private lastRewardWord = "";

    // Estado musical
    private ribbons: Ribbon[] = [];
    private keyFades = new Map<number, KeyFade>();
    private prevSongActive = new Set<number>();
    private songActive = new Set<number>();
    private prevSustain = audio.sustain;
    private prevSongTime = 0;
    private songRef: Song | null = null;
    private maxDur = 1;

    // Cámara
    private view: CameraView;
    private camCur: CamParams;
    private camTargets: Record<CameraView, CamParams>;

    // Bucle
    private raf = 0;
    private lastFrame = performance.now();
    private ro: ResizeObserver;
    private unsubNotes: () => void;
    private pointers = new Map<number, number>();
    private pixelRatio: number;
    private slowFrames = 0;
    private disposed = false;

    // Temporales reutilizables (cero asignaciones por frame)
    private tmpM = new THREE.Matrix4();
    private tmpQ = new THREE.Quaternion();
    private tmpP = new THREE.Vector3();
    private tmpS = new THREE.Vector3();
    private tmpC = new THREE.Color();
    private tmpC2 = new THREE.Color();
    private ndc = new THREE.Vector2();
    private black = new THREE.Color(0, 0, 0);
    private lightOrder: Key3D[] = [];

    constructor(
        container: HTMLElement,
        layout: KeyboardLayout,
        opts: { view?: CameraView; showLabels?: boolean; labels?: Map<number, string> } = {},
    ) {
        this.container = container;
        this.layout = layout;
        this.view = opts.view ?? "studio";
        this.halfWidth = layout.whiteCount / 2;

        this.renderer = new THREE.WebGLRenderer({
            antialias: true,
            powerPreference: "high-performance",
            alpha: false,
            stencil: false,
        });
        this.pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
        this.renderer.setPixelRatio(this.pixelRatio);
        this.renderer.outputColorSpace = THREE.SRGBColorSpace;
        this.renderer.toneMapping = THREE.NeutralToneMapping;
        this.renderer.toneMappingExposure = 1.0;
        this.renderer.setClearColor(0x000000, 1);
        const canvas = this.renderer.domElement;
        canvas.style.display = "block";
        canvas.style.width = "100%";
        canvas.style.height = "100%";
        canvas.style.touchAction = "none";
        container.appendChild(canvas);

        this.scene.background = new THREE.Color(0x000000);
        this.scene.fog = new THREE.Fog(0x000000, 40, 90);
        this.buildAtmosphere();

        // Entorno de estudio para reflejos especulares del lacado
        this.pmrem = new THREE.PMREMGenerator(this.renderer);
        const room = new RoomEnvironment();
        this.envTex = this.pmrem.fromScene(room, 0.04).texture;
        room.traverse(o => {
            const m = o as THREE.Mesh;
            if (m.isMesh) {
                m.geometry.dispose();
                (m.material as THREE.Material).dispose();
            }
        });
        this.scene.environment = this.envTex;
        this.scene.environmentIntensity = 0.22;

        [this.labelCanvas] = makeCanvas(1024, 1024);
        this.labelTex = new THREE.CanvasTexture(this.labelCanvas);
        this.labelTex.colorSpace = THREE.SRGBColorSpace;
        this.labelTex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
        this.labelMat = new THREE.MeshBasicMaterial({
            map: this.labelTex,
            color: 0x1a1d24,
            transparent: true,
            opacity: 0.5,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2,
        });
        this.blackLabelMat = new THREE.MeshBasicMaterial({
            map: this.labelTex,
            color: 0xcbd5e1,
            transparent: true,
            opacity: 0.7,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -2,
            polygonOffsetUnits: -2,
        });

        this.buildLights();
        this.buildChassis();
        this.buildKeys();
        this.buildNotes();
        this.buildSparks();
        this.buildWords();
        this.buildTargetTags();
        if (opts.labels) this.setLabels(opts.labels);
        this.setLabelsVisible(opts.showLabels ?? true);

        this.camTargets = { studio: this.solveCam(36), low: this.solveCam(22), top: this.solveCam(82) };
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
    // CONSTRUCCIÓN
    // =========================================================================

    private buildLights() {
        this.scene.add(new THREE.HemisphereLight(0xdfe6ff, 0x050506, 0.42));

        // Luz principal desplazada a la izquierda para evitar el óvalo especular en la tapa derecha
        const key = new THREE.DirectionalLight(0xfff3e6, 1.42);
        key.position.set(-11, 18, 12);
        this.scene.add(key);

        const fill = new THREE.DirectionalLight(0xcfdcff, 0.24);
        fill.position.set(9, 5, 10);
        this.scene.add(fill);

        const rim = new THREE.DirectionalLight(0xbfd4ff, 0.42);
        rim.position.set(2, 9, -15);
        this.scene.add(rim);

        for (let i = 0; i < LIGHT_POOL; i++) {
            const l = new THREE.PointLight(0xffffff, 0, 9, 2);
            l.position.set(0, 2, 0.8);
            this.lights.push(l);
            this.scene.add(l);
        }
    }

    private buildAtmosphere() {
        this.mistMat = new THREE.ShaderMaterial({
            uniforms: {
                uTime: { value: 0 },
                uAspect: { value: this.camera.aspect },
                uNoteColor: { value: new THREE.Color(0xffffff) },
                uNoteMix: { value: 0 },
            },
            vertexShader: MIST_VERTEX_SHADER,
            fragmentShader: MIST_FRAGMENT_SHADER,
            transparent: true,
            depthTest: true,
            depthWrite: false,
            fog: false,
            side: THREE.DoubleSide,
        });
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mistMat);
        mesh.renderOrder = -100;
        mesh.frustumCulled = false;
        this.scene.add(mesh);
    }

    private lacquer() {
        return new THREE.MeshStandardMaterial({ color: 0x080809, roughness: 0.82, metalness: 0 });
    }

    private buildChassis() {
        const hw = this.halfWidth;
        const lac = this.lacquer();

        // Listón trasero compacto pegado al fieltro
        const lip = new THREE.Mesh(new RoundedBoxGeometry(hw * 2 + 3.4, 0.5, 0.6, 3, 0.12), lac);
        lip.position.set(0, DECK_Y - 0.22, -0.55);
        this.scene.add(lip);

        // Tira de fieltro burdeos oscuro detrás de las teclas
        const felt = new THREE.Mesh(
            new THREE.BoxGeometry(hw * 2 + 0.2, 0.42, 0.24),
            new THREE.MeshStandardMaterial({ color: 0x3b0a12, roughness: 0.96, metalness: 0 }),
        );
        felt.position.set(0, WHITE_H + 0.02, -0.14);
        this.scene.add(felt);

        // Lecho de teclas (visible en las rendijas)
        const bed = new THREE.Mesh(
            new THREE.BoxGeometry(hw * 2 + 0.4, 0.4, WHITE_L + 0.6),
            new THREE.MeshStandardMaterial({ color: 0x060607, roughness: 0.85, metalness: 0 }),
        );
        bed.position.set(0, -0.22, WHITE_L / 2);
        this.scene.add(bed);

        // Mejillas laterales biseladas
        const cheekGeo = new RoundedBoxGeometry(1.5, 2.3, WHITE_L + 3.4, 4, 0.2);
        for (const s of [-1, 1]) {
            const cheek = new THREE.Mesh(cheekGeo, lac);
            cheek.position.set(s * (hw + 0.82), 0.0, (WHITE_L + 0.9 - 2.5) / 2);
            this.scene.add(cheek);
        }

        // Listón frontal (key slip)
        const slip = new THREE.Mesh(new RoundedBoxGeometry(hw * 2 + 3.1, 0.8, 0.55, 3, 0.14), lac);
        slip.position.set(0, -0.12, WHITE_L + 0.36);
        this.scene.add(slip);

        // Cuerpo inferior del mueble
        const body = new THREE.Mesh(new RoundedBoxGeometry(hw * 2 + 3.4, 2.6, WHITE_L + 4.2, 3, 0.22), lac);
        body.position.set(0, -1.7, (WHITE_L + 0.75 - 3.45) / 2);
        this.scene.add(body);

        // Línea de horizonte difusa sobre el borde trasero de las teclas
        this.hitLineMat = new THREE.MeshBasicMaterial({
            color: 0xffffff,
            map: makeSoftHorizonTexture(),
            transparent: true,
            opacity: 0.22,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
        });
        const hit = new THREE.Mesh(new THREE.PlaneGeometry(hw * 2, 0.05), this.hitLineMat);
        hit.rotation.x = -Math.PI / 2;
        hit.position.set(0, DECK_Y + 0.004, HIT_Z);
        hit.renderOrder = 1;
        this.scene.add(hit);
    }

    private whiteKeyGeometry(cutL: number, cutR: number, cache: Map<string, THREE.BufferGeometry>) {
        const id = `${cutL.toFixed(3)}|${cutR.toFixed(3)}`;
        const hit = cache.get(id);
        if (hit) return hit;
        const bs = 0.024;
        const bt = 0.03;
        const hw = WHITE_W / 2 - bs;
        const l = Math.max(-hw, cutL + bs);
        const r = Math.min(hw, cutR - bs);
        const zc = BLACK_L + 0.08;
        const z0 = bs;
        const z1 = WHITE_L - bs;
        // Contorno en (x, -z)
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
            bevelEnabled: true,
            bevelThickness: bt,
            bevelSize: bs,
            bevelSegments: 2,
            curveSegments: 1,
        });
        g.rotateX(-Math.PI / 2);
        g.translate(0, bt, 0);
        g.computeBoundingSphere();
        cache.set(id, g);
        return g;
    }

    private blackKeyGeometry() {
        const bs = 0.035;
        const bt = 0.035;
        const bw = BLACK_W / 2 - bs;
        const tw = BLACK_W * 0.36 - bs;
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
        // Cara frontal inclinada (como en un piano real)
        const pos = g.attributes.position as THREE.BufferAttribute;
        const front = BLACK_L - bt - 1e-4;
        for (let i = 0; i < pos.count; i++) {
            const z = pos.getZ(i);
            if (z >= front) pos.setZ(i, z - (0.32 * Math.max(0, pos.getY(i))) / BLACK_H);
        }
        g.computeVertexNormals();
        g.computeBoundingSphere();
        return g;
    }

    private buildKeys() {
        const { layout } = this;
        const N = layout.whiteCount;
        const hw = this.halfWidth;
        const cache = new Map<string, THREE.BufferGeometry>();
        const blackGeo = this.blackKeyGeometry();
        const whiteBase = new THREE.MeshStandardMaterial({ color: 0xe2e5ec, roughness: 0.35, metalness: 0 });
        const blackBase = new THREE.MeshStandardMaterial({ color: 0x141519, roughness: 0.45, metalness: 0.05 });
        const centerOf = (m: number) => {
            const k = layout.byMidi.get(m);
            return k ? (k.x + k.w / 2) * N - hw : null;
        };

        let cellIdx = 0;
        const applyCellUV = (geo: THREE.PlaneGeometry, cell: number) => {
            const cx = cell % 8;
            const cy = Math.floor(cell / 8);
            const uv = geo.attributes.uv as THREE.BufferAttribute;
            for (let i = 0; i < uv.count; i++) {
                uv.setXY(i, (cx + uv.getX(i)) / 8, 1 - (cy + 1 - uv.getY(i)) / 8);
            }
        };
        for (const k of layout.keys) {
            const x = (k.x + k.w / 2) * N - hw;
            const group = new THREE.Group();
            let mesh: THREE.Mesh;
            let mat: THREE.MeshStandardMaterial;
            let label: THREE.Mesh | null = null;
            const cell = cellIdx++;
            if (k.black) {
                mat = blackBase.clone();
                mesh = new THREE.Mesh(blackGeo, mat);
                group.position.set(x, BLACK_Y, 0);

                // Etiqueta clara sobre la cara superior de la tecla negra
                const lg = new THREE.PlaneGeometry(0.3, 0.3);
                applyCellUV(lg, cell);
                lg.rotateX(-Math.PI / 2);
                label = new THREE.Mesh(lg, this.blackLabelMat);
                label.position.set(0, BLACK_H + 0.006, BLACK_L - 0.65);
                label.renderOrder = 2;
                group.add(label);
            } else {
                const lb = layout.byMidi.get(k.midi - 1);
                const rb = layout.byMidi.get(k.midi + 1);
                const half = (k.w * N) / 2;
                let cutL = -half;
                let cutR = half;
                if (lb?.black) cutL = (centerOf(lb.midi) ?? 0) + (lb.w * N) / 2 + 0.05 - x;
                if (rb?.black) cutR = (centerOf(rb.midi) ?? 0) - (rb.w * N) / 2 - 0.05 - x;
                mat = whiteBase.clone();
                mesh = new THREE.Mesh(this.whiteKeyGeometry(cutL, cutR, cache), mat);
                group.position.set(x, 0, 0);

                // Etiqueta en la cara superior frontal (celda del atlas = índice de tecla)
                const lg = new THREE.PlaneGeometry(0.5, 0.5);
                applyCellUV(lg, cell);
                lg.rotateX(-Math.PI / 2);
                label = new THREE.Mesh(lg, this.labelMat);
                label.position.set(0, WHITE_H + 0.004, WHITE_L - 0.8);
                label.renderOrder = 2;
                group.add(label);
            }
            this.labelOrder.push(k.midi);
            mesh.userData.midi = k.midi;
            group.add(mesh);
            this.scene.add(group);
            const key: Key3D = {
                midi: k.midi,
                black: k.black,
                x,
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
            };
            const color = new THREE.Color(noteColor(k.midi));
            this.noteColors.set(k.midi, color);
            mat.emissive.copy(color);
            this.keys.push(key);
            this.keyByMidi.set(k.midi, key);
            this.keyMeshes.push(mesh);
        }
        whiteBase.dispose();
        blackBase.dispose();
    }

    private buildNotes() {
        const shellMat = new THREE.MeshStandardMaterial({
            color: 0xffffff,
            emissive: 0xffffff,
            emissiveIntensity: 0.85,
            roughness: 0.18,
            metalness: 0,
            transparent: true,
            opacity: 0.6,
            depthWrite: false,
        });
        patchInstancedEmissive(shellMat);
        this.shell = new THREE.InstancedMesh(new RoundedBoxGeometry(1, 1, 1, 2, 0.16), shellMat, MAX_NOTES);
        this.shell.renderOrder = 3;

        const coreMat = new THREE.MeshBasicMaterial({
            color: 0xffffff,
            transparent: true,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
        });
        this.core = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), coreMat, MAX_NOTES);
        this.core.renderOrder = 4;

        const haloGeo = new THREE.PlaneGeometry(1, 1);
        haloGeo.rotateX(-Math.PI / 2);
        const haloMat = new THREE.MeshBasicMaterial({
            map: makeSoftBarTexture(),
            color: 0xffffff,
            transparent: true,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
        });
        this.halo = new THREE.InstancedMesh(haloGeo, haloMat, MAX_NOTES);
        this.halo.renderOrder = 2;

        const keyHaloMat = new THREE.MeshBasicMaterial({
            map: makeRadialTexture(),
            color: 0xffffff,
            transparent: true,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            fog: false,
        });
        this.keyHalo = new THREE.InstancedMesh(haloGeo.clone(), keyHaloMat, this.keys.length);
        this.keyHalo.renderOrder = 2;

        for (const m of [this.shell, this.core, this.halo, this.keyHalo]) {
            m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
            m.setColorAt(0, this.black);
            m.instanceColor!.setUsage(THREE.DynamicDrawUsage);
            m.frustumCulled = false;
            m.count = 0;
            this.scene.add(m);
        }
    }

    private buildSparks() {
        const g = new THREE.BufferGeometry();
        const pos = new THREE.BufferAttribute(new Float32Array(MAX_SPARKS * 3), 3);
        const col = new THREE.BufferAttribute(new Float32Array(MAX_SPARKS * 3), 3);
        const alpha = new THREE.BufferAttribute(new Float32Array(MAX_SPARKS), 1);
        const size = new THREE.BufferAttribute(new Float32Array(MAX_SPARKS), 1);
        for (const a of [pos, col, alpha, size]) a.setUsage(THREE.DynamicDrawUsage);
        g.setAttribute("position", pos);
        g.setAttribute("aColor", col);
        g.setAttribute("aAlpha", alpha);
        g.setAttribute("aSize", size);
        g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);
        this.sparkGeo = g;
        this.sparkMat = new THREE.ShaderMaterial({
            uniforms: { uScale: { value: 500 } },
            vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute float aAlpha;
        attribute float aSize;
        uniform float uScale;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vColor = aColor;
          vAlpha = aAlpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aAlpha > 0.001 ? max(1.0, aSize * uScale / -mv.z) : 0.0;
          gl_Position = projectionMatrix * mv;
        }`,
            fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.0, d);
          a = a * a * vAlpha;
          gl_FragColor = vec4(vColor, a);
          #include <colorspace_fragment>
        }`,
            transparent: true,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
        });
        const pts = new THREE.Points(g, this.sparkMat);
        pts.frustumCulled = false;
        pts.renderOrder = 6;
        this.scene.add(pts);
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
            sprite.scale.set(3.4, 0.85, 1);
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
            tex.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
            const mat = new THREE.SpriteMaterial({
                map: tex,
                transparent: true,
                depthTest: false,
                depthWrite: false,
                opacity: 0,
                fog: false,
            });
            const sprite = new THREE.Sprite(mat);
            sprite.scale.set(1.87, 0.7, 1);
            sprite.visible = false;
            sprite.renderOrder = 12;
            this.scene.add(sprite);
            this.targetTags.push({ sprite, canvas, tex, midi: -1, active: false });
        }
    }

    // =========================================================================
    // API PÚBLICA
    // =========================================================================

    setView(view: CameraView) {
        this.view = view;
    }

    setLabelsVisible(on: boolean) {
        for (const k of this.keys) if (k.label) k.label.visible = on;
    }

    /** Redibuja el atlas HD de etiquetas de todas las teclas (61 celdas 8x8). */
    setLabels(labels: Map<number, string>) {
        const ctx = this.labelCanvas.getContext("2d")!;
        const cell = 128;
        ctx.clearRect(0, 0, 1024, 1024);
        ctx.fillStyle = "#ffffff";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        this.labelOrder.forEach((midi, i) => {
            const txt = labels.get(midi);
            if (!txt) return;
            const cx = (i % 8) * cell + cell / 2;
            const cy = Math.floor(i / 8) * cell + cell / 2;
            const n = txt.length;
            const size = n <= 1 ? 78 : n === 2 ? 60 : n === 3 ? 46 : 36;
            ctx.font = `600 ${size}px Inter, ui-sans-serif, system-ui, sans-serif`;
            ctx.fillText(txt, cx, cy + 4);
        });
        this.labelTex.needsUpdate = true;
        this.tagsDirty = true;
    }

    /** Información para las etiquetas flotantes del Modo Aprender (tecla PC + nota). */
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
        this.envTex.dispose();
        this.pmrem.dispose();
        this.scene.clear();
        this.renderer.renderLists.dispose();
        this.renderer.dispose();
        this.renderer.forceContextLoss();
        canvas.remove();
    }

    // =========================================================================
    // CÁMARA
    // =========================================================================

    private placeCamera(cam: THREE.PerspectiveCamera, p: CamParams) {
        const e = THREE.MathUtils.degToRad(p.elev);
        cam.position.set(0, DECK_Y + p.dist * Math.sin(e), p.tz + p.dist * Math.cos(e));
        cam.lookAt(0, DECK_Y, p.tz);
        cam.updateMatrixWorld(true);
    }

    /** Calcula distancia y encuadre para que el piano llene el ancho y quede abajo. */
    private solveCam(elev: number): CamParams {
        const cam = this.camera;
        const p: CamParams = { elev, dist: 40, tz: -6 };
        const corner = new THREE.Vector3();
        const targetY = elev > 70 ? -0.8 : -0.86;
        for (let i = 0; i < 60; i++) {
            this.placeCamera(cam, p);
            corner.set(this.halfWidth + 1.6, -0.1, WHITE_L + 0.7).project(cam);
            const x = Math.max(0.05, corner.x);
            p.dist *= 1 + (x / 0.985 - 1) * 0.8;
            p.tz += (targetY - corner.y) * p.dist * 0.12;
        }
        return p;
    }

    private resize() {
        const w = Math.max(1, this.container.clientWidth);
        const h = Math.max(1, this.container.clientHeight);
        this.renderer.setSize(w, h, false);
        this.camera.aspect = w / h;
        this.camera.fov = w / h < 1 ? 46 : FOV;
        this.camera.updateProjectionMatrix();
        this.mistMat.uniforms.uAspect.value = w / h;
        this.camTargets = {
            studio: this.solveCam(VIEW_ELEV.studio),
            low: this.solveCam(VIEW_ELEV.low),
            top: this.solveCam(VIEW_ELEV.top),
        };
        if (!this.camCur) this.camCur = { ...this.camTargets[this.view] };
        this.updateSparkScale();
    }

    private updateSparkScale() {
        const h = this.renderer.domElement.height;
        this.sparkMat.uniforms.uScale.value = h / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)));
    }

    // =========================================================================
    // INTERACCIÓN (Raycaster)
    // =========================================================================

    private pick(clientX: number, clientY: number): { midi: number; vel: number } | null {
        const r = this.renderer.domElement.getBoundingClientRect();
        this.ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
        this.raycaster.setFromCamera(this.ndc, this.camera);
        const hits = this.raycaster.intersectObjects(this.keyMeshes, false);
        if (!hits.length) return null;
        const mesh = hits[0].object as THREE.Mesh;
        const midi = mesh.userData.midi as number;
        const key = this.keyByMidi.get(midi)!;
        const rel = Math.min(1, Math.max(0, hits[0].point.z / key.length));
        return { midi, vel: 0.45 + rel * 0.5 };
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
            /* algunos navegadores no permiten capturar en canvas */
        }
        this.pointers.set(e.pointerId, hit.midi);
        noteBus.noteOn(hit.midi, hit.vel, "pointer");
    };

    private onPointerMove = (e: PointerEvent) => {
        const cur = this.pointers.get(e.pointerId);
        if (cur === undefined) return;
        const hit = this.pick(e.clientX, e.clientY);
        // Glissando suave: si el puntero cruza una rendija, mantiene la nota hasta la siguiente tecla.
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
    // EVENTOS MUSICALES
    // =========================================================================

    private onUserNote(midi: number, on: boolean, vel: number) {
        const now = performance.now() / 1000;
        if (on) {
            this.keyFades.delete(midi);
            if (!player.song) this.ribbons.push({ midi, start: now, end: null });
            this.triggerImpact(midi, 0.7 + vel * 0.45);
        } else {
            for (const r of this.ribbons) if (r.midi === midi && r.end === null) r.end = now;
            this.keyFades.set(midi, {
                start: now,
                duration: audio.sustain ? SUSTAIN_DECAY_SEC : RELEASE_FADE_SEC,
                fromAlpha: 0.92,
                fromSustain: audio.sustain,
            });
        }
    }

    private triggerImpact(midi: number, strength: number) {
        const key = this.keyByMidi.get(midi);
        if (!key) return;
        key.flash = Math.max(key.flash, Math.min(1.2, strength));
        this.spawnSparks(midi, key.x, key.black ? BLACK_W : WHITE_W, Math.round(24 + strength * 14), strength);
    }

    private spawnSparks(midi: number, x: number, w: number, count: number, strength: number) {
        const s = this.sp;
        const color = this.noteColors.get(midi)!;
        for (let n = 0; n < count; n++) {
            const i = this.sparkCursor;
            this.sparkCursor = (this.sparkCursor + 1) % MAX_SPARKS;
            s.cx[i] = x + (Math.random() - 0.5) * w * 0.8;
            s.cz[i] = HIT_Z + (Math.random() - 0.5) * 0.28;
            s.ang[i] = Math.random() * Math.PI * 2;
            s.angVel[i] = (3.0 + Math.random() * 4.4) * (Math.random() < 0.5 ? -1 : 1);
            s.rad[i] = 0.025 + Math.random() * 0.075;
            s.radVel[i] = 0.28 + Math.random() * 0.62 * strength;
            s.vy[i] = 0.85 + Math.random() * 1.7 * strength;
            s.x[i] = s.cx[i];
            s.y[i] = DECK_Y + 0.08;
            s.z[i] = s.cz[i];
            s.age[i] = 0;
            s.life[i] = 0.8 + Math.random();
            s.cr[i] = color.r;
            s.cg[i] = color.g;
            s.cb[i] = color.b;
        }
    }

    /** Palabras pasivas EXCLUSIVAS del Modo Aprender (¡Bien!, ¡Wow!, ¡Perfecto!). */
    private handleLearnHit(midi: number, streak: number, chordSize: number) {
        if (!player.learnMode || !player.song) return;
        const now = performance.now() / 1000;
        if (now - this.lastRewardAt < REWARD_COOLDOWN_SEC) return;
        if (streak < 3 && !(chordSize >= 2 && streak >= 2)) return;
        const key = this.keyByMidi.get(midi);
        if (!key) return;

        let text: string;
        if (streak >= 10 || (chordSize >= 2 && streak >= 5)) text = "¡Perfecto!";
        else if (streak >= 6) text = "¡Wow!";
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
        ctx.font = "600 62px Inter, ui-sans-serif, system-ui, sans-serif";
        const color = noteColor(midi);
        ctx.shadowColor = color;
        ctx.shadowBlur = 22;
        ctx.fillStyle = color;
        ctx.fillText(text, 256, 66);
        ctx.shadowBlur = 0;
        ctx.fillText(text, 256, 66);
        w.tex.needsUpdate = true;
        w.x = Math.max(-this.halfWidth + 2, Math.min(this.halfWidth - 2, key.x));
        w.age = 0;
        w.duration = 1.0;
        w.active = true;
        w.sprite.visible = true;
    }

    // =========================================================================
    // BUCLE DE RENDER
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
        } catch (e) {
            console.error(e);
        }
    };

    /** Resolución adaptativa: si la GPU no llega a 60 FPS de forma sostenida, baja el pixel ratio. */
    private adaptResolution(rawDt: number) {
        if (document.hidden || rawDt <= 0 || rawDt > 0.25) return;
        if (rawDt > 1 / 48) this.slowFrames++;
        else this.slowFrames = Math.max(0, this.slowFrames - 2);
        if (this.slowFrames > 90 && this.pixelRatio > 1) {
            this.pixelRatio = Math.max(1, this.pixelRatio - 0.5);
            this.renderer.setPixelRatio(this.pixelRatio);
            this.resize();
            this.slowFrames = 0;
        }
    }

    private update(dt: number, now: number) {
        this.mistMat.uniforms.uTime.value += dt;
        player.tick();
        const song = player.song;
        if (song !== this.songRef) {
            this.songRef = song;
            this.maxDur = song ? song.notes.reduce((m, n) => Math.max(m, n.duration), 1) : 1;
            this.ribbons = [];
            this.prevSongTime = 0;
            this.prevSongActive.clear();
            this.lastRewardAt = -999;
            for (const w of this.words) {
                w.active = false;
                w.sprite.visible = false;
            }
        }
        if (!player.learnMode || !song) {
            for (const w of this.words)
                if (w.active) {
                    w.active = false;
                    w.sprite.visible = false;
                }
        }

        const t = player.time;
        this.onTime?.(t);

        // Si el Sustain se apaga externamente, acortar las colas de luz
        if (this.prevSustain && !audio.sustain) {
            this.keyFades.forEach((kf, midi) => {
                if (!kf.fromSustain) return;
                const p = Math.min(1, (now - kf.start) / kf.duration);
                const rem = kf.fromAlpha * Math.pow(1 - p, 1.5);
                if (rem > 0.04)
                    this.keyFades.set(midi, { start: now, duration: 0.18, fromAlpha: rem, fromSustain: false });
                else this.keyFades.delete(midi);
            });
        }
        this.prevSustain = audio.sustain;

        // Estado de canción
        this.songActive.clear();
        if (song) this.collectSongState(song, t);
        this.prevSongActive.forEach(midi => {
            if (!this.songActive.has(midi) && !noteBus.isDown(midi)) {
                this.keyFades.set(midi, {
                    start: now,
                    duration: audio.sustain ? SUSTAIN_DECAY_SEC * 0.76 : RELEASE_FADE_SEC,
                    fromAlpha: 0.88,
                    fromSustain: audio.sustain,
                });
            }
        });
        const swap = this.prevSongActive;
        this.prevSongActive = this.songActive;
        this.songActive = swap;
        this.songActive.clear();
        this.prevSongActive.forEach(m => this.songActive.add(m));

        this.updateCamera(dt);
        this.updateKeys(dt, now);
        this.updateLights();
        this.updateNotes(song, t, now);
        this.updateSparks(dt);
        this.updateTargetTags(now);
        this.updateWords(dt);
        this.prevSongTime = t;
    }

    private updateCamera(dt: number) {
        const tgt = this.camTargets[this.view];
        const k = 1 - Math.exp(-dt * 3.6);
        const c = this.camCur;
        c.elev += (tgt.elev - c.elev) * k;
        c.dist += (tgt.dist - c.dist) * k;
        c.tz += (tgt.tz - c.tz) * k;
        this.placeCamera(this.camera, c);

        // Niebla negra que disuelve el fondo de la pista
        const fog = this.scene.fog as THREE.Fog;
        const cp = this.camera.position;
        const dHit = Math.hypot(cp.y - DECK_Y, cp.z - HIT_Z);
        const dEnd = Math.hypot(cp.y - DECK_Y, cp.z + TRACK_L);
        fog.near = dHit + (dEnd - dHit) * 0.35;
        fog.far = dEnd + 1;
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
            this.songActive.add(n.midi);
            if (onsetCheck && n.time > this.prevSongTime) this.triggerImpact(n.midi, 0.7 + n.velocity * 0.42);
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

    private updateKeys(dt: number, now: number) {
        const pulse = 0.5 + 0.5 * Math.sin(now * 4.6);
        const waiting = player.learnMode ? player.waitingFor : null;
        const stiffness = 900;
        for (const k of this.keys) {
            const down = noteBus.isDown(k.midi) || this.songActive.has(k.midi);
            let level = 0;
            if (down) level = 0.95;
            else {
                const kf = this.keyFades.get(k.midi);
                if (kf) {
                    const p = (now - kf.start) / kf.duration;
                    if (p < 1) level = kf.fromAlpha * Math.pow(1 - p, 1.65);
                    else this.keyFades.delete(k.midi);
                }
            }
            const isTarget = !!waiting && waiting.has(k.midi);
            if (isTarget) level = Math.max(level, 0.9 + 0.5 * pulse);
            k.flash = Math.max(0, k.flash - dt * 3.2);
            k.level = level + k.flash * 0.45;

            // Muelle amortiguado con pivote trasero
            const target = down ? k.pressAngle : 0;
            const damping = down ? 2 * Math.sqrt(stiffness) : 2 * Math.sqrt(stiffness) * 0.62;
            const acc = stiffness * (target - k.angle) - damping * k.vel;
            k.vel += acc * dt;
            k.angle += k.vel * dt;
            if (k.angle < -0.012) {
                k.angle = -0.012;
                k.vel = 0;
            }
            k.group.rotation.x = k.angle;

            const ei = isTarget
                ? (0.95 + 0.65 * pulse) * (k.black ? 1.15 : 1)
                : k.black
                  ? k.level * 1.1
                  : k.level * 0.42;
            if (Math.abs(k.mat.emissiveIntensity - ei) > 0.002) k.mat.emissiveIntensity = ei;
        }

        // Aura radial suave en la base de cada tecla activa (halos aditivos sobre la tapa)
        let n = 0;
        for (const k of this.keys) {
            if (k.level < 0.01) continue;
            const lv = Math.min(1.3, k.level);
            const isTarget = !!waiting && waiting.has(k.midi);
            this.tmpP.set(k.x, DECK_Y + 0.006, HIT_Z - 0.22);
            this.tmpS.set(3.0 + lv * 2.0, 1, 2.4 + lv * 1.65);
            this.tmpM.compose(this.tmpP, this.tmpQ.identity(), this.tmpS);
            this.keyHalo.setMatrixAt(n, this.tmpM);
            this.tmpC.copy(this.noteColors.get(k.midi)!).multiplyScalar(lv * (isTarget ? 0.95 : 0.72));
            this.keyHalo.setColorAt(n, this.tmpC);
            n++;
        }
        this.keyHalo.count = n;
        this.keyHalo.instanceMatrix.needsUpdate = true;
        if (this.keyHalo.instanceColor) this.keyHalo.instanceColor.needsUpdate = true;
    }

    private updateLights() {
        const order = this.lightOrder;
        order.length = 0;
        for (const k of this.keys) if (k.level > 0.03) order.push(k);
        order.sort((a, b) => b.level - a.level);
        this.tmpC.setRGB(0, 0, 0);
        let tintWeight = 0;
        for (const k of order) {
            const weight = Math.min(1, k.level);
            const tone = this.noteColors.get(k.midi)!;
            this.tmpC.r += tone.r * weight;
            this.tmpC.g += tone.g * weight;
            this.tmpC.b += tone.b * weight;
            tintWeight += weight;
        }
        if (tintWeight > 0) this.tmpC.multiplyScalar(1 / tintWeight);
        this.mistMat.uniforms.uNoteColor.value.copy(tintWeight > 0 ? this.tmpC : this.black);
        this.mistMat.uniforms.uNoteMix.value = Math.min(1, tintWeight / 1.5);
        for (let i = 0; i < LIGHT_POOL; i++) {
            const l = this.lights[i];
            const k = order[i];
            if (!k) {
                l.intensity = 0;
                continue;
            }
            l.position.set(k.x, DECK_Y + 0.85, 0.55);
            l.color.copy(this.noteColors.get(k.midi)!);
            l.intensity = Math.min(1.3, k.level) * 9;
        }
    }

    private pushNote(
        i: number,
        x: number,
        front: number,
        back: number,
        black: boolean,
        color: THREE.Color,
        active: boolean,
        fade: number,
    ) {
        const len = Math.max(0.14, front - back);
        const cz = front - len / 2;
        const w = black ? 0.46 : 0.72;
        const q = this.tmpQ.identity();

        this.tmpP.set(x, DECK_Y + 0.02 + NOTE_H / 2, cz);
        this.tmpS.set(w, NOTE_H, len);
        this.tmpM.compose(this.tmpP, q, this.tmpS);
        this.shell.setMatrixAt(i, this.tmpM);
        this.tmpC.copy(color).multiplyScalar((active ? 1.7 : 0.75) * fade);
        this.shell.setColorAt(i, this.tmpC);

        this.tmpS.set(w * 0.3, NOTE_H * 0.34, Math.max(0.06, len - 0.12));
        this.tmpM.compose(this.tmpP, q, this.tmpS);
        this.core.setMatrixAt(i, this.tmpM);
        this.tmpC2
            .set(0xffffff)
            .lerp(color, active ? 0.15 : 0.45)
            .multiplyScalar((active ? 1.6 : 0.7) * fade);
        this.core.setColorAt(i, this.tmpC2);

        this.tmpP.set(x, DECK_Y + 0.005, cz);
        this.tmpS.set(w * 3.4, 1, len + 1.4);
        this.tmpM.compose(this.tmpP, q, this.tmpS);
        this.halo.setMatrixAt(i, this.tmpM);
        this.tmpC.copy(color).multiplyScalar((active ? 0.85 : 0.28) * fade);
        this.halo.setColorAt(i, this.tmpC);
    }

    private updateNotes(song: Song | null, t: number, now: number) {
        let n = 0;
        const far = -TRACK_L;
        if (song) {
            const ns = song.notes;
            const lo = this.firstIndex(ns, t - this.maxDur);
            const ahead = TRACK_L / SONG_SPEED;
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
                const front = Math.min(HIT_Z, HIT_Z - (note.time - t) * SONG_SPEED);
                const back = Math.max(far - 2, HIT_Z - (end - t) * SONG_SPEED);
                if (front <= back - 0.01 && !active) continue;
                const fade = smooth(far, far + 7, front);
                this.pushNote(n++, key.x, front, back, key.black, this.noteColors.get(note.midi)!, active, fade);
            }
        } else {
            const keep: Ribbon[] = [];
            for (const r of this.ribbons) {
                const front = r.end === null ? HIT_Z : HIT_Z - (now - r.end) * FREE_SPEED;
                if (front < far - 1) continue;
                keep.push(r);
                if (n >= MAX_NOTES) continue;
                const key = this.keyByMidi.get(r.midi);
                if (!key) continue;
                const back = Math.max(far - 2, HIT_Z - (now - r.start) * FREE_SPEED);
                const fade = smooth(far, far + 10, front);
                this.pushNote(n++, key.x, front, back, key.black, this.noteColors.get(r.midi)!, r.end === null, fade);
            }
            this.ribbons = keep.length > 500 ? keep.slice(-500) : keep;
        }
        for (const m of [this.shell, this.core, this.halo]) {
            m.count = n;
            m.instanceMatrix.needsUpdate = true;
            if (m.instanceColor) m.instanceColor.needsUpdate = true;
        }
    }

    private updateSparks(dt: number) {
        const s = this.sp;
        const pos = this.sparkGeo.attributes.position as THREE.BufferAttribute;
        const col = this.sparkGeo.attributes.aColor as THREE.BufferAttribute;
        const alpha = this.sparkGeo.attributes.aAlpha as THREE.BufferAttribute;
        const size = this.sparkGeo.attributes.aSize as THREE.BufferAttribute;
        const pa = pos.array as Float32Array;
        const ca = col.array as Float32Array;
        const aa = alpha.array as Float32Array;
        const sa = size.array as Float32Array;
        // Emisión continua más densa mientras se sostienen notas o se espera un objetivo
        for (const k of this.keys) {
            const waitingTarget = player.learnMode && player.waitingFor.has(k.midi);
            if ((noteBus.isDown(k.midi) || this.songActive.has(k.midi) || waitingTarget) && Math.random() < dt * 16) {
                this.spawnSparks(k.midi, k.x, k.black ? BLACK_W : WHITE_W, waitingTarget ? 2 : 3, 0.58);
            }
        }

        for (let i = 0; i < MAX_SPARKS; i++) {
            if (s.age[i] >= s.life[i]) {
                aa[i] = 0;
                continue;
            }
            s.age[i] += dt;
            const p = s.age[i] / s.life[i];
            s.vy[i] += 0.72 * dt; // ascenso suave en torbellino
            s.y[i] += s.vy[i] * dt;
            s.ang[i] += s.angVel[i] * dt;
            s.rad[i] += s.radVel[i] * dt;
            s.radVel[i] *= 1 - dt * 1.35;
            s.x[i] = s.cx[i] + Math.cos(s.ang[i]) * s.rad[i];
            s.z[i] = s.cz[i] + Math.sin(s.ang[i]) * s.rad[i] * 0.72;
            pa[i * 3] = s.x[i];
            pa[i * 3 + 1] = s.y[i];
            pa[i * 3 + 2] = s.z[i];
            const brightness = 1.15 - p * 0.3;
            ca[i * 3] = s.cr[i] * brightness;
            ca[i * 3 + 1] = s.cg[i] * brightness;
            ca[i * 3 + 2] = s.cb[i] * brightness;
            const fadeIn = p < 0.08 ? p / 0.08 : 1;
            aa[i] = p >= 1 ? 0 : fadeIn * Math.pow(1 - p, 1.65);
            sa[i] = 0.095 * (1 - p * 0.42);
        }
        pos.needsUpdate = true;
        col.needsUpdate = true;
        alpha.needsUpdate = true;
        size.needsUpdate = true;
    }

    private drawTargetTag(tag: TargetTag, midi: number) {
        const ctx = tag.canvas.getContext("2d")!;
        const W = 512;
        const H = 192;
        const color = noteColor(midi);
        const pc = this.pcLabels.get(midi);
        const letters = noteName(midi, "letters", true);
        const solfege = noteName(midi, "solfege", true);
        let primary: string;
        let secondary: string;
        if (this.labelMode === "solfege") {
            primary = solfege;
            secondary = pc ?? letters;
        } else if (this.labelMode === "letters") {
            primary = letters;
            secondary = pc ?? "";
        } else if (this.labelMode === "off") {
            primary = letters;
            secondary = pc ?? "";
        } else {
            primary = pc ?? letters;
            secondary = letters;
        }

        ctx.clearRect(0, 0, W, H);
        const pad = 8;
        const cut = 20;
        ctx.beginPath();
        ctx.moveTo(pad + cut, pad);
        ctx.lineTo(W - pad - cut, pad);
        ctx.lineTo(W - pad, pad + cut);
        ctx.lineTo(W - pad, H - pad - cut);
        ctx.lineTo(W - pad - cut, H - pad);
        ctx.lineTo(pad + cut, H - pad);
        ctx.lineTo(pad, H - pad - cut);
        ctx.lineTo(pad, pad + cut);
        ctx.closePath();
        ctx.fillStyle = "rgba(8, 10, 15, 0.92)";
        ctx.fill();
        ctx.lineWidth = 7;
        ctx.strokeStyle = color;
        ctx.shadowColor = color;
        ctx.shadowBlur = 22;
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        const n = primary.length;
        const size = n <= 1 ? 98 : n === 2 ? 80 : n === 3 ? 60 : 48;
        const mainY = secondary ? 78 : 100;
        ctx.font = `700 ${size}px Inter, ui-sans-serif, system-ui, sans-serif`;
        ctx.fillStyle = "#ffffff";
        ctx.shadowColor = color;
        ctx.shadowBlur = 18;
        ctx.fillText(primary, W / 2, mainY);
        ctx.shadowBlur = 0;
        ctx.fillText(primary, W / 2, mainY);
        if (secondary) {
            ctx.font = "600 42px Inter, ui-sans-serif, system-ui, sans-serif";
            ctx.fillStyle = color;
            ctx.fillText(secondary, W / 2, 147);
        }
        tag.tex.needsUpdate = true;
    }

    /** Etiquetas flotantes nítidas sobre la(s) tecla(s) objetivo del Modo Aprender. */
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
        const pulse = 0.5 + 0.5 * Math.sin(now * 5.2);
        for (let i = 0; i < this.targetTags.length; i++) {
            const tag = this.targetTags[i];
            if (!tag.active) continue;
            const key = this.keyByMidi.get(tag.midi);
            if (!key) {
                tag.sprite.visible = false;
                continue;
            }
            const bob = Math.sin(now * 3.1 + i * 1.6) * 0.028;
            const stagger = this.activeTargets.length > 1 ? (i % 2) * 0.58 + Math.floor(i / 2) * 0.42 : 0;
            const y = (key.black ? 2.04 : 1.58) + stagger + bob;
            const z = key.black ? BLACK_L * 0.72 : WHITE_L * 0.76;
            tag.sprite.position.set(key.x, y, z);
            const sc = 1 + 0.028 * pulse;
            tag.sprite.scale.set(1.87 * sc, 0.7 * sc, 1);
            (tag.sprite.material as THREE.SpriteMaterial).opacity = 0.9 + 0.1 * pulse;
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
            w.sprite.position.set(w.x, DECK_Y + 1.6 + ease * 1.1, HIT_Z - 0.6);
            const a = p < 0.14 ? p / 0.14 : p < 0.5 ? 1 : Math.pow(1 - (p - 0.5) / 0.5, 1.45);
            (w.sprite.material as THREE.SpriteMaterial).opacity = a;
        }
    }
}

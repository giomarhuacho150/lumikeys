import {
    WALLPAPER_PRESETS,
    getPresetPalette,
    type AdaptivePalette,
    type BuiltinWallpaperId,
    type WallpaperId,
} from "./themes";

const WALLPAPER_W = 1280;
const WALLPAPER_H = 720;

const DB_NAME = "lumikeys-wallpapers";
const STORE_NAME = "wallpapers";
const CUSTOM_KEY = "custom-bg";

/** Accepted custom wallpaper formats (kept as raw Blobs — GIFs, WebP/AVIF animations & videos are never flattened). */
export const WALLPAPER_ACCEPT =
    "image/*,video/*,.gif,.webp,.avif,.apng,.mp4,.webm,.mov,.m4v,.ogv,.ogg,.mkv";
export const WALLPAPER_MAX_BYTES = 50 * 1024 * 1024;

export type WallpaperMediaKind = "image" | "gif" | "video";

const VIDEO_EXTENSIONS = new Set(["mp4", "webm", "mov", "m4v", "ogv", "mkv"]);

const VIDEO_MIME_BY_EXT: Record<string, string> = {
    mp4: "video/mp4",
    webm: "video/webm",
    mov: "video/quicktime",
    m4v: "video/x-m4v",
    ogv: "video/ogg",
    ogg: "video/ogg",
    mkv: "video/x-matroska",
};

const IMAGE_MIME_BY_EXT: Record<string, string> = {
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    jfif: "image/jpeg",
    png: "image/png",
    apng: "image/apng",
    webp: "image/webp",
    avif: "image/avif",
    gif: "image/gif",
    bmp: "image/bmp",
    svg: "image/svg+xml",
    ico: "image/x-icon",
};

function fileExtension(name: string): string {
    const dot = name.lastIndexOf(".");
    return dot >= 0 ? name.slice(dot + 1).toLowerCase().trim() : "";
}

export function resolveWallpaperMime(file: File): string {
    const direct = (file.type || "").toLowerCase().trim();
    const ext = fileExtension(file.name);
    if (direct && (direct.startsWith("image/") || direct.startsWith("video/"))) {
        return direct;
    }
    if (ext && VIDEO_MIME_BY_EXT[ext]) return VIDEO_MIME_BY_EXT[ext];
    if (ext && IMAGE_MIME_BY_EXT[ext]) return IMAGE_MIME_BY_EXT[ext];
    return direct;
}

export function isSupportedWallpaperType(mime: string, fileName = ""): boolean {
    const m = mime.toLowerCase().trim();
    if (m.startsWith("image/") || m.startsWith("video/")) return true;
    const ext = fileExtension(fileName);
    return ext in VIDEO_MIME_BY_EXT || ext in IMAGE_MIME_BY_EXT;
}

export function wallpaperMediaKind(mime: string, fileName = ""): WallpaperMediaKind {
    const m = mime.toLowerCase().trim();
    const ext = fileExtension(fileName);
    if (m === "image/gif" || ext === "gif") return "gif";
    if (m.startsWith("video/") || VIDEO_EXTENSIONS.has(ext) || ext === "ogg") return "video";
    return "image";
}

/** GIFs & videos are rendered live in the DOM behind the transparent WebGL canvas (never frozen to frame 1). */
export function isAnimatedWallpaperKind(kind: WallpaperMediaKind): boolean {
    return kind === "gif" || kind === "video";
}

export interface StoredCustomWallpaper {
    blob: Blob;
    mimeType: string;
    name: string;
    updatedAt: number;
}

export interface RenderedWallpaper {
    canvas: HTMLCanvasElement;
    palette: AdaptivePalette;
    aspect: number;
}

// ============================================================================
// 1. INDEXEDDB PERSISTENCE FOR USER-UPLOADED CUSTOM WALLPAPER
// ============================================================================

function openWallpaperDb(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        if (typeof indexedDB === "undefined") {
            reject(new Error("IndexedDB unavailable"));
            return;
        }
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                db.createObjectStore(STORE_NAME);
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error("IndexedDB open error"));
    });
}

export async function saveCustomWallpaper(file: File): Promise<StoredCustomWallpaper> {
    const mimeType = resolveWallpaperMime(file) || "application/octet-stream";
    const entry: StoredCustomWallpaper = {
        // Raw Blob + MIME type straight into IndexedDB (animated GIF/video frames fully preserved)
        blob: new Blob([file], { type: mimeType }),
        mimeType,
        name: file.name || "Mi fondo",
        updatedAt: Date.now(),
    };
    try {
        const db = await openWallpaperDb();
        await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, "readwrite");
            tx.objectStore(STORE_NAME).put(entry, CUSTOM_KEY);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error ?? new Error("IndexedDB write error"));
        });
        db.close();
    } catch (e) {
        console.warn("[LumiKeys] No se pudo persistir el fondo en IndexedDB:", e);
    }
    return entry;
}

export async function loadCustomWallpaper(): Promise<StoredCustomWallpaper | null> {
    try {
        const db = await openWallpaperDb();
        const result = await new Promise<StoredCustomWallpaper | null>((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, "readonly");
            const req = tx.objectStore(STORE_NAME).get(CUSTOM_KEY);
            req.onsuccess = () => resolve((req.result as StoredCustomWallpaper | undefined) ?? null);
            req.onerror = () => reject(req.error ?? new Error("IndexedDB read error"));
        });
        db.close();
        if (!result || !(result.blob instanceof Blob)) return null;
        // Backwards-compatible with entries saved before mimeType existed
        const mimeType = (result.mimeType || result.blob.type || "image/png").toLowerCase();
        return { ...result, mimeType };
    } catch {
        return null;
    }
}

export async function clearCustomWallpaper(): Promise<void> {
    try {
        const db = await openWallpaperDb();
        await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, "readwrite");
            tx.objectStore(STORE_NAME).delete(CUSTOM_KEY);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error ?? new Error("IndexedDB delete error"));
        });
        db.close();
    } catch {
        /* ignore */
    }
}

// ============================================================================
// 2. CURATED PAINTERLY ATMOSPHERIC PRESETS (PAINTED ONCE TO OFFSCREEN CANVAS)
// ============================================================================

const presetSourceCache = new Map<BuiltinWallpaperId, HTMLCanvasElement>();

function drawSoftBokeh(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    r: number,
    color: string,
    alpha: number,
) {
    ctx.save();
    ctx.globalAlpha = alpha;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(0.55, color);
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
}

function paintPresetSource(id: BuiltinWallpaperId): HTMLCanvasElement {
    const cached = presetSourceCache.get(id);
    if (cached) return cached;

    const c = document.createElement("canvas");
    c.width = WALLPAPER_W;
    c.height = WALLPAPER_H;
    const ctx = c.getContext("2d")!;
    const W = WALLPAPER_W;
    const H = WALLPAPER_H;

    if (id === "dusk-window") {
        // Warm dusk window: twilight plum-indigo sky melting into golden-apricot sunset horizon
        const base = ctx.createLinearGradient(0, 0, W * 0.25, H);
        base.addColorStop(0, "#1d2238");
        base.addColorStop(0.36, "#463552");
        base.addColorStop(0.68, "#935a5c");
        base.addColorStop(1, "#3b2328");
        ctx.fillStyle = base;
        ctx.fillRect(0, 0, W, H);

        // Luminous sunset horizon bloom
        drawSoftBokeh(ctx, W * 0.66, H * 0.54, W * 0.44, "#e89c5a", 0.68);
        drawSoftBokeh(ctx, W * 0.72, H * 0.48, W * 0.26, "#ffd29b", 0.55);
        // Cool evening blue counter-light on the left
        drawSoftBokeh(ctx, W * 0.20, H * 0.30, W * 0.40, "#4c7ba8", 0.52);
        drawSoftBokeh(ctx, W * 0.36, H * 0.20, W * 0.32, "#7aa2cc", 0.30);
        // Soft distant warm bokeh depth
        drawSoftBokeh(ctx, W * 0.80, H * 0.36, 130, "#ffe1b0", 0.26);
        drawSoftBokeh(ctx, W * 0.56, H * 0.64, 175, "#f0a267", 0.24);
        drawSoftBokeh(ctx, W * 0.24, H * 0.60, 150, "#c8788a", 0.22);
        drawSoftBokeh(ctx, W * 0.14, H * 0.42, 95, "#8cc4ed", 0.20);
    } else if (id === "forest-teal") {
        // Moody teal forest night: misty pine canopy with moonlit jade clearing & warm cabin embers
        const base = ctx.createLinearGradient(0, 0, W * 0.15, H);
        base.addColorStop(0, "#0b1a20");
        base.addColorStop(0.42, "#16353c");
        base.addColorStop(0.76, "#245452");
        base.addColorStop(1, "#0d1f22");
        ctx.fillStyle = base;
        ctx.fillRect(0, 0, W, H);

        // Misty moonlit teal clearing
        drawSoftBokeh(ctx, W * 0.32, H * 0.34, W * 0.42, "#469b94", 0.54);
        drawSoftBokeh(ctx, W * 0.44, H * 0.44, W * 0.34, "#74c7b8", 0.32);
        // Distant warm lantern / cabin amber bokeh accents for harmonic contrast
        drawSoftBokeh(ctx, W * 0.76, H * 0.52, W * 0.26, "#cf9d57", 0.42);
        drawSoftBokeh(ctx, W * 0.80, H * 0.48, 120, "#f2cf8b", 0.34);
        drawSoftBokeh(ctx, W * 0.66, H * 0.60, 145, "#a8834b", 0.26);
        // Deep pine canopy silhouette shadows at sides
        drawSoftBokeh(ctx, W * 0.08, H * 0.68, 280, "#071217", 0.65);
        drawSoftBokeh(ctx, W * 0.94, H * 0.70, 290, "#071217", 0.62);
    } else if (id === "lamp-study") {
        // Golden lamp study: intimate amber tungsten glow + quiet slate-blue evening window reflection
        const base = ctx.createLinearGradient(0, 0, W, H);
        base.addColorStop(0, "#151924");
        base.addColorStop(0.45, "#2b211c");
        base.addColorStop(0.80, "#4c321e");
        base.addColorStop(1, "#1b1411");
        ctx.fillStyle = base;
        ctx.fillRect(0, 0, W, H);

        // Warm reading lamp pool
        drawSoftBokeh(ctx, W * 0.68, H * 0.40, W * 0.40, "#cf8538", 0.72);
        drawSoftBokeh(ctx, W * 0.70, H * 0.38, W * 0.22, "#ffda99", 0.54);
        drawSoftBokeh(ctx, W * 0.55, H * 0.62, W * 0.28, "#b56c34", 0.38);
        // Subtle cool twilight blue reflection from study window on left
        drawSoftBokeh(ctx, W * 0.20, H * 0.34, W * 0.36, "#4f7ba3", 0.48);
        drawSoftBokeh(ctx, W * 0.26, H * 0.48, 160, "#83b0d4", 0.26);
        // Warm brass bokeh highlights
        drawSoftBokeh(ctx, W * 0.84, H * 0.58, 110, "#f5ca82", 0.24);
    } else {
        // Deep twilight indigo: serene midnight sapphire & soft iris-violet atmosphere
        const base = ctx.createLinearGradient(0, 0, W * 0.2, H);
        base.addColorStop(0, "#0c1226");
        base.addColorStop(0.45, "#1b244b");
        base.addColorStop(0.78, "#333368");
        base.addColorStop(1, "#12152a");
        ctx.fillStyle = base;
        ctx.fillRect(0, 0, W, H);

        // Luminous horizon cyan-sapphire & iris-violet mist
        drawSoftBokeh(ctx, W * 0.28, H * 0.46, W * 0.40, "#3b8ec4", 0.56);
        drawSoftBokeh(ctx, W * 0.34, H * 0.42, W * 0.22, "#76caf0", 0.34);
        drawSoftBokeh(ctx, W * 0.72, H * 0.42, W * 0.42, "#8764bf", 0.54);
        drawSoftBokeh(ctx, W * 0.76, H * 0.54, W * 0.24, "#c699eb", 0.32);
        // Soft distant twilight bokeh orbs
        drawSoftBokeh(ctx, W * 0.52, H * 0.26, 160, "#5c7bc9", 0.24);
        drawSoftBokeh(ctx, W * 0.16, H * 0.64, 140, "#52a8d8", 0.22);
        drawSoftBokeh(ctx, W * 0.85, H * 0.30, 125, "#d4b0ff", 0.20);
    }

    presetSourceCache.set(id, c);
    return c;
}

// ============================================================================
// 3. SATURATION-WEIGHTED HUE HISTOGRAM PALETTE EXTRACTION (64×64 CANVAS)
// ============================================================================

const SAMPLE_SIZE = 64;
const HUE_BINS = 36; // 10° per bin
const MIN_SECONDARY_HUE_SEP = 35;

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
    r /= 255;
    g /= 255;
    b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) * 0.5;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h = 0;
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return [h * 60, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
    const hn = ((h % 360) + 360) % 360;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
    const m = l - c * 0.5;
    let r = 0;
    let g = 0;
    let b = 0;
    if (hn < 60) [r, g, b] = [c, x, 0];
    else if (hn < 120) [r, g, b] = [x, c, 0];
    else if (hn < 180) [r, g, b] = [0, c, x];
    else if (hn < 240) [r, g, b] = [0, x, c];
    else if (hn < 300) [r, g, b] = [x, 0, c];
    else [r, g, b] = [c, 0, x];
    return [
        Math.round((r + m) * 255),
        Math.round((g + m) * 255),
        Math.round((b + m) * 255),
    ];
}

function rgbToHex(r: number, g: number, b: number): string {
    const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
    return `#${h(r)}${h(g)}${h(b)}`;
}

function hslToHex(h: number, s: number, l: number): string {
    const [r, g, b] = hslToRgb(h, s, l);
    return rgbToHex(r, g, b);
}

function hueDiff(a: number, b: number): number {
    return Math.abs((((a - b) % 360) + 540) % 360 - 180);
}

/**
 * Boosts extracted note/glow tones into a rich luminous range:
 * vivid saturation [0.78, 0.96] and balanced lightness [0.46, 0.62]
 * so falling bars never wash out to pale beige over bright skies or sunsets.
 */
function boostLuminousTone(h: number, s: number, l: number): { h: number; s: number; l: number } {
    const hn = ((h % 360) + 360) % 360;
    const sNorm = Math.max(0, Math.min(1, (s - 0.18) / 0.82));
    const boostedS = Math.max(0.78, Math.min(0.96, 0.78 + sNorm * 0.18)); // strictly [0.78, 0.96]
    const lNorm = Math.max(0, Math.min(1, (l - 0.12) / 0.78));
    // Gentle perceptual lift for deep blues/indigos & subtle richness dip for sunlit yellows/peaches
    const deepCoolLift = hn >= 215 && hn <= 285 ? 0.04 : 0;
    const warmSunDip = hn >= 26 && hn <= 68 ? -0.025 : 0;
    const boostedL = Math.max(0.46, Math.min(0.62, 0.48 + lNorm * 0.115 + deepCoolLift + warmSunDip));
    return { h: hn, s: boostedS, l: boostedL };
}

function sampleSourcePixels(source: CanvasImageSource, sw = SAMPLE_SIZE, sh = SAMPLE_SIZE): Uint8ClampedArray | null {
    const c = document.createElement("canvas");
    c.width = sw;
    c.height = sh;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, sw, sh);
    return ctx.getImageData(0, 0, sw, sh).data;
}

/**
 * Detects whether a video/image frame is essentially black (e.g. fade-in at frame 0),
 * so LiveWallpaper can seek slightly forward before extracting its palette.
 */
export function isMediaFrameBlack(el: HTMLImageElement | HTMLVideoElement): boolean {
    try {
        const ready =
            el instanceof HTMLVideoElement
                ? el.readyState >= 2 && el.videoWidth > 0
                : el.complete && el.naturalWidth > 0;
        if (!ready) return true;
        const data = sampleSourcePixels(el, SAMPLE_SIZE, SAMPLE_SIZE);
        if (!data) return false;

        let lumSum = 0;
        let visiblePixels = 0;
        let nonBlackPixels = 0;
        for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] < 32) continue;
            const lum = (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
            lumSum += lum;
            visiblePixels++;
            if (lum >= 0.075) nonBlackPixels++;
        }
        if (visiblePixels === 0) return true;
        const avgLum = lumSum / visiblePixels;
        const nonBlackRatio = nonBlackPixels / visiblePixels;
        return avgLum < 0.045 && nonBlackRatio < 0.035;
    } catch {
        return false;
    }
}

export function extractAdaptivePalette(
    source: CanvasImageSource,
    fallback: AdaptivePalette,
    sampleW = SAMPLE_SIZE,
    sampleH = SAMPLE_SIZE,
): AdaptivePalette {
    const data = sampleSourcePixels(source, sampleW, sampleH);
    if (!data) return fallback;

    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 128) continue;
        sumR += data[i];
        sumG += data[i + 1];
        sumB += data[i + 2];
        count++;
    }
    if (count === 0) return fallback;

    const buildHistogram = (minSat: number, minLum: number, maxLum: number) => {
        const binW = new Float32Array(HUE_BINS);
        const binCos = new Float32Array(HUE_BINS);
        const binSin = new Float32Array(HUE_BINS);
        const binS = new Float32Array(HUE_BINS);
        const binL = new Float32Array(HUE_BINS);
        let validPixels = 0;

        for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] < 128) continue;
            const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
            if (l < minLum || l > maxLum || s < minSat) continue;

            // Vibrancy peaks near mid-lightness (L = 0.50) and tapers smoothly toward dark/light extremes
            const vibrancy = Math.max(0.08, 1 - Math.abs(l - 0.5) * 1.75);
            const w = s * s * vibrancy;
            const idx = Math.floor((((h % 360) + 360) % 360) / (360 / HUE_BINS)) % HUE_BINS;
            const rad = (h * Math.PI) / 180;
            binW[idx] += w;
            binCos[idx] += Math.cos(rad) * w;
            binSin[idx] += Math.sin(rad) * w;
            binS[idx] += s * w;
            binL[idx] += l * w;
            validPixels++;
        }
        return { binW, binCos, binSin, binS, binL, validPixels };
    };

    // Strict pass: ignore near-black (L < 0.12), near-white (L > 0.90), and low-saturation grey (S < 0.22)
    let hist = buildHistogram(0.22, 0.12, 0.9);
    // Gentle fallback for ultra-muted / pastel wallpapers before falling back to preset defaults
    if (hist.validPixels < 12) {
        hist = buildHistogram(0.08, 0.08, 0.94);
    }
    if (hist.validPixels < 6) {
        return fallback;
    }

    const { binW, binCos, binSin, binS, binL } = hist;
    const smoothW = new Float32Array(HUE_BINS);
    for (let i = 0; i < HUE_BINS; i++) {
        const prev = (i + HUE_BINS - 1) % HUE_BINS;
        const next = (i + 1) % HUE_BINS;
        smoothW[i] = binW[prev] * 0.2 + binW[i] * 0.6 + binW[next] * 0.2;
    }

    let bestA = -1;
    let bestAW = 0;
    for (let i = 0; i < HUE_BINS; i++) {
        if (smoothW[i] > bestAW) {
            bestAW = smoothW[i];
            bestA = i;
        }
    }
    if (bestA < 0 || bestAW <= 0.001) {
        return fallback;
    }

    const resolveBinTone = (centerIdx: number) => {
        const prev = (centerIdx + HUE_BINS - 1) % HUE_BINS;
        const next = (centerIdx + 1) % HUE_BINS;
        const totalW = binW[prev] * 0.35 + binW[centerIdx] + binW[next] * 0.35;
        if (totalW <= 0.0001) {
            return { h: (centerIdx + 0.5) * (360 / HUE_BINS), s: 0.78, l: 0.6 };
        }
        const cosSum = binCos[prev] * 0.35 + binCos[centerIdx] + binCos[next] * 0.35;
        const sinSum = binSin[prev] * 0.35 + binSin[centerIdx] + binSin[next] * 0.35;
        const h = ((Math.atan2(sinSum, cosSum) * 180) / Math.PI + 360) % 360;
        const s = (binS[prev] * 0.35 + binS[centerIdx] + binS[next] * 0.35) / totalW;
        const l = (binL[prev] * 0.35 + binL[centerIdx] + binL[next] * 0.35) / totalW;
        return { h, s, l };
    };

    const rawA = resolveBinTone(bestA);

    // Pick a distinct secondary color at least 35° away in hue (preferring true local peaks first)
    const findSecondary = (requireLocalPeak: boolean, minShare: number) => {
        let bestIdx = -1;
        let bestScore = 0;
        for (let i = 0; i < HUE_BINS; i++) {
            if (smoothW[i] < bestAW * minShare) continue;
            if (requireLocalPeak) {
                const prev = (i + HUE_BINS - 1) % HUE_BINS;
                const next = (i + 1) % HUE_BINS;
                if (smoothW[i] < smoothW[prev] * 0.98 || smoothW[i] < smoothW[next] * 0.98) continue;
            }
            const cand = resolveBinTone(i);
            const sep = hueDiff(rawA.h, cand.h);
            if (sep < MIN_SECONDARY_HUE_SEP) continue;
            // Reward distinct hues without discarding vivid analogous pairs (e.g. crimson + gold)
            const sepFactor = 0.78 + 0.22 * Math.min(1, (sep - MIN_SECONDARY_HUE_SEP) / 100);
            const score = smoothW[i] * sepFactor;
            if (score > bestScore) {
                bestScore = score;
                bestIdx = i;
            }
        }
        return bestIdx;
    };

    let bestB = findSecondary(true, 0.04);
    if (bestB < 0) bestB = findSecondary(false, 0.06);

    let rawB: { h: number; s: number; l: number };
    if (bestB >= 0) {
        rawB = resolveBinTone(bestB);
    } else {
        // Monochromatic wallpaper fallback: synthesize a vivid analogous/complementary companion (>= 48° away)
        const candAnalog = (rawA.h + 52) % 360;
        const shift = candAnalog >= 68 && candAnalog <= 104 ? -52 : 52;
        rawB = {
            h: (rawA.h + shift + 360) % 360,
            s: Math.max(0.75, rawA.s),
            l: rawA.l > 0.56 ? rawA.l - 0.08 : rawA.l + 0.08,
        };
    }

    const primary = boostLuminousTone(rawA.h, rawA.s, rawA.l);
    const secondary = boostLuminousTone(rawB.h, rawB.s, rawB.l);

    // Derive calm smoked-glass HUD tint from average wallpaper hue
    const avgR = sumR / count;
    const avgG = sumG / count;
    const avgB = sumB / count;
    const [avgH, avgS] = rgbToHsl(avgR, avgG, avgB);
    const hudHue = avgS > 0.05 ? avgH : primary.h;
    const hudSat = Math.max(0.14, Math.min(0.28, avgS * 0.6 + 0.08));

    const [sr, sg, sb] = hslToRgb(hudHue, hudSat, 0.11);
    const [dr, dg, db] = hslToRgb(hudHue, hudSat * 0.95, 0.075);
    const [br, bg, bb] = hslToRgb(hudHue, hudSat * 0.72, 0.86);

    return {
        // Primary color drives Right hand (melody) & HUD accent; Secondary drives Left hand (bass)
        rightHex: hslToHex(primary.h, primary.s, primary.l),
        rightHighlightHex: hslToHex(primary.h, Math.max(0.74, primary.s - 0.04), Math.min(0.76, primary.l + 0.14)),
        leftHex: hslToHex(secondary.h, secondary.s, secondary.l),
        leftHighlightHex: hslToHex(secondary.h, Math.max(0.74, secondary.s - 0.04), Math.min(0.76, secondary.l + 0.14)),
        accentHex: hslToHex(primary.h, primary.s, primary.l),
        ambientHex: hslToHex(primary.h, Math.min(0.62, primary.s * 0.65), 0.58),
        hudSurfaceRgb: `${sr}, ${sg}, ${sb}`,
        hudDeepRgb: `${dr}, ${dg}, ${db}`,
        hudBorderRgb: `${br}, ${bg}, ${bb}`,
    };
}

/**
 * One-shot palette extraction for live image/GIF/video wallpapers on a 64×64 offscreen canvas.
 * Call after `img.decode()`/`onload` or video `loadeddata`/`seeked`; always falls back safely.
 */
export function extractPaletteFromMedia(
    el: HTMLImageElement | HTMLVideoElement,
    fallback: AdaptivePalette = WALLPAPER_PRESETS["dusk-window"].fallbackPalette,
): AdaptivePalette {
    try {
        const ready =
            el instanceof HTMLVideoElement
                ? el.readyState >= 2 && el.videoWidth > 0
                : el.complete && el.naturalWidth > 0;
        if (!ready) return fallback;
        return extractAdaptivePalette(el, fallback, SAMPLE_SIZE, SAMPLE_SIZE);
    } catch {
        return fallback;
    }
}

// ============================================================================
// 4. STATIC OFFSCREEN BLUR + VIGNETTE COMPOSITOR (ZERO RUNTIME BLUR COST)
// ============================================================================

function decodeBlobToImage(blob: Blob): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = () => {
            URL.revokeObjectURL(url);
            resolve(img);
        };
        img.onerror = err => {
            URL.revokeObjectURL(url);
            reject(err);
        };
        img.src = url;
    });
}

function composeBlurredCanvas(
    source: HTMLCanvasElement | HTMLImageElement,
    srcW: number,
    srcH: number,
    blurPx: number,
    dimAmount: number,
): HTMLCanvasElement {
    const out = document.createElement("canvas");
    out.width = WALLPAPER_W;
    out.height = WALLPAPER_H;
    const ctx = out.getContext("2d")!;

    // Compute cover crop expanded cleanly past edges so CSS canvas blur never bleeds transparent borders
    const clampedBlur = Math.max(0, Math.min(48, blurPx));
    const pad = Math.ceil(clampedBlur * 2.2) + 8;
    const targetW = WALLPAPER_W + pad * 2;
    const targetH = WALLPAPER_H + pad * 2;
    const srcAspect = srcW / Math.max(1, srcH);
    const dstAspect = targetW / targetH;

    let drawW: number;
    let drawH: number;
    if (srcAspect > dstAspect) {
        drawH = targetH;
        drawW = targetH * srcAspect;
    } else {
        drawW = targetW;
        drawH = targetW / srcAspect;
    }
    const dx = (WALLPAPER_W - drawW) * 0.5;
    const dy = (WALLPAPER_H - drawH) * 0.5;

    ctx.fillStyle = "#0b0e16";
    ctx.fillRect(0, 0, WALLPAPER_W, WALLPAPER_H);

    ctx.save();
    if (clampedBlur > 0.25) {
        ctx.filter = `blur(${clampedBlur.toFixed(1)}px) saturate(1.12)`;
    } else {
        ctx.filter = "saturate(1.06)";
    }
    ctx.drawImage(source, dx, dy, drawW, drawH);
    ctx.restore();

    // Soft user-controlled dim/contrast veil so falling glass notes & stardust always stay effortless to read
    const dim = Math.max(0.06, Math.min(0.82, dimAmount));
    ctx.fillStyle = `rgba(7, 9, 15, ${(dim * 0.72).toFixed(3)})`;
    ctx.fillRect(0, 0, WALLPAPER_W, WALLPAPER_H);

    // Subtle cinematic edge vignette (keeps center luminous while framing corners calmly)
    const vig = ctx.createRadialGradient(
        WALLPAPER_W * 0.5,
        WALLPAPER_H * 0.44,
        WALLPAPER_W * 0.18,
        WALLPAPER_W * 0.5,
        WALLPAPER_H * 0.5,
        WALLPAPER_W * 0.74,
    );
    vig.addColorStop(0, "rgba(6, 8, 14, 0)");
    vig.addColorStop(0.65, `rgba(6, 8, 14, ${(0.14 + dim * 0.24).toFixed(3)})`);
    vig.addColorStop(1, `rgba(4, 6, 11, ${(0.34 + dim * 0.36).toFixed(3)})`);
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, WALLPAPER_W, WALLPAPER_H);

    // Soft bottom atmospheric blend behind keyboard (no harsh dark horizontal stripe in Estudio view)
    const floorGrad = ctx.createLinearGradient(0, WALLPAPER_H * 0.74, 0, WALLPAPER_H);
    floorGrad.addColorStop(0, "rgba(5, 7, 12, 0)");
    floorGrad.addColorStop(0.55, `rgba(5, 7, 12, ${(0.08 + dim * 0.08).toFixed(3)})`);
    floorGrad.addColorStop(1, `rgba(4, 6, 11, ${(0.18 + dim * 0.14).toFixed(3)})`);
    ctx.fillStyle = floorGrad;
    ctx.fillRect(0, WALLPAPER_H * 0.74, WALLPAPER_W, WALLPAPER_H * 0.26);

    return out;
}

export async function buildWallpaperRender(
    id: WallpaperId,
    blurPx: number,
    dimAmount: number,
    customBlob: Blob | null,
): Promise<RenderedWallpaper> {
    if (id === "custom" && customBlob) {
        try {
            const img = await decodeBlobToImage(customBlob);
            const fallback = WALLPAPER_PRESETS["dusk-window"].fallbackPalette;
            const palette = extractAdaptivePalette(img, fallback);
            const canvas = composeBlurredCanvas(img, img.naturalWidth || WALLPAPER_W, img.naturalHeight || WALLPAPER_H, blurPx, dimAmount);
            return { canvas, palette, aspect: WALLPAPER_W / WALLPAPER_H };
        } catch (e) {
            console.warn("[LumiKeys] No se pudo decodificar la imagen personalizada, usando Atardecer.", e);
        }
    }

    const presetId: BuiltinWallpaperId = id === "custom" ? "dusk-window" : id;
    const src = paintPresetSource(presetId);
    const palette = getPresetPalette(presetId);
    const canvas = composeBlurredCanvas(src, src.width, src.height, blurPx, dimAmount);
    return { canvas, palette, aspect: WALLPAPER_W / WALLPAPER_H };
}

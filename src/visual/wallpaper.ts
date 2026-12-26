import {
    WALLPAPER_PRESETS,
    type AdaptivePalette,
    type BuiltinWallpaperId,
    type WallpaperId,
} from "./themes";

const WALLPAPER_W = 1280;
const WALLPAPER_H = 720;

const DB_NAME = "lumikeys-wallpapers";
const STORE_NAME = "wallpapers";
const CUSTOM_KEY = "custom-bg";

export interface StoredCustomWallpaper {
    blob: Blob;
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
    const entry: StoredCustomWallpaper = {
        blob: file,
        name: file.name || "Mi foto",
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
        return result && result.blob instanceof Blob ? result : null;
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
// 3. HARMONIOUS 2-COLOR PALETTE EXTRACTION (TINY OFFSCREEN CANVAS + HSL CLAMP)
// ============================================================================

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
    const d = Math.abs(((a - b) % 360 + 540) % 360 - 180);
    return d;
}

/** Measures visual warmth (1 = amber/peach/gold/coral, 0 = blue/cyan/teal/indigo). */
function warmthScore(h: number): number {
    const hn = ((h % 360) + 360) % 360;
    const distWarm = hueDiff(hn, 32);
    return 1 - distWarm / 180;
}

/**
 * Deflects muddy olive / khaki / swampy yellow-green hues (52°..108°) cleanly into
 * either radiant honey-gold (34°..46°) or crisp jewel seafoam-teal (156°..176°).
 */
function purifyJewelHue(h: number): number {
    const hn = ((h % 360) + 360) % 360;
    if (hn > 50 && hn < 112) {
        return hn < 78 ? 36 + ((hn - 50) / 28) * 10 : 158 + ((hn - 78) / 34) * 16;
    }
    return hn;
}

export function extractAdaptivePalette(
    source: CanvasImageSource,
    fallback: AdaptivePalette,
): AdaptivePalette {
    const SW = 64;
    const SH = 36;
    const c = document.createElement("canvas");
    c.width = SW;
    c.height = SH;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    if (!ctx) return fallback;

    ctx.drawImage(source, 0, 0, SW, SH);
    const data = ctx.getImageData(0, 0, SW, SH).data;

    const BINS = 24;
    const binW = new Float32Array(BINS);
    const binCos = new Float32Array(BINS);
    const binSin = new Float32Array(BINS);
    const binS = new Float32Array(BINS);
    const binL = new Float32Array(BINS);

    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let count = 0;

    for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        sumR += r;
        sumG += g;
        sumB += b;
        count++;

        const [h, s, l] = rgbToHsl(r, g, b);
        if (s < 0.10 || l < 0.07 || l > 0.93) continue;

        // Emphasize rich luminous chromatic tones; gently de-prioritize muddy yellow-olive foliage
        const lumWeight = 1 - Math.abs(l - 0.54) * 1.4;
        const olivePenalty = h > 54 && h < 106 ? 0.52 : 1.0;
        const w = Math.max(0.05, lumWeight) * (0.22 + s * s * 2.0) * olivePenalty;
        const idx = Math.floor((((h % 360) + 360) % 360) / (360 / BINS)) % BINS;
        const rad = (h * Math.PI) / 180;
        binW[idx] += w;
        binCos[idx] += Math.cos(rad) * w;
        binSin[idx] += Math.sin(rad) * w;
        binS[idx] += s * w;
        binL[idx] += l * w;
    }

    const smoothW = new Float32Array(BINS);
    for (let i = 0; i < BINS; i++) {
        const prev = (i + BINS - 1) % BINS;
        const next = (i + 1) % BINS;
        smoothW[i] = binW[prev] * 0.25 + binW[i] * 0.5 + binW[next] * 0.25;
    }

    let bestA = -1;
    let bestAW = 0;
    for (let i = 0; i < BINS; i++) {
        if (smoothW[i] > bestAW) {
            bestAW = smoothW[i];
            bestA = i;
        }
    }

    if (bestA < 0 || bestAW < 0.7) {
        return fallback;
    }

    const hueOfBin = (idx: number) => {
        if (binW[idx] > 0.001) {
            const ang = (Math.atan2(binSin[idx], binCos[idx]) * 180) / Math.PI;
            return (ang + 360) % 360;
        }
        return (idx + 0.5) * (360 / BINS);
    };

    const hA = purifyJewelHue(hueOfBin(bestA));
    const sA = binW[bestA] > 0.001 ? binS[bestA] / binW[bestA] : 0.72;
    const lA = binW[bestA] > 0.001 ? binL[bestA] / binW[bestA] : 0.66;

    // Seek a genuinely distinct second hue (strong separation 95°..175° for effortless Left/Right contrast)
    let bestB = -1;
    let bestBScore = 0;
    for (let i = 0; i < BINS; i++) {
        if (smoothW[i] < bestAW * 0.08) continue;
        const hCand = purifyJewelHue(hueOfBin(i));
        const sep = hueDiff(hA, hCand);
        if (sep < 92) continue;
        const sepBonus = 0.72 + 0.28 * Math.sin(Math.min(1, (sep - 90) / 85) * Math.PI);
        const score = smoothW[i] * sepBonus;
        if (score > bestBScore) {
            bestBScore = score;
            bestB = i;
        }
    }

    let hB: number;
    let sB: number;
    let lB: number;
    if (bestB >= 0) {
        hB = purifyJewelHue(hueOfBin(bestB));
        sB = binW[bestB] > 0.001 ? binS[bestB] / binW[bestB] : 0.72;
        lB = binW[bestB] > 0.001 ? binL[bestB] / binW[bestB] : 0.66;
    } else {
        // Synthesize a radiant warm/cool jewel complement when wallpaper is tonal or monochrome
        const isWarm = warmthScore(hA) > 0.5;
        hB = purifyJewelHue((hA + (isWarm ? 168 : 152)) % 360);
        sB = 0.74;
        lB = 0.68;
    }

    // Guarantee strong final hue contrast (>= 95°) even after olive deflection
    if (hueDiff(hA, hB) < 95) {
        const isWarm = warmthScore(hA) > 0.5;
        hB = purifyJewelHue((hA + (isWarm ? 164 : 148)) % 360);
    }

    // Enforce rich, luminous jewel/warm contrast — with extra perceptual lightness lift on blue/indigo/violet hues
    const clampLuminous = (h: number, s: number, l: number) => {
        const hn = ((h % 360) + 360) % 360;
        const coolLift = hn >= 195 && hn <= 295 ? 0.065 : 0;
        return {
            h: hn,
            s: Math.max(0.64, Math.min(0.85, s * 0.55 + 0.42)),
            l: Math.max(0.64 + coolLift, Math.min(0.75 + coolLift * 0.7, l * 0.28 + 0.53 + coolLift)),
        };
    };

    const toneA = clampLuminous(hA, sA, lA);
    const toneB = clampLuminous(hB, sB, lB);

    // Assign cooler jewel tone to Left hand (bass) and radiant warm tone to Right hand (treble)
    const [coolTone, warmTone] =
        warmthScore(toneA.h) <= warmthScore(toneB.h) ? [toneA, toneB] : [toneB, toneA];

    // Derive calm smoked-glass HUD tint from average wallpaper hue
    const avgR = count > 0 ? sumR / count : 24;
    const avgG = count > 0 ? sumG / count : 26;
    const avgB = count > 0 ? sumB / count : 36;
    const [avgH, avgS] = rgbToHsl(avgR, avgG, avgB);
    const hudHue = avgS > 0.05 ? avgH : coolTone.h;
    const hudSat = Math.max(0.14, Math.min(0.28, avgS * 0.60 + 0.08));

    const [sr, sg, sb] = hslToRgb(hudHue, hudSat, 0.11);
    const [dr, dg, db] = hslToRgb(hudHue, hudSat * 0.95, 0.075);
    const [br, bg, bb] = hslToRgb(hudHue, hudSat * 0.72, 0.86);

    const accentTone = warmthScore(toneA.h) > 0.52 ? warmTone : coolTone;

    return {
        leftHex: hslToHex(coolTone.h, coolTone.s, coolTone.l),
        leftHighlightHex: hslToHex(coolTone.h, Math.max(0.54, coolTone.s - 0.08), Math.min(0.91, coolTone.l + 0.20)),
        rightHex: hslToHex(warmTone.h, warmTone.s, warmTone.l),
        rightHighlightHex: hslToHex(warmTone.h, Math.max(0.54, warmTone.s - 0.08), Math.min(0.91, warmTone.l + 0.20)),
        accentHex: hslToHex(accentTone.h, Math.min(0.86, accentTone.s + 0.04), Math.min(0.75, accentTone.l + 0.02)),
        ambientHex: hslToHex(hudHue, Math.min(0.48, hudSat + 0.16), 0.66),
        hudSurfaceRgb: `${sr}, ${sg}, ${sb}`,
        hudDeepRgb: `${dr}, ${dg}, ${db}`,
        hudBorderRgb: `${br}, ${bg}, ${bb}`,
    };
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
    const fallback = WALLPAPER_PRESETS[presetId].fallbackPalette;
    const palette = extractAdaptivePalette(src, fallback);
    const canvas = composeBlurredCanvas(src, src.width, src.height, blurPx, dimAmount);
    return { canvas, palette, aspect: WALLPAPER_W / WALLPAPER_H };
}

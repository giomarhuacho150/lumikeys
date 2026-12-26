import * as THREE from "three";
import { createEmberSparkMaterial, createVortexRibbonMaterial } from "./shaders";

// Pre-allocated pool capacities tuned for locked 60 FPS on Firefox Linux & Chromium (zero per-frame GC)
const MAX_RIBBONS = 88;
const RIBBON_SEGS = 38;
const VERTS_PER_RIBBON = RIBBON_SEGS * 2;
const TOTAL_RIBBON_VERTS = MAX_RIBBONS * VERTS_PER_RIBBON;

const MAX_MOTES = 900;

/**
 * Analytic 3D Laminar Curl-Noise + Gentle Helical Spiral velocity evaluation.
 * Produces tall, poised, silky vertical filaments rather than chaotic short bursts.
 * Writes directly into `out` (zero allocations).
 */
function evalSilkFilamentField(
    x: number,
    y: number,
    z: number,
    axisX: number,
    axisZ: number,
    swirlDir: number,
    swirlStrength: number,
    curlMix: number,
    time: number,
    seed: number,
    out: [number, number, number],
) {
    const t1 = time * 0.52 + seed * 4.7;
    const t2 = time * 0.92 - seed * 3.1;
    const s1 = 0.24;
    const s2 = 0.52;

    const px1 = x * s1 + t1 * 0.32;
    const py1 = y * s1 * 0.72 - t1 * 0.55;
    const pz1 = z * s1 + t1 * 0.26;

    const cx1 = Math.cos(py1) * Math.sin(pz1) - Math.sin(px1) * Math.cos(py1) * 0.42;
    const cy1 = Math.cos(pz1) * Math.sin(px1) * 0.32 + 0.72;
    const cz1 = Math.sin(px1) * Math.cos(py1) - Math.cos(pz1) * Math.sin(px1) * 0.42;

    const px2 = x * s2 - t2 * 0.4;
    const py2 = y * s2 * 0.65 - t2 * 0.68;
    const pz2 = z * s2 + t2 * 0.36;

    const cx2 = Math.sin(py2 + pz2) * 0.34;
    const cy2 = Math.cos(px2 - pz2) * 0.22;
    const cz2 = Math.cos(px2 + py2) * 0.34;

    const dx = x - axisX;
    const dz = z - axisZ;
    const r2 = dx * dx + dz * dz + 0.32;
    const invR = 1 / Math.sqrt(r2);
    // Gentle inward-stabilized spiral twist so ribbons stay slender and graceful as they ascend
    const radialEnvelope = swirlStrength * invR * (1.0 / (1.0 + r2 * 0.22));
    const tx = (-dz * swirlDir * radialEnvelope - dx * 0.14 * invR) * curlMix;
    const tz = (dx * swirlDir * radialEnvelope - dz * 0.14 * invR) * curlMix;

    out[0] = (cx1 * 1.15 + cx2 * 0.68) * curlMix + tx;
    out[1] = cy1 * 1.55 + cy2 * 0.55;
    out[2] = (cz1 * 0.95 + cz2 * 0.55) * curlMix + tz;
}

/**
 * Long, Silky Ascending Light Filaments & Ultra-Fine Luminous Dust Motes:
 *  - Tall vertical reach with laminar launch, smooth 3D curl-noise drift, and gentle spiral twist
 *  - Velocity-scaled intensity, height, and lifespan
 *  - Crowd-damped accumulation so stacked chords stay rich, sculptural, and never flashbang white
 *  - Zero per-frame GC allocations
 */
export class VortexSystem {
    readonly ribbonMesh: THREE.Mesh;
    readonly sparkPoints: THREE.Points;

    private ribbonGeo: THREE.BufferGeometry;
    private ribbonMat: THREE.ShaderMaterial;
    private sparkGeo: THREE.BufferGeometry;
    private sparkMat: THREE.ShaderMaterial;

    private widthScale = 1.0;
    private climbScale = 1.0;

    // Ribbon pool typed arrays (flat SoA, zero GC)
    private rActive = new Uint8Array(MAX_RIBBONS);
    private rAge = new Float32Array(MAX_RIBBONS);
    private rLife = new Float32Array(MAX_RIBBONS);
    private rWidth = new Float32Array(MAX_RIBBONS);
    private rAlphaGain = new Float32Array(MAX_RIBBONS);
    private rSeed = new Float32Array(MAX_RIBBONS);
    private rSwirlDir = new Float32Array(MAX_RIBBONS);
    private rSwirlStr = new Float32Array(MAX_RIBBONS);
    private rStrength = new Float32Array(MAX_RIBBONS);
    private rAxisX = new Float32Array(MAX_RIBBONS);
    private rAxisZ = new Float32Array(MAX_RIBBONS);
    private rVx = new Float32Array(MAX_RIBBONS);
    private rVy = new Float32Array(MAX_RIBBONS);
    private rVz = new Float32Array(MAX_RIBBONS);
    private rColR = new Float32Array(MAX_RIBBONS);
    private rColG = new Float32Array(MAX_RIBBONS);
    private rColB = new Float32Array(MAX_RIBBONS);
    private rCoreR = new Float32Array(MAX_RIBBONS);
    private rCoreG = new Float32Array(MAX_RIBBONS);
    private rCoreB = new Float32Array(MAX_RIBBONS);
    private rStepAccum = new Float32Array(MAX_RIBBONS);

    private spineX = new Float32Array(MAX_RIBBONS * RIBBON_SEGS);
    private spineY = new Float32Array(MAX_RIBBONS * RIBBON_SEGS);
    private spineZ = new Float32Array(MAX_RIBBONS * RIBBON_SEGS);
    private ribbonCursor = 0;

    private rPosArr: Float32Array;
    private rUvArr: Float32Array;
    private rColArr: Float32Array;
    private rCoreArr: Float32Array;
    private rAlphaArr: Float32Array;
    private rSeedArr: Float32Array;

    // Fine dust mote pool typed arrays
    private sAge = new Float32Array(MAX_MOTES);
    private sLife = new Float32Array(MAX_MOTES);
    private sX = new Float32Array(MAX_MOTES);
    private sY = new Float32Array(MAX_MOTES);
    private sZ = new Float32Array(MAX_MOTES);
    private sVx = new Float32Array(MAX_MOTES);
    private sVy = new Float32Array(MAX_MOTES);
    private sVz = new Float32Array(MAX_MOTES);
    private sAxisX = new Float32Array(MAX_MOTES);
    private sAxisZ = new Float32Array(MAX_MOTES);
    private sSwirlDir = new Float32Array(MAX_MOTES);
    private sSwirlStr = new Float32Array(MAX_MOTES);
    private sSeed = new Float32Array(MAX_MOTES);
    private sBaseSize = new Float32Array(MAX_MOTES);
    private sAlphaGain = new Float32Array(MAX_MOTES);
    private sColR = new Float32Array(MAX_MOTES);
    private sColG = new Float32Array(MAX_MOTES);
    private sColB = new Float32Array(MAX_MOTES);
    private sCoreR = new Float32Array(MAX_MOTES);
    private sCoreG = new Float32Array(MAX_MOTES);
    private sCoreB = new Float32Array(MAX_MOTES);
    private sparkCursor = 0;

    private tmpCurl: [number, number, number] = [0, 0, 0];

    constructor() {
        this.rPosArr = new Float32Array(TOTAL_RIBBON_VERTS * 3);
        this.rUvArr = new Float32Array(TOTAL_RIBBON_VERTS * 2);
        this.rColArr = new Float32Array(TOTAL_RIBBON_VERTS * 3);
        this.rCoreArr = new Float32Array(TOTAL_RIBBON_VERTS * 3);
        this.rAlphaArr = new Float32Array(TOTAL_RIBBON_VERTS);
        this.rSeedArr = new Float32Array(TOTAL_RIBBON_VERTS);

        const indices = new Uint32Array(MAX_RIBBONS * (RIBBON_SEGS - 1) * 6);
        let idxOff = 0;
        for (let r = 0; r < MAX_RIBBONS; r++) {
            const vBase = r * VERTS_PER_RIBBON;
            for (let s = 0; s < RIBBON_SEGS; s++) {
                const u = s / (RIBBON_SEGS - 1);
                const v0 = vBase + s * 2;
                const v1 = v0 + 1;
                this.rUvArr[v0 * 2] = u;
                this.rUvArr[v0 * 2 + 1] = -1;
                this.rUvArr[v1 * 2] = u;
                this.rUvArr[v1 * 2 + 1] = 1;

                if (s < RIBBON_SEGS - 1) {
                    const n0 = v0 + 2;
                    const n1 = v1 + 2;
                    indices[idxOff++] = v0;
                    indices[idxOff++] = v1;
                    indices[idxOff++] = n0;
                    indices[idxOff++] = v1;
                    indices[idxOff++] = n1;
                    indices[idxOff++] = n0;
                }
            }
        }

        const rGeo = new THREE.BufferGeometry();
        const posAttr = new THREE.BufferAttribute(this.rPosArr, 3);
        const uvAttr = new THREE.BufferAttribute(this.rUvArr, 2);
        const colAttr = new THREE.BufferAttribute(this.rColArr, 3);
        const coreAttr = new THREE.BufferAttribute(this.rCoreArr, 3);
        const alphaAttr = new THREE.BufferAttribute(this.rAlphaArr, 1);
        const seedAttr = new THREE.BufferAttribute(this.rSeedArr, 1);

        posAttr.setUsage(THREE.DynamicDrawUsage);
        colAttr.setUsage(THREE.DynamicDrawUsage);
        coreAttr.setUsage(THREE.DynamicDrawUsage);
        alphaAttr.setUsage(THREE.DynamicDrawUsage);
        seedAttr.setUsage(THREE.DynamicDrawUsage);

        rGeo.setAttribute("position", posAttr);
        rGeo.setAttribute("aUv", uvAttr);
        rGeo.setAttribute("aColor", colAttr);
        rGeo.setAttribute("aCoreColor", coreAttr);
        rGeo.setAttribute("aAlpha", alphaAttr);
        rGeo.setAttribute("aSeed", seedAttr);
        rGeo.setIndex(new THREE.BufferAttribute(indices, 1));
        rGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);

        this.ribbonGeo = rGeo;
        this.ribbonMat = createVortexRibbonMaterial();
        this.ribbonMesh = new THREE.Mesh(this.ribbonGeo, this.ribbonMat);
        this.ribbonMesh.frustumCulled = false;
        this.ribbonMesh.renderOrder = 6;

        const sGeo = new THREE.BufferGeometry();
        const sPos = new THREE.BufferAttribute(new Float32Array(MAX_MOTES * 3), 3);
        const sCol = new THREE.BufferAttribute(new Float32Array(MAX_MOTES * 3), 3);
        const sCore = new THREE.BufferAttribute(new Float32Array(MAX_MOTES * 3), 3);
        const sAlpha = new THREE.BufferAttribute(new Float32Array(MAX_MOTES), 1);
        const sSize = new THREE.BufferAttribute(new Float32Array(MAX_MOTES), 1);
        const sSeed = new THREE.BufferAttribute(new Float32Array(MAX_MOTES), 1);
        for (const a of [sPos, sCol, sCore, sAlpha, sSize, sSeed]) {
            a.setUsage(THREE.DynamicDrawUsage);
        }
        sGeo.setAttribute("position", sPos);
        sGeo.setAttribute("aColor", sCol);
        sGeo.setAttribute("aCoreColor", sCore);
        sGeo.setAttribute("aAlpha", sAlpha);
        sGeo.setAttribute("aSize", sSize);
        sGeo.setAttribute("aSeed", sSeed);
        sGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);

        this.sparkGeo = sGeo;
        this.sparkMat = createEmberSparkMaterial();
        this.sparkPoints = new THREE.Points(this.sparkGeo, this.sparkMat);
        this.sparkPoints.frustumCulled = false;
        this.sparkPoints.renderOrder = 7;

        this.sAge.fill(10);
        this.sLife.fill(1);
    }

    setViewportMetrics(
        projScale: number,
        pixelRatio: number,
        viewportWidthPx: number,
        aspect: number,
        halfWidth: number,
    ) {
        this.sparkMat.uniforms.uScale.value = projScale;
        this.sparkMat.uniforms.uPixelRatio.value = pixelRatio;

        const screenFactor = Math.max(0.88, Math.min(1.65, viewportWidthPx / 1150));
        const aspectBoost = Math.max(0.92, Math.min(1.38, Math.pow(aspect / 1.2, 0.45)));
        const keyScale = Math.max(0.95, halfWidth / 18);
        this.widthScale = Math.min(1.95, screenFactor * aspectBoost * Math.pow(keyScale, 0.4));
        this.climbScale = Math.max(0.92, Math.min(1.55, Math.pow(keyScale, 0.35) * (0.98 + (aspect > 1.35 ? 0.16 : 0))));
    }

    /**
     * Releases tall, graceful ascending silk light ribbons + ultra-fine drifting dust motes on note strike.
     */
    spawnImpact(
        x: number,
        y: number,
        z: number,
        keyWidth: number,
        color: THREE.Color,
        coreColor: THREE.Color,
        sparkColor: THREE.Color,
        strength: number,
        crowdScale = 1.0,
    ) {
        const clamped = Math.max(0.28, Math.min(1.35, strength));
        const cs = Math.max(0.4, Math.min(1.0, crowdScale));

        // 2-3 slender intertwined silk filaments rising tall above the struck note
        const rawRibbons = clamped > 0.86 ? 3 : 2;
        const ribbonCount = Math.max(1, Math.round(rawRibbons * (0.58 + 0.42 * cs)));
        const baseDir = Math.random() < 0.5 ? 1 : -1;
        for (let k = 0; k < ribbonCount; k++) {
            const dir = k % 2 === 0 ? baseDir : -baseDir;
            this.spawnOneRibbon(x, y, z, keyWidth, color, coreColor, clamped, dir, cs, k === 0);
        }

        // Fine drifting luminous dust motes floating calmly along the filament column
        const moteCount = Math.max(4, Math.round((6 + clamped * 8) * (0.52 + 0.48 * cs)));
        for (let k = 0; k < moteCount; k++) {
            const dir = k % 2 === 0 ? baseDir : -baseDir;
            this.spawnOneMote(
                x,
                y,
                z,
                keyWidth,
                k % 3 === 0 ? sparkColor : color,
                coreColor,
                clamped,
                dir,
                cs,
            );
        }
    }

    /** Continuous delicate silk filament & dust release while keys are sustained. */
    spawnSustainWisp(
        x: number,
        y: number,
        z: number,
        keyWidth: number,
        color: THREE.Color,
        coreColor: THREE.Color,
        sparkColor: THREE.Color,
        strength: number,
        crowdScale = 1.0,
    ) {
        const dir = Math.random() < 0.5 ? 1 : -1;
        const cs = Math.max(0.38, Math.min(1.0, crowdScale));
        if (Math.random() < 0.34 * cs) {
            this.spawnOneRibbon(x, y, z, keyWidth, color, coreColor, strength * 0.76, dir, cs * 0.82, false);
        }
        const motes = cs > 0.72 ? 2 : 1;
        for (let k = 0; k < motes; k++) {
            this.spawnOneMote(
                x,
                y,
                z,
                keyWidth,
                k === 0 ? sparkColor : color,
                coreColor,
                strength * 0.74,
                dir,
                cs * 0.82,
            );
        }
    }

    private spawnOneRibbon(
        x: number,
        y: number,
        z: number,
        keyWidth: number,
        color: THREE.Color,
        coreColor: THREE.Color,
        strength: number,
        swirlDir: number,
        crowdScale: number,
        isPrimary: boolean,
    ) {
        const i = this.ribbonCursor;
        this.ribbonCursor = (this.ribbonCursor + 1) % MAX_RIBBONS;

        const sx = x + (Math.random() - 0.5) * keyWidth * 0.42;
        const sy = y + 0.03;
        const sz = z + (Math.random() - 0.5) * 0.14;

        const ws = this.widthScale;
        const cs = this.climbScale;
        const velNorm = Math.max(0, Math.min(1, (strength - 0.25) / 1.05));

        this.rActive[i] = 1;
        this.rAge[i] = 0;
        // Long graceful velocity-scaled lifespan (1.85s .. 3.15s)
        this.rLife[i] = (1.85 + Math.random() * 0.75 + velNorm * 0.65) * (isPrimary ? 1.06 : 0.94);
        // Slender, silky width (never stubby confetti)
        this.rWidth[i] = (isPrimary ? 0.125 : 0.095) * (0.86 + Math.random() * 0.26) * (0.82 + velNorm * 0.34) * ws;
        this.rAlphaGain[i] = (isPrimary ? 0.56 : 0.44) * (0.54 + 0.46 * crowdScale) * (0.78 + velNorm * 0.32);
        this.rSeed[i] = Math.random();
        this.rSwirlDir[i] = swirlDir;
        this.rSwirlStr[i] = (2.2 + Math.random() * 1.9) * (0.85 + velNorm * 0.35);
        this.rStrength[i] = strength;

        // Centered vertical helix axis right above the struck key so filaments ascend tall & poised
        this.rAxisX[i] = sx + swirlDir * (0.24 + Math.random() * 0.42) * ws;
        this.rAxisZ[i] = sz - (0.55 + Math.random() * 0.95) * cs;

        // Clean laminar upward launch (minimal initial lateral splay)
        this.rVx[i] = (Math.random() - 0.5) * 0.45 + swirlDir * 0.32;
        this.rVy[i] = (5.4 + Math.random() * 2.4 + velNorm * 2.3) * cs;
        this.rVz[i] = -(1.15 + Math.random() * 1.35 + velNorm * 0.65) * cs;

        this.rColR[i] = color.r;
        this.rColG[i] = color.g;
        this.rColB[i] = color.b;
        this.rCoreR[i] = coreColor.r;
        this.rCoreG[i] = coreColor.g;
        this.rCoreB[i] = coreColor.b;
        this.rStepAccum[i] = 0;

        const base = i * RIBBON_SEGS;
        for (let s = 0; s < RIBBON_SEGS; s++) {
            this.spineX[base + s] = sx;
            this.spineY[base + s] = sy;
            this.spineZ[base + s] = sz;
        }
    }

    private spawnOneMote(
        x: number,
        y: number,
        z: number,
        keyWidth: number,
        color: THREE.Color,
        coreColor: THREE.Color,
        strength: number,
        swirlDir: number,
        crowdScale: number,
    ) {
        const i = this.sparkCursor;
        this.sparkCursor = (this.sparkCursor + 1) % MAX_MOTES;

        const sx = x + (Math.random() - 0.5) * keyWidth * 0.72;
        const sy = y + 0.05 + Math.random() * 0.16;
        const sz = z + (Math.random() - 0.5) * 0.24;
        const cs = this.climbScale;
        const velNorm = Math.max(0, Math.min(1, (strength - 0.25) / 1.05));

        this.sAge[i] = 0;
        this.sLife[i] = 1.65 + Math.random() * 1.55 + velNorm * 0.45;
        this.sX[i] = sx;
        this.sY[i] = sy;
        this.sZ[i] = sz;

        // Calm drifting launch (no radial explosion)
        const ang = Math.random() * Math.PI * 2;
        const spd = (0.18 + Math.random() * 0.68) * (0.8 + velNorm * 0.35);
        this.sVx[i] = Math.cos(ang) * spd;
        this.sVy[i] = (2.8 + Math.random() * 2.9 + velNorm * 1.4) * cs;
        this.sVz[i] = (-(0.75 + Math.random() * 1.45) + Math.sin(ang) * 0.28) * cs;

        this.sAxisX[i] = sx + swirlDir * (0.28 + Math.random() * 0.55);
        this.sAxisZ[i] = sz - (0.55 + Math.random() * 1.05) * cs;
        this.sSwirlDir[i] = swirlDir;
        this.sSwirlStr[i] = 1.7 + Math.random() * 1.6;
        this.sSeed[i] = Math.random();
        this.sBaseSize[i] = (0.062 + Math.random() * 0.065) * (0.88 + 0.16 * this.widthScale);
        this.sAlphaGain[i] = (0.48 + 0.42 * crowdScale) * (0.8 + velNorm * 0.25);

        this.sColR[i] = color.r;
        this.sColG[i] = color.g;
        this.sColB[i] = color.b;
        this.sCoreR[i] = coreColor.r;
        this.sCoreG[i] = coreColor.g;
        this.sCoreB[i] = coreColor.b;
    }

    clear() {
        this.rActive.fill(0);
        this.rAlphaArr.fill(0);
        (this.ribbonGeo.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;

        this.sAge.fill(10);
        const sAlpha = this.sparkGeo.attributes.aAlpha as THREE.BufferAttribute;
        (sAlpha.array as Float32Array).fill(0);
        sAlpha.needsUpdate = true;
    }

    update(dt: number, time: number, cameraPos: THREE.Vector3) {
        this.ribbonMat.uniforms.uTime.value = time;
        this.sparkMat.uniforms.uTime.value = time;

        this.updateRibbons(dt, time, cameraPos);
        this.updateMotes(dt, time);
    }

    private updateRibbons(dt: number, time: number, cam: THREE.Vector3) {
        const curl = this.tmpCurl;
        const sampleInterval = 0.021;
        const cs = this.climbScale;

        for (let i = 0; i < MAX_RIBBONS; i++) {
            const vBase = i * VERTS_PER_RIBBON;
            if (!this.rActive[i]) {
                if (this.rAlphaArr[vBase] !== 0) {
                    for (let s = 0; s < VERTS_PER_RIBBON; s++) this.rAlphaArr[vBase + s] = 0;
                }
                continue;
            }

            this.rAge[i] += dt;
            const p = this.rAge[i] / this.rLife[i];
            if (p >= 1) {
                this.rActive[i] = 0;
                for (let s = 0; s < VERTS_PER_RIBBON; s++) this.rAlphaArr[vBase + s] = 0;
                continue;
            }

            const sBase = i * RIBBON_SEGS;
            const hx = this.spineX[sBase];
            const hy = this.spineY[sBase];
            const hz = this.spineZ[sBase];

            // Progressive curl-noise ramp: pure laminar rise off the key -> graceful spiral weave aloft
            const curlMix = Math.min(1, p / 0.34);
            this.rAxisZ[i] -= dt * 0.78 * cs;
            this.rAxisX[i] += Math.sin(time * 0.95 + this.rSeed[i] * 6.28) * dt * 0.32;

            evalSilkFilamentField(
                hx,
                hy,
                hz,
                this.rAxisX[i],
                this.rAxisZ[i],
                this.rSwirlDir[i],
                this.rSwirlStr[i] * (1.0 - p * 0.38),
                curlMix,
                time,
                this.rSeed[i],
                curl,
            );

            const drag = Math.exp(-dt * 1.65);
            const upwardBuoyancy = (3.4 + this.rStrength[i] * 1.35) * cs;
            this.rVx[i] = this.rVx[i] * drag + curl[0] * (1 - drag) * 1.55;
            this.rVy[i] = this.rVy[i] * drag + (curl[1] * 1.35 + upwardBuoyancy) * (1 - drag);
            this.rVz[i] = this.rVz[i] * drag + (curl[2] * 1.15 - 1.35 * cs) * (1 - drag);

            const nx = hx + this.rVx[i] * dt;
            const ny = hy + this.rVy[i] * dt;
            const nz = hz + this.rVz[i] * dt;

            this.rStepAccum[i] += dt;
            if (this.rStepAccum[i] >= sampleInterval) {
                this.rStepAccum[i] -= sampleInterval;
                for (let s = RIBBON_SEGS - 1; s > 0; s--) {
                    this.spineX[sBase + s] = this.spineX[sBase + s - 1];
                    this.spineY[sBase + s] = this.spineY[sBase + s - 1];
                    this.spineZ[sBase + s] = this.spineZ[sBase + s - 1];
                }
            }
            this.spineX[sBase] = nx;
            this.spineY[sBase] = ny;
            this.spineZ[sBase] = nz;

            // Gentle upward silk drift along the trailing tail so the whole filament floats effortlessly
            const trailLift = dt * 0.72 * cs;
            const trailDriftZ = -dt * 0.28 * cs;
            for (let s = 1; s < RIBBON_SEGS; s++) {
                const tf = s / RIBBON_SEGS;
                this.spineY[sBase + s] += trailLift * tf;
                this.spineZ[sBase + s] += trailDriftZ * tf;
            }

            const fadeIn = p < 0.09 ? p / 0.09 : 1.0;
            const fadeOut = Math.pow(1.0 - p, 1.55);
            const alpha = fadeIn * fadeOut * this.rAlphaGain[i];

            // Gentle helical ribbon twist (subtle silk calligraphy variation in apparent width)
            const baseW = this.rWidth[i] * (0.94 + p * 0.28);
            const cr = this.rColR[i];
            const cg = this.rColG[i];
            const cb = this.rColB[i];
            const kr = this.rCoreR[i];
            const kg = this.rCoreG[i];
            const kb = this.rCoreB[i];
            const seed = this.rSeed[i];

            for (let s = 0; s < RIBBON_SEGS; s++) {
                const idx = sBase + s;
                const px = this.spineX[idx];
                const py = this.spineY[idx];
                const pz = this.spineZ[idx];

                const prev = s > 0 ? idx - 1 : idx;
                const next = s < RIBBON_SEGS - 1 ? idx + 1 : idx;
                let tx = this.spineX[next] - this.spineX[prev];
                let ty = this.spineY[next] - this.spineY[prev];
                let tz = this.spineZ[next] - this.spineZ[prev];
                const tLen = Math.hypot(tx, ty, tz);
                if (tLen > 1e-5) {
                    tx /= tLen;
                    ty /= tLen;
                    tz /= tLen;
                } else {
                    tx = 0;
                    ty = 1;
                    tz = 0;
                }

                const vx = cam.x - px;
                const vy = cam.y - py;
                const vz = cam.z - pz;

                let sx = ty * vz - tz * vy;
                let sy = tz * vx - tx * vz;
                let sz = tx * vy - ty * vx;
                const sLen = Math.hypot(sx, sy, sz);
                if (sLen > 1e-5) {
                    sx /= sLen;
                    sy /= sLen;
                    sz /= sLen;
                } else {
                    sx = 1;
                    sy = 0;
                    sz = 0;
                }

                const u = s / (RIBBON_SEGS - 1);
                const silkTwist = 0.76 + 0.24 * Math.sin(u * 5.2 - time * 2.1 + seed * 6.2831);
                const taper = Math.sin(Math.pow(u, 0.58) * Math.PI) * silkTwist;
                const hw = baseW * taper;

                const v0 = vBase + s * 2;
                const v1 = v0 + 1;
                const p0 = v0 * 3;
                const p1 = v1 * 3;

                this.rPosArr[p0] = px - sx * hw;
                this.rPosArr[p0 + 1] = py - sy * hw;
                this.rPosArr[p0 + 2] = pz - sz * hw;
                this.rPosArr[p1] = px + sx * hw;
                this.rPosArr[p1 + 1] = py + sy * hw;
                this.rPosArr[p1 + 2] = pz + sz * hw;

                this.rColArr[p0] = cr;
                this.rColArr[p0 + 1] = cg;
                this.rColArr[p0 + 2] = cb;
                this.rColArr[p1] = cr;
                this.rColArr[p1 + 1] = cg;
                this.rColArr[p1 + 2] = cb;

                this.rCoreArr[p0] = kr;
                this.rCoreArr[p0 + 1] = kg;
                this.rCoreArr[p0 + 2] = kb;
                this.rCoreArr[p1] = kr;
                this.rCoreArr[p1 + 1] = kg;
                this.rCoreArr[p1 + 2] = kb;

                this.rAlphaArr[v0] = alpha;
                this.rAlphaArr[v1] = alpha;
                this.rSeedArr[v0] = seed;
                this.rSeedArr[v1] = seed;
            }
        }

        (this.ribbonGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
        (this.ribbonGeo.attributes.aColor as THREE.BufferAttribute).needsUpdate = true;
        (this.ribbonGeo.attributes.aCoreColor as THREE.BufferAttribute).needsUpdate = true;
        (this.ribbonGeo.attributes.aAlpha as THREE.BufferAttribute).needsUpdate = true;
        (this.ribbonGeo.attributes.aSeed as THREE.BufferAttribute).needsUpdate = true;
    }

    private updateMotes(dt: number, time: number) {
        const pos = this.sparkGeo.attributes.position as THREE.BufferAttribute;
        const col = this.sparkGeo.attributes.aColor as THREE.BufferAttribute;
        const core = this.sparkGeo.attributes.aCoreColor as THREE.BufferAttribute;
        const alpha = this.sparkGeo.attributes.aAlpha as THREE.BufferAttribute;
        const size = this.sparkGeo.attributes.aSize as THREE.BufferAttribute;
        const seed = this.sparkGeo.attributes.aSeed as THREE.BufferAttribute;

        const pa = pos.array as Float32Array;
        const ca = col.array as Float32Array;
        const ka = core.array as Float32Array;
        const aa = alpha.array as Float32Array;
        const sa = size.array as Float32Array;
        const sda = seed.array as Float32Array;

        const curl = this.tmpCurl;
        const drag = Math.exp(-dt * 1.75);
        const cs = this.climbScale;

        for (let i = 0; i < MAX_MOTES; i++) {
            if (this.sAge[i] >= this.sLife[i]) {
                aa[i] = 0;
                continue;
            }
            this.sAge[i] += dt;
            const p = this.sAge[i] / this.sLife[i];
            if (p >= 1) {
                aa[i] = 0;
                continue;
            }

            const curlMix = Math.min(1, p / 0.28);
            this.sAxisZ[i] -= dt * 0.72 * cs;
            evalSilkFilamentField(
                this.sX[i],
                this.sY[i],
                this.sZ[i],
                this.sAxisX[i],
                this.sAxisZ[i],
                this.sSwirlDir[i],
                this.sSwirlStr[i] * (1.0 - p * 0.35),
                curlMix,
                time,
                this.sSeed[i],
                curl,
            );

            this.sVx[i] = this.sVx[i] * drag + curl[0] * (1 - drag) * 1.05;
            this.sVy[i] = this.sVy[i] * drag + (curl[1] * 1.15 + 2.15 * cs) * (1 - drag);
            this.sVz[i] = this.sVz[i] * drag + (curl[2] * 0.95 - 0.95 * cs) * (1 - drag);

            this.sX[i] += this.sVx[i] * dt;
            this.sY[i] += this.sVy[i] * dt;
            this.sZ[i] += this.sVz[i] * dt;

            const i3 = i * 3;
            pa[i3] = this.sX[i];
            pa[i3 + 1] = this.sY[i];
            pa[i3 + 2] = this.sZ[i];

            ca[i3] = this.sColR[i];
            ca[i3 + 1] = this.sColG[i];
            ca[i3 + 2] = this.sColB[i];

            ka[i3] = this.sCoreR[i];
            ka[i3 + 1] = this.sCoreG[i];
            ka[i3 + 2] = this.sCoreB[i];

            const fadeIn = p < 0.1 ? p / 0.1 : 1.0;
            aa[i] = fadeIn * Math.pow(1.0 - p, 1.5) * this.sAlphaGain[i];
            sa[i] = this.sBaseSize[i] * (1.0 - p * 0.32);
            sda[i] = this.sSeed[i];
        }

        pos.needsUpdate = true;
        col.needsUpdate = true;
        core.needsUpdate = true;
        alpha.needsUpdate = true;
        size.needsUpdate = true;
        seed.needsUpdate = true;
    }

    dispose() {
        this.ribbonGeo.dispose();
        this.ribbonMat.dispose();
        this.sparkGeo.dispose();
        this.sparkMat.dispose();
    }
}

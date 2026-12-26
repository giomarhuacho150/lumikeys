import * as THREE from "three";
import { createOpticalParticleMaterial } from "./shaders";

// Rich pooled GPU Points buffer (zero per-frame GC allocations, locked 60 FPS)
const MAX_PARTICLES = 6000;

/**
 * Lush GPU Optical Particle System:
 *  (a) Soft, low-opacity rising light mist / volumetric plumes right above active keys
 *  (b) Dense fine & medium glowing embers with varied sizes, smooth organic curl-like lateral drift,
 *      upward air-drag deceleration, warm-white incandescent core shifting to adaptive note color,
 *      and smooth size taper all the way to zero.
 */
export class OpticalParticles {
    readonly points: THREE.Points;

    private geo: THREE.BufferGeometry;
    private mat: THREE.ShaderMaterial;

    // Flat SoA typed-array pool (zero runtime allocations)
    private age = new Float32Array(MAX_PARTICLES);
    private life = new Float32Array(MAX_PARTICLES);
    private px = new Float32Array(MAX_PARTICLES);
    private py = new Float32Array(MAX_PARTICLES);
    private pz = new Float32Array(MAX_PARTICLES);
    private vx = new Float32Array(MAX_PARTICLES);
    private vy = new Float32Array(MAX_PARTICLES);
    private vz = new Float32Array(MAX_PARTICLES);
    private drag = new Float32Array(MAX_PARTICLES);
    private curlAmp = new Float32Array(MAX_PARTICLES);
    private curlFreq = new Float32Array(MAX_PARTICLES);
    private swirlSign = new Float32Array(MAX_PARTICLES);
    private baseSize = new Float32Array(MAX_PARTICLES);
    private alphaGain = new Float32Array(MAX_PARTICLES);
    private kind = new Float32Array(MAX_PARTICLES); // 0.0 = fine ember, 0.5 = medium bokeh ember, 1.0 = rising light mist plume
    private seed = new Float32Array(MAX_PARTICLES);
    private colR = new Float32Array(MAX_PARTICLES);
    private colG = new Float32Array(MAX_PARTICLES);
    private colB = new Float32Array(MAX_PARTICLES);
    private coreR = new Float32Array(MAX_PARTICLES);
    private coreG = new Float32Array(MAX_PARTICLES);
    private coreB = new Float32Array(MAX_PARTICLES);

    private cursor = 0;
    private climbScale = 1.0;

    private posAttr: THREE.BufferAttribute;
    private colAttr: THREE.BufferAttribute;
    private coreAttr: THREE.BufferAttribute;
    private alphaAttr: THREE.BufferAttribute;
    private sizeAttr: THREE.BufferAttribute;
    private ageAttr: THREE.BufferAttribute;
    private kindAttr: THREE.BufferAttribute;
    private seedAttr: THREE.BufferAttribute;

    constructor() {
        const geo = new THREE.BufferGeometry();
        this.posAttr = new THREE.BufferAttribute(new Float32Array(MAX_PARTICLES * 3), 3);
        this.colAttr = new THREE.BufferAttribute(new Float32Array(MAX_PARTICLES * 3), 3);
        this.coreAttr = new THREE.BufferAttribute(new Float32Array(MAX_PARTICLES * 3), 3);
        this.alphaAttr = new THREE.BufferAttribute(new Float32Array(MAX_PARTICLES), 1);
        this.sizeAttr = new THREE.BufferAttribute(new Float32Array(MAX_PARTICLES), 1);
        this.ageAttr = new THREE.BufferAttribute(new Float32Array(MAX_PARTICLES), 1);
        this.kindAttr = new THREE.BufferAttribute(new Float32Array(MAX_PARTICLES), 1);
        this.seedAttr = new THREE.BufferAttribute(new Float32Array(MAX_PARTICLES), 1);

        for (const a of [
            this.posAttr,
            this.colAttr,
            this.coreAttr,
            this.alphaAttr,
            this.sizeAttr,
            this.ageAttr,
            this.kindAttr,
            this.seedAttr,
        ]) {
            a.setUsage(THREE.DynamicDrawUsage);
        }

        geo.setAttribute("position", this.posAttr);
        geo.setAttribute("aColor", this.colAttr);
        geo.setAttribute("aCoreColor", this.coreAttr);
        geo.setAttribute("aAlpha", this.alphaAttr);
        geo.setAttribute("aSize", this.sizeAttr);
        geo.setAttribute("aAge", this.ageAttr);
        geo.setAttribute("aKind", this.kindAttr);
        geo.setAttribute("aSeed", this.seedAttr);
        geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e4);

        this.geo = geo;
        this.mat = createOpticalParticleMaterial();
        this.points = new THREE.Points(this.geo, this.mat);
        this.points.frustumCulled = false;
        this.points.renderOrder = 8;

        this.age.fill(10);
        this.life.fill(1);
    }

    setViewportMetrics(
        projScale: number,
        pixelRatio: number,
        viewportHeight: number,
        halfWidth: number,
    ) {
        this.mat.uniforms.uProjScale.value = projScale;
        this.mat.uniforms.uPixelRatio.value = pixelRatio;
        this.mat.uniforms.uViewportHeight.value = viewportHeight;
        this.climbScale = Math.max(0.88, Math.min(1.48, Math.pow(halfWidth / 18, 0.35)));
    }

    setHudFade(startPx: number, endPx: number) {
        this.mat.uniforms.uTopFadeStartPx.value = startPx;
        this.mat.uniforms.uTopFadeEndPx.value = endPx;
    }

    /**
     * Lush initial impact burst: fine glowing embers + delicate rising light mist plumes.
     */
    spawnImpactBurst(
        x: number,
        y: number,
        z: number,
        keyWidth: number,
        uy: number,
        uz: number,
        color: THREE.Color,
        coreColor: THREE.Color,
        strength: number,
        crowdScale: number,
    ) {
        const clamped = Math.max(0.35, Math.min(1.25, strength));
        const cs = Math.max(0.45, Math.min(1.0, crowdScale));

        const emberCount = Math.max(16, Math.round((24 + clamped * 18) * (0.58 + 0.42 * cs)));
        for (let k = 0; k < emberCount; k++) {
            const pKind = k % 4 === 0 ? 0.5 : 0.0;
            this.spawnOne(x, y, z, keyWidth, uy, uz, color, coreColor, clamped, cs, pKind, true);
        }

        const mistCount = Math.max(2, Math.round((4 + clamped * 2) * (0.55 + 0.45 * cs)));
        for (let m = 0; m < mistCount; m++) {
            this.spawnOne(x, y, z, keyWidth, uy, uz, color, coreColor, clamped, cs, 1.0, true);
        }
    }

    /**
     * Continuous silky ember emitted while holding a key or ringing under Sustain.
     */
    spawnEmber(
        x: number,
        y: number,
        z: number,
        keyWidth: number,
        uy: number,
        uz: number,
        color: THREE.Color,
        coreColor: THREE.Color,
        strength: number,
        crowdScale: number,
    ) {
        const pKind = Math.random() < 0.28 ? 0.5 : 0.0;
        this.spawnOne(x, y, z, keyWidth, uy, uz, color, coreColor, strength, crowdScale, pKind, false);
    }

    /**
     * Soft low-opacity rising light mist plume right above held keys.
     */
    spawnMistPlume(
        x: number,
        y: number,
        z: number,
        keyWidth: number,
        uy: number,
        uz: number,
        color: THREE.Color,
        coreColor: THREE.Color,
        strength: number,
        crowdScale: number,
    ) {
        this.spawnOne(x, y, z, keyWidth, uy, uz, color, coreColor, strength, crowdScale, 1.0, false);
    }

    private spawnOne(
        x: number,
        y: number,
        z: number,
        keyWidth: number,
        uy: number,
        uz: number,
        color: THREE.Color,
        coreColor: THREE.Color,
        strength: number,
        crowdScale: number,
        pKind: number,
        isBurst: boolean,
    ) {
        const i = this.cursor;
        this.cursor = (this.cursor + 1) % MAX_PARTICLES;

        const cs = this.climbScale;
        const isMist = pKind > 0.85;
        const isMed = pKind > 0.25 && !isMist;

        const uSpan = Math.random() - 0.5;
        const spreadX = uSpan * keyWidth * (isMist ? 0.82 : isBurst ? 1.08 : 0.96);
        const startRise = Math.random() * (isMist ? 0.35 : 0.16);
        const depthJitter = (Math.random() - 0.5) * (isMist ? 0.45 : 0.26);

        this.px[i] = x + spreadX;
        this.py[i] = y + startRise * uy + 0.02;
        this.pz[i] = z + startRise * uz + depthJitter;

        // Organic outward fan + brisk initial lift that decelerates smoothly into a floating curl
        const speedBase = isMist
            ? 2.2 + Math.random() * 1.8
            : isBurst
              ? (isMed ? 3.2 + Math.random() * 3.0 : 4.2 + Math.random() * 4.6)
              : (isMed ? 2.5 + Math.random() * 2.4 : 3.2 + Math.random() * 3.5);
        const speed = speedBase * (0.76 + strength * 0.36) * cs;

        const fanOut = uSpan * (isBurst ? 2.6 : 1.35) + (Math.random() - 0.5) * (isBurst ? 1.4 : 0.85);
        this.vx[i] = isMist ? fanOut * 0.45 : fanOut;
        this.vy[i] = speed * uy;
        this.vz[i] = speed * uz + (Math.random() - 0.5) * 0.32;

        this.age[i] = 0;
        this.life[i] = isMist
            ? (1.75 + Math.random() * 1.25) * (0.85 + strength * 0.22)
            : isMed
              ? (1.65 + Math.random() * 1.55) * (0.85 + strength * 0.24)
              : (1.25 + Math.random() * 1.45) * (0.85 + strength * 0.24);
        this.drag[i] = isMist ? 1.15 + Math.random() * 0.45 : 1.35 + Math.random() * 0.68;

        // Expressive curved lateral curl-like drift (never stiff straight vertical columns)
        this.curlAmp[i] = isMist
            ? 0.95 + Math.random() * 0.95
            : 1.15 + Math.random() * 1.65;
        this.curlFreq[i] = isMist ? 0.9 + Math.random() * 0.9 : 1.4 + Math.random() * 2.2;
        this.swirlSign[i] = Math.random() < 0.5 ? 1 : -1;

        this.baseSize[i] = isMist
            ? 0.62 + Math.random() * 0.55
            : isMed
              ? 0.14 + Math.random() * 0.13
              : 0.055 + Math.random() * 0.085;

        this.alphaGain[i] = isMist
            ? (0.068 + Math.random() * 0.042) * (0.50 + 0.50 * crowdScale) * (0.75 + strength * 0.30)
            : (isMed ? 0.48 : 0.66) * (0.56 + 0.44 * crowdScale) * (0.75 + strength * 0.30);

        this.kind[i] = pKind;
        this.seed[i] = Math.random();

        this.colR[i] = color.r;
        this.colG[i] = color.g;
        this.colB[i] = color.b;
        this.coreR[i] = coreColor.r;
        this.coreG[i] = coreColor.g;
        this.coreB[i] = coreColor.b;
    }

    update(dt: number, time: number, uy: number, uz: number) {
        this.mat.uniforms.uTime.value = time;

        const pa = this.posAttr.array as Float32Array;
        const ca = this.colAttr.array as Float32Array;
        const ka = this.coreAttr.array as Float32Array;
        const aa = this.alphaAttr.array as Float32Array;
        const sa = this.sizeAttr.array as Float32Array;
        const aga = this.ageAttr.array as Float32Array;
        const kda = this.kindAttr.array as Float32Array;
        const sda = this.seedAttr.array as Float32Array;

        const cs = this.climbScale;

        for (let i = 0; i < MAX_PARTICLES; i++) {
            if (this.age[i] >= this.life[i]) {
                aa[i] = 0;
                sa[i] = 0;
                continue;
            }
            this.age[i] += dt;
            const p = this.age[i] / this.life[i];
            if (p >= 1) {
                aa[i] = 0;
                sa[i] = 0;
                continue;
            }

            const isMist = this.kind[i] > 0.85;
            const damp = Math.exp(-dt * this.drag[i]);
            const sd = this.seed[i] * 6.283185;
            const freq = this.curlFreq[i];

            // Multi-octave organic 2D curl-like flow field
            const phase1 = time * freq + this.py[i] * 0.68 + this.px[i] * 0.32 + sd;
            const phase2 = time * freq * 0.64 - this.px[i] * 0.58 + this.py[i] * 0.44 + sd * 1.73;
            const curlX = (Math.sin(phase1) * 0.64 + Math.cos(phase2) * 0.36) * this.swirlSign[i];
            const curlRamp = Math.min(1, p * 2.4);

            // Upward deceleration into calm lingering buoyancy
            const floatSpd = (isMist ? 1.15 : 0.72 + 0.38 * this.kind[i]) * cs;
            this.vx[i] = this.vx[i] * damp + curlX * this.curlAmp[i] * curlRamp * dt * 2.6;
            this.vy[i] = this.vy[i] * damp + floatSpd * uy * (1 - damp);
            this.vz[i] = this.vz[i] * damp + floatSpd * uz * (1 - damp);

            this.px[i] += this.vx[i] * dt;
            this.py[i] += this.vy[i] * dt;
            this.pz[i] += this.vz[i] * dt;

            const i3 = i * 3;
            pa[i3] = this.px[i];
            pa[i3 + 1] = this.py[i];
            pa[i3 + 2] = this.pz[i];

            ca[i3] = this.colR[i];
            ca[i3 + 1] = this.colG[i];
            ca[i3 + 2] = this.colB[i];

            ka[i3] = this.coreR[i];
            ka[i3 + 1] = this.coreG[i];
            ka[i3 + 2] = this.coreB[i];

            const fadeIn = p < (isMist ? 0.16 : 0.07) ? p / (isMist ? 0.16 : 0.07) : 1.0;
            const fadeOut = Math.pow(1.0 - p, isMist ? 1.45 : 1.55);
            aa[i] = fadeIn * fadeOut * this.alphaGain[i];

            // Embers taper cleanly all the way down to zero size; mist plumes billow softly as they fade
            const sizeCurve = isMist
                ? 0.75 + p * 0.85
                : Math.pow(Math.max(0, 1.0 - p), 0.78);
            sa[i] = this.baseSize[i] * sizeCurve;
            aga[i] = p;
            kda[i] = this.kind[i];
            sda[i] = this.seed[i];
        }

        this.posAttr.needsUpdate = true;
        this.colAttr.needsUpdate = true;
        this.coreAttr.needsUpdate = true;
        this.alphaAttr.needsUpdate = true;
        this.sizeAttr.needsUpdate = true;
        this.ageAttr.needsUpdate = true;
        this.kindAttr.needsUpdate = true;
        this.seedAttr.needsUpdate = true;
    }

    dispose() {
        this.geo.dispose();
        this.mat.dispose();
    }
}

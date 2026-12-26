import * as THREE from "three";

// ============================================================================
// 1. SCULPTED GLASS / METALLIC PRISM NOTE BARS (Instanced ShaderMaterial)
// ============================================================================

const NOTE_BAR_VERT = /* glsl */ `
attribute vec3 aColor;
attribute vec3 aCoreColor;
attribute vec4 aMeta; // x = activeBoost (0..1), y = fade (0..1), z = seed, w = length

varying vec3 vColor;
varying vec3 vCoreColor;
varying vec4 vMeta;
varying vec3 vLocalPos;
varying vec3 vLocalNormal;
varying vec3 vNormalW;
varying vec3 vWorldPos;
varying float vCamDist;

void main() {
    vColor = aColor;
    vCoreColor = aCoreColor;
    vMeta = aMeta;
    vLocalPos = position;
    vLocalNormal = normal;

    vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;

    vec3 sx = vec3(
        length(instanceMatrix[0].xyz),
        length(instanceMatrix[1].xyz),
        length(instanceMatrix[2].xyz)
    );
    vNormalW = normalize(mat3(modelMatrix) * (normal / max(sx, vec3(0.0001))));

    vec4 mvPos = viewMatrix * worldPos;
    vCamDist = -mvPos.z;
    gl_Position = projectionMatrix * mvPos;
}
`;

const NOTE_BAR_FRAG = /* glsl */ `
uniform float uTime;
uniform float uFlowDir;
uniform float uFogNear;
uniform float uFogFar;

varying vec3 vColor;
varying vec3 vCoreColor;
varying vec4 vMeta;
varying vec3 vLocalPos;
varying vec3 vLocalNormal;
varying vec3 vNormalW;
varying vec3 vWorldPos;
varying float vCamDist;

void main() {
    float activeBoost = vMeta.x;
    float fade = vMeta.y;
    float seed = vMeta.z;
    float barLen = vMeta.w;

    vec3 N = normalize(vNormalW);
    vec3 LN = normalize(vLocalNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    float ndotv = clamp(abs(dot(N, V)), 0.0, 1.0);

    float ax = abs(vLocalPos.x) * 2.0;
    float ay = vLocalPos.y + 0.5; // 0 rear .. 1 front crown
    float az = abs(vLocalPos.z) * 2.0;

    float fresnel = pow(1.0 - ndotv, 2.5);
    float topFace = smoothstep(0.32, 0.95, LN.y);
    float sideFace = clamp(abs(LN.x), 0.0, 1.0);

    // Subtle internal satin sheen drifting along the prism length
    float flowPhase = vLocalPos.z * barLen * 0.42 + uTime * 1.05 * uFlowDir + seed * 6.2831;
    float silkSheen = 0.86 + 0.14 * (0.5 + 0.5 * sin(flowPhase));

    // Studio key light + rim specular reflection for physical glass/anodized-metal craft
    vec3 L1 = normalize(vec3(-0.28, 0.86, 0.42));
    vec3 H1 = normalize(L1 + V);
    float specKey = pow(max(dot(N, H1), 0.0), 34.0);

    vec3 L2 = normalize(vec3(0.35, 0.65, -0.68));
    vec3 H2 = normalize(L2 + V);
    float specRim = pow(max(dot(N, H2), 0.0), 22.0);

    // Refined vertical & longitudinal prism gradient (deep smoked base -> luminous crown)
    float vertGrad = mix(0.34, 1.0, smoothstep(0.0, 0.92, ay));
    float longGrad = mix(0.76, 1.06, smoothstep(-0.5, 0.5, vLocalPos.z));

    // Crisp beveled edges & controlled razor-thin central luminous spine
    float bevelEdge = smoothstep(0.66, 0.97, max(ax, az));
    float spineMask = exp(-ax * ax * 18.0) * (0.35 + 0.65 * topFace);
    float frontTip = smoothstep(0.28, 0.5, vLocalPos.z);

    vec3 bodyCol = vColor * (0.44 + 0.34 * topFace - 0.12 * sideFace) * vertGrad * longGrad * silkSheen;
    bodyCol += vColor * activeBoost * (0.20 + 0.18 * frontTip);

    vec3 edgeCol = mix(vColor, vCoreColor, 0.52) * (
        bevelEdge * (0.42 + 0.36 * fresnel + activeBoost * 0.28) +
        fresnel * 0.28 +
        specKey * 0.46 +
        specRim * 0.24
    );

    float spineIntensity = spineMask * (0.32 + activeBoost * 0.48) + frontTip * activeBoost * 0.24;
    vec3 spineCol = mix(vColor, vCoreColor, 0.72) * spineIntensity;

    vec3 finalCol = bodyCol + edgeCol + spineCol;

    // Restrained hue-preserving HDR ceiling: stacked chords never blow out to white
    float maxC = max(finalCol.r, max(finalCol.g, finalCol.b));
    if (maxC > 0.001) {
        float target = 1.38 * (1.0 - exp(-maxC * 0.86));
        finalCol *= target / maxC;
    }

    float fogT = smoothstep(uFogNear, uFogFar, vCamDist);
    float vis = fade * (1.0 - fogT);
    float alpha = clamp((0.88 + bevelEdge * 0.08 + activeBoost * 0.08) * vis, 0.0, 0.98);

    gl_FragColor = vec4(finalCol * vis, alpha);
}
`;

export function createNoteBarMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        uniforms: {
            uTime: { value: 0 },
            uFlowDir: { value: 1.0 },
            uFogNear: { value: 28.0 },
            uFogFar: { value: 64.0 },
        },
        vertexShader: NOTE_BAR_VERT,
        fragmentShader: NOTE_BAR_FRAG,
        transparent: true,
        depthWrite: true,
        depthTest: true,
        toneMapped: true,
    });
}

// ============================================================================
// 2. GLOSSY PIANO-LACQUER FALLBOARD / MIRROR SHELF (Fresnel + Soft Reflection)
// ============================================================================

const LACQUER_VERT = /* glsl */ `
uniform mat4 uReflViewProj;
uniform float uDeckY;
uniform float uHitZ;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec4 vReflClip;
varying vec4 vHitClip;

void main() {
    vUv = uv;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    vReflClip = uReflViewProj * worldPos;
    vHitClip = uReflViewProj * vec4(worldPos.x, uDeckY, uHitZ, 1.0);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const LACQUER_FRAG = /* glsl */ `
uniform sampler2D uReflMap;
uniform sampler2D uFlareMap;
uniform vec2 uTexelSize;
uniform float uHalfWidth;
uniform float uHitZ;
uniform vec3 uLeftColor;
uniform vec3 uCenterColor;
uniform vec3 uRightColor;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec4 vReflClip;
varying vec4 vHitClip;

vec3 sampleBlurredRefl(vec2 uv, float spread) {
    if (uv.x < 0.001 || uv.x > 0.999 || uv.y < 0.001 || uv.y > 0.999) return vec3(0.0);
    vec2 offX = vec2(uTexelSize.x * spread * 0.9, 0.0);
    vec2 offY = vec2(0.0, uTexelSize.y * spread * 1.75);
    vec3 c0 = texture2D(uReflMap, uv).rgb * 0.28;
    vec3 cy1 = texture2D(uReflMap, clamp(uv + offY, 0.002, 0.998)).rgb * 0.19;
    vec3 cy2 = texture2D(uReflMap, clamp(uv - offY, 0.002, 0.998)).rgb * 0.19;
    vec3 cy3 = texture2D(uReflMap, clamp(uv + offY * 2.1, 0.002, 0.998)).rgb * 0.09;
    vec3 cy4 = texture2D(uReflMap, clamp(uv - offY * 2.1, 0.002, 0.998)).rgb * 0.09;
    vec3 cx1 = texture2D(uReflMap, clamp(uv + offX, 0.002, 0.998)).rgb * 0.08;
    vec3 cx2 = texture2D(uReflMap, clamp(uv - offX, 0.002, 0.998)).rgb * 0.08;
    return c0 + cy1 + cy2 + cy3 + cy4 + cx1 + cx2;
}

void main() {
    float dz = max(0.0, uHitZ - vWorldPos.z);

    // Dissolve smoothly into pure #000000 void so upper backdrop stays crisp & pitch-black at edges
    float xNorm = clamp(vWorldPos.x / max(0.001, uHalfWidth * 2.0) + 0.5, 0.0, 1.0);
    float edgeMaskX = smoothstep(0.0, 0.025, vUv.x) * smoothstep(1.0, 0.975, vUv.x);
    float depthFade = exp(-dz * 0.078) * smoothstep(30.0, 3.5, dz);
    float mask = edgeMaskX * depthFade;
    if (mask <= 0.001) discard;

    vec3 V = normalize(cameraPosition - vWorldPos);
    float ndotv = clamp(V.y, 0.0, 1.0);

    // Rich glossy Steinway black polyester lacquer Fresnel curve (expressive across Studio, Cinematic & Overhead)
    float fresnel = 0.28 + 0.58 * pow(1.0 - ndotv, 1.95);

    // 1. Planar shelf reflection (captures sculpted note bars floating above the lacquer deck)
    // 2. Curved fallboard cove reflection (captures rising silky light filaments & chord bloom right behind felt)
    vec3 reflCol = vec3(0.0);
    if (vReflClip.w > 0.001 && vHitClip.w > 0.001) {
        vec2 rUv = (vReflClip.xy / vReflClip.w) * 0.5 + 0.5;
        vec2 hUv = (vHitClip.xy / vHitClip.w) * 0.5 + 0.5;
        float spread = 1.15 + min(6.2, dz * 0.30);

        vec3 planarCol = sampleBlurredRefl(rUv, spread);

        // Curved Steinway fallboard cove maps dz behind the felt upward through the ascending filament column
        vec2 coveUv = vec2(rUv.x, hUv.y + (hUv.y - rUv.y) * 0.88);
        float coveWeight = exp(-dz * 0.115);
        vec3 filamentCol = sampleBlurredRefl(coveUv, spread * 1.18) * coveWeight;

        reflCol = planarCol * 1.25 + filamentCol * 1.62;
    }

    // Horizon line & active note flare reflection right along the glossy lacquer lip
    vec3 baseTheme = xNorm < 0.5
        ? mix(uLeftColor, uCenterColor, xNorm * 2.0)
        : mix(uCenterColor, uRightColor, (xNorm - 0.5) * 2.0);
    vec4 f0 = texture2D(uFlareMap, vec2(xNorm, 0.5));
    vec4 fL = texture2D(uFlareMap, vec2(clamp(xNorm - 0.015, 0.0, 1.0), 0.5));
    vec4 fR = texture2D(uFlareMap, vec2(clamp(xNorm + 0.015, 0.0, 1.0), 0.5));
    vec4 flare = f0 * 0.5 + (fL + fR) * 0.25;
    vec3 horizonHue = flare.a > 0.01 ? mix(baseTheme, flare.rgb, smoothstep(0.01, 0.14, flare.a)) : baseTheme;

    float horizonMirror = exp(-dz * 1.28) * (0.20 + flare.a * 0.72);
    float flareStreak = exp(-dz * 0.25) * flare.a * 0.46;

    // Warm obsidian-amber darkroom lacquer sheen right behind the crimson felt (fades cleanly to #000000)
    float centerCrown = 0.62 + 0.38 * sin(xNorm * 3.14159);
    float fallboardBody = exp(-dz * 0.34) * centerCrown * (0.48 + 0.52 * fresnel);
    vec3 baseLacquer = vec3(0.019, 0.016, 0.015) * fallboardBody;

    // Crisp warm specular bevel hairline right behind the felt strip grounding the fallboard edge
    float frontBevel = exp(-dz * 13.0) * 0.058 * centerCrown;
    baseLacquer += vec3(0.92, 0.85, 0.76) * frontBevel;

    vec3 total = baseLacquer
               + reflCol * (fresnel * 1.65)
               + horizonHue * (horizonMirror + flareStreak) * (0.56 + 0.44 * fresnel);

    // Soft HDR knee so multi-note chord reflections stay velvety, luminous, and rich in the black lacquer
    float maxC = max(total.r, max(total.g, total.b));
    if (maxC > 0.001) {
        float capped = 1.16 * (1.0 - exp(-maxC * 0.92));
        total *= capped / maxC;
    }

    gl_FragColor = vec4(total * mask, 1.0);
}
`;

export function createLacquerFallboardMaterial(
    reflTex: THREE.Texture,
    flareTex: THREE.DataTexture,
): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        uniforms: {
            uReflMap: { value: reflTex },
            uFlareMap: { value: flareTex },
            uReflViewProj: { value: new THREE.Matrix4() },
            uTexelSize: { value: new THREE.Vector2(1 / 512, 1 / 512) },
            uHalfWidth: { value: 18 },
            uDeckY: { value: 0.98 },
            uHitZ: { value: -0.26 },
            uLeftColor: { value: new THREE.Color("#66b2ff") },
            uCenterColor: { value: new THREE.Color("#bfd0e6") },
            uRightColor: { value: new THREE.Color("#f3bd68") },
        },
        vertexShader: LACQUER_VERT,
        fragmentShader: LACQUER_FRAG,
        transparent: false,
        depthWrite: true,
        depthTest: true,
        toneMapped: true,
    });
}

// ============================================================================
// 3. RAZOR-SHARP LUMINOUS HORIZON BAR (Restrained Dual-Tone HDR)
// ============================================================================

const HORIZON_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const HORIZON_FRAG = /* glsl */ `
uniform float uTime;
uniform vec3 uLeftColor;
uniform vec3 uCenterColor;
uniform vec3 uRightColor;
uniform vec3 uCoreColor;
uniform sampler2D uFlareMap;

varying vec2 vUv;

void main() {
    float dy = abs(vUv.y - 0.5) * 2.0;

    vec3 baseTheme = vUv.x < 0.5
        ? mix(uLeftColor, uCenterColor, vUv.x * 2.0)
        : mix(uCenterColor, uRightColor, (vUv.x - 0.5) * 2.0);

    vec4 f0 = texture2D(uFlareMap, vec2(vUv.x, 0.5));
    vec4 fL = texture2D(uFlareMap, vec2(clamp(vUv.x - 0.008, 0.0, 1.0), 0.5));
    vec4 fR = texture2D(uFlareMap, vec2(clamp(vUv.x + 0.008, 0.0, 1.0), 0.5));
    vec4 flare = f0 * 0.5 + (fL + fR) * 0.25;
    float surge = flare.a;
    vec3 surgeColor = surge > 0.01 ? mix(baseTheme, flare.rgb, smoothstep(0.01, 0.14, surge)) : baseTheme;

    float shimmer = 0.95 + 0.05 * sin(vUv.x * 28.0 - uTime * 1.6);
    float edgeFade = smoothstep(0.0, 0.018, vUv.x) * smoothstep(1.0, 0.982, vUv.x);

    float hairline = exp(-dy * dy * 210.0);
    float innerGlow = exp(-dy * dy * 26.0);
    float outerHalo = exp(-dy * dy * 5.2);

    vec3 lineCol = mix(baseTheme, uCoreColor, 0.32) * hairline * (0.96 * shimmer);
    lineCol += baseTheme * innerGlow * (0.28 * shimmer);
    lineCol += baseTheme * outerHalo * 0.075;

    float flareCore = exp(-dy * dy * (115.0 / (1.0 + surge * 0.95)));
    float flareHalo = exp(-dy * dy * 7.2);
    vec3 surgeCol = mix(surgeColor, uCoreColor, 0.38) * flareCore * surge * 1.22;
    surgeCol += surgeColor * flareHalo * surge * 0.48;

    vec3 total = (lineCol + surgeCol) * edgeFade;

    float maxC = max(total.r, max(total.g, total.b));
    if (maxC > 0.001) {
        float capped = 1.34 * (1.0 - exp(-maxC * 0.85));
        total *= capped / maxC;
    }

    float alpha = clamp((hairline * 0.95 + innerGlow * 0.44 + outerHalo * 0.14 + surge * flareHalo * 0.78) * edgeFade, 0.0, 1.0);
    gl_FragColor = vec4(total, alpha);
}
`;

export function createHorizonMaterial(flareTex: THREE.DataTexture): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        uniforms: {
            uTime: { value: 0 },
            uLeftColor: { value: new THREE.Color("#66b2ff") },
            uCenterColor: { value: new THREE.Color("#bfd0e6") },
            uRightColor: { value: new THREE.Color("#f3bd68") },
            uCoreColor: { value: new THREE.Color("#fff9ef") },
            uFlareMap: { value: flareTex },
        },
        vertexShader: HORIZON_VERT,
        fragmentShader: HORIZON_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        toneMapped: false,
    });
}

// ============================================================================
// 4. RESTRAINED CONTACT IMPACT FLARE
// ============================================================================

const FLARE_VERT = /* glsl */ `
attribute vec3 aColor;
attribute vec3 aCoreColor;
attribute float aStrength;

varying vec2 vUv;
varying vec3 vColor;
varying vec3 vCoreColor;
varying float vStrength;

void main() {
    vUv = uv;
    vColor = aColor;
    vCoreColor = aCoreColor;
    vStrength = aStrength;
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}
`;

const FLARE_FRAG = /* glsl */ `
varying vec2 vUv;
varying vec3 vColor;
varying vec3 vCoreColor;
varying float vStrength;

void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r = length(p);
    if (r > 1.0 || vStrength <= 0.002) discard;

    float core = exp(-r * r * 28.0);
    float hStreak = exp(-p.y * p.y * 78.0) * exp(-p.x * p.x * 4.0);
    float vLance = exp(-p.x * p.x * 58.0) * exp(-p.y * p.y * 6.5);
    float aura = exp(-r * r * 6.2);

    vec3 col = vCoreColor * (core * 0.88 + hStreak * 0.34)
             + vColor * (aura * 0.44 + hStreak * 0.46 + vLance * 0.28);

    float intensity = vStrength * smoothstep(1.0, 0.2, r);
    vec3 outCol = col * intensity;
    float m = max(outCol.r, max(outCol.g, outCol.b));
    if (m > 0.001) {
        outCol *= (1.14 * (1.0 - exp(-m * 0.9))) / m;
    }
    gl_FragColor = vec4(outCol, clamp(intensity * (core * 0.72 + aura * 0.45 + hStreak * 0.30), 0.0, 0.88));
}
`;

export function createImpactFlareMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        vertexShader: FLARE_VERT,
        fragmentShader: FLARE_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        toneMapped: false,
    });
}

// ============================================================================
// 5. LONG, SILKY ASCENDING LIGHT FILAMENTS
// ============================================================================

const RIBBON_VERT = /* glsl */ `
attribute vec2 aUv;       // x = 0 (head) .. 1 (tail), y = -1 .. +1 across width
attribute vec3 aColor;
attribute vec3 aCoreColor;
attribute float aAlpha;
attribute float aSeed;

varying vec2 vUv;
varying vec3 vColor;
varying vec3 vCoreColor;
varying float vAlpha;
varying float vSeed;

void main() {
    vUv = aUv;
    vColor = aColor;
    vCoreColor = aCoreColor;
    vAlpha = aAlpha;
    vSeed = aSeed;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const RIBBON_FRAG = /* glsl */ `
uniform float uTime;

varying vec2 vUv;
varying vec3 vColor;
varying vec3 vCoreColor;
varying float vAlpha;
varying float vSeed;

void main() {
    if (vAlpha <= 0.002) discard;

    float u = vUv.x;
    float v = vUv.y;

    // Ultra-fine luminous silk filament core + translucent gossamer veil
    float filamentSpine = exp(-v * v * 15.0);
    float silkVeil = exp(-v * v * 2.35);

    float headFade = smoothstep(0.0, 0.11, u);
    float tailFade = pow(smoothstep(1.0, 0.03, u), 1.38);
    float lengthEnv = headFade * tailFade;

    float silkFlow = 0.88 + 0.12 * sin(u * 9.5 - uTime * 3.6 + vSeed * 6.2831);

    vec3 col = mix(vColor * 1.24, vCoreColor * 1.56, filamentSpine * 0.52);
    float alpha = (silkVeil * 0.48 + filamentSpine * 0.62) * lengthEnv * vAlpha * silkFlow;

    vec3 outCol = col * alpha;
    float maxC = max(outCol.r, max(outCol.g, outCol.b));
    if (maxC > 0.001) {
        outCol *= (1.18 * (1.0 - exp(-maxC * 0.92))) / maxC;
    }

    gl_FragColor = vec4(outCol, clamp(alpha, 0.0, 0.84));
}
`;

export function createVortexRibbonMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        uniforms: {
            uTime: { value: 0 },
        },
        vertexShader: RIBBON_VERT,
        fragmentShader: RIBBON_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        toneMapped: false,
    });
}

// ============================================================================
// 6. ULTRA-FINE DRIFTING LUMINOUS DUST MOTES
// ============================================================================

const EMBER_VERT = /* glsl */ `
attribute vec3 aColor;
attribute vec3 aCoreColor;
attribute float aAlpha;
attribute float aSize;
attribute float aSeed;

uniform float uScale;
uniform float uPixelRatio;
uniform float uTime;

varying vec3 vColor;
varying vec3 vCoreColor;
varying float vAlpha;
varying float vFlicker;

void main() {
    vColor = aColor;
    vCoreColor = aCoreColor;
    vAlpha = aAlpha;

    // Slow, calm studio dust breathing rather than rapid spark flicker
    float flk = 0.78 + 0.22 * sin(uTime * (3.2 + aSeed * 4.5) + aSeed * 31.0);
    vFlicker = flk;

    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    float px = aSize * uScale / max(1.0, -mvPos.z);
    gl_PointSize = aAlpha > 0.002 ? clamp(px, 1.1 * uPixelRatio, 3.1 * uPixelRatio) : 0.0;
    gl_Position = projectionMatrix * mvPos;
}
`;

const EMBER_FRAG = /* glsl */ `
varying vec3 vColor;
varying vec3 vCoreColor;
varying float vAlpha;
varying float vFlicker;

void main() {
    if (vAlpha <= 0.002) discard;
    vec2 p = (gl_PointCoord - 0.5) * 2.0;
    float r2 = dot(p, p);
    if (r2 > 1.0) discard;

    float pinpoint = exp(-r2 * 16.0);
    float halo = exp(-r2 * 4.4);

    vec3 col = mix(vColor * 1.18, vCoreColor * 1.65, pinpoint * 0.72);
    float a = (pinpoint * 0.82 + halo * 0.26) * vAlpha * vFlicker;

    gl_FragColor = vec4(col * a, clamp(a, 0.0, 0.88));
}
`;

export function createEmberSparkMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        uniforms: {
            uScale: { value: 500 },
            uPixelRatio: { value: 1 },
            uTime: { value: 0 },
        },
        vertexShader: EMBER_VERT,
        fragmentShader: EMBER_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
    });
}

// ============================================================================
// 7. WARM STUDIO DARKROOM VIGNETTE & UPWARD CHORD LIGHT BLOOM
// ============================================================================

const STUDIO_AMBIENCE_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const STUDIO_AMBIENCE_FRAG = /* glsl */ `
uniform sampler2D uFlareMap;
uniform vec3 uVignetteColor;
uniform vec3 uBloomTint;
uniform vec3 uLeftColor;
uniform vec3 uRightColor;
uniform float uChordEnergy; // 0..1 smooth chord bloom intensity

varying vec2 vUv;

void main() {
    // vUv.x: 0..1 across wide studio backdrop, vUv.y: 0 (horizon base) .. 1 (upper darkroom ceiling)
    float dx = (vUv.x - 0.5) * 2.0;
    float dy = vUv.y;

    // 1. Subtle radial warm-amber/obsidian gallery glow behind the upper piano zone (pure #000000 outer contrast, zero grey fog)
    float horizonBlend = smoothstep(0.0, 0.05, dy);
    float radialX = exp(-dx * dx * 2.5);
    float radialY = exp(-pow((dy - 0.12) * 2.45, 2.0)) * horizonBlend;
    float baseAura = radialX * radialY;
    vec3 warmVignette = uVignetteColor * (baseAura * 0.56);

    // 2. Subtle upward light bloom on notes & stacked chords rising smoothly from the active keyboard zone
    float pianoSpanX = clamp((vUv.x - 0.14) / 0.72, 0.0, 1.0);
    float pianoMask = smoothstep(0.08, 0.22, vUv.x) * smoothstep(0.92, 0.78, vUv.x);

    // Wide multi-tap blur of active notes along the horizon so upward bloom feels atmospheric and silky
    vec4 f0 = texture2D(uFlareMap, vec2(pianoSpanX, 0.5));
    vec4 f1 = texture2D(uFlareMap, vec2(clamp(pianoSpanX - 0.045, 0.0, 1.0), 0.5));
    vec4 f2 = texture2D(uFlareMap, vec2(clamp(pianoSpanX + 0.045, 0.0, 1.0), 0.5));
    vec4 f3 = texture2D(uFlareMap, vec2(clamp(pianoSpanX - 0.095, 0.0, 1.0), 0.5));
    vec4 f4 = texture2D(uFlareMap, vec2(clamp(pianoSpanX + 0.095, 0.0, 1.0), 0.5));
    vec4 softFlare = f0 * 0.30 + (f1 + f2) * 0.23 + (f3 + f4) * 0.12;

    vec3 regTone = mix(uLeftColor, uRightColor, pianoSpanX);
    vec3 localHue = softFlare.a > 0.01 ? mix(regTone, softFlare.rgb, 0.65) : regTone;
    vec3 chordHue = mix(localHue, uBloomTint, 0.42);

    // Vertical upward bloom column + wide chord wash when multiple notes resonate together
    float columnRise = exp(-dy * (3.6 - uChordEnergy * 1.15)) * smoothstep(0.0, 0.06, dy);
    float localUpward = softFlare.a * columnRise * pianoMask * (0.10 + uChordEnergy * 0.16);
    float chordWash = uChordEnergy * radialX * exp(-dy * 2.45) * smoothstep(0.0, 0.08, dy) * 0.11;

    vec3 upwardBloom = chordHue * (localUpward + chordWash);
    vec3 total = warmVignette + upwardBloom;

    // Strict soft cap so the darkroom stays intimate, velvety, and high-contrast
    float maxC = max(total.r, max(total.g, total.b));
    if (maxC > 0.0005) {
        float capped = 0.34 * (1.0 - exp(-maxC * 2.4));
        total *= capped / maxC;
    }

    gl_FragColor = vec4(total, 1.0);
}
`;

export function createStudioAmbienceMaterial(flareTex: THREE.DataTexture): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        uniforms: {
            uFlareMap: { value: flareTex },
            uVignetteColor: { value: new THREE.Color("#26190e") },
            uBloomTint: { value: new THREE.Color("#f6c97e") },
            uLeftColor: { value: new THREE.Color("#66b2ff") },
            uRightColor: { value: new THREE.Color("#f3bd68") },
            uChordEnergy: { value: 0 },
        },
        vertexShader: STUDIO_AMBIENCE_VERT,
        fragmentShader: STUDIO_AMBIENCE_FRAG,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        toneMapped: true,
    });
}

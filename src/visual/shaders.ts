import * as THREE from "three";

// ============================================================================
// 1. PRE-BLURRED WALLPAPER BACKDROP WITH CROSSFADE & REACTIVE LIGHT COLUMNS
// ============================================================================

const WALLPAPER_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.9999, 1.0);
}
`;

const WALLPAPER_FRAG = /* glsl */ `
uniform sampler2D uTexPrev;
uniform sampler2D uTexCurr;
uniform sampler2D uActivityMap;
uniform float uMix;
uniform float uScreenAspect;
uniform float uTexAspect;
uniform vec3 uGlowLeft;
uniform vec3 uGlowRight;
uniform float uGlowEnergy;

varying vec2 vUv;

vec2 coverUv(vec2 uv, float screenAsp, float texAsp) {
    vec2 s = vec2(1.0);
    if (screenAsp > texAsp) {
        s.y = texAsp / max(screenAsp, 0.001);
    } else {
        s.x = screenAsp / max(texAsp, 0.001);
    }
    return (uv - 0.5) * s + 0.5;
}

void main() {
    vec2 uv = coverUv(vUv, uScreenAspect, uTexAspect);
    vec3 cPrev = texture2D(uTexPrev, uv).rgb;
    vec3 cCurr = texture2D(uTexCurr, uv).rgb;
    vec3 col = mix(cPrev, cCurr, clamp(uMix, 0.0, 1.0));

    // Soft per-key / per-chord warm rising light columns projected subtly onto the blurred wallpaper
    float dy = max(0.0, vUv.y - 0.16);
    float baseRise = smoothstep(0.04, 0.22, vUv.y);

    vec4 a0 = texture2D(uActivityMap, vec2(vUv.x, 0.5));
    vec4 aL1 = texture2D(uActivityMap, vec2(clamp(vUv.x - 0.032, 0.0, 1.0), 0.5));
    vec4 aR1 = texture2D(uActivityMap, vec2(clamp(vUv.x + 0.032, 0.0, 1.0), 0.5));
    vec4 aL2 = texture2D(uActivityMap, vec2(clamp(vUv.x - 0.075, 0.0, 1.0), 0.5));
    vec4 aR2 = texture2D(uActivityMap, vec2(clamp(vUv.x + 0.075, 0.0, 1.0), 0.5));
    vec4 act = a0 * 0.34 + (aL1 + aR1) * 0.22 + (aL2 + aR2) * 0.11;

    if (act.a > 0.003) {
        float colRise = exp(-dy * (3.2 - uGlowEnergy * 0.7)) * baseRise;
        vec3 colHue = act.rgb / max(act.a, 0.01);
        colHue = mix(colHue, vec3(1.0, 0.96, 0.88), 0.18);
        col += colHue * (act.a * colRise * 0.26);
    }

    if (uGlowEnergy > 0.002) {
        vec3 horizonHue = mix(uGlowLeft, uGlowRight, clamp(vUv.x, 0.0, 1.0));
        float washRise = exp(-dy * 3.8) * baseRise;
        float dx = (vUv.x - 0.5) * 1.35;
        float horizEnv = exp(-dx * dx);
        col += horizonHue * (washRise * horizEnv * uGlowEnergy * 0.15);
    }

    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
}
`;

export function createWallpaperBackdropMaterial(
    prevTex: THREE.Texture,
    currTex: THREE.Texture,
    activityTex: THREE.DataTexture,
): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        uniforms: {
            uTexPrev: { value: prevTex },
            uTexCurr: { value: currTex },
            uActivityMap: { value: activityTex },
            uMix: { value: 1.0 },
            uScreenAspect: { value: 16 / 9 },
            uTexAspect: { value: 16 / 9 },
            uGlowLeft: { value: new THREE.Color("#5bb8f5") },
            uGlowRight: { value: new THREE.Color("#f7a44c") },
            uGlowEnergy: { value: 0.0 },
        },
        vertexShader: WALLPAPER_VERT,
        fragmentShader: WALLPAPER_FRAG,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
    });
}

// ============================================================================
// 2. EXPRESSIVE LIVING GLASS NOTE BARS (Incandescent Tip + Silky Tail Fade)
// ============================================================================

const NOTE_BAR_VERT = /* glsl */ `
attribute vec3 aColor;
attribute vec3 aCoreColor;
attribute vec2 aDims; // x = width, y = length (world units)
attribute vec4 aMeta; // x = activeBoost (0..1), y = fade (0..1), z = seed, w = isBlack (0/1)

varying vec3 vColor;
varying vec3 vCoreColor;
varying vec2 vDims;
varying vec4 vMeta;
varying vec2 vLocalXY;
varying vec4 vClipPos;

void main() {
    vColor = aColor;
    vCoreColor = aCoreColor;
    vDims = aDims;
    vMeta = aMeta;
    vLocalXY = position.xy; // -0.5 .. +0.5

    vec3 scaled = vec3(position.x * aDims.x, position.y * aDims.y, 0.0);
    vec4 worldPos = modelMatrix * instanceMatrix * vec4(scaled, 1.0);
    vec4 clipPos = projectionMatrix * viewMatrix * worldPos;
    vClipPos = clipPos;
    gl_Position = clipPos;
}
`;

const NOTE_BAR_FRAG = /* glsl */ `
uniform float uTime;
uniform float uViewportHeight;
uniform float uTopFadeStartPx;
uniform float uTopFadeEndPx;
uniform float uIsFreePlay;

varying vec3 vColor;
varying vec3 vCoreColor;
varying vec2 vDims;
varying vec4 vMeta;
varying vec2 vLocalXY;
varying vec4 vClipPos;

void main() {
    float activeBoost = vMeta.x;
    float baseFade = vMeta.y;
    float seed = vMeta.z;
    float isBlack = vMeta.w;

    // Smooth per-pixel top fade-in strictly below the floating top bar
    float ndcY = vClipPos.y / max(vClipPos.w, 0.0001);
    float pxFromTop = (1.0 - ndcY) * 0.5 * uViewportHeight;
    float topMask = smoothstep(uTopFadeStartPx, uTopFadeEndPx, pxFromTop);
    float vis = baseFade * topMask;
    if (vis <= 0.003) discard;

    // Exact world-unit SDF rounded rectangle (sleek ~3-4px architectural corner radius)
    vec2 halfSize = max(vDims * 0.5, vec2(0.04));
    vec2 p = vLocalXY * vDims;
    float cornerR = min(0.095, min(halfSize.x, halfSize.y) * 0.44);
    vec2 q = abs(p) - (halfSize - vec2(cornerR));
    float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - cornerR;

    float aa = max(fwidth(d), 0.0045);
    float shapeMask = 1.0 - smoothstep(-aa, aa, d);
    if (shapeMask <= 0.003) discard;

    // nx: 0 center .. 1 side wall | ny: 0 leading contact tip .. 1 trailing upper tail
    float nx = abs(p.x) / halfSize.x;
    float ny = clamp(vLocalXY.y + 0.5, 0.0, 1.0);

    // Living vertical energy gradient: luminous leading edge tapering smoothly into a silky tail
    // In Free Play, extend the upward ribbon tail fade & soften detached lower edge so short taps look graceful
    float tailEnergy = mix(
        1.0 - smoothstep(0.45, 1.0, ny) * 0.40,
        1.0 - smoothstep(0.24, 1.0, ny) * 0.56,
        uIsFreePlay
    );
    float tailAlpha = mix(
        1.0 - smoothstep(0.62, 1.0, ny) * 0.34,
        (1.0 - smoothstep(0.32, 1.0, ny) * 0.62) * mix(smoothstep(0.0, 0.18, ny), 1.0, activeBoost),
        uIsFreePlay
    );

    // Rich translucent glass body with jewel-deep optical side refraction walls
    vec3 deepWall = vColor * mix(0.36, 0.46, isBlack);
    vec3 bodyMid = mix(vColor, vCoreColor, 0.12 + 0.11 * (1.0 - ny));
    float wallMask = smoothstep(0.32, 0.96, nx);
    vec3 bodyCol = mix(bodyMid, deepWall, wallMask * 0.58) * tailEnergy;

    // Gentle living silk shimmer flowing down toward the leading edge
    float flowWave = 0.93 + 0.07 * sin(p.y * 1.9 + uTime * 2.2 + seed * 6.2831);
    bodyCol *= flowWave;

    // Luminous inner vertical glow spine (brightest near lower-middle, dissolving softly at tail)
    float coreX = nx * 1.75;
    float spineEnv = (1.0 - smoothstep(0.55, 1.0, ny)) * (0.55 + 0.45 * smoothstep(0.0, 0.14, ny));
    float innerCore = exp(-coreX * coreX) * spineEnv;

    // Incandescent leading contact lip & warm lower bloom right at the impact edge (ny -> 0)
    float tipCrescent = exp(-ny * ny * 38.0) * (1.0 - smoothstep(0.65, 1.0, nx));
    float tipBloom = exp(-ny * ny * 7.5);
    float leadPower = 0.52 + activeBoost * 0.85;

    // Sleek beveled glass highlights: crisp left-front ridge + inset specular highlight + dark outer contrast rim
    float bevelX = ((p.x / halfSize.x) + 0.50) * 5.4;
    float leftBevel = exp(-bevelX * bevelX) * (0.45 + 0.55 * tailEnergy) * 0.28;
    float innerRimLine = smoothstep(-0.092, -0.044, d) * (1.0 - smoothstep(-0.040, -0.018, d));
    float outerDarkRim = smoothstep(-0.044, -0.012, d) * (1.0 - smoothstep(-0.002, aa, d));
    float rimFade = 0.52 + 0.48 * (1.0 - smoothstep(0.55, 1.0, ny));

    vec3 coreTint = mix(vColor, vCoreColor, 0.68);
    vec3 incandescentTint = mix(vCoreColor, vec3(1.0, 0.99, 0.95), 0.74);
    vec3 rimTint = mix(vCoreColor, vec3(1.0), 0.54);
    vec3 darkEdgeCol = mix(vec3(0.025, 0.045, 0.085), vColor * 0.18, 0.42);

    vec3 finalCol = bodyCol
        + coreTint * (innerCore * (0.40 + activeBoost * 0.36) + tipBloom * leadPower * 0.40)
        + incandescentTint * (tipCrescent * (0.52 + activeBoost * 0.70))
        + rimTint * (innerRimLine * rimFade * (0.48 + activeBoost * 0.36) + leftBevel);

    // Subtle dark-edged contrast outline around perimeter so bars read crisply over bright suns & clouds
    float edgeDarkAmt = outerDarkRim * (0.64 - activeBoost * 0.16) * (0.58 + 0.42 * tailAlpha);
    finalCol = mix(finalCol, darkEdgeCol, clamp(edgeDarkAmt, 0.0, 0.72));

    // Hue-preserving soft HDR ceiling so stacked chords glow richly without harsh white clipping
    float m = max(finalCol.r, max(finalCol.g, finalCol.b));
    if (m > 0.001) {
        finalCol *= (1.26 * (1.0 - exp(-m * 0.94))) / m;
    }

    float alpha = (0.84 * tailAlpha + innerRimLine * 0.14 + outerDarkRim * 0.24 + tipBloom * 0.12 + activeBoost * 0.10) * shapeMask * vis;
    gl_FragColor = vec4(finalCol, clamp(alpha, 0.0, 0.97));
    #include <colorspace_fragment>
}
`;

export function createSleekNoteBarMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        uniforms: {
            uTime: { value: 0 },
            uViewportHeight: { value: 900.0 },
            uTopFadeStartPx: { value: 58.0 },
            uTopFadeEndPx: { value: 132.0 },
            uIsFreePlay: { value: 1.0 },
        },
        vertexShader: NOTE_BAR_VERT,
        fragmentShader: NOTE_BAR_FRAG,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        toneMapped: false,
    });
}

// ============================================================================
// 3. RICH RADIAL KEY-CONTACT LIGHT SPILL (Keys, Adjacent Bevels & Felt Strip)
// ============================================================================

const CONTACT_GLOW_VERT = /* glsl */ `
attribute vec3 aColor;
attribute vec3 aCoreColor;
attribute float aStrength;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vColor;
varying vec3 vCoreColor;
varying float vStrength;

void main() {
    vUv = uv;
    vColor = aColor;
    vCoreColor = aCoreColor;
    vStrength = aStrength;
    vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

const CONTACT_GLOW_FRAG = /* glsl */ `
uniform float uMaxZ;

varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vColor;
varying vec3 vCoreColor;
varying float vStrength;

void main() {
    if (vStrength <= 0.002) discard;

    // Feather smoothly forward over rear key zone without obscuring keycap letters
    float frontClip = 1.0 - smoothstep(uMaxZ - 0.85, uMaxZ, vWorldPos.z);
    if (frontClip <= 0.002) discard;

    vec2 p = vUv * 2.0 - 1.0;
    float r2 = dot(p, p);
    if (r2 >= 1.0) discard;

    float edgeZero = 1.0 - smoothstep(0.42, 1.0, r2);
    float hotCore = exp(-p.x * p.x * 7.2 - p.y * p.y * 18.0);
    float feltSpill = exp(-p.x * p.x * 2.1 - p.y * p.y * 4.2);

    vec3 col = vCoreColor * (hotCore * 0.92) + vColor * (feltSpill * 0.82);
    float alpha = clamp(vStrength * edgeZero * frontClip * (hotCore * 0.78 + feltSpill * 0.54), 0.0, 0.90);

    gl_FragColor = vec4(col, alpha);
    #include <colorspace_fragment>
}
`;

export function createContactGlowMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        uniforms: {
            uMaxZ: { value: 1.85 },
        },
        vertexShader: CONTACT_GLOW_VERT,
        fragmentShader: CONTACT_GLOW_FRAG,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        toneMapped: false,
    });
}

// ============================================================================
// 4. LUSH OPTICAL PARTICLES: RISING LIGHT MIST PLUMES + FINE CURLING EMBERS
// ============================================================================

const OPTICAL_PARTICLE_VERT = /* glsl */ `
attribute vec2 aPaletteMix; // x = secondary(0) -> primary(1) blend, y = highlight lift (0..1)
attribute float aAlpha;
attribute float aSize;
attribute float aAge;   // 0..1 normalized lifetime
attribute float aKind;  // 0.0 = fine glowing ember, 0.5 = medium bokeh ember, 1.0 = soft rising light mist plume
attribute float aSeed;

uniform float uProjScale;
uniform float uPixelRatio;
uniform float uTime;
uniform vec3 uColorLeft;
uniform vec3 uColorLeftHi;
uniform vec3 uColorRight;
uniform vec3 uColorRightHi;

varying vec3 vColor;
varying vec3 vCoreColor;
varying float vAlpha;
varying float vAge;
varying float vKind;
varying float vTwinkle;
varying vec4 vClipPos;

void main() {
    vec3 leftCol = mix(uColorLeft, uColorLeftHi, clamp(aPaletteMix.y, 0.0, 1.0));
    vec3 rightCol = mix(uColorRight, uColorRightHi, clamp(aPaletteMix.y, 0.0, 1.0));
    vec3 noteCol = mix(leftCol, rightCol, clamp(aPaletteMix.x, 0.0, 1.0));
    vColor = noteCol;
    vCoreColor = mix(noteCol, vec3(1.0), 0.42);
    vAlpha = aAlpha;
    vAge = aAge;
    vKind = aKind;

    float isMist = step(0.85, aKind);
    float freq = mix(5.8, 1.6, aKind) + aSeed * 3.0;
    float tw = mix(0.68, 0.92, isMist) + mix(0.32, 0.08, isMist) * sin(uTime * freq + aSeed * 47.0);
    vTwinkle = tw;

    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    float px = aSize * uProjScale / max(1.0, -mvPos.z);

    // Embers taper smoothly all the way down to 0px; mist plumes stay wide & ultra-soft
    float maxPx = mix(mix(6.8, 12.5, clamp(aKind * 2.0, 0.0, 1.0)), 44.0, isMist) * uPixelRatio;
    float minPx = mix(0.6, 12.0, isMist) * uPixelRatio;
    gl_PointSize = aAlpha > 0.002 && aSize > 0.001 ? clamp(px, minPx, maxPx) : 0.0;

    vec4 clipPos = projectionMatrix * mvPos;
    vClipPos = clipPos;
    gl_Position = clipPos;
}
`;

const OPTICAL_PARTICLE_FRAG = /* glsl */ `
uniform float uViewportHeight;
uniform float uTopFadeStartPx;
uniform float uTopFadeEndPx;

varying vec3 vColor;
varying vec3 vCoreColor;
varying float vAlpha;
varying float vAge;
varying float vKind;
varying float vTwinkle;
varying vec4 vClipPos;

void main() {
    if (vAlpha <= 0.002) discard;

    // Strictly circular soft Gaussian falloff: hard discard outside d = 0.5 & smooth zero-edge envelope
    float d = length(gl_PointCoord - 0.5);
    if (d >= 0.5) discard;

    float r2 = d * d * 4.0;
    float edgeZero = 1.0 - smoothstep(0.0, 0.5, d);
    edgeZero = edgeZero * edgeZero * (3.0 - 2.0 * edgeZero);

    // Smooth fade before top bar
    float ndcY = vClipPos.y / max(vClipPos.w, 0.0001);
    float pxFromTop = (1.0 - ndcY) * 0.5 * uViewportHeight;
    float topMask = smoothstep(uTopFadeStartPx, uTopFadeEndPx + 24.0, pxFromTop);

    float profile;
    vec3 col;

    if (vKind > 0.85) {
        // (a) Soft low-opacity rising light mist / volumetric plume
        profile = exp(-r2 * 2.4) * edgeZero;
        float coreLift = (1.0 - smoothstep(0.0, 0.65, vAge)) * 0.35 * exp(-r2 * 4.5);
        col = mix(vColor, vCoreColor, coreLift);
    } else {
        // (b) Fine & medium glowing golden/tinted embers
        float med = clamp(vKind * 2.0, 0.0, 1.0);
        float sharpCore = exp(-r2 * mix(18.0, 9.0, med));
        float softHalo = exp(-r2 * mix(4.6, 2.7, med)) * mix(0.36, 0.48, med);
        profile = (sharpCore * 0.94 + softHalo) * edgeZero;

        // Bright warm incandescent core at birth shifting cleanly into pure adaptive color
        float coreMix = (1.0 - smoothstep(0.0, 0.56, vAge)) * mix(0.88, 0.72, med) * exp(-r2 * 7.5);
        col = mix(vColor, vCoreColor, clamp(coreMix, 0.0, 1.0));
    }

    float a = profile * vAlpha * vTwinkle * topMask;
    if (a <= 0.0015) discard;

    gl_FragColor = vec4(col, clamp(a, 0.0, 0.88));
    #include <colorspace_fragment>
}
`;

export function createOpticalParticleMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
        uniforms: {
            uProjScale: { value: 560.0 },
            uPixelRatio: { value: 1.0 },
            uTime: { value: 0 },
            uViewportHeight: { value: 900.0 },
            uTopFadeStartPx: { value: 58.0 },
            uTopFadeEndPx: { value: 132.0 },
            uColorLeft: { value: new THREE.Color("#5bb8f5") },
            uColorLeftHi: { value: new THREE.Color("#b3e2ff") },
            uColorRight: { value: new THREE.Color("#f7a44c") },
            uColorRightHi: { value: new THREE.Color("#ffdfb8") },
        },
        vertexShader: OPTICAL_PARTICLE_VERT,
        fragmentShader: OPTICAL_PARTICLE_FRAG,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
    });
}

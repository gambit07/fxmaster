/**
 * SPDX-FileCopyrightText: 2026 Gambit
 */

#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float; precision highp int;
#else
precision mediump float; precision mediump int;
#endif

uniform sampler2D uSampler;
uniform sampler2D maskSampler;
uniform sampler2D movementMaskSampler;

uniform vec2  viewSize;
uniform vec4  inputSize;
uniform vec4  inputClamp;
uniform vec4  outputFrame;
uniform vec2  camFrac;
uniform float hasMask;
uniform float maskReady;
uniform vec4  movementMaskWorldRect;
uniform float movementMaskEnabled;
uniform float movementMaskReady;

/**
 * Effect parameters.
 */
uniform float time;
uniform vec3  color;
uniform float density;
uniform vec2  dimensions;
uniform float strength;
uniform float opacity;

uniform float windDeg;
uniform float windFieldDeg;
uniform float windPhase;
uniform vec2  windOffset;
uniform vec2  windAxis;
uniform float windBend;
uniform float speed;
uniform float highlightOnlyDistortion;
uniform float distortion;
uniform float turbulence;
uniform float swayStrength;
uniform float swayFrequency;
uniform float gustiness;
uniform float streakiness;
uniform float sheenStrength;

uniform int   uRegionShape;
uniform mat3  uCssToWorld;

uniform vec2  uCenter;
uniform vec2  uHalfSize;
uniform float uRotation;

uniform sampler2D uSdf;
uniform mat3  uUvFromWorld;
uniform vec2  uSdfScaleOff;
uniform float uSdfInsideMax;
uniform vec2  uSdfTexel;

uniform float uFadeWorld;
uniform float uFadePx;
uniform float uUsePct;
uniform float uFadePct;

/**
 * SDF-backed polygon percentage fades.
 */
uniform float uUseSdf;

#define MAX_EDGES 64
uniform float uEdgeCount;
uniform vec4  uEdges[MAX_EDGES];

uniform float invertMask;
uniform float maskSoft;
uniform float maskWorldReady;
uniform mat3  uMaskUvFromWorld;
uniform vec2  maskTexelUV;

varying vec2 vFilterCoord;
varying vec2 vTextureCoord;

/**
 * Noise utilities.
 */
float saturate(float x) { return clamp(x, 0.0, 1.0); }

float rand(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453123); }

float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  float a = rand(i), b = rand(i + vec2(1, 0)), c = rand(i + vec2(0, 1)), d = rand(i + vec2(1, 1));
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(a, b, u.x) + (c - a) * u.y * (1.0 - u.x) + (d - b) * u.x * u.y;
}

float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  mat2 rot = mat2(cos(0.5), sin(0.5), -sin(0.5), cos(0.5));
  for (int i = 0; i < 6; i++) {
    v += a * noise(p);
    p = rot * p * 2.1 + vec2(100.0);
    a *= 0.5;
  }
  return v;
}

float ridgeNoise(vec2 p) {
  float n = fbm(p);
  n = 1.0 - abs(2.0 * n - 1.0);
  return saturate(n * n * (3.0 - 2.0 * n));
}

/**
 * Geometry helpers.
 */
vec2 applyCssToWorld(vec2 css) { return (uCssToWorld * vec3(css, 1.0)).xy; }
vec2 fxmMaskUvFromCss(vec2 cssPx) {
  if (maskWorldReady > 0.5) {
    vec2 world = applyCssToWorld(cssPx);
    return (uMaskUvFromWorld * vec3(world, 1.0)).xy;
  }
  return cssPx / max(viewSize, vec2(1.0));
}

float fxmMaskSampleUv(vec2 uv) {
  if (maskWorldReady > 0.5 && (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0)) return 0.0;
  return clamp(texture2D(maskSampler, clamp(uv, vec2(0.0), vec2(1.0))).r, 0.0, 1.0);
}

float fxmMaskSample(vec2 cssPx) {
  return fxmMaskSampleUv(fxmMaskUvFromCss(cssPx));
}

vec2 fxmMaskTexel() {
  return (maskWorldReady > 0.5) ? maskTexelUV : (1.0 / max(viewSize, vec2(1.0)));
}


float worldPerCss() {
  vec2 col0 = vec2(uCssToWorld[0][0], uCssToWorld[1][0]);
  vec2 col1 = vec2(uCssToWorld[0][1], uCssToWorld[1][1]);
  return max(1e-6, 0.5 * (length(col0) + length(col1)));
}

vec2 rotateVec(vec2 p, float ang) {
  float c = cos(ang), s = sin(ang);
  return vec2(c * p.x - s * p.y, s * p.x + c * p.y);
}

float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / max(k, 1e-6), 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

float distToSegment(vec2 p, vec2 a, vec2 b) {
  vec2 ab = b - a;
  float t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
  vec2 c = a + t * ab;
  return length(p - c);
}

/**
 * Rectangle and ellipse signed distances.
 */
float sdRect(vec2 pW, vec2 center, vec2 halfSize, float rot) {
  vec2 p = rotateVec(pW - center, -rot);
  vec2 q = abs(p) - halfSize;
  float outside = length(max(q, 0.0));
  float inside = min(max(q.x, q.y), 0.0);
  return outside + inside;
}

float sdEllipse(vec2 pW, vec2 center, vec2 halfSize, float rot) {
  vec2 p = rotateVec(pW - center, -rot);
  float R = max(halfSize.x, halfSize.y);
  float r = length(p / max(halfSize, vec2(1e-6)));
  return (r - 1.0) * R;
}

/**
 * Polygon signed-distance helpers.
 */
vec2 worldToSdfUV(vec2 pW) {
  vec3 c0 = uUvFromWorld[0], c1 = uUvFromWorld[1];
  return vec2(c0.x * pW.x + c0.y * pW.y + c0.z,
              c1.x * pW.x + c1.y * pW.y + c1.z);
}

float sdfDecode(float t) { return t * uSdfScaleOff.x + uSdfScaleOff.y; }

float insideDistAt(vec2 uv) {
  uv = clamp(uv, 0.0, 1.0);
  float s = sdfDecode(texture2D(uSdf, uv).r);
  return max(-s, 0.0);
}

/**
 * Gaussian smoothing for inside distance.
 */
float sdPolySmooth(vec2 pW) {
  vec2 uv = worldToSdfUV(pW);
  vec2 t = (uSdfTexel.x > 0.0 && uSdfTexel.y > 0.0) ? uSdfTexel : vec2(1.0 / 1024.0);
  float di =
      1.0 * insideDistAt(uv + vec2(-t.x, -t.y)) +
      2.0 * insideDistAt(uv + vec2( 0.0, -t.y)) +
      1.0 * insideDistAt(uv + vec2( t.x, -t.y)) +
      2.0 * insideDistAt(uv + vec2(-t.x,  0.0)) +
      4.0 * insideDistAt(uv + vec2( 0.0,  0.0)) +
      2.0 * insideDistAt(uv + vec2( t.x,  0.0)) +
      1.0 * insideDistAt(uv + vec2(-t.x,  t.y)) +
      2.0 * insideDistAt(uv + vec2( 0.0,  t.y)) +
      1.0 * insideDistAt(uv + vec2( t.x,  t.y));
  di *= 1.0 / 16.0;
  return -di;
}

/**
 * Edge-anchored percentage fades.
 */
float fadePctRect(vec2 pW, float pct) {
  vec2 p = rotateVec(pW - uCenter, -uRotation);
  vec2 hs = max(uHalfSize, vec2(1e-6));
  float dx = hs.x - abs(p.x);
  float dy = hs.y - abs(p.y);
  float inrad = min(hs.x, hs.y);
  float band = max(pct * inrad, 1e-6);
  float d = smin(dx, dy, band);
  return clamp(d / band, 0.0, 1.0);
}

float fadePctEllipse(vec2 pW, float pct) {
  vec2 p = rotateVec(pW - uCenter, -uRotation);
  vec2 n = p / max(uHalfSize, vec2(1e-6));
  float r = length(n);
  float band = max(pct, 1e-6);
  return clamp((1.0 - r) / band, 0.0, 1.0);
}

float fadePctPoly_edges(vec2 pW, float pct) {
  float inradFallback = 0.5 * max(uSdfScaleOff.x, 1e-6);
  float inrad = (uSdfInsideMax > 0.0) ? uSdfInsideMax : inradFallback;
  float band = max(pct * inrad, 1e-6);

  float dMin = 1e20;
  for (int i = 0; i < MAX_EDGES; ++i) {
    if (float(i) >= uEdgeCount) break;
    vec4 AB = uEdges[i];
    float di = distToSegment(pW, AB.xy, AB.zw);
    dMin = min(dMin, di);
  }

  return clamp(dMin / band, 0.0, 1.0);
}

float fadePctPoly_sdf(vec2 pW, float pct) {
  float inradFallback = 0.5 * max(uSdfScaleOff.x, 1e-6);
  float inrad = (uSdfInsideMax > 0.0) ? uSdfInsideMax : inradFallback;
  float band = max(pct * inrad, 1e-6);
  float insideD = max(-sdPolySmooth(pW), 0.0);
  return clamp(insideD / band, 0.0, 1.0);
}

/**
 * Absolute fades.
 */
float maskPolySdf_abs(vec2 pW, float fadeWorld) {
  float d = sdPolySmooth(pW);
  return 1.0 - smoothstep(0.0, fadeWorld, d + fadeWorld);
}

float maskAnalytic_abs(vec2 pW, float fadeWorld, int shape) {
  float sd = (shape == 1)
    ? sdRect(pW, uCenter, uHalfSize, uRotation)
    : sdEllipse(pW, uCenter, uHalfSize, uRotation);
  return 1.0 - smoothstep(0.0, fadeWorld, sd + fadeWorld);
}

const vec2 windScale = vec2(3.0, 4.0);

/** Sample the ridges of a gust in its own moving coordinates. */
vec4 windStreaks(vec2 stream, float coarseA, float coarseB, float streakT) {
  if (windBend != 0.0) {
    stream.y += windBend * 0.52 * (1.0 - cos(stream.x * 1.45 + coarseA * 3.0 - windPhase * 0.18));
  }

  float pathA = noise(vec2(stream.x * mix(0.055, 0.034, streakT) - windPhase * 0.012,
                          stream.y * mix(0.38, 0.58, streakT) + coarseB * 1.4));
  float pathB = noise(vec2(stream.x * mix(0.105, 0.072, streakT) - windPhase * 0.021 + 33.5,
                          stream.y * mix(0.78, 1.05, streakT) + pathA * 1.6));
  vec2 lane0 = vec2(stream.x * mix(0.12, 0.075, streakT) + pathA * mix(0.45, 1.20, streakT),
                    stream.y * mix(0.92, 1.42, streakT) + pathB * mix(0.60, 1.45, streakT));
  vec2 lane1 = vec2(stream.x * mix(0.21, 0.13, streakT) - windPhase * 0.016 + pathB * 0.6,
                    stream.y * mix(1.40, 2.05, streakT) + pathA * 1.1);

  float a0 = ridgeNoise(lane0 + vec2(0.0, windPhase * 0.010));
  float a1 = ridgeNoise(lane1 + vec2(21.4, windPhase * 0.018));
  return vec4(a0, a1, pathA, pathB);
}

/** Rotate each gust about a nearby point traveling with the air. The blend depends only on distance to the three corners of the moving triangle. */
vec4 steerStreaks(vec2 air, vec2 stream, float coarseA, float coarseB, float streakT) {
  if (windAxis == vec2(1.0, 0.0)) return windStreaks(stream, coarseA, coarseB, streakT);

  const float height = 0.8660254;
  float row = air.y / height;
  vec2 f = fract(vec2(air.x - 0.5 * row, row));
  vec2 a = vec2(f.x + 0.5 * f.y, f.y * height);
  vec2 b = a - vec2(0.5, height);
  vec2 c = a - vec2(1.0, 0.0);
  if (f.x + f.y > 1.0) a -= vec2(1.5, height);

  /** Each corner loses all influence before the opposite edge, keeping both value and slope continuous across triangles. */
  vec3 weights = max(vec3(0.5) - vec3(dot(a, a), dot(b, b), dot(c, c)), 0.0);
  weights *= weights;
  weights /= weights.x + weights.y + weights.z;

  mat2 turnDelta = mat2(windAxis.x - 1.0, -windAxis.y, windAxis.y, windAxis.x - 1.0);
  vec4 streak = vec4(0.0);
  for (int i = 0; i < 3; ++i) {
    if (weights[i] <= 0.0) continue;
    vec2 local = i == 0 ? a : (i == 1 ? b : c);
    vec2 bent = stream + (turnDelta * local) * windScale;
    streak += weights[i] * windStreaks(bent, coarseA, coarseB, streakT);
  }
  return streak;
}

/**
 * Main fragment shader.
 */
void main() {
  vec4 src = texture2D(uSampler, vTextureCoord);
  float inMask = src.a;

  vec2 screenPx = outputFrame.xy + vTextureCoord * inputSize.xy;
  vec2 snapPx = screenPx - camFrac;
  vec2 regionPx = (uRegionShape < 0) ? screenPx : snapPx;

  if (hasMask > 0.5) {
    if (maskReady < 0.5 || viewSize.x < 1.0 || viewSize.y < 1.0) {
      gl_FragColor = src;
      return;
    }
    vec2 maskPx = floor(regionPx) + 0.5;
    float aRaw = fxmMaskSample(maskPx);
    float a = clamp(aRaw, 0.0, 1.0);
    float m = (maskSoft > 0.5) ? a : ((uRegionShape < 0) ? step(0.5, a) : smoothstep(0.48, 0.52, a));
    if (invertMask > 0.5) m = 1.0 - m;
    inMask *= m;
  }

  float fadeEdge = 1.0;
  vec2 pW = applyCssToWorld(regionPx);

  if (uUsePct > 0.5) {
    float pct = clamp(uFadePct, 0.0, 1.0);
    if (pct > 0.0) {
      if      (uRegionShape == 1) fadeEdge = fadePctRect(pW, pct);
      else if (uRegionShape == 2) fadeEdge = fadePctEllipse(pW, pct);
      else if (uRegionShape == 0) fadeEdge = (uUseSdf > 0.5) ? fadePctPoly_sdf(pW, pct) : fadePctPoly_edges(pW, pct);
    }
  } else {
    float fadeWorld = (uFadeWorld > 0.0) ? uFadeWorld
                     : (uFadePx > 0.0 ? uFadePx * worldPerCss() : 0.0);
    if (fadeWorld > 0.0) {
      if      (uRegionShape == 1 || uRegionShape == 2) fadeEdge = maskAnalytic_abs(pW, fadeWorld, uRegionShape);
      else if (uRegionShape == 0)                      fadeEdge = maskPolySdf_abs(pW, fadeWorld);
    }
  }

  float kGate =
      clamp(strength, 0.0, 1.0) *
      clamp(opacity,  0.0, 1.0) *
      inMask * fadeEdge;

  if (kGate <= 1e-4) {
    gl_FragColor = src;
    return;
  }

  float densityClamped = saturate(density);
  float movementCoverage = 0.0;
  if (movementMaskEnabled > 0.5 && movementMaskReady > 0.5) {
    vec2 movementUV = (pW - movementMaskWorldRect.xy) / max(movementMaskWorldRect.zw, vec2(1e-6));
    if (all(greaterThanEqual(movementUV, vec2(0.0))) && all(lessThanEqual(movementUV, vec2(1.0)))) {
      movementCoverage = texture2D(movementMaskSampler, movementUV).a;
    }
  }
  float highlightStrength = saturate(sheenStrength);
  if ((movementCoverage <= 0.001 || highlightOnlyDistortion > 0.5) && (densityClamped <= 0.0 || highlightStrength <= 0.0)) {
    gl_FragColor = src;
    return;
  }

  float rad = radians(windDeg - 90.0);
  vec2 dir = normalize(vec2(cos(rad), sin(rad)));
  vec2 ort = vec2(-dir.y, dir.x);
  float fieldRad = radians(windFieldDeg - 90.0);
  vec2 fieldDir = normalize(vec2(cos(fieldRad), sin(fieldRad)));
  vec2 fieldOrt = vec2(-fieldDir.y, fieldDir.x);

  float streakT = saturate(streakiness);

  vec2 p = pW * (dimensions * 0.00028);
  vec2 fieldCoord = vec2(dot(p, fieldDir), dot(p, fieldOrt));
  vec2 sweep = fieldCoord * windScale;
  float advAlong = -windPhase;

  float coarseA = fbm(sweep * vec2(0.035, 0.055) + vec2(8.3, advAlong * 0.09 + windPhase * 0.006));
  float coarseB = fbm(sweep * vec2(0.065, 0.040) + vec2(advAlong * 0.06 - 11.1, 23.7));
  float shear =
      (coarseA - 0.5) * mix(0.30, 1.55, streakT) +
      (coarseB - 0.5) * mix(0.10, 0.75, streakT);

  float travel = mix(0.42, 0.78, streakT);
  vec2 stream = sweep + (windOffset * windScale * travel + vec2(shear * 0.30, shear));
  vec2 air = fieldCoord + windOffset * travel;
  vec4 streak = steerStreaks(air, stream, coarseA, coarseB, streakT);

  /** Carry the gust envelope and fine detail along one continuous path through the turn. */
  float a0 = streak.x;
  float a1 = streak.y;
  float pathA = streak.z;
  float pathB = streak.w;
  float a2 = noise(stream * vec2(0.36, 0.46) + windOffset * vec2(0.035, 0.06) + vec2(0.0, pathB * 0.9));
  float body = smoothstep(0.18, 0.86, mix(coarseA, coarseB, 0.35));
  float breakage = smoothstep(0.20, 0.88, noise(stream * vec2(0.42, 0.32) + windOffset * 0.05 + vec2(pathA, pathB)));

  float field = clamp(0.56 * a0 + 0.34 * a1 + 0.16 * a2, 0.0, 1.0);
  field *= mix(0.58 + 0.42 * body, 0.50 + 0.50 * breakage, 0.55);
  field = clamp(mix(field, field * (0.75 + 0.25 * breakage) + body * 0.18, streakT), 0.0, 1.0);

  float coverageCut = mix(0.76, 0.25, densityClamped);
  float bandMask = smoothstep(coverageCut - 0.18, coverageCut + 0.15, field);
  float micro = fbm(stream * vec2(0.20, 0.10) + windOffset * vec2(0.065, 0.043) + vec2(0.0, 17.3 + pathA * 0.40));
  float pulse = 0.5 + 0.5 * sin(stream.x * 0.95 + windOffset.x * 0.16 + micro * 2.0 + coarseA);
  float gustNoise = smoothstep(0.18, 0.88, micro);
  float gust = mix(0.92,
                   mix(0.65 + 0.35 * pulse, 0.55 + 0.45 * gustNoise, 0.65),
                   saturate(gustiness));
  gust = clamp(gust, 0.0, 1.0);

  float crest = smoothstep(0.43, 0.84, field) * (0.34 + 0.66 * breakage);
  float wisps = a0 * a0 * (0.25 + 0.75 * pulse);
  float sheen = 0.12 * wisps + 0.88 * crest * bandMask;
  float highlightGust = 0.35 + 0.65 * gust;
  float highlightAmt = kGate * highlightStrength * smoothstep(0.0, 0.25, densityClamped)
      * sheen * highlightGust * mix(0.34, 0.54, highlightStrength);

  /** Exclude the background wisps and fade movement with very dim highlights. */
  if (highlightOnlyDistortion > 0.5) {
    movementCoverage *= smoothstep(0.12, 0.55, sheen * highlightGust) * smoothstep(0.002, 0.008, highlightAmt);
  }

  vec3 outRGB = src.rgb;
  if (movementCoverage > 0.001) {
    float bandStrength = mix(0.32, 1.0, bandMask) * gust;
    float movementEdge = smoothstep(0.04, 0.82, movementCoverage);
    float movementCore = smoothstep(0.28, 0.96, movementCoverage);
    float movementBend = movementCoverage * mix(movementEdge, movementCore, 0.50);
    float manualDistortion = saturate(distortion) * movementBend;
    float manualTurbulence = saturate(turbulence) * movementBend;
    float mainPx = manualDistortion * (0.70 + 5.20 * bandStrength);
    float crossPx = manualTurbulence * (0.28 + 2.55 * bandStrength);
    float baseDriftPx = (0.28 + 0.95 * gust) * (0.74 * manualDistortion + 0.26 * manualTurbulence);
    float shimmerAmt = (0.012 + 0.090 * densityClamped) * (0.35 + 0.65 * saturate(gustiness));

    vec2 dispPx =
        dir * ((field - 0.5) * mainPx) +
        ort * ((a1 - 0.5) * crossPx);

    dispPx += dir * ((micro - 0.5) * baseDriftPx * shimmerAmt);
    dispPx += ort * ((a2 - 0.5) * baseDriftPx * 0.40 * shimmerAmt);

    float zoomScale = clamp(1.0 / max(worldPerCss(), 1e-6), 0.22, 1.20);
    float swayT = saturate(swayFrequency);
    float swayClock = time * mix(0.006, 0.020, swayT) * mix(0.65, 1.30, saturate(speed));
    vec2 swayCoord = fieldCoord * (0.0016 / 0.00028);
    float swayFieldA = fbm(swayCoord * vec2(0.026, 0.014) + vec2(21.7, 8.4));
    float swayFieldB = fbm(swayCoord * vec2(0.045, 0.021) + vec2(-13.2, 31.6));
    float broadPulse = sin(swayClock + swayFieldA * 1.05);
    float secondaryPulse = sin(swayClock * 1.47 + swayFieldB * 1.45 + 1.70);
    float swayWave = 0.82 * broadPulse + 0.18 * secondaryPulse;
    float swayEnvelope = movementBend * mix(0.82, 1.08, swayFieldA) * (0.62 + 0.38 * gust);
    float swayMagnitude = saturate(swayStrength) * (0.55 + 4.35 * saturate(swayStrength));
    float swayPx = swayMagnitude * swayWave * swayEnvelope;
    vec2 swayDir = normalize(dir + ort * ((swayFieldB - 0.5) * 0.16));
    dispPx += swayDir * swayPx;
    dispPx *= zoomScale;

    vec2 refractUV = clamp(vTextureCoord + dispPx * inputSize.zw, inputClamp.xy, inputClamp.zw);
    vec4 warped = texture2D(uSampler, refractUV);

    outRGB = mix(src.rgb, warped.rgb, kGate);
  }

  outRGB = min(outRGB + color * highlightAmt, 1.0);

  gl_FragColor = vec4(outRGB, src.a);
}

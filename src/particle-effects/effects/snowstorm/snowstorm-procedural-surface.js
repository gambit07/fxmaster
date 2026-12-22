import { FXMasterProgramFilter } from "../../../filter-effects/effect-program.js";
import {
  resolveProceduralDimensions as resolveDimensions,
  stageScale,
  cssPointToWorld,
  copyMatrixSnapshot,
  cameraChangeDetails,
  ProceduralSurfaceRuntime,
} from "../../backgrounds/background-runtime.js";
import { logger } from "../../../logger.js";
import { geometricDirectionToCanvasVector } from "../../../utils/math.js";
import { getCssViewportMetrics, rawStageMatrix } from "../../../utils/viewport.js";

const TOP_DOWN_TURN_RATE = 0.064;
const TOP_DOWN_SWEEP_SPEED = 0.5;
const MIN_SCALE = 0.1;
const MAX_SCALE = 5;

/** Convert Snowstorm's normalized Scale control to the particle renderer's units. */
function scaleAt(value) {
  return MIN_SCALE + ((value - MIN_SCALE) / (1 - MIN_SCALE)) * (MAX_SCALE - MIN_SCALE);
}

export const DEFAULT_SNOWSTORM_SCALE = scaleAt(0.2);
export const SWEEP_DEFAULTS = Object.freeze({ enabled: true, opacity: 0.4, scale: 1, speed: 0.8, strength: 1 });
/** Match the mean flake rotation at the default sweep speed. */
const TOP_DOWN_SWEEP_TURN_RATE = TOP_DOWN_TURN_RATE / (TOP_DOWN_SWEEP_SPEED * SWEEP_DEFAULTS.speed);
const SCALE_KNEE = scaleAt(0.3);
const UPPER_SCALE_SLOPE = (scaleAt(0.45) - SCALE_KNEE) / (MAX_SCALE - SCALE_KNEE);

/** Keep small flakes at their authored size and compress the upper range without a dead zone. */
function effectiveScale(value) {
  const scale = clamp(value, MIN_SCALE, MAX_SCALE, DEFAULT_SNOWSTORM_SCALE);
  if (scale <= SCALE_KNEE) return scale;
  return SCALE_KNEE + (scale - SCALE_KNEE) * UPPER_SCALE_SLOPE;
}

const VERTEX_SHADER = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
attribute vec2 aVertexPosition;
uniform mat3 projectionMatrix;
uniform mat3 translationMatrix;
uniform vec2 uBoundsOriginGrid;
uniform vec2 uBoundsSizeGrid;
varying vec2 vStormCoord;
void main() {
  vec3 position = translationMatrix * vec3(aVertexPosition, 1.0);
  vStormCoord = uBoundsOriginGrid + aVertexPosition * uBoundsSizeGrid;
  gl_Position = vec4((projectionMatrix * position).xy, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 vStormCoord;
uniform float uTime;
uniform float uAlpha;
uniform float uWorldAlpha;
uniform float uScale;
uniform float uPixelGrid;
uniform float uDensity;
uniform float uDensityControl;
uniform float uSpeed;
uniform float uLifetime;
uniform float uSeed;
uniform float uGustStrength;
uniform float uTopDown;
uniform float uTopDownTime;
uniform float uTopDownTurn;
uniform float uSweepTurn;
uniform float uTopDownDensityBoost;
uniform vec3 uTopDownPreviousField;
uniform vec3 uTopDownCurrentField;
uniform float uTopDownBlend;
uniform vec2 uDirection;
uniform vec3 uColor;
uniform vec2 uSweepAxis;
uniform vec3 uSweepTravel;
uniform float uSweepOpacity;
uniform float uSweepStrength;
uniform float uSweepFrequency;
uniform float uSweepBreadth;

const mat3 FXM_SNOW_PRNG = mat3(
  13.323122, 23.5112, 21.71123,
  21.1212, 28.7312, 11.9312,
  21.8112, 14.7212, 61.3934
);

float snowHash(vec2 p) {
  p += uSeed * vec2(17.13, -9.71);
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec2 snowHash22(vec2 p) {
  return vec2(snowHash(p), snowHash(p + vec2(19.19, 37.37))) * 2.0 - 1.0;
}

/** Wrap angular lattice points at the Top Down seam. A zero period keeps the field open. */
float snowNoise(vec2 p, float period) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  vec2 next = i + 1.0;
  if (period > 0.0) {
    i.x = mod(i.x, period);
    next.x = mod(next.x, period);
  }
  float a = dot(snowHash22(i), f);
  float b = dot(snowHash22(vec2(next.x, i.y)), f - vec2(1.0, 0.0));
  float c = dot(snowHash22(vec2(i.x, next.y)), f - vec2(0.0, 1.0));
  float d = dot(snowHash22(next), f - vec2(1.0, 1.0));
  return clamp(0.5 + 0.70 * mix(mix(a, b, u.x), mix(c, d, u.x), u.y), 0.0, 1.0);
}

float snowNoise(vec2 p) {
  return snowNoise(p, 0.0);
}

/** Feather broad fronts with slower billows and faster strands of blowing snow. */
float sweepOpacity(float bank, float folds, float strands) {
  float edge = bank + (folds - 0.5) * 0.42 + (strands - 0.5) * 0.15;
  float front = smoothstep(0.63 - 0.19 * uSweepStrength, 0.82, edge);
  float grain = smoothstep(0.22, 0.78, 0.6 * folds + 0.4 * strands);
  return uSweepOpacity * front * mix(0.44, 1.0, grain);
}

#ifndef FXM_SNOWSTORM_TOP_DOWN
float sideViewSweep() {
  vec2 sheet = (vStormCoord - uSweepTravel.xy) * uSweepFrequency;
  float across = dot(sheet, vec2(-uSweepAxis.y, uSweepAxis.x)) * 0.48;
  float along = dot(sheet, uSweepAxis);
  float pixelWidth = uPixelGrid * uSweepFrequency * 0.48;
  float phase = uSweepTravel.z * uSweepFrequency;
  float bankAcross = across * (1.0 - 0.60 * uSweepBreadth);
  float eddy = snowNoise(vec2(bankAcross * 3.0 + 7.35, along * 0.69 + phase * 0.06)) - 0.5;
  float bank = snowNoise(vec2(bankAcross, along * 1.16 + eddy * 1.1)) + 0.12 * uSweepBreadth;
  float folds = snowNoise(vec2(across * 7.0 + eddy * 0.94, along * 2.15 - phase * 0.18));
  float strands = snowNoise(vec2(across * 20.0 + eddy * 1.8, along * 4.9 - phase * 0.38));
  strands = mix(strands, 0.5, smoothstep(0.25, 0.85, pixelWidth * 20.0));
  return sweepOpacity(bank, folds, strands);
}
#endif

/** Give larger flakes an uneven outline and broaden subpixel flakes while preserving coverage. */
float flakeCoverage(vec2 offset, float radius, float pixel, float seed) {
  float distSq = dot(offset, offset);
  float support = radius * 1.8 + pixel * 1.3;
  if (distSq >= support * support) return 0.0;

  float radiusSq = radius * radius;
  float sizeSq = radiusSq + 0.42 * pixel * pixel;
  float size = sqrt(sizeSq);
  float feather = min(size, max(radius * (0.18 + seed * 0.12), pixel * 0.86));
  float dist = sqrt(distSq);
  float detail = smoothstep(1.25 * pixel, 4.0 * pixel, radius);
  vec2 p = (offset + (seed - 0.5) * vec2(-offset.y, offset.x)) / size;
  vec2 lobe = abs(fract(p * vec2(0.58, 0.87) + seed * vec2(12.1, 31.5)) - 0.5);
  vec2 grain = abs(fract((p + 0.45 * p.yx) * vec2(1.54, 1.36) + seed * vec2(47.0, 77.1)) - 0.5);
  float edge = dot(lobe - 0.25, vec2(0.46, 0.36)) + (grain.x + grain.y - 0.5) * 0.23;
  float core = 1.0 - smoothstep(size - feather, size + feather, dist + size * edge * detail);
  float skirt = 1.0 - smoothstep(0.12 * size, 1.8 * size, dist);
  return (0.61 * core + 0.39 * skirt) * (radiusSq / sizeSq);
}

#ifndef FXM_SNOWSTORM_TOP_DOWN
float snowDensityForLayer(vec2 uv, float layer, float pixel) {
  vec3 sb = vec3(floor(uv), 31.189 + layer + uSeed * 0.017);
  vec3 m = floor(sb) / 10000.0 + fract(sb);
  vec3 mp = (31415.9 + m) / max(fract(FXM_SNOW_PRNG * m), vec3(0.00001));
  vec3 r = fract(mp);
  vec2 offset = fract(uv) + 0.9 * r.xy - 0.95;
  float depth = min(0.5 * abs(layer - 5.0 - sin(uTime * 0.1)), 1.0);
  float radius = mix(0.006, 0.027, depth) * mix(0.72, 1.14, r.z);
  float coverage = flakeCoverage(offset, radius, min(0.04, pixel), r.y);
  return coverage * 0.65 * r.x / (0.5 + layer * 0.015);
}
#endif

float densityAmount() {
  float normalized = clamp(uDensity, 0.0, 4.80);
  return smoothstep(0.006, 1.0, pow(normalized / 2.75, 0.72)) * 1.28;
}

const float FXM_TWO_PI = 6.28318530718;

float topDownParticleAmount(float amount) {
  return clamp(pow(max(amount, 0.0), 0.84) * 1.18, 0.0, 1.56);
}

float densityLayerCoverage() {
  float control = clamp(uDensityControl, 0.0, 1.0);
  return clamp(0.035 + 0.965 * pow(control, 0.78), 0.0, 1.0);
}

float densityLayerGate(float layerIndex, float maxLayerIndex) {
  float layerNorm = clamp(layerIndex / max(1.0, maxLayerIndex), 0.0, 1.0);
  float coverage = densityLayerCoverage();
  return smoothstep(layerNorm - 0.24, layerNorm + 0.12, coverage);
}

float sideViewOpacityStrength() {
  float coverage = densityLayerCoverage();
  float densityStrength = mix(1.10, 2.27, coverage * coverage);
  float smallScaleBoost = mix(1.16, 1.0, smoothstep(0.35, 1.50, uScale));
  return densityStrength * smallScaleBoost;
}

#ifndef FXM_SNOWSTORM_SIDE_VIEW
float stormSpin() {
  return mix(-1.0, 1.0, step(0.5, snowHash(vec2(101.7, 17.19))));
}

/** Blend adjacent whole turn counts to keep streaks narrow as the circumference grows. */
float sweepBand(float turn, float count, float blend, vec2 offset) {
  float x = turn * count;
  float coarse = snowNoise(vec2(x, 0.0) + offset, count);
  float fine = snowNoise(vec2(2.0 * x, 0.0) + offset, 2.0 * count);
  return mix(coarse, fine, blend) - 0.5;
}

float topDownSweep(float angle, float radius, float spin) {
  float circumference = FXM_TWO_PI * radius;
  float phase = uSweepTravel.z * uSweepFrequency;
  float along = -(radius + uSweepTravel.z) * uSweepFrequency;
  float turn = fract(angle / FXM_TWO_PI);
  float cells = max(1.5, circumference * uSweepFrequency * 0.48);
  float count = floor(exp2(floor(log2(cells))) + 0.5);
  float blend = smoothstep(count, 2.0 * count, cells);

  /** Normalize the two noise weights to prevent dim rings between detail levels. */
  float contrast = inversesqrt(1.0 - 2.0 * blend * (1.0 - blend));
  float pixel = uPixelGrid * cells / max(0.1, circumference);
  float curl = spin * along * 0.13;
  float eddy = contrast * sweepBand(turn, count * 3.0, blend, vec2(curl * 3.0 + 7.35, along * 0.69 + phase * 0.06));
  float bank = contrast * sweepBand(turn, count, blend, vec2(curl, along * 1.16 + eddy * 1.24));
  float grainScale = 1.0 + 0.95 * uSweepBreadth;
  float detail = (along - 0.055 * phase) * grainScale;
  float folds = sweepBand(turn, count * 10.0, blend, vec2(curl * 10.0 + eddy * 1.25, detail * 3.3 + eddy * 1.6));
  vec2 strandOffset = vec2(curl * 34.0 + eddy * 3.05 + folds * 1.1, detail * 8.75 + folds * 1.1);
  float strands = sweepBand(turn, count * 34.0, blend, strandOffset);
  folds *= contrast * (1.0 - smoothstep(0.25, 0.85, pixel * 10.0));
  strands *= contrast * (1.0 - smoothstep(0.25, 0.85, pixel * 34.0));
  return sweepOpacity(0.5 + bank + 0.12 * uSweepBreadth, 0.5 + folds, clamp(0.5 + strands * 1.6, 0.0, 1.0));
}

float topDownDeadzoneFade(vec2 relative, float stopRadius) {
  float radius = length(relative);
  float deadzone = max(0.10, stopRadius);
  float boost = clamp((uTopDownDensityBoost - 1.0) / 2.50, 0.0, 1.0);
  float broadNoise = snowNoise(relative * 0.105 + vec2(uSeed * 7.10, uSeed * -5.30));
  float detailNoise = snowNoise(relative * 0.275 + vec2(uSeed * -11.40, uSeed * 8.60));
  float shapeOffset = (broadNoise - 0.5) * max(0.25, deadzone * 0.52);
  shapeOffset += (detailNoise - 0.5) * max(0.14, deadzone * 0.25);
  float localDeadzone = max(0.08, deadzone + shapeOffset);
  float fadeStart = localDeadzone * mix(0.98, 1.04, boost);
  float minFeather = mix(0.80, 1.58, smoothstep(0.75, 1.85, localDeadzone));
  float feather = max(minFeather, localDeadzone * mix(1.18, 1.62, boost));
  feather *= mix(0.94, 1.13, broadNoise) * mix(0.97, 1.07, detailNoise);
  float fadeEnd = localDeadzone + feather;
  float fadeT = clamp((radius - fadeStart) / max(0.0001, fadeEnd - fadeStart), 0.0, 1.0);
  return smoothstep(0.0, 0.98, fadeT);
}

float topDownSnowCellParticle(
  vec2 cellUv,
  float arcToRadial,
  float pixel,
  float layer,
  float lifetimeNorm,
  float spawnChance,
  float edgePopulation
) {
  vec2 hashCell = floor(cellUv);
  float h3 = snowHash(hashCell + vec2(layer * 41.9 + 2.3, layer * 13.4));
  float presence = smoothstep(1.0 - spawnChance, min(0.995, 1.0 - spawnChance + 0.12), h3) * edgePopulation;
  if (presence <= 0.0) return 0.0;

  float h1 = snowHash(hashCell + vec2(layer * 17.3, layer * 3.9));
  float h2 = snowHash(hashCell + vec2(layer * 29.1 + 8.7, layer * 7.2));
  float h4 = snowHash(hashCell + vec2(layer * 53.1 + 5.5, layer * 19.8));
  float h5 = snowHash(hashCell + vec2(layer * 67.7 + 9.1, layer * 23.6));

  /** Keep the angular position fixed within the cell as the arc shrinks. */
  float centerY = mix(0.18, 0.82, h2);
  float age = fract(centerY + h5);
  float ageFade = smoothstep(0.02, 0.16, age) * (1.0 - smoothstep(mix(0.60, 0.94, lifetimeNorm), 1.0, age));
  float baseSize = mix(0.105, 0.205, h4) * mix(0.78, 1.16, lifetimeNorm);
  float size = baseSize * mix(1.10, 0.58, age);
  float horizontalMargin = clamp(size * 1.45 + 0.055, 0.16, 0.42);
  float radialMargin = clamp(size * 0.90 + 0.035, 0.13, 0.28);
  vec2 center = vec2(mix(horizontalMargin, 1.0 - horizontalMargin, h1), clamp(centerY, radialMargin, 1.0 - radialMargin));
  vec2 metric = (fract(cellUv) - center) * vec2(arcToRadial, 1.0);
  float coverage = flakeCoverage(metric, size * 0.75, pixel, h5);
  return coverage * presence * ageFade * mix(0.82, 1.39, h5);
}

float topDownParticleLayer(
  float radius,
  float stopRadius,
  float anglePhase,
  float densityMix,
  float layer,
  float lifetimeNorm,
  float spin,
  float edgePopulation
) {
  float layerSeed = snowHash(vec2(layer * 13.17, uSeed * 37.11));
  float ringDistance = radius - stopRadius;
  float radialSpacing = max(0.13, uScale * mix(0.66, 0.24, pow(densityMix, 0.84)));
  radialSpacing *= mix(1.22, 0.80, lifetimeNorm) * mix(0.86, 1.18, layerSeed);
  float angularSegments = mix(44.0, 184.0, pow(densityMix, 0.72)) * mix(0.92, 1.16, lifetimeNorm);
  angularSegments += layer * mix(1.70, 3.20, densityMix);
  angularSegments = max(12.0, floor(angularSegments + 0.5));
  float radialSpeed = mix(0.38, 0.76, densityMix) * mix(1.12, 0.76, lifetimeNorm);
  radialSpeed *= mix(0.82, 1.26, snowHash(vec2(layer * 7.91, 19.3)));
  float radialPhase = snowHash(vec2(layer * 5.17, 4.17)) * radialSpacing * 1.37;
  float radialCoord = (ringDistance + uTopDownTime * radialSpeed + radialPhase) / radialSpacing;
  float radialBand = floor(radialCoord);
  float bandSeed = snowHash(vec2(radialBand * 0.61, layer * 9.31));
  float angularOffset = (bandSeed - 0.5) * mix(0.80, 2.20, densityMix);

  /** Vary angular speed by depth and keep the drift derivative below the base rotation rate. */
  float turn = uTopDownTurn * mix(0.82, 1.18, layerSeed);
  float drift = 0.09 * sin(turn * 1.8 + bandSeed * FXM_TWO_PI);
  float phase = anglePhase + spin * (turn + drift) / FXM_TWO_PI + angularOffset / angularSegments;
  float angularCoord = fract(phase) * angularSegments;
  float arcToRadial = max(0.52, FXM_TWO_PI * max(radius, stopRadius + radialSpacing) / (angularSegments * radialSpacing));
  float spawnChance = clamp((mix(0.18, 0.92, densityMix) + lifetimeNorm * 0.08 + layer * 0.006) * edgePopulation, 0.012, 0.98);

  return topDownSnowCellParticle(
    vec2(angularCoord, radialCoord),
    arcToRadial,
    min(0.16, uPixelGrid / radialSpacing),
    layer,
    lifetimeNorm,
    spawnChance,
    edgePopulation
  );
}

float topDownSnowAmount(
  vec2 relative,
  float radius,
  float stopRadius,
  float angle,
  float spin,
  float deadzoneFade,
  float amount,
  float lifetimeNorm
) {
  float densityMix = topDownParticleAmount(amount) / 1.56;
  float anglePhase = angle / FXM_TWO_PI + 0.5;
  float centerShoulder = max(1.0, stopRadius * 0.72);
  float centerPopulation = smoothstep(stopRadius + centerShoulder * 0.76, stopRadius + centerShoulder * 4.25, radius);
  float edgePopulation = mix(0.002, 1.0, max(centerPopulation, pow(deadzoneFade, 1.70) * 0.52));
  float accumulation = 0.0;

  for (int i = 0; i < 22; i++) {
    float layerIndex = float(i);
    float layer = mix(1.0, 32.0, layerIndex / 21.0);
    float layerGate = densityLayerGate(layerIndex, 21.0);
    if (layerGate <= 0.001) break;
    accumulation += topDownParticleLayer(
      radius, stopRadius, anglePhase, densityMix, layer, lifetimeNorm, spin, edgePopulation
    ) * layerGate;
  }

  float granularVariation = snowNoise(relative * 0.060 + vec2(uTopDownTime * 0.018, uSeed * 0.37));
  accumulation *= 1.06 * mix(0.88, 1.14, granularVariation) * mix(0.68, 1.12, densityLayerCoverage());
  return accumulation * deadzoneFade;
}
#endif

#ifndef FXM_SNOWSTORM_TOP_DOWN
vec4 sideViewSnow(float amount, float gustStrength, float time, float effectiveAlpha) {
  vec2 direction = normalize(uDirection);
  vec2 crossDirection = vec2(-direction.y, direction.x);
  float spacing = max(0.20, uScale * 2.35);
  vec2 p = vStormCoord / spacing;
  float pixel = uPixelGrid / spacing;
  float accumulation = 0.0;
  vec2 oriented = vec2(dot(p, crossDirection), dot(p, direction));

  for (int i = 0; i < 26; i++) {
    float layerIndex = float(i);
    float f = mix(5.0, 32.0, layerIndex / 25.0);
    float layerGate = densityLayerGate(layerIndex, 25.0);
    if (layerGate <= 0.0) break;
    float f1 = 1.0 + f * mix(1.12, 1.72, amount);
    float f2 = fract(f * 6.258817) - 0.80;
    float f3 = 1.0 + f * 0.045;
    vec2 snowUv = oriented * f1 * 0.075;
    float gustNoise = snowNoise(vec2(oriented.x * 0.045 + time * 0.050, oriented.y * 0.090 + f * 0.13));
    float gustBand = smoothstep(0.36, 0.94, 1.0 - abs(gustNoise * 2.0 - 1.0));
    float gustOffset = gustStrength * (gustBand - 0.45) * (0.45 + f * 0.022);
    snowUv += vec2(snowUv.y * 1.2 * f2 + gustOffset, -time / f3);
    snowUv.x += sin(oriented.y * 0.028 + time * 0.18 + f) * gustStrength * 0.36;
    accumulation += snowDensityForLayer(snowUv, f, pixel * f1 * 0.075) * layerGate * mix(0.78, 1.44, gustBand * gustStrength);
  }
  float sideAlpha = clamp((1.0 - exp(-accumulation * sideViewOpacityStrength())) * effectiveAlpha, 0.0, 0.97);
  if (uSweepOpacity > 0.0) {
    sideAlpha = mix(sideAlpha, effectiveAlpha, sideViewSweep());
  }
  vec3 sideColor = min(vec3(1.0), uColor * 0.96);
  return vec4(sideColor * sideAlpha, sideAlpha);
}
#endif

#ifndef FXM_SNOWSTORM_SIDE_VIEW
/** A field stores the center and opening radius in grid units. */
float topDownFieldAlpha(vec3 field, float amount, float effectiveAlpha, float spin, float life) {
  vec2 relative = vStormCoord - field.xy;
  float deadzoneFade = topDownDeadzoneFade(relative, field.z);
  if (deadzoneFade <= 0.0005) return 0.0;
  float radius = length(relative);
  float angle = atan(relative.y, relative.x);
  float accumulation = topDownSnowAmount(relative, radius, field.z, angle, spin, deadzoneFade, amount, life);
  float contrast = mix(0.90, 1.85, amount) * mix(0.82, 1.26, life);
  float alpha = clamp((1.0 - exp(-accumulation * contrast)) * effectiveAlpha, 0.0, 0.93);
  if (uSweepOpacity > 0.0) {
    float sweep = topDownSweep(angle + spin * uSweepTurn, radius, spin);
    alpha = mix(alpha, effectiveAlpha, sweep * deadzoneFade);
  }
  return alpha;
}

/** Crossfade both moving fields in one pass, evaluating a single field outside the transition. */
vec4 topDownSnow(float amount, float effectiveAlpha) {
  float spin = stormSpin();
  float life = smoothstep(0.10, 5.0, uLifetime);
  float topAlpha = 0.0;
  for (int i = 0; i < 2; i++) {
    float weight = i == 0 ? uTopDownBlend : 1.0 - uTopDownBlend;
    if (weight > 0.0) {
      vec3 field = i == 0 ? uTopDownCurrentField : uTopDownPreviousField;
      topAlpha += topDownFieldAlpha(field, amount, effectiveAlpha, spin, life) * weight;
    }
    if (uTopDownBlend >= 1.0) break;
  }
  vec3 topColor = min(vec3(1.0), uColor * 0.96);
  return vec4(topColor * topAlpha, topAlpha);
}
#endif

void main() {
  float effectiveAlpha = uAlpha * uWorldAlpha;
  if (effectiveAlpha <= 0.0001 || uScale <= 0.0001) {
    gl_FragColor = vec4(0.0);
    return;
  }

  float amount = densityAmount();
  float gustStrength = clamp(uGustStrength, 0.0, 1.0);
  float time = uTime * max(0.05, uSpeed);

#if defined(FXM_SNOWSTORM_TOP_DOWN)
  gl_FragColor = topDownSnow(amount, effectiveAlpha);
#elif defined(FXM_SNOWSTORM_SIDE_VIEW)
  gl_FragColor = sideViewSnow(amount, gustStrength, time, effectiveAlpha);
#else
  if (uTopDown > 0.5) gl_FragColor = topDownSnow(amount, effectiveAlpha);
  else gl_FragColor = sideViewSnow(amount, gustStrength, time, effectiveAlpha);
#endif
}
`;

const SNOWSTORM_FRAGMENT_SHADER_SIDE_VIEW = `#define FXM_SNOWSTORM_SIDE_VIEW 1\n${FRAGMENT_SHADER}`;
const SNOWSTORM_FRAGMENT_SHADER_TOP_DOWN = `#define FXM_SNOWSTORM_TOP_DOWN 1\n${FRAGMENT_SHADER}`;

class SnowstormProceduralQuad extends PIXI.Container {
  /** @param {PIXI.Shader} shader */
  constructor(shader) {
    super();
    this.shader = shader;
    this.geometry = new PIXI.Geometry()
      .addAttribute("aVertexPosition", [0, 0, 1, 0, 1, 1, 0, 1], 2)
      .addIndex([0, 1, 2, 0, 2, 3]);
    this.state = PIXI.State.for2d();
    this.state.blendMode = PIXI.BLEND_MODES.SCREEN;
    this.name = "fxmProceduralSnowstormSurface";
    this.eventMode = "none";
    this.roundPixels = false;
    this.renderable = false;
  }

  /** @override */
  _render(renderer) {
    const shader = this.shader;
    if (!shader || !this.geometry || !this.state) return;
    shader.uniforms.translationMatrix = this.transform.worldTransform.toArray(true);
    shader.uniforms.uWorldAlpha = this.worldAlpha;
    renderer.batch.flush();
    renderer.state.set(this.state);
    FXMasterProgramFilter.selectProgram(shader, renderer);
    renderer.shader.bind(shader);
    renderer.geometry.bind(this.geometry, shader);
    renderer.geometry.draw(PIXI.DRAW_MODES.TRIANGLES);
  }

  /** @override */
  _calculateBounds() {
    this._bounds.addFrame(this.transform, 0, 0, 1, 1);
  }

  /** @override */
  destroy(options) {
    const geometry = this.geometry;
    const shader = this.shader;
    this.geometry = null;
    this.shader = null;
    this.state = null;
    super.destroy(options);
    geometry?.dispose?.();
    shader?.destroy?.();
  }
}

const SNOWSTORM_PROGRAM_CACHE = new Map();

function snowstormProgramForMode(topDown = false) {
  const key = topDown ? "top-down" : "side-view";
  let program = SNOWSTORM_PROGRAM_CACHE.get(key);
  if (!program) {
    const fragmentShader = topDown ? SNOWSTORM_FRAGMENT_SHADER_TOP_DOWN : SNOWSTORM_FRAGMENT_SHADER_SIDE_VIEW;
    const name = topDown ? "fxmaster-snowstorm-top-down" : "fxmaster-snowstorm-side-view";
    program = FXMasterProgramFilter.registerProgram(PIXI.Program.from(VERTEX_SHADER, fragmentShader, name));
    SNOWSTORM_PROGRAM_CACHE.set(key, program);
  }
  return program;
}

function createSnowstormShader(uniforms, { topDown = false } = {}) {
  return new PIXI.Shader(snowstormProgramForMode(topDown), uniforms);
}

function normalizedRangeFraction(owner, key, value, fallback = 0) {
  const raw = Number(value);
  if (!Number.isFinite(raw)) return clamp(fallback, 0, 1, 0);
  if (raw <= 0) return 0;

  let parameter = null;
  try {
    parameter = owner?.constructor?.parameters?.[key] ?? null;
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  const range = parameter?.__fxmInternalRange;
  const min = Number(range?.min ?? parameter?.min ?? 0);
  const max = Number(range?.max ?? parameter?.max ?? 1);
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return clamp(raw, 0, 1, fallback);
  return clamp((raw - min) / (max - min), 0, 1, fallback);
}

function clamp(value, min, max, fallback = min) {
  const number = Number(value);
  const safe = Number.isFinite(number) ? number : fallback;
  return Math.max(min, Math.min(max, safe));
}

function smoothstepNumber(edge0, edge1, value) {
  const lo = Number(edge0);
  const hi = Number(edge1);
  const x = Number(value);
  if (!Number.isFinite(lo) || !Number.isFinite(hi) || !Number.isFinite(x) || lo === hi) return x >= hi ? 1 : 0;
  const t = clamp((x - lo) / (hi - lo), 0, 1, 0);
  return t * t * (3 - 2 * t);
}

function unwrapOption(value, fallback = undefined) {
  if (value && typeof value === "object" && Object.prototype.hasOwnProperty.call(value, "value")) return value.value;
  return value === undefined ? fallback : value;
}

function parseHexColor(value, fallback = [0.95, 1.0, 1.0]) {
  let hex = typeof value === "string" ? value.trim() : "";
  if (/^[0-9a-f]{6}$/i.test(hex)) hex = `#${hex}`;
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return new Float32Array(fallback);
  return new Float32Array([
    Number.parseInt(hex.slice(1, 3), 16) / 255,
    Number.parseInt(hex.slice(3, 5), 16) / 255,
    Number.parseInt(hex.slice(5, 7), 16) / 255,
  ]);
}

function resolveTintColor(options, owner = null) {
  let resolved = null;
  try {
    resolved = owner?._resolveTintOption?.(options) ?? null;
  } catch (err) {
    logger.debug("FXMaster:", err);
  }
  if (resolved) return parseHexColor(resolved);

  const tint = options?.tint;
  const payload = tint?.value && typeof tint.value === "object" ? tint.value : tint;
  const apply = !!(payload?.apply ?? tint?.apply);
  const value = apply ? payload?.value ?? tint?.value : "#f2ffff";
  return parseHexColor(value);
}

function stableSeed(value) {
  const text = String(value ?? "fxmaster-snowstorm");
  let hash = 2166136261;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 4294967295;
}

function monotonicNow(ticker = null) {
  const tickerTime = Number(ticker?.lastTime);
  if (Number.isFinite(tickerTime) && tickerTime >= 0) return tickerTime;
  const performanceTime = Number(globalThis.performance?.now?.());
  return Number.isFinite(performanceTime) ? performanceTime : Date.now();
}

/**
 * Procedural snowstorm renderer based on Foundry's blizzard weather composition.
 */
export class SnowstormProceduralSurface extends ProceduralSurfaceRuntime {
  /**
   * @param {{owner?:PIXI.Container|null, options?:object, dimensions?:object, renderer?:object, ticker?:object}} [config]
   */
  constructor({ owner = null, options = {}, dimensions = null, renderer = null, ticker = null } = {}) {
    super();
    this.owner = owner ?? null;
    this.options = options ?? {};
    this.context = this.options?.__fxmParticleContext ?? owner?.__fxmParticleContext ?? null;
    this.renderer =
      renderer ?? CONFIG.fxmaster?.getParticleRenderer?.(this.options) ?? globalThis.canvas?.app?.renderer;
    this.ticker =
      ticker ?? CONFIG.fxmaster?.getParticleTicker?.(this.options) ?? globalThis.PIXI?.Ticker?.shared ?? null;
    this.running = false;
    this.destroyed = false;
    this._configuredTopDown = false;
    this._viewInitialized = false;
    this._lastCameraMatrix = null;
    this._baseDeadzoneGrid = 0.75;
    this._cameraChangePending = false;
    this._canvasPanHookId = undefined;
    this._sweepX = 0;
    this._sweepY = 0;
    this._sweepDistance = 0;
    this._uniforms = {
      translationMatrix: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]),
      uBoundsOriginGrid: new Float32Array([0, 0]),
      uBoundsSizeGrid: new Float32Array([1, 1]),
      uTime: 0,
      uAlpha: 1,
      uWorldAlpha: 1,
      uScale: DEFAULT_SNOWSTORM_SCALE,
      uPixelGrid: 0.01,
      uDensity: 0.6,
      uDensityControl: 0.3,
      uSpeed: 5,
      uLifetime: 1,
      uSeed: stableSeed(owner?.id ?? "fxmaster-snowstorm"),
      uGustStrength: 0.75,
      uTopDown: 0,
      uTopDownTime: 0,
      uTopDownTurn: 0,
      uSweepTurn: 0,
      uTopDownDensityBoost: 1,
      uTopDownPreviousField: new Float32Array(3),
      uTopDownCurrentField: new Float32Array(3),
      uTopDownBlend: 1,
      uDirection: new Float32Array([0.258819, 0.965926]),
      uSweepAxis: new Float32Array(2),
      uSweepTravel: new Float32Array(3),
      uSweepOpacity: 0,
      uSweepStrength: 0,
      uSweepFrequency: 1,
      uSweepBreadth: 0,
      uColor: new Float32Array([0.95, 1.0, 1.0]),
    };
    this._shaderTopDownMode = !!unwrapOption(this.options?.topDown);
    this.shader = createSnowstormShader(this._uniforms, { topDown: this._shaderTopDownMode });
    this.displayObject = new SnowstormProceduralQuad(this.shader);
    this._tick = (delta) => this.update(delta);
    this.configure({ options: this.options, dimensions, renderer: this.renderer, ticker: this.ticker });
  }

  _resolveSynchronizedDirectionVector(fallback = 300) {
    const raw = unwrapOption(this.options?.direction, fallback);
    const direction =
      CONFIG.fxmaster?.resolveSynchronizedDirection?.(this.options, raw, this.options?.__fxmParticleContext) ?? raw;
    return geometricDirectionToCanvasVector(direction, fallback);
  }

  _updateDirectionUniform() {
    const uniforms = this.shader?.uniforms;
    if (!uniforms?.uDirection) return;
    const direction = this._resolveSynchronizedDirectionVector(300);
    uniforms.uDirection[0] = direction.x;
    uniforms.uDirection[1] = direction.y;
  }

  /** Refresh the live sweep without rebuilding the storm. The scale curve preserves the lower half and reaches the previous maximum at 0.75. */
  _configureSweep(options) {
    this._sweepSource = this.owner?.__fxmOptions;
    const uniforms = this._uniforms;
    const enabled = unwrapOption(options.backgroundSweepEnabled, SWEEP_DEFAULTS.enabled);
    const opacity = clamp(unwrapOption(options.backgroundSweepOpacity), 0, 1, SWEEP_DEFAULTS.opacity);
    const scale = clamp(unwrapOption(options.backgroundSweepScale), 0, 1, SWEEP_DEFAULTS.scale);
    const speed = clamp(unwrapOption(options.backgroundSweepSpeed), 0, 1, SWEEP_DEFAULTS.speed);
    uniforms.uSweepStrength = clamp(unwrapOption(options.backgroundSweepStrength), 0, 1, SWEEP_DEFAULTS.strength);
    uniforms.uSweepOpacity = enabled ? opacity * uniforms.uSweepStrength : 0;
    const sheetScale = scale + 4 * Math.max(0, 2 * scale - 1) ** 4;
    uniforms.uSweepFrequency = 1 / (0.85 + 2.95 * sheetScale);
    uniforms.uSweepBreadth = smoothstepNumber(0.75, 1, scale);
    this._sweepSpeed = speed * uniforms.uSpeed * (this._configuredTopDown ? TOP_DOWN_SWEEP_SPEED : 0.6);
  }

  /** Integrate motion so changes to speed or rotation only affect future travel. */
  _advanceMotion(elapsed) {
    if (!this.running || elapsed <= 0) return;
    const uniforms = this._uniforms;
    if (this._configuredTopDown) {
      const step = elapsed * uniforms.uSpeed;
      uniforms.uTopDownTime += step;
      uniforms.uTopDownTurn += step * this._rotationStrength * TOP_DOWN_TURN_RATE;
    }
    if (uniforms.uSweepOpacity <= 0 || this._sweepSpeed <= 0) return;
    const distance = elapsed * this._sweepSpeed;
    if (this._configuredTopDown) {
      uniforms.uSweepTurn += distance * this._rotationStrength * TOP_DOWN_SWEEP_TURN_RATE;
    } else {
      this._sweepX += uniforms.uDirection[0] * distance;
      this._sweepY += uniforms.uDirection[1] * distance;
      uniforms.uSweepTravel[0] = this._sweepX;
      uniforms.uSweepTravel[1] = this._sweepY;
    }
    this._sweepDistance += distance;
    uniforms.uSweepTravel[2] = this._sweepDistance;
  }

  _ensureShaderMode(topDown) {
    const mode = !!topDown;
    if (this._shaderTopDownMode === mode && this.shader) return;
    const uniforms = this._uniforms ?? this.shader?.uniforms ?? {};
    const previousShader = this.shader ?? null;
    this.shader = createSnowstormShader(uniforms, { topDown: mode });
    this._uniforms = uniforms;
    this._shaderTopDownMode = mode;
    if (this.displayObject) this.displayObject.shader = this.shader;
    try {
      previousShader?.destroy?.();
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
  }

  /**
   * @param {{options?:object, dimensions?:object, renderer?:object, ticker?:object}} [config]
   */
  configure({
    options = this.options ?? {},
    dimensions = null,
    renderer = this.renderer ?? null,
    ticker = this.ticker ?? null,
  } = {}) {
    if (this.destroyed) return;
    this.options = options ?? {};
    this.context = this.options?.__fxmParticleContext ?? this.owner?.__fxmParticleContext ?? this.context ?? null;
    this.renderer = renderer ?? this.renderer ?? null;
    this.ticker = ticker ?? this.ticker ?? null;
    const dimensionsSource =
      dimensions ?? CONFIG.fxmaster?.getParticleDimensions?.(this.options) ?? this.context?.dimensions;
    const sceneBounds = resolveDimensions(dimensionsSource);
    const sceneMinPx = Math.min(sceneBounds.width, sceneBounds.height);
    const largeSceneSpeedBoost = smoothstepNumber(8000, 16000, sceneMinPx);
    const topDown = !!unwrapOption(this.options?.topDown);
    this._ensureShaderMode(topDown);
    const uniforms = this.shader?.uniforms;
    if (uniforms) {
      const direction = this._resolveSynchronizedDirectionVector();
      const performanceScale = clamp(this.owner?.constructor?.getPerformanceDensityScale?.(), 0.25, 1, 1);
      const density = clamp(unwrapOption(this.options?.density), 0, 2.4, 0.72);
      if (topDown !== this._configuredTopDown) this._viewInitialized = false;
      this._configuredTopDown = topDown;
      const densityFraction = normalizedRangeFraction(this.owner, "density", density, 0.3);
      const densityControl = clamp(densityFraction * performanceScale, 0, 1, densityFraction);
      const effectiveDensity = topDown ? Math.max(densityFraction * 0.1, 0.0026) : Math.max(density, 0.012);
      uniforms.uAlpha = clamp(unwrapOption(this.options?.alpha), 0, 1, 1);
      uniforms.uScale = effectiveScale(unwrapOption(this.options?.scale));
      uniforms.uDensity =
        clamp(effectiveDensity * (topDown ? 1.7 : 2.1), topDown ? 0.0044 : 0.025, topDown ? 0.17 : 4.8, 0.72) *
        performanceScale;
      uniforms.uDensityControl = densityControl;
      const speed = clamp(unwrapOption(this.options?.speed), 0.1, 10, 5);
      const topDownSpeedFraction = normalizedRangeFraction(this.owner, "speed", speed, 0.5);
      const topDownBaseSpeed = speed * (1.0 + 0.32 * Math.pow(topDownSpeedFraction, 1.1));
      const topDownSceneSpeedScale = 1.0 + largeSceneSpeedBoost * 0.85 * Math.pow(topDownSpeedFraction, 1.55);
      const topDownMaxSpeed = 13.2 * (1.0 + largeSceneSpeedBoost * 0.85);
      uniforms.uSpeed = topDown ? clamp(topDownBaseSpeed * topDownSceneSpeedScale, 0.1, topDownMaxSpeed, speed) : speed;
      uniforms.uLifetime = clamp(unwrapOption(this.options?.lifetime), 0.1, 5, 1);
      uniforms.uGustStrength = topDown ? 1.0 : 0.9;
      uniforms.uTopDown = topDown ? 1 : 0;
      this._rotationStrength = topDown ? clamp(unwrapOption(this.options?.rotationStrength), 0, 1, 0.35) : 0;
      uniforms.uDirection[0] = direction.x;
      uniforms.uDirection[1] = direction.y;
      uniforms.uSweepAxis.set(uniforms.uDirection);
      this._configureSweep(this.options);
      const color = resolveTintColor(this.options, this.owner);
      if (uniforms.uColor?.length >= 3) {
        uniforms.uColor[0] = color[0];
        uniforms.uColor[1] = color[1];
        uniforms.uColor[2] = color[2];
      } else {
        uniforms.uColor = color;
      }
      uniforms.uSeed = stableSeed(
        this.owner?.__fxmBackgroundUid ?? this.owner?.id ?? this.owner?.constructor?.label ?? "fxmaster-snowstorm",
      );
    }
    this.setDimensions(dimensionsSource);
    this.update(0);
  }

  _hasScopedContext() {
    return CONFIG.fxmaster?.isScopedParticleContext?.(this.context) ?? !!this.context?.dimensions;
  }

  _resolveViewTarget() {
    const metrics = getCssViewportMetrics?.() ?? {};
    const cssW = Math.max(1, Number(metrics.cssW ?? this.renderer?.screen?.width ?? 1) || 1);
    const cssH = Math.max(1, Number(metrics.cssH ?? this.renderer?.screen?.height ?? 1) || 1);
    const viewportCenter = { x: cssW * 0.5, y: cssH * 0.5 };

    let rawMatrix;
    try {
      rawMatrix = rawStageMatrix(globalThis.canvas?.stage);
    } catch (err) {
      logger.debug("FXMaster:", err);
      rawMatrix = new PIXI.Matrix();
    }

    const gridSize = Math.max(1, Number(this.bounds?.gridSize) || 100);
    const screenGridSize = Math.max(8, gridSize * stageScale(rawMatrix));
    const visibleMinGrid = Math.max(0.01, Math.min(cssW, cssH) / screenGridSize);

    let anchorWorld;
    if (this._hasScopedContext()) {
      const bounds = this.bounds ?? resolveDimensions(null);
      anchorWorld = { x: bounds.x + bounds.width * 0.5, y: bounds.y + bounds.height * 0.5 };
    } else {
      const pivotX = Number(globalThis.canvas?.stage?.pivot?.x);
      const pivotY = Number(globalThis.canvas?.stage?.pivot?.y);
      anchorWorld =
        Number.isFinite(pivotX) && Number.isFinite(pivotY)
          ? { x: pivotX, y: pivotY }
          : cssPointToWorld(viewportCenter.x, viewportCenter.y, rawMatrix);
    }

    return {
      cssW,
      cssH,
      viewportCenter,
      anchorWorld,
      anchorGrid: { x: anchorWorld.x / gridSize, y: anchorWorld.y / gridSize },
      screenGridSize,
      visibleMinGrid,
      topDownDensityBoost: clamp(
        Math.max(Math.pow(screenGridSize / 72, 0.62), Math.pow(148 / screenGridSize, 0.54)),
        1.1,
        4.35,
        1,
      ),
      matrix: rawMatrix,
      matrixSnapshot: copyMatrixSnapshot(rawMatrix),
      metrics,
    };
  }

  _updateViewUniforms(now = monotonicNow(this.ticker)) {
    const uniforms = this.shader?.uniforms;
    if (!uniforms || !this.bounds) return;

    const target = this._resolveViewTarget();
    const topDown = uniforms.uTopDown > 0.5;
    uniforms.uPixelGrid = 1 / target.screenGridSize;
    uniforms.uTopDownDensityBoost = target.topDownDensityBoost;

    if (topDown) {
      const cameraChange = cameraChangeDetails(target.matrixSnapshot, this._lastCameraMatrix, target.cssW, target.cssH);
      this._updateTopDownField(target, now, cameraChange);
    }
    this._viewInitialized = true;
    this._lastCameraMatrix = target.matrixSnapshot;
    this._cameraChangePending = false;
  }

  /** @param {object|null|undefined} dimensions */
  setDimensions(dimensions) {
    if (this.destroyed) return;
    this.bounds = resolveDimensions(dimensions);
    try {
      this.displayObject.position.set(this.bounds.x, this.bounds.y);
      this.displayObject.width = this.bounds.width;
      this.displayObject.height = this.bounds.height;
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
    const uniforms = this.shader?.uniforms;
    if (!uniforms) return;
    uniforms.uBoundsOriginGrid[0] = this.bounds.x / this.bounds.gridSize;
    uniforms.uBoundsOriginGrid[1] = this.bounds.y / this.bounds.gridSize;
    uniforms.uBoundsSizeGrid[0] = this.bounds.width / this.bounds.gridSize;
    uniforms.uBoundsSizeGrid[1] = this.bounds.height / this.bounds.gridSize;

    let deadzone = this.bounds.gridSize * 0.75;
    try {
      deadzone = Number(this.owner?.getTopDownDeadzoneRadius?.(this.bounds.source)) || deadzone;
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
    this._baseDeadzoneGrid = clamp(deadzone / this.bounds.gridSize, 0.25, 10.5, 0.75);
    this._updateViewUniforms(monotonicNow(this.ticker));
  }

  start() {
    if (this.destroyed) return;
    this._registerCanvasPanHook();
    this._viewInitialized = false;
    this.displayObject.renderable = true;
    if (this.running) return;
    if (this._configuredTopDown) this._uniforms.uTime = monotonicNow(this.ticker) / 1000;
    this.running = true;
    try {
      this.ticker?.add?.(this._tick);
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
    this.update(0);
  }

  /** @param {number|object} [_delta] */
  update(_delta = 0) {
    if (this.destroyed || !this.displayObject || this.displayObject.destroyed || !this.shader?.uniforms) return;
    const now = monotonicNow(this.ticker);
    this._updateDirectionUniform();
    const options = this.owner?.__fxmOptions;
    if (options && options !== this._sweepSource) this._configureSweep(options);
    this._advanceMotion(Math.min(0.25, now / 1000 - this._uniforms.uTime));
    this._uniforms.uTime = now / 1000;
    this._updateViewUniforms(now);
  }
}

export const SNOWSTORM_PROCEDURAL_VERTEX_SHADER = VERTEX_SHADER;
export const SNOWSTORM_PROCEDURAL_FRAGMENT_SHADER = FRAGMENT_SHADER;
export const SNOWSTORM_PROCEDURAL_FRAGMENT_SHADER_SIDE_VIEW = SNOWSTORM_FRAGMENT_SHADER_SIDE_VIEW;
export const SNOWSTORM_PROCEDURAL_FRAGMENT_SHADER_TOP_DOWN = SNOWSTORM_FRAGMENT_SHADER_TOP_DOWN;

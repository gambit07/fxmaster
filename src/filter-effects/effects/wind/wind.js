import { FXMasterProgramFilter } from "../../effect-program.js";
import { FXMasterFilterEffectMixin } from "../../mixins/filter.js";
import customVertex2D from "../../shaders/custom-vertex-2d.vert";
import windFrag from "../../shaders/wind.frag";
import {
  clampRange as clamp,
  geometricDirectionToScreenDegrees,
  normalizeDirectionDegrees,
} from "../../../utils/math.js";
import { shortestDirectionDeltaDegrees, SynchronizedDirectionRuntime } from "../../../common/synchronized-direction.js";
import { SmoothDirectionRandomizer } from "../../../common/direction-randomization.js";
import { WindPaintMask, windPaintingEnabled } from "./wind-paint-mask.js";

const SPEED_UI_MIN = 0.05;
const SPEED_UI_MAX = 1.0;
const SPEED_UI_DEFAULT = 0.2;
const SPEED_EFFECTIVE_MIN = SPEED_UI_MIN * 1.2;
const SPEED_EFFECTIVE_DEFAULT = SPEED_UI_DEFAULT * 1.2;
const SPEED_EFFECTIVE_MAX = 5.4;
const DEFAULT_DIRECTION_CHANGE_RADIUS = 0.25;
const DEFAULT_DIRECTION_CHANGE_TIME = 30;
const DEGREES_TO_RADIANS = Math.PI / 180;

/**
 * Shader-space direction offset.
 *
 * Public direction 0° maps to rightward travel on the canvas.
 */
const WIND_SHADER_DIRECTION_OFFSET = 90;

function effectiveWindSpeed(uiSpeed) {
  const ui = clamp(uiSpeed, SPEED_UI_MIN, SPEED_UI_MAX, SPEED_UI_DEFAULT);
  const lowerSpan = Math.max(1e-6, SPEED_UI_DEFAULT - SPEED_UI_MIN);
  const upperSpan = Math.max(1e-6, SPEED_UI_MAX - SPEED_UI_DEFAULT);
  if (ui <= SPEED_UI_DEFAULT) {
    const t = (ui - SPEED_UI_MIN) / lowerSpan;
    return SPEED_EFFECTIVE_MIN + (SPEED_EFFECTIVE_DEFAULT - SPEED_EFFECTIVE_MIN) * t;
  }
  const t = (ui - SPEED_UI_DEFAULT) / upperSpan;
  return SPEED_EFFECTIVE_DEFAULT + (SPEED_EFFECTIVE_MAX - SPEED_EFFECTIVE_DEFAULT) * t;
}

/**
 * Converts the public wind direction into the shader coordinate convention.
 *
 * @param {number} direction Direction in degrees, where 0 points rightward.
 * @returns {number} Shader direction in degrees.
 */
function shaderWindDegrees(direction) {
  return (geometricDirectionToScreenDegrees(normalizeDirectionDegrees(direction)) + WIND_SHADER_DIRECTION_OFFSET) % 360;
}

/**
 * Directional air-current refraction with gusts, turbulence, and optional sheen.
 *
 * Region masks, fades, and filter locking are handled by the shared FXMaster filter plumbing.
 */
export class WindFilter extends FXMasterFilterEffectMixin(FXMasterProgramFilter) {
  static label = "FXMASTER.Filters.Effects.Wind";
  static icon = "fas fa-wind";

  static get filterActions() {
    return [
      {
        action: "paint-wind-movement",
        label: "FXMASTER.Filters.Paint",
        tooltip: "FXMASTER.Filters.PaintHint",
        icon: "fas fa-paintbrush",
        handler: "handleWindPaintAction",
      },
      {
        action: "erase-wind-movement",
        label: "FXMASTER.Filters.Erase",
        tooltip: "FXMASTER.Filters.EraseHint",
        icon: "fas fa-eraser",
        handler: "handleWindPaintAction",
      },
      {
        action: "clear-wind-movement",
        label: "FXMASTER.Filters.Clear",
        tooltip: "FXMASTER.Filters.ClearHint",
        icon: "fas fa-broom",
        handler: "handleWindPaintAction",
      },
    ];
  }

  static async handleWindPaintAction(context = {}) {
    return WindPaintMask.handleAction(context.action, context);
  }

  static async handleManagementAction(action, context = {}) {
    return WindPaintMask.handleAction(action, context);
  }

  static refreshManualPlacementControl() {
    WindPaintMask.refreshControls();
  }

  static handleManagementClose(context = {}) {
    WindPaintMask.releaseOptionsProvider(context);
  }

  static get parameters() {
    return {
      belowTokens: { label: "FXMASTER.Params.BelowTokens", type: "checkbox", value: false },
      soundFxEnabled: { label: "FXMASTER.Params.SoundFxEnabled", type: "checkbox", value: false },
      manualPlacement: {
        label: "FXMASTER.Params.WindMovementPainting",
        type: "checkbox",
        value: false,
        tooltip: "FXMASTER.ParamTooltips.WindMovementPainting",
      },
      highlightOnlyDistortion: {
        label: "FXMASTER.Params.WindHighlightOnlyDistortion",
        type: "checkbox",
        value: false,
        showWhen: { manualPlacement: true },
        tooltip: "FXMASTER.ParamTooltips.WindHighlightOnlyDistortion",
      },
      distortion: {
        label: "FXMASTER.Params.Distortion",
        type: "range",
        min: 0,
        value: 0.35,
        max: 1,
        step: 0.05,
        decimals: 2,
        showWhen: { manualPlacement: true },
        tooltip: "FXMASTER.ParamTooltips.WindDistortionManual",
      },
      turbulence: {
        label: "FXMASTER.Params.Turbulence",
        type: "range",
        min: 0,
        value: 0.2,
        max: 1,
        step: 0.05,
        decimals: 2,
        showWhen: { manualPlacement: true },
        tooltip: "FXMASTER.ParamTooltips.WindTurbulenceManual",
      },
      swayStrength: {
        label: "FXMASTER.Params.SwayStrength",
        type: "range",
        min: 0,
        value: 0.25,
        max: 1,
        step: 0.05,
        decimals: 2,
        showWhen: { manualPlacement: true },
        tooltip: "FXMASTER.ParamTooltips.WindSwayStrength",
      },
      swayFrequency: {
        label: "FXMASTER.Params.SwayFrequency",
        type: "range",
        min: 0,
        value: 0.32,
        max: 1,
        step: 0.01,
        decimals: 2,
        showWhen: { manualPlacement: true },
        tooltip: "FXMASTER.ParamTooltips.WindSwayFrequency",
      },
      manualPaintBrushSize: {
        label: "FXMASTER.Params.WindPaintBrushSize",
        type: "range",
        min: 0.1,
        value: 1.25,
        max: 8,
        step: 0.05,
        decimals: 2,
        showWhen: { manualPlacement: true },
        tooltip: "FXMASTER.ParamTooltips.WindPaintBrushSize",
      },
      manualPaintActions: {
        label: "FXMASTER.Params.WindPaintControls",
        type: "filter-actions",
        value: "",
        managementOnly: true,
        showWhen: { manualPlacement: true },
        tooltip: "FXMASTER.ParamTooltips.WindPaintControls",
        actions: this.filterActions,
      },
      color: { label: "FXMASTER.Params.HighlightTint", type: "color", value: { value: "#dfefff", apply: true } },
      dimensions: { label: "FXMASTER.Params.Scale", type: "range", min: 0, value: 1.3, max: 5, step: 0.1, decimals: 1 },
      speed: {
        label: "FXMASTER.Params.Speed",
        type: "range",
        min: SPEED_UI_MIN,
        value: SPEED_UI_DEFAULT,
        max: SPEED_UI_MAX,
        step: 0.05,
        decimals: 2,
      },
      density: {
        label: "FXMASTER.Params.Density",
        type: "range",
        min: 0,
        value: 0.25,
        max: 1,
        step: 0.05,
        decimals: 2,
      },
      direction: {
        label: "FXMASTER.Params.Direction",
        type: "range",
        min: 0,
        value: 0,
        max: 360,
        step: 5,
        decimals: 0,
      },
      directionRandomization: {
        label: "FXMASTER.Params.DirectionRandomization",
        type: "range",
        min: 0,
        value: 0,
        max: 1,
        step: 0.01,
        decimals: 2,
        tooltip: "FXMASTER.ParamTooltips.DirectionRandomization",
      },
      directionRandomizationRadius: {
        label: "FXMASTER.Params.DirectionRandomizationRadius",
        type: "range",
        min: 0,
        value: DEFAULT_DIRECTION_CHANGE_RADIUS,
        max: 1,
        step: 0.01,
        decimals: 2,
        showWhen: ({ get }) => Number(get("directionRandomization") ?? 0) > 0,
        tooltip: "FXMASTER.ParamTooltips.DirectionRandomizationRadius",
      },
      directionChangeTime: {
        label: "FXMASTER.Params.DirectionChangeTime",
        type: "range",
        min: 1,
        value: DEFAULT_DIRECTION_CHANGE_TIME,
        max: 60,
        step: 0.5,
        decimals: 1,
        showWhen: ({ get }) => Number(get("directionRandomization") ?? 0) > 0,
        tooltip: "FXMASTER.ParamTooltips.DirectionChangeTime",
      },
      gustiness: {
        label: "FXMASTER.Params.Gustiness",
        type: "range",
        min: 0,
        value: 0.45,
        max: 1,
        step: 0.05,
        decimals: 2,
      },
      streakiness: {
        label: "FXMASTER.Params.Streakiness",
        type: "range",
        min: 0,
        value: 0.6,
        max: 1,
        step: 0.05,
        decimals: 2,
      },
      sheenStrength: {
        label: "FXMASTER.Params.Highlight",
        type: "range",
        min: 0,
        value: 0.2,
        max: 1,
        step: 0.05,
        decimals: 2,
      },
      opacity: { label: "FXMASTER.Params.Opacity", type: "range", min: 0, value: 1, max: 1, step: 0.05, decimals: 2 },
    };
  }

  static get neutral() {
    return { strength: 0.0 };
  }

  constructor(options = {}, id, runtimeContext = null) {
    super(options, id, customVertex2D, windFrag);
    this.__fxmRuntimeContext = runtimeContext;

    const u = (this.uniforms ??= {});
    this.initMaskUniforms(u, { withStrength: true, strengthDefault: 1.0 });
    this.initFadeUniforms(u);
    this.initRegionFadeUniforms(u);

    this.ensureVec4Uniform("srcFrame", [0, 0, 1, 1]);
    this.ensureVec2Uniform("camFrac", [0, 0]);
    this.ensureVec4Uniform("movementMaskWorldRect", [0, 0, 1, 1]);
    u.movementMaskSampler = PIXI.Texture.EMPTY;
    u.movementMaskEnabled = 0.0;
    u.movementMaskReady = 0.0;
    u.highlightOnlyDistortion = 0.0;

    u.time = 0;
    u.density = 0.25;

    const defScaleUi = 1.3;
    const eff0 = this._effectiveScale(defScaleUi);
    u.dimensions = new Float32Array([eff0, eff0]);

    u.color = new Float32Array([0.87, 0.94, 1.0]);
    u.windDeg = shaderWindDegrees(0);
    u.windFieldDeg = shaderWindDegrees(0);
    u.windPhase = 0;
    u.windOffset = new Float32Array([0, 0]);
    u.windAxis = new Float32Array([1, 0]);
    u.windBend = 0;
    u.speed = effectiveWindSpeed(SPEED_UI_DEFAULT);
    u.distortion = 0.35;
    u.turbulence = 0.2;
    u.swayStrength = 0.25;
    u.swayFrequency = 0.32;
    u.gustiness = 0.45;
    u.streakiness = 0.55;
    u.sheenStrength = 0.2;
    u.opacity = 0.7;

    this._speed = SPEED_UI_DEFAULT;
    this._direction = 0;
    this._effectiveDirection = 0;
    this._referenceDirection = 0;
    this._lastHeading = 0;
    this._travelX = 1;
    this._travelY = 0;
    this._directionRandomization = 0;
    this._directionChangeTime = DEFAULT_DIRECTION_CHANGE_TIME;
    this._directionRandomizationRadius = DEFAULT_DIRECTION_CHANGE_RADIUS;
    this._directionRandomizer = new SmoothDirectionRandomizer({
      changeTime: this._directionChangeTime,
      changeRadius: this._directionRandomizationRadius,
    });
    this._windPhase = 0;
    this._windOffsetX = 0;
    this._windOffsetY = 0;
    this._dimensionsUi = defScaleUi;
    this._density = 0.25;
    this._distortion = 0.35;
    this._turbulence = 0.2;
    this._swayStrength = 0.25;
    this._swayFrequency = 0.32;
    this._gustiness = 0.45;
    this._streakiness = 0.55;
    this._sheenStrength = 0.2;
    this._opacity = 0.7;
    this._manualPlacement = false;
    this._manualPaintBrushSize = 1.25;
    this._fxmWindPaintReady = false;

    this.configure(options);
    this._fxmWindPaintReady = true;
  }

  onFXMasterRuntimeContext(runtimeContext = null) {
    this.__fxmRuntimeContext = runtimeContext;
    if (this._isViewerFilter()) WindPaintMask.unregister(this);
    else WindPaintMask.rebind(this);
  }

  _isViewerFilter() {
    return !!(this.__fxmFilterContext || this.__fxmRuntimeContext?.viewer);
  }

  _effectiveScale(uiScale) {
    const P = this.constructor.parameters.dimensions.__fxmInternalRange ?? this.constructor.parameters.dimensions;
    const maxUi = Number(P.max) || 5;
    const fallback = Number(P.value) || 1.3;
    const n = Number(uiScale);
    const raw = Number.isFinite(n) ? n : fallback;
    const ui = Math.max(0, Math.min(maxUi, raw));
    const t = maxUi > 0 ? ui / maxUi : 0;
    const minEff = 1.0;
    const maxEff = maxUi;
    return minEff + (maxEff - minEff) * t;
  }

  _setVec2Uniform(key, x, y) {
    const u = (this.uniforms ??= {});
    const v = u[key];
    if (v && typeof v.length === "number" && v.length >= 2) {
      v[0] = x;
      v[1] = y;
    } else {
      u[key] = new Float32Array([x, y]);
    }
  }

  _applyTint(raw) {
    const option = raw?.value?.value !== undefined ? raw.value : raw;
    const value = option?.apply === false ? "#dfefff" : option?.value ?? option ?? "#dfefff";
    const color = (this.uniforms.color ??= new Float32Array(3));
    try {
      PIXI.Color.shared.setValue(value).toRgbArray(color);
    } catch {
      PIXI.Color.shared.setValue(0xdfefff).toRgbArray(color);
    }
  }

  get manualPlacement() {
    return this._manualPlacement;
  }

  set manualPlacement(value) {
    const enabled = windPaintingEnabled(value);
    const changed = enabled !== this._manualPlacement;
    this._manualPlacement = enabled;
    if (this.uniforms) this.uniforms.movementMaskEnabled = this._manualPlacement ? 1.0 : 0.0;
    if (changed && this._fxmWindPaintReady && !this._isViewerFilter()) WindPaintMask.rebind(this);
  }

  get manualPaintBrushSize() {
    return this._manualPaintBrushSize;
  }

  set manualPaintBrushSize(value) {
    this._manualPaintBrushSize = clamp(value, 0.1, 8, 1.25);
  }

  get color() {
    return this.options?.color;
  }

  set color(value) {
    this._applyTint(value);
  }

  get dimensions() {
    return this._dimensionsUi;
  }

  set dimensions(value) {
    const P = this.constructor.parameters.dimensions.__fxmInternalRange ?? this.constructor.parameters.dimensions;
    const max = Number(P.max) || 5;
    const fallback = Number(P.value) || 1.3;
    const v = clamp(value, 0, max, fallback);
    this._dimensionsUi = v;
    const eff = this._effectiveScale(v);
    this._setVec2Uniform("dimensions", eff, eff);
  }

  get speed() {
    return this._speed;
  }

  set speed(value) {
    const P = this.constructor.parameters?.speed ?? { min: SPEED_UI_MIN, max: SPEED_UI_MAX, value: SPEED_UI_DEFAULT };
    const R = P.__fxmInternalRange ?? P;
    const min = Number(R.min ?? SPEED_UI_MIN) || SPEED_UI_MIN;
    const max = Number(R.max ?? SPEED_UI_MAX) || SPEED_UI_MAX;
    const fallback = Number(R.value ?? SPEED_UI_DEFAULT) || SPEED_UI_DEFAULT;
    this._speed = clamp(value, min, max, fallback);
    if (this.uniforms) this.uniforms.speed = effectiveWindSpeed(this._speed);
  }

  get density() {
    return this._density;
  }

  set density(value) {
    this._density = clamp(value, 0, 1, 0.25);
    if (this.uniforms) this.uniforms.density = this._density;
  }

  get direction() {
    return this._direction;
  }

  set direction(value) {
    this._direction = normalizeDirectionDegrees(value, 0);
    this._syncDirectionRandomizer(true);
  }

  get effectiveDirection() {
    return this._effectiveDirection;
  }

  get visualDirection() {
    return this._effectiveDirection;
  }

  get directionRandomization() {
    return this._directionRandomization;
  }

  set directionRandomization(value) {
    this._directionRandomization = clamp(value, 0, 1, 0);
    this._syncDirectionRandomizer(true);
  }

  get directionChangeTime() {
    return this._directionChangeTime;
  }

  set directionChangeTime(value) {
    this._directionChangeTime = clamp(value, 1, 60, DEFAULT_DIRECTION_CHANGE_TIME);
    this._syncDirectionRandomizer(false);
  }

  get directionRandomizationRadius() {
    return this._directionRandomizationRadius;
  }

  set directionRandomizationRadius(value) {
    this._directionRandomizationRadius = clamp(value, 0, 1, DEFAULT_DIRECTION_CHANGE_RADIUS);
    this._syncDirectionRandomizer(false);
  }

  _applyEffectiveDirection(direction) {
    this._effectiveDirection = normalizeDirectionDegrees(direction, this._direction);
    this.uniforms.windDeg = shaderWindDegrees(this._effectiveDirection);
  }

  _syncDirectionRandomizer(force = false) {
    this._directionRandomizer ??= new SmoothDirectionRandomizer();
    this._directionRandomizer.configure({
      direction: this._direction,
      amount: this._directionRandomization,
      changeTime: this._directionChangeTime,
      changeRadius: this._directionRandomizationRadius,
    });
    if (force || this._directionRandomization <= 0.001) {
      this._applyEffectiveDirection(this._directionRandomizer.update());
      if (this._windPhase === 0) {
        this._referenceDirection = this._effectiveDirection;
        this._lastHeading = this._effectiveDirection;
        this.uniforms.windFieldDeg = this.uniforms.windDeg;
      }
    }
  }

  /** Integrate travel in the initial wind frame so a heading change never rotates previously traveled distance. */
  _advanceWindPhase(deltaMS) {
    const u = this.uniforms;
    const dt = Math.max(0, deltaMS) * 0.001;
    const step = dt * u.speed * 0.56;
    if (this._directionRandomization > 0.001) this._applyEffectiveDirection(this._directionRandomizer.update());
    let turn = 0;
    let dx = this._travelX;
    let dy = this._travelY;
    if (this._lastHeading !== this._effectiveDirection) {
      turn = shortestDirectionDeltaDegrees(this._lastHeading, this._effectiveDirection);
      const angle = (this._referenceDirection - this._effectiveDirection) * DEGREES_TO_RADIANS;
      this._travelX = Math.cos(angle);
      this._travelY = Math.sin(angle);
      this._setVec2Uniform("windAxis", this._travelX, this._travelY);
      dx = (dx + this._travelX) * 0.5;
      dy = (dy + this._travelY) * 0.5;
      this._lastHeading = this._effectiveDirection;
    }

    this._windPhase += step;
    this._windOffsetX -= dx * step;
    this._windOffsetY -= dy * step;
    if (this._windPhase > 10000) {
      this._windPhase %= 10000;
      this._windOffsetX = -this._travelX * this._windPhase;
      this._windOffsetY = -this._travelY * this._windPhase;
    }
    u.windPhase = this._windPhase;
    this._setVec2Uniform("windOffset", this._windOffsetX, this._windOffsetY);

    /** Ease the trailing ends of each gust back into line as a turn finishes. */
    if (turn !== 0 || u.windBend !== 0) {
      const bend = clamp((turn * DEGREES_TO_RADIANS) / Math.max(dt, 0.001), -0.4, 0.4, 0);
      u.windBend += (bend - u.windBend) * (1 - Math.exp(-dt * 3));
      if (Math.abs(u.windBend) < 0.00001) u.windBend = 0;
    }
  }

  _registerSynchronizedDirectionSource() {
    SynchronizedDirectionRuntime.registerSource(this, {
      type: "wind",
      label: this.constructor.label,
      context: this.__fxmRuntimeContext,
      getDirection: (filter) => filter.visualDirection,
    });
  }

  get highlightOnlyDistortion() {
    return this.uniforms.highlightOnlyDistortion > 0.5;
  }

  set highlightOnlyDistortion(value) {
    this.uniforms.highlightOnlyDistortion = windPaintingEnabled(value) ? 1.0 : 0.0;
  }

  get distortion() {
    return this._distortion;
  }

  set distortion(value) {
    this._distortion = clamp(value, 0, 1, 0.35);
    if (this.uniforms) this.uniforms.distortion = this._distortion;
  }

  get turbulence() {
    return this._turbulence;
  }

  set turbulence(value) {
    this._turbulence = clamp(value, 0, 1, 0.2);
    if (this.uniforms) this.uniforms.turbulence = this._turbulence;
  }

  get swayStrength() {
    return this._swayStrength;
  }

  set swayStrength(value) {
    this._swayStrength = clamp(value, 0, 1, 0.25);
    if (this.uniforms) this.uniforms.swayStrength = this._swayStrength;
  }

  get swayFrequency() {
    return this._swayFrequency;
  }

  set swayFrequency(value) {
    this._swayFrequency = clamp(value, 0, 1, 0.32);
    if (this.uniforms) this.uniforms.swayFrequency = this._swayFrequency;
  }

  get gustiness() {
    return this._gustiness;
  }

  set gustiness(value) {
    this._gustiness = clamp(value, 0, 1, 0.45);
    if (this.uniforms) this.uniforms.gustiness = this._gustiness;
  }

  get streakiness() {
    return this._streakiness;
  }

  set streakiness(value) {
    this._streakiness = clamp(value, 0, 1, 0.55);
    if (this.uniforms) this.uniforms.streakiness = this._streakiness;
  }

  get sheenStrength() {
    return this._sheenStrength;
  }

  set sheenStrength(value) {
    this._sheenStrength = clamp(value, 0, 1, 0.2);
    if (this.uniforms) this.uniforms.sheenStrength = this._sheenStrength;
  }

  get opacity() {
    return this._opacity;
  }

  set opacity(value) {
    this._opacity = clamp(value, 0, 1, 0.7);
    if (this.uniforms) this.uniforms.opacity = this._opacity;
  }

  configure(options = {}) {
    const incoming =
      options.windPainting !== undefined && options.manualPlacement === undefined
        ? { ...options, manualPlacement: options.windPainting }
        : options;
    super.configure(incoming);
    this.applyOptions(this.options);
    return this;
  }

  play({ skipFading = true, ...opts } = {}) {
    this.configure(opts);
    super.play?.({ skipFading, ...opts });
    if (!this._isViewerFilter()) WindPaintMask.register(this);

    if (!this._tick) {
      this._tick = this.addFilterTicker((dt) => {
        const u = this.uniforms;
        u.time += dt * 0.1;
        if (u.time > 1e9) u.time = 0;
        this._advanceWindPhase(dt);
      });
    }
    this._registerSynchronizedDirectionSource();
    return this;
  }

  removeAllFilterTickers() {
    super.removeAllFilterTickers();
    this._tick = null;
  }

  stop({ durationMs = 3000, skipFading } = {}) {
    return this.stopWithUniformFade({ uniformKey: "strength", durationMs, skipFading });
  }

  stopWithUniformFade(options) {
    SynchronizedDirectionRuntime.unregisterSource(this);
    return super.stopWithUniformFade(options);
  }

  destroy(options) {
    SynchronizedDirectionRuntime.unregisterSource(this);
    WindPaintMask.unregister(this);
    super.destroy?.(options);
  }

  apply(filterManager, input, output, clear, currentState) {
    const targetMatrix =
      this.__fxmTargetWorldTransform ??
      (this.__fxmFilterContext ? currentState?.target?.worldTransform : canvas?.stage?.worldTransform) ??
      currentState?.target?.worldTransform ??
      PIXI.Matrix.IDENTITY;
    (this.uniforms.filterMatrix ??= new PIXI.Matrix()).copyFrom(targetMatrix).invert();
    return this.applyWithLock(filterManager, input, output, clear, currentState, { area: "sceneRect" });
  }
}

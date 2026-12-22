import { FXMasterProgramFilter } from "../effect-program.js";
import { FXMasterSceneFilterEffectMixin, preprocessShader } from "../mixins/filter.js";
import fragment from "../shaders/underwater.frag";
import { MAX_EDGES } from "../../constants.js";
import { logger } from "../../logger.js";

/** Displacement map used to simulate moving water ripples. */
const MAP_URL = "modules/fxmaster/assets/filter-effects/effects/underwater/displacement-map.webp";

/** Fallback texel size if the displacement map isn't loaded yet. */
const FALLBACK_TEXEL = 1 / 256;

/**
 * UnderwaterFilter
 * ----------------
 * Scene/region displacement-based "underwater" refraction.
 * - Region masks for per-region visibility with uniform strength.
 * - Analytic (rect/ellipse) and polygon fades (SDF/edge-based).
 * - Uses a repeating displacement map with animated offset for motion.
 */
export class UnderwaterFilter extends FXMasterSceneFilterEffectMixin(FXMasterProgramFilter) {
  #previousCenter;
  #screenPoint = new PIXI.Point();
  #panX = 0;
  #panY = 0;

  /**
   * Construct an UnderwaterFilter, initialize map/region uniforms and defaults.
   * @param {object} [options={}] - Initial filter options.
   * @param {string} [id] - Stable id for filter instances.
   */
  constructor(options = {}, id) {
    super({}, id, PIXI.Filter.defaultVertexSrc, preprocessShader(fragment));

    const u = (this.uniforms ||= {});
    this.initMaskUniforms(u, { withStrength: true, strengthDefault: 1.0 });
    this.initFadeUniforms(u);
    this.initRegionFadeUniforms(u, { maxEdges: MAX_EDGES });

    this.ensureVec2Uniform("camFrac", [0, 0]);
    this.ensureVec4Uniform("outputFrame", [0, 0, 1, 1]);

    const tex = PIXI.Texture.from(MAP_URL);
    try {
      tex.baseTexture.wrapMode = PIXI.WRAP_MODES.REPEAT;
      if (typeof PIXI.MIPMAP_MODES !== "undefined") tex.baseTexture.mipmap = PIXI.MIPMAP_MODES.OFF;
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
    u.mapSampler = tex;
    u.mapScale = u.mapScale || new Float32Array([6.0, 6.0]);
    u.mapTexel = u.mapTexel || new Float32Array([FALLBACK_TEXEL, FALLBACK_TEXEL]);
    this._phaseX = 0.0;
    u.mapOffset = new Float32Array(2);

    u.tokenSampler = u.tokenSampler || PIXI.Texture.EMPTY;
    u.hasTokenMask = typeof u.hasTokenMask === "number" ? u.hasTokenMask : 0.0;

    const setTexel = () => {
      try {
        const w = tex.baseTexture.realWidth | 0;
        const h = tex.baseTexture.realHeight | 0;
        if (w && h) {
          u.mapTexel = new Float32Array([1 / w, 1 / h]);
        }
      } catch (err) {
        logger.debug("FXMaster:", err);
      }
    };
    try {
      tex.baseTexture.valid ? setTexel() : tex.baseTexture.once?.("loaded", setTexel);
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
    this._speed = typeof this._speed === "number" ? this._speed : 30.0;

    super.configure(options);
    this.applyOptions(this.options);
  }

  /** i18n label key used by UI. */
  static label = "FXMASTER.Filters.Effects.Underwater";

  /** FontAwesome icon class used by UI. */
  static icon = "fas fa-water";

  /**
   * Parameter schema exposed to configuration UIs.
   * @returns {Record<string, object>} Parameter descriptors.
   */
  static get parameters() {
    return {
      belowTokens: { label: "FXMASTER.Params.BelowTokens", type: "checkbox", value: false },
      belowTiles: { label: "FXMASTER.Params.BelowTiles", type: "checkbox", value: false },
      soundFxEnabled: { label: "FXMASTER.Params.SoundFxEnabled", type: "checkbox", value: false },
      speed: { label: "FXMASTER.Params.Speed", type: "range", min: 0.0, max: 200.0, step: 1.0, value: 30.0 },
      scale: {
        label: "FXMASTER.Params.Scale",
        tooltip: "FXMASTER.ParamTooltips.UnderwaterScale",
        type: "range",
        min: 0,
        max: 32,
        step: 0.5,
        value: 6,
      },
    };
  }

  /**
   * Neutral (no-op) option values.
   * @returns {{speed:number,scale:number,fadePercent:number}}
   */
  static get neutral() {
    return { speed: 0.0, scale: 0.0, fadePercent: 0.0 };
  }

  /**
   * Apply options to uniforms and state. Accepts direct values or { value } wrappers; updates speed, scale, and fade.
   * @param {object} [opts={}] - Options payload.
   */
  applyOptions(opts = {}) {
    super.applyOptions(opts);
    const o = this.options;

    if (typeof o.speed === "number") this._speed = Math.max(0, o.speed);
    if (typeof o.scale === "number")
      this.uniforms.mapScale = new Float32Array([Math.max(0, o.scale), Math.max(0, o.scale)]);

    this.applyFadeOptionsFrom(o);
  }

  /**
   * Configure the filter from options, then apply options.
   * @param {object} [options={}] - Options payload.
   */
  configure(options = {}) {
    super.configure(options);
    this.applyOptions(this.options);
  }

  /**
   * Begin playing the effect; installs a ticker that advances the displacement phase.
   * @param {{skipFading?:boolean}} [opts] - Options and play flags.
   * @returns {this} The filter instance.
   */
  play({ skipFading = true, ...opts } = {}) {
    this.configure(opts);
    super.play?.({ skipFading, ...opts });

    if (!this._uwTick) {
      this._uwTick = this.addFilterTicker((deltaMS) => {
        const width = this.__fxmFilterContext?.width ?? canvas?.app?.renderer?.screen?.width;
        if (width > 0) this._phaseX = (this._phaseX + (this._speed * deltaMS) / (1000 * width)) % 1;
      });
    }
    return this;
  }

  /**
   * Stop the effect and cancel the internal ticker.
   * @param {{skipFading?:boolean}} [opts]
   * @returns {Promise<any>} Awaitable stop result.
   */
  stop({ durationMs = 3000, skipFading } = {}) {
    return this.stopWithUniformFade({
      durationMs,
      skipFading,
      onDone: () => {
        this._uwTick = null;
      },
    });
  }

  /** Project the previous view center into the current frame so a centered zoom adds no pan. */
  syncCssToWorld(matrix) {
    super.syncCssToWorld(matrix);
    const { viewSize, camFrac, mapOffset, mapTexel } = this.uniforms;
    const x = viewSize[0] * 0.5 - camFrac[0];
    const y = viewSize[1] * 0.5 - camFrac[1];
    if (this.#previousCenter) {
      matrix.applyInverse(this.#previousCenter, this.#screenPoint);
      this.#panX = (this.#panX + (x - this.#screenPoint.x) / viewSize[0]) % 1;
      this.#panY = (this.#panY + (y - this.#screenPoint.y) / viewSize[1]) % 1;
    }
    this.#screenPoint.set(x, y);
    this.#previousCenter = matrix.apply(this.#screenPoint, this.#previousCenter);
    mapOffset[0] = mapTexel[0] * 0.5 + this._phaseX + this.#panX;
    mapOffset[1] = mapTexel[1] * 0.5 + this.#panY;
  }
}

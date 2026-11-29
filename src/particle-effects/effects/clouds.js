import { FXMasterParticleEffect } from "../effect.js";
import { geometricDirectionToCanvasVector } from "../../utils.js";
import { logger } from "../../logger.js";

/**
 * A full-screen particle effect which renders drifting clouds.
 */
export class CloudsParticleEffect extends FXMasterParticleEffect {
  /** @override */
  static label = "FXMASTER.Particles.Effects.Clouds";

  /** @override */
  static get icon() {
    return "modules/fxmaster/assets/particle-effects/icons/clouds.svg";
  }

  /** @override */
  static get group() {
    return "weather";
  }

  /** @override */
  static get parameters() {
    const p = super.parameters;
    return {
      belowTokens: p.belowTokens,
      belowTiles: p.belowTiles,
      soundFxEnabled: p.soundFxEnabled,
      tint: p.tint,
      orbit: { label: "FXMASTER.Params.Orbit", type: "checkbox", value: false },
      orbitDistance: {
        label: "FXMASTER.Params.OrbitDistance",
        type: "range",
        min: 0,
        value: 0.5,
        max: 1,
        step: 0.01,
        decimals: 2,
        showWhen: { orbit: true },
      },
      scale: p.scale,
      direction: { ...p.direction, hideWhen: { orbit: true } },
      synchronizedDirection: { ...this.synchronizedDirectionParameter, hideWhen: { orbit: true } },
      speed: p.speed,
      lifetime: p.lifetime,
      density: { ...p.density, min: 0.001, value: 0.03, max: 0.2, step: 0.001, decimals: 3 },
      alpha: p.alpha,
      ...this.shadowParameters,
    };
  }

  /** @override */
  static get orbitFacesTangent() {
    return false;
  }

  /**
   * Configuration for the particle emitter for drifting clouds
   * @type {PIXI.particles.EmitterConfigV3}
   */
  static CLOUDS_CONFIG = {
    behaviors: [
      {
        type: "alpha",
        config: {
          alpha: {
            list: [
              { value: 0, time: 0 },
              { value: 0.5, time: 0.05 },
              { value: 0.5, time: 0.95 },
              { value: 0, time: 1 },
            ],
          },
        },
      },
      { type: "moveSpeedStatic", config: { min: 30, max: 100 } },
      { type: "scaleStatic", config: { min: 0.08, max: 0.8 } },
      { type: "rotationStatic", config: { min: 80, max: 100 } },
      {
        type: "textureRandom",
        config: {
          textures: Array.fromRange(4).map(
            (n) => `modules/fxmaster/assets/particle-effects/effects/clouds/cloud${n + 1}.webp`,
          ),
        },
      },
    ],
  };

  /** @override */
  static get defaultConfig() {
    return this.CLOUDS_CONFIG;
  }

  /** @override */
  getParticleEmitters(options = {}) {
    options = this.constructor.mergeWithDefaults(options);
    const d = CONFIG.fxmaster.getParticleDimensions(options);

    const { maxParticles } = this.constructor.computeMaxParticlesFromView(options, {
      minViewCells: this.constructor.MIN_VIEW_CELLS ?? 3000,
    });

    const orbit = !!options.orbit?.value;
    const offsetFactor = 2 / 3;
    const grid = Math.max(1, Number(d?.size) || 100);
    const spawnPadding = orbit
      ? 0
      : Math.max(grid * 6, Math.min(Number(d?.sceneRect?.width) || 1, Number(d?.sceneRect?.height) || 1) * 0.12);
    const config = foundry.utils.deepClone(this.constructor.CLOUDS_CONFIG);
    const speed = config.behaviors.find(({ type }) => type === "moveSpeedStatic")?.config;
    if (speed === undefined) {
      throw new Error("Expected CLOUDS_CONFIG to have a moveSpeedStatic behavior but it didn't.");
    }

    const diagonal = Math.sqrt(d.sceneRect.width * d.sceneRect.width + d.sceneRect.height * d.sceneRect.height);
    const averageSpeed = (speed.min + speed.max) / 2;
    const averageDiagonalTime = diagonal / averageSpeed;
    const minLifetime = averageDiagonalTime / offsetFactor / 2;
    const maxLifetime = averageDiagonalTime / offsetFactor;

    const directionVector = orbit ? { x: 0, y: 0 } : geometricDirectionToCanvasVector(options.direction.value);

    const spawnX = d.sceneRect.x - directionVector.x * d.sceneRect.width * offsetFactor - spawnPadding;
    const spawnY = d.sceneRect.y - directionVector.y * d.sceneRect.height * offsetFactor - spawnPadding;
    const spawnW = Math.max(1, d.sceneRect.width + spawnPadding * 2);
    const spawnH = Math.max(1, d.sceneRect.height + spawnPadding * 2);
    const sceneArea = Math.max(1, d.sceneRect.width * d.sceneRect.height);
    const spawnArea = Math.max(1, spawnW * spawnH);
    const areaRatio = spawnArea / sceneArea;

    config.maxParticles = orbit ? maxParticles : Math.max(maxParticles, Math.round(maxParticles * areaRatio));
    config.frequency = (minLifetime + maxLifetime) / 2 / config.maxParticles;
    config.lifetime = { min: minLifetime, max: maxLifetime };
    config.behaviors.push({
      type: "spawnShape",
      config: {
        type: "rect",
        data: {
          x: spawnX,
          y: spawnY,
          w: spawnW,
          h: spawnH,
        },
      },
    });

    config._dropShadowEnabled = !!options.dropShadow?.value;
    config._dropShadowOnly = !!options.shadowOnly?.value;
    config._dropshadowRotation = Number.isFinite(options.shadowRotation?.value) ? options.shadowRotation.value : 315;
    config._dropshadowDistance = Number.isFinite(options.shadowDistance?.value)
      ? options.shadowDistance.value
      : Math.hypot(50, 50);
    config._dropshadowBlur = Number.isFinite(options.shadowBlur?.value) ? options.shadowBlur.value : 2;
    config._dropshadowOpacity = Number.isFinite(options.shadowOpacity?.value) ? options.shadowOpacity.value : 1;

    const runtimeOptions = orbit
      ? {
          ...options,
          direction: undefined,
          synchronizedDirection: { ...(options.synchronizedDirection ?? {}), value: false },
        }
      : options;
    this.applyOptionsToConfig(runtimeOptions, config);

    return [this.createEmitter(config)];
  }

  /**
   * Create the particle emitter and (optionally) a single, wrapper-level DropShadowFilter.
   * @param {PIXI.particles.EmitterConfigV3 & { _dropShadowEnabled?: boolean, _dropShadowOnly?: boolean, _dropshadowRotation?: number, _dropshadowDistance?: number, _dropshadowBlur?: number, _dropshadowOpacity?: number }} config
   * @returns {PIXI.particles.Emitter}
   */
  createEmitter(config) {
    const wrapper = new PIXI.Container();
    this.addChild(wrapper);

    config.autoUpdate = true;
    config.emit = false;
    const emitter = new PIXI.particles.Emitter(wrapper, config);

    try {
      config._fxmOrbitFacesTangent = this.constructor.orbitFacesTangent !== false;
      emitter._fxmOrbitConfig = config;
      emitter._fxmOrbitFacesTangent = config._fxmOrbitFacesTangent;
      const options = this._fxmLastOptions ?? this.options ?? {};
      this._fxmInstallOrbitMovement(emitter, options, { wrap: true });
      this._fxmInstallSynchronizedDirection(emitter, options, { wrap: true });
    } catch (err) {
      logger.debug("FXMaster:", err);
    }

    if (!config._dropShadowEnabled) return emitter;

    const r = CONFIG.fxmaster.getParticleRenderer(this);
    if (!r) return emitter;

    this._fxmApplyDropShadowFilter(wrapper, emitter, config, { renderer: r, strictRenderer: true });
    return emitter;
  }
}

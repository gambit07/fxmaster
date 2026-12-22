import { createEffectContactResolver } from "./common/effect-contact.js";
import { RegionBrushHistory, brushStrokeId } from "./filter-effects/region-brush-history.js";
import { SmoothDirectionRandomizer } from "./common/direction-randomization.js";
import { getSceneFilterSuppressionIds } from "./common/effect-stack.js";
import { FXMasterProgramFilter } from "./filter-effects/effect-program.js";
import { particleRuntime } from "./particle-effects/runtime.js";
import { collectActiveEffectDefinitions } from "./common/effect-activation.js";
import { registerSettings } from "./settings.js";
import { registerHooks } from "./hooks.js";
import { FXMASTER } from "./config.js";
import { registerHandlebarsHelpers } from "./handlebars-helpers.js";
import { registerGetSceneControlButtonsHook } from "./controls.js";
import { packageId } from "./constants.js";
import { registerPresetApi } from "./api.js";
import { ParticleEffectsLayer } from "./particle-effects/particle-effects-layer.js";
import { registerParticleBackgroundQueries } from "./particle-effects/backgrounds/particle-background-query-sync.js";
import { createParticleBackgroundSurface } from "./particle-effects/backgrounds/background-surface-factory.js";
import { createParticleBackgroundTrailStore } from "./particle-effects/backgrounds/snow-trail-store.js";
import {
  particleBackgroundEnabled,
  particleBackgroundMonotonicNow,
  particleBackgroundNow,
} from "./particle-effects/backgrounds/background-state.js";
import {
  ParticleEffectsRegionBehaviorConfig,
  SuppressSceneParticlesRegionBehaviorConfig,
} from "./particle-effects/particle-effects-region-config.js";
import {
  FilterEffectsRegionBehaviorConfig,
  SuppressSceneFiltersRegionBehaviorConfig,
} from "./filter-effects/filter-effects-region-config.js";
import { ParticleRegionBehaviorType } from "./particle-effects/particle-effects-region-behavior.js";
import { DefaultRectangleSpawnMixin } from "./particle-effects/mixins/default-rectangle-spawn.js";
import { FXMasterParticleEffect } from "./particle-effects/effect.js";
import { SuppressSceneParticlesBehaviorType } from "./particle-effects/suppress-scene-particles-region-behavior.js";
import { FilterEffectsSceneManager } from "./filter-effects/filter-effects-scene-manager.js";
import { FilterEffectsLayer } from "./filter-effects/filter-effects-layer.js";
import { FilterRegionBehaviorType } from "./filter-effects/filter-effects-region-behavior.js";
import { FXMasterFilterEffectMixin } from "./filter-effects/mixins/filter.js";
import { SuppressSceneFiltersBehaviorType } from "./filter-effects/suppress-scene-filters-region-behavior.js";
import { SpecialEffectsLayer } from "./special-effects/special-effects-layer.js";
import customVertex2D from "./filter-effects/shaders/custom-vertex-2d.vert";
import { prepareFilterShaderSources } from "./filter-effects/shader-sources.js";
import { GlobalEffectsStackLayer } from "./stack/global-effects-stack-layer.js";
import { GlobalEffectsCompositor } from "./stack/global-effects-compositor.js";
import {
  regionWorldBoundsAligned,
  regionWorldBounds,
  regionContainsPoint,
  getRegionElevationWindow,
  inRangeElev,
  getDocumentLevelsSet,
  getSelectedSceneLevelIds,
  getDocumentAssignedLevelIds,
  inferVisibleLevelForDocument,
  rectFromAligned,
  normalizeDirectionDegrees,
  legacyClockwiseDirectionToGeometric,
  geometricDirectionToScreenDegrees,
  geometricDirectionToScreenRadians,
  geometricDirectionToCanvasVector,
  isPlainObject,
  hasOwn,
  collectionValues,
  computeRegionGatePass,
  getRegionParticleEffectDefinitions,
  getRegionFilterEffectDefinitions,
} from "./utils.js";
import { FXMasterBaseFormV2 } from "./base-form.js";
import {
  normalizeRegisteredEffectParameters,
  normalizeEffectDefinition,
  normalizeEffectOptionsForRuntime,
  normalizeEffectOptionsForStorageFromLegacy,
  compressNormalizedRangeValue,
  expandNormalizedRangeValue,
  scaleNormalizedStoredRangeValue,
} from "./common/effect-parameter-normalization.js";
import {
  SynchronizedDirectionRuntime,
  synchronizedDirectionOptionEnabled,
  synchronizedDirectionAvailable,
  shortestDirectionDeltaDegrees,
  lerpDirectionDegrees,
  smoothDirectionBlend,
} from "./common/synchronized-direction.js";
import { directionDegreesToCompass, isCompassDirectionParameter } from "./common/compass-direction.js";
import "../css/filters-config.css";
import "../css/particle-effects-config.css";
import "../css/common.css";
import "../css/fx-layers.css";

CONFIG.fxmaster = CONFIG.fxmaster || {};
CONFIG.fxmaster.collectActiveEffectDefinitions = collectActiveEffectDefinitions;
CONFIG.fxmaster.FXMasterParticleEffect = FXMasterParticleEffect;
CONFIG.fxmaster.particleRuntime = particleRuntime;
CONFIG.fxmaster.normalizeParticleEmitterColor =
  FXMasterParticleEffect.normalizeParticleEmitterColor.bind(FXMasterParticleEffect);
CONFIG.fxmaster.sanitizeParticleEmitterColorBehaviors =
  FXMasterParticleEffect.sanitizeParticleEmitterColorBehaviors.bind(FXMasterParticleEffect);
CONFIG.fxmaster.FXMasterBaseFormV2 = FXMasterBaseFormV2;
CONFIG.fxmaster.DefaultRectangleSpawnMixin = DefaultRectangleSpawnMixin;
CONFIG.fxmaster.createParticleBackgroundSurface = createParticleBackgroundSurface;
CONFIG.fxmaster.createParticleBackgroundTrailStore = createParticleBackgroundTrailStore;
CONFIG.fxmaster.particleBackgroundEnabled = particleBackgroundEnabled;
CONFIG.fxmaster.particleBackgroundNow = particleBackgroundNow;
CONFIG.fxmaster.particleBackgroundMonotonicNow = particleBackgroundMonotonicNow;
CONFIG.fxmaster.customVertex2D = customVertex2D;
CONFIG.fxmaster.FXMasterFilterEffectMixin = FXMasterFilterEffectMixin;
CONFIG.fxmaster.FXMasterProgramFilter = FXMasterProgramFilter;
CONFIG.fxmaster.prepareFilterShaderSources = prepareFilterShaderSources;
CONFIG.fxmaster.regionWorldBoundsAligned = regionWorldBoundsAligned;
CONFIG.fxmaster.regionWorldBounds = regionWorldBounds;
CONFIG.fxmaster.regionContainsPoint = regionContainsPoint;
CONFIG.fxmaster.createEffectContactResolver = createEffectContactResolver;
CONFIG.fxmaster.getSceneFilterSuppressionIds = getSceneFilterSuppressionIds;
CONFIG.fxmaster.getRegionElevationWindow = getRegionElevationWindow;
CONFIG.fxmaster.inRangeElev = inRangeElev;
CONFIG.fxmaster.getDocumentLevelsSet = getDocumentLevelsSet;
CONFIG.fxmaster.getSelectedSceneLevelIds = getSelectedSceneLevelIds;
CONFIG.fxmaster.getDocumentAssignedLevelIds = getDocumentAssignedLevelIds;
CONFIG.fxmaster.inferVisibleLevelForDocument = inferVisibleLevelForDocument;
CONFIG.fxmaster.rectFromAligned = rectFromAligned;
CONFIG.fxmaster.normalizeDirectionDegrees = normalizeDirectionDegrees;
CONFIG.fxmaster.legacyClockwiseDirectionToGeometric = legacyClockwiseDirectionToGeometric;
CONFIG.fxmaster.geometricDirectionToScreenDegrees = geometricDirectionToScreenDegrees;
CONFIG.fxmaster.geometricDirectionToScreenRadians = geometricDirectionToScreenRadians;
CONFIG.fxmaster.geometricDirectionToCanvasVector = geometricDirectionToCanvasVector;
CONFIG.fxmaster.directionDegreesToCompass = directionDegreesToCompass;
CONFIG.fxmaster.isCompassDirectionParameter = isCompassDirectionParameter;
CONFIG.fxmaster.isPlainObject = isPlainObject;
CONFIG.fxmaster.hasOwn = hasOwn;
CONFIG.fxmaster.collectionValues = collectionValues;
CONFIG.fxmaster.computeRegionGatePass = computeRegionGatePass;
CONFIG.fxmaster.getRegionFilterEffectDefinitions = getRegionFilterEffectDefinitions;
CONFIG.fxmaster.getRegionParticleEffectDefinitions = getRegionParticleEffectDefinitions;
CONFIG.fxmaster.normalizeEffectDefinition = normalizeEffectDefinition;
CONFIG.fxmaster.normalizeEffectOptionsForRuntime = normalizeEffectOptionsForRuntime;
CONFIG.fxmaster.normalizeEffectOptionsForStorageFromLegacy = normalizeEffectOptionsForStorageFromLegacy;
CONFIG.fxmaster.compressNormalizedRangeValue = compressNormalizedRangeValue;
CONFIG.fxmaster.expandNormalizedRangeValue = expandNormalizedRangeValue;
CONFIG.fxmaster.scaleNormalizedStoredRangeValue = scaleNormalizedStoredRangeValue;
CONFIG.fxmaster.SmoothDirectionRandomizer = SmoothDirectionRandomizer;
CONFIG.fxmaster.RegionBrushHistory = RegionBrushHistory;
CONFIG.fxmaster.brushStrokeId = brushStrokeId;
CONFIG.fxmaster.SynchronizedDirectionRuntime = SynchronizedDirectionRuntime;
CONFIG.fxmaster.registerSynchronizedDirectionSource =
  SynchronizedDirectionRuntime.registerSource.bind(SynchronizedDirectionRuntime);
CONFIG.fxmaster.unregisterSynchronizedDirectionSource =
  SynchronizedDirectionRuntime.unregisterSource.bind(SynchronizedDirectionRuntime);
CONFIG.fxmaster.resolveSynchronizedDirection =
  SynchronizedDirectionRuntime.resolveDirection.bind(SynchronizedDirectionRuntime);
CONFIG.fxmaster.getSynchronizedDirectionSourceLabel =
  SynchronizedDirectionRuntime.getSourceLabel.bind(SynchronizedDirectionRuntime);
CONFIG.fxmaster.hasSynchronizedDirectionSource =
  SynchronizedDirectionRuntime.hasSource.bind(SynchronizedDirectionRuntime);
CONFIG.fxmaster.synchronizedDirectionOptionEnabled = synchronizedDirectionOptionEnabled;
CONFIG.fxmaster.synchronizedDirectionAvailable = synchronizedDirectionAvailable;
CONFIG.fxmaster.shortestDirectionDeltaDegrees = shortestDirectionDeltaDegrees;
CONFIG.fxmaster.lerpDirectionDegrees = lerpDirectionDegrees;
CONFIG.fxmaster.smoothDirectionBlend = smoothDirectionBlend;
CONFIG.fxmaster.GlobalEffectsCompositor = GlobalEffectsCompositor;
CONFIG.fxmaster.SpecialEffectsLayer = SpecialEffectsLayer;
CONFIG.fxmaster.getGlobalEffectsCompositor = () => GlobalEffectsCompositor.instance;
CONFIG.fxmaster.resolveWeatherEffectConfigLabel = resolveWeatherEffectConfigLabel;

/** Register each Region behavior and its default sheet before Foundry resolves sheet preferences. */
function registerRegionBehaviorTypes() {
  const config = CONFIG.RegionBehavior;
  const register = (name, model, sheet, icon, label, hint) => {
    const type = `${packageId}.${name}`;
    config.dataModels[type] = model;
    config.typeIcons[type] = icon;
    config.typeLabels[type] = label;
    if (config.typeHints) config.typeHints[type] = hint;
    foundry.applications.apps.DocumentSheetConfig.registerSheet(config.documentClass, packageId, sheet, {
      types: [type],
      label,
      makeDefault: true,
    });
  };

  register(
    "particleEffectsRegion",
    ParticleRegionBehaviorType,
    ParticleEffectsRegionBehaviorConfig,
    "fas fa-hat-wizard",
    "FXMASTER.Regions.BehaviorNames.ParticleEffectRegionBehaviorName",
    "FXMASTER.Regions.BehaviorHints.ParticleEffects",
  );
  register(
    "filterEffectsRegion",
    FilterRegionBehaviorType,
    FilterEffectsRegionBehaviorConfig,
    "fas fa-filter",
    "FXMASTER.Regions.BehaviorNames.FilterEffectRegionBehaviorName",
    "FXMASTER.Regions.BehaviorHints.FilterEffects",
  );
  register(
    "suppressSceneFilters",
    SuppressSceneFiltersBehaviorType,
    SuppressSceneFiltersRegionBehaviorConfig,
    "fas fa-ban",
    "FXMASTER.Regions.BehaviorNames.SuppressSceneFiltersRegionBehaviorName",
    "FXMASTER.Regions.BehaviorHints.SuppressSceneFilters",
  );
  register(
    "suppressSceneParticles",
    SuppressSceneParticlesBehaviorType,
    SuppressSceneParticlesRegionBehaviorConfig,
    "fas fa-cloud-slash",
    "FXMASTER.Regions.BehaviorNames.SuppressSceneParticlesRegionBehaviorName",
    "FXMASTER.Regions.BehaviorHints.SuppressSceneParticles",
  );
}

/**
 * Resolve particle runtime context from an effect instance or options object.
 *
 * @param {object|null|undefined} source
 * @returns {object|null}
 */
CONFIG.fxmaster.getParticleContext = function (source) {
  return source?.__fxmParticleContext ?? source?.options?.__fxmParticleContext ?? null;
};

/**
 * Determine whether a particle context represents a scoped non-scene renderer.
 *
 * @param {object|null|undefined} context
 * @returns {boolean}
 */
CONFIG.fxmaster.isScopedParticleContext = function (context) {
  if (!context || typeof context !== "object") return false;
  if (context.dimensions || context.renderer || context.ticker) return true;
  if (context.regionId || context.behaviorId) return true;
  const scope = String(context.scope ?? "")
    .trim()
    .toLowerCase();
  return !!scope && scope !== "scene";
};

/**
 * Determine whether a particle source is running in a scoped non-scene renderer.
 *
 * @param {object|null|undefined} source
 * @returns {boolean}
 */
CONFIG.fxmaster.isScopedParticleSource = function (source) {
  return CONFIG.fxmaster.isScopedParticleContext(CONFIG.fxmaster.getParticleContext(source));
};

CONFIG.fxmaster.getParticleDimensions = function (source) {
  return CONFIG.fxmaster.getParticleContext(source)?.dimensions ?? canvas?.dimensions ?? null;
};
CONFIG.fxmaster.getParticleRenderer = function (source) {
  return CONFIG.fxmaster.getParticleContext(source)?.renderer ?? canvas?.app?.renderer ?? null;
};
CONFIG.fxmaster.getParticleTicker = function (source) {
  return CONFIG.fxmaster.getParticleContext(source)?.ticker ?? canvas?.app?.ticker ?? PIXI?.Ticker?.shared ?? null;
};

window.FXMASTER = {
  filters: FilterEffectsSceneManager.instance,
  getGlobalEffectsCompositor: () => GlobalEffectsCompositor.instance,
  specials: {
    playVideo: (data) => canvas?.specials?.playVideo?.(data) ?? Promise.resolve(),
  },
};

function registerLayers() {
  CONFIG.Canvas.layers.particleeffects = { layerClass: ParticleEffectsLayer, group: "primary" };
  CONFIG.Canvas.layers.specials = { layerClass: SpecialEffectsLayer, group: "interface" };
  CONFIG.Canvas.layers.filtereffects = { layerClass: FilterEffectsLayer, group: "primary" };
  CONFIG.Canvas.layers.fxstack = { layerClass: GlobalEffectsStackLayer, group: "rendered" };
}

/**
 * Resolve the label used by the Scene weather selector.
 *
 * @param {typeof FXMasterParticleEffect|null|undefined} effectClass
 * @param {string} [fallbackLabel=""]
 * @returns {string}
 */
function resolveWeatherEffectConfigLabel(effectClass, fallbackLabel = "") {
  const explicit = effectClass?.weatherEffectLabel ?? effectClass?.weatherLabel ?? null;
  const rawLabel = String(explicit ?? effectClass?.label ?? fallbackLabel ?? "").trim();
  if (!rawLabel) return "FXMaster";

  const weatherLabel = rawLabel.endsWith("WeatherEffectsConfig") ? rawLabel : `${rawLabel}WeatherEffectsConfig`;
  if (rawLabel.startsWith("FXMASTER.")) return weatherLabel;

  const i18n = globalThis.game?.i18n ?? null;
  if (i18n?.has?.(weatherLabel)) return weatherLabel;

  const localized = i18n?.has?.(rawLabel) ? i18n.localize(rawLabel) : rawLabel;
  return /\(FXMaster\)\s*$/i.test(localized) ? localized : `${localized} (FXMaster)`;
}

Hooks.once("init", function () {
  registerSettings();
  registerHooks();
  registerLayers();
  registerParticleBackgroundQueries();
  registerHandlebarsHelpers();
  registerPresetApi();

  foundry.utils.mergeObject(CONFIG.fxmaster, {
    filterEffects: FXMASTER.filterEffects,
    particleEffects: FXMASTER.particleEffects,
  });

  Hooks.callAll(`${packageId}.preRegisterParticleEffects`, CONFIG.fxmaster);
  Hooks.callAll(`${packageId}.preRegisterFilterEffects`, CONFIG.fxmaster);
  normalizeRegisteredEffectParameters(CONFIG.fxmaster);

  const weatherEffects = Object.fromEntries(
    Object.entries(CONFIG.fxmaster.particleEffects).map(([id, effectClass]) => [
      `fxmaster.${id}`,
      {
        id: `fxmaster.${id}`,
        label: resolveWeatherEffectConfigLabel(effectClass),
        effects: [{ id: `${id}Particles`, effectClass }],
      },
    ]),
  );

  CONFIG.originalWeatherEffects = CONFIG.weatherEffects;
  CONFIG.weatherEffects = { ...CONFIG.weatherEffects, ...weatherEffects };
  registerRegionBehaviorTypes();
});

registerGetSceneControlButtonsHook();

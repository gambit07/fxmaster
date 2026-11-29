import { getRenderedOcclusionState, getRenderedHoverFadeState } from "../utils/native-render-state.js";
import {
  displayObjectHasVisiblePixels as displayObjectContributesVisiblePixels,
  resolveLiveSurfaceDisplayObject as sharedResolveLiveSurfaceDisplayObject,
  destroyTextureDeferred as destroyRenderTextureDeferred,
} from "../utils/canvas-helpers.js";
import { packageId } from "../constants.js";
import { logger } from "../logger.js";
import { getRenderTexturePassFailureRevision } from "../utils/render-texture-pass.js";
import { renderTextureMatches } from "../utils/render-textures.js";
import { SurfaceContentPlan } from "../utils/surface-content-plan.js";
import { applyRegionBehaviorsToOverheadLevels } from "../settings-access.js";
import {
  buildSceneAllowMaskRT,
  clearMaskRenderTextureMetadata,
  clearSceneSuppressionSoftMaskCache,
  copyMaskRenderTextureMetadata,
  copyMaskRenderTexture,
  getMaskRenderTextureWorldAtlas,
  isMaskRenderTextureWorldAtlas,
  coalesceNextFrame,
  composeMaskMinusCoverageRT,
  computeRegionGatePass,
  getCanvasLevel,
  getCanvasLiveLevelSurfaceRevealState,
  getCanvasLiveLevelSurfaceState,
  getCssViewportMetrics,
  getDocumentLevelsSet,
  getDocumentAssignedLevelIds,
  getRegionEffectPlaceablesForCurrentView,
  regionDocumentCanApplyInCurrentView,
  getSceneLevels as getSceneLevelDocuments,
  getRegionElevationWindow,
  inferVisibleLevelForDocument,
  isDocumentOnCurrentCanvasLevel,
  syncCanvasLiveLevelSurfaceState,
  repaintTokensMaskInto,
  repaintTilesMaskInto,
  collectBelowTokenMaskTokens,
  buildBelowTokenMaskCoverageSignature,
  buildBelowTileMaskCoverageSignature,
  createTileMaskSelection,
  invalidateUpperLevelCoverageCache,
  invalidateBelowObjectCoverageCaches,
  matrixCacheKey,
  rawStageMatrix,
  safeMaskResolutionForCssArea,
  snappedStageMatrix,
  hasActiveRadialRestrictWeatherTilesForMask,
  hasActiveTileRestrictionsForMask,
  syncActiveRadialRestrictWeatherTileMasksForCamera,
  documentIncludedInLevel,
  fxmGetLevelConfiguredImagePaths,
  fxmGetLevelTexturePlan,
  fxmGetRegionBehaviorEdgeFadePercent,
  fxmLevelBottom,
  fxmLevelIsAbove,
  fxmLevelTop,
  fxmResolveLevelIdsFromConfiguredSources,
  fxmGetComparableSourcePathResult,
  fxmCreateSourcePathContext,
  fxmReadDocumentSnapshotValue,
  fxmDocumentId,
  fxmGetPrimaryLevelTextureMeshes,
  fxmGetPrimaryTileMeshes,
  fxmPrimaryCanvasObjectIsLive,
  fxmLinkedPlaceableFromDisplayObject,
  fxmIsCanvasLevelTexture,
  getDefinedSurfaceFootprintRegionsForLevel,
} from "../utils.js";

/**
 * @type {Map<string, { objects: PIXI.DisplayObject[], scene: object, primary: object, levelPlan: object, levelTextures: PIXI.DisplayObject[], tileMeshes: PIXI.DisplayObject[], sourceResults: Map<object, object>, lastUsed: number }>}
 */
let _upperSurfaceObjectsPersistentCache = new Map();
let _upperSurfaceObjectsPersistentCacheTick = 0;
let _upperSurfaceObjectsPersistentViewKey = null;
let _upperSurfaceObjectsPersistentViewChangedAt = null;
/**
 * @type {WeakMap<object|Function, Array<*>>}
 */
let _upperSurfaceOwnerLinkSnapshots = new WeakMap();
/**
 * @type {WeakMap<Set<string>, {values:string[],key:string}>}
 */
let _tileOwnershipSequenceKeys = new WeakMap();
const UPPER_SURFACE_OBJECTS_PERSISTENT_CACHE_MAX = 96;
const _suppressionSurfaceContent = new SurfaceContentPlan();

const SUPPRESS_WEATHER = "suppressWeather";
const SUPPRESS_SCENE_PARTICLES = `${packageId}.suppressSceneParticles`;
const SUPPRESS_SCENE_FILTERS = `${packageId}.suppressSceneFilters`;
const NATIVE_TILE_DOCUMENT_CLASS = globalThis.foundry?.documents?.TileDocument ?? null;
const NATIVE_TILE_INCLUDED_IN_LEVEL = NATIVE_TILE_DOCUMENT_CLASS?.prototype?.includedInLevel ?? null;
const NATIVE_CANVAS_CLASS = globalThis.foundry?.canvas?.Canvas ?? null;
const NATIVE_CANVAS_LEVEL_INFERENCE = NATIVE_CANVAS_CLASS?.prototype?.inferLevelFromElevation ?? null;

/**
 * Normalize the scene Level collection into an array.
 *
 * @param {Scene|null|undefined} [scene=canvas?.scene ?? null]
 * @param {object|null} [context]
 * @returns {Array<any>}
 * @private
 */
function getSceneLevels(scene = canvas?.scene ?? null, context = null) {
  const cache = context?.sceneLevelsByScene;
  const cacheable = cache && scene && (typeof scene === "object" || typeof scene === "function");
  if (cacheable && cache.has(scene)) return cache.get(scene);
  const levels = getSceneLevelDocuments(scene);
  if (cacheable) cache.set(scene, levels);
  return levels;
}

/**
 * Resolve a scene Level by id.
 *
 * @param {string|null|undefined} levelId
 * @param {Scene|null|undefined} [scene=canvas?.scene ?? null]
 * @param {object|null} [context]
 * @returns {any|null}
 * @private
 */
function getSceneLevelById(levelId, scene = canvas?.scene ?? null, context = null) {
  if (!levelId) return null;
  return getSceneLevels(scene, context).find((level) => level?.id === levelId) ?? null;
}

/**
 * Reuse a Region's assigned Level ids within one synchronous suppression refresh.
 * @param {object|null|undefined} document
 * @param {object|null} [context]
 * @returns {Set<string>|null}
 * @private
 */
function getSuppressionAssignedLevelIds(document, context = null) {
  const scene = document?.parent ?? canvas?.scene ?? null;
  const cache = context?.assignedLevelIdsByDocument;
  const cacheable = cache && document && (typeof document === "object" || typeof document === "function");
  const cached = cacheable ? cache.get(document) : null;
  if (cached && cached.scene === scene) return cached.ids;
  const ids = getDocumentAssignedLevelIds(document, scene);
  if (cacheable) cache.set(document, { scene, ids });
  return ids;
}

/**
 * Return the bottom elevation for a Level document.
 *
 * @param {any} level
 * @returns {number}
 * @private
 */
function getLevelBottom(level) {
  return fxmLevelBottom(level);
}

/**
 * Return the top elevation for a Level document.
 *
 * @param {any} level
 * @returns {number}
 * @private
 */
function getLevelTop(level) {
  return fxmLevelTop(level);
}

/**
 * Return whether one Level sits above another.
 *
 * @param {any} candidate
 * @param {any} target
 * @returns {boolean}
 * @private
 */
function levelIsAboveTargetLevel(candidate, target) {
  return fxmLevelIsAbove(candidate, target);
}

/**
 * Resolve the Level a suppression region should be treated as belonging to.
 *
 * @param {foundry.abstract.Document|null|undefined} document
 * @param {object|null} [context]
 * @returns {any|null}
 * @private
 */
function resolveSuppressionRegionTargetLevel(document, context = null) {
  const currentLevel = getCanvasLevel();
  if (!currentLevel) return null;
  if (!document) return currentLevel;

  const sceneLevels = getSceneLevels(document?.parent ?? canvas?.scene ?? null, context);
  const regionLevels = getSuppressionAssignedLevelIds(document, context);
  if (regionLevels?.size) {
    if (currentLevel?.id && regionLevels.has(currentLevel.id)) return currentLevel;

    const preferred = sceneLevels.find((level) => regionLevels.has(level?.id) && (level?.isView || level?.isVisible));
    if (preferred) return preferred;

    const assigned = sceneLevels.find((level) => regionLevels.has(level?.id));
    if (assigned) return assigned;
  }

  const window = getRegionElevationWindow(document);
  if (window) {
    const currentBottom = getLevelBottom(currentLevel);
    const currentTop = getLevelTop(currentLevel);
    const overlapsCurrent =
      (!Number.isFinite(window.min) || !Number.isFinite(currentTop) || currentTop >= window.min - 1e-4) &&
      (!Number.isFinite(window.max) || !Number.isFinite(currentBottom) || currentBottom <= window.max + 1e-4);
    if (overlapsCurrent) return currentLevel;
  }

  const inferredElevation = Number.isFinite(Number(window?.min))
    ? Number(window.min)
    : Number(document?.elevation?.bottom ?? document?.elevation ?? Number.NaN);
  return inferVisibleLevelForDocument(document, inferredElevation) ?? currentLevel;
}

/**
 * Return the set of Level ids a suppression region is allowed to affect directly.
 *
 * @param {foundry.abstract.Document|null|undefined} document
 * @param {any|null|undefined} fallbackLevel
 * @param {object|null} [context]
 * @returns {Set<string>}
 * @private
 */
function getSuppressionAllowedLevelIds(document, fallbackLevel = null, context = null) {
  const ids = new Set();
  const currentLevel = getCanvasLevel();
  const levels = getSuppressionAssignedLevelIds(document, context);

  if (levels?.size) {
    const allowOverhead = applyRegionBehaviorsToOverheadLevels();
    const currentLevelId = String(currentLevel?.id ?? "");

    if (currentLevelId && levels.has(currentLevelId)) ids.add(currentLevelId);
    if (!allowOverhead || !currentLevel) return ids;

    for (const levelId of levels) {
      if (levelId === currentLevelId) continue;
      const level = getSceneLevelById(levelId, document?.parent ?? canvas?.scene ?? null, context);
      if (level && levelIsAboveTargetLevel(level, currentLevel)) ids.add(levelId);
    }
    return ids;
  }

  if (fallbackLevel?.id) ids.add(fallbackLevel.id);
  if (currentLevel?.id) ids.add(currentLevel.id);
  return ids;
}

/**
 * Add configured background and foreground image paths for a Level document.
 *
 * @param {any} level
 * @param {Set<string>} output
 * @returns {void}
 * @private
 */
function addLevelConfiguredImagePaths(level, output) {
  if (!level || !(output instanceof Set)) return;
  for (const pathValue of fxmGetLevelConfiguredImagePaths(level, { scene: level?.parent ?? canvas?.scene ?? null })) {
    output.add(pathValue);
  }
}

/**
 * Return a stable cache key for a set of Scene Level ids.
 *
 * @param {Set<string>|null|undefined} levelIds
 * @returns {string}
 * @private
 */
function getLevelIdsCacheKey(levelIds) {
  return Array.from(levelIds ?? [])
    .filter(Boolean)
    .sort()
    .join("|");
}

/**
 * Build a persistent cache key for upper-Level preservation object lists in the current view.
 *
 * The collected display objects are stable across frames unless Level visibility, hover reveal, controlled-token reveal, protected Levels, or the active scene changes. Cache misses still rebuild through the existing correctness path. Changing views omit persistent validation-input recording until a later ticker frame keeps the same view. Stationary views retain full live-surface signature inspection.
 *
 * @param {any|null|undefined} targetLevel
 * @param {Set<string>|null|undefined} protectedLevelIds
 * @param {object|null} [context]
 * @returns {string|null}
 * @private
 */
function upperSurfaceObjectsPersistentCacheKey(targetLevel, protectedLevelIds, context = null) {
  if (!targetLevel?.id || !canvas?.level || context?.syncedLiveLevelSurfaceState !== true) return null;

  const surfaceKey = getSuppressionLiveSurfaceStateKey(context);
  if (!surfaceKey) return null;
  const viewport = getCssViewportMetrics();
  const cameraKey = matrixCacheKey(rawStageMatrix());
  const viewKey = `${canvas?.scene?.id ?? "scene"}:${canvas.level.id ?? ""}:${viewport.key}:${cameraKey}`;
  const frameTime = Number(canvas?.app?.ticker?.lastTime ?? Number.NaN);

  /** Release preservation entries for camera positions outside the current view. */
  if (_upperSurfaceObjectsPersistentViewKey !== viewKey) {
    const hadView = _upperSurfaceObjectsPersistentViewKey !== null;
    _upperSurfaceObjectsPersistentCache.clear();
    _upperSurfaceObjectsPersistentViewKey = viewKey;
    _upperSurfaceObjectsPersistentViewChangedAt = hadView && Number.isFinite(frameTime) ? frameTime : null;
  }

  /** Rebuild moving views without recording validation inputs for a discarded camera snapshot. */
  if (Number.isFinite(frameTime) && _upperSurfaceObjectsPersistentViewChangedAt === frameTime) {
    context.recordPersistentSurfaceInputs = false;
    return null;
  }

  return [
    canvas?.scene?.id ?? "scene",
    targetLevel.id,
    getLevelIdsCacheKey(protectedLevelIds),
    viewport.key,
    cameraKey,
    surfaceKey,
  ].join("::");
}

/**
 * Share a live surface signature within one synchronous suppression refresh.
 * @param {object|null} [context]
 * @returns {string|null}
 * @private
 */
function getSuppressionLiveSurfaceStateKey(context = null) {
  const scene = canvas?.scene ?? null;
  const level = canvas?.level ?? null;

  const prior = context?.liveSurfaceState;
  if (prior && prior.scene === scene && prior.level === level) {
    return prior.key;
  }

  if (context) context.liveSurfaceState = null;
  try {
    const surfaceState = getCanvasLiveLevelSurfaceState(scene, {
      presynced: true,
      includeTransientFades: false,
      cameraInvalidates: true,
    });
    const key = surfaceState?.__fxmasterSignatureKey ?? surfaceState?.key ?? null;
    if (context && typeof key === "string") context.liveSurfaceState = { scene, level, key };
    return key;
  } catch (err) {
    logger.debug("FXMaster:", err);
    return null;
  }
}

/**
 * Copy shared suppression inputs before adding refresh-specific entries.
 *
 * @param {object|null} context
 * @param {string} field
 * @param {string} sharedField
 * @returns {Map|null}
 * @private
 */
function getWritableSuppressionSurfaceInputs(context, field, sharedField) {
  const inputs = context?.[field];
  if (!inputs) return null;
  if (!context[sharedField]) return inputs;
  context[field] = new Map(inputs);
  context[sharedField] = false;
  return context[field];
}

/**
 * Share validated suppression inputs until additional entries require a private copy.
 *
 * @param {object|null} context
 * @param {string} field
 * @param {string} sharedField
 * @param {Map} inputs
 * @returns {void}
 * @private
 */
function shareSuppressionSurfaceInputs(context, field, sharedField, inputs) {
  const current = context?.[field];
  if (!current || !inputs.size || current === inputs) return;
  if (!current.size) {
    context[field] = inputs;
    context[sharedField] = true;
    return;
  }
  const writable = getWritableSuppressionSurfaceInputs(context, field, sharedField);
  for (const [source, value] of inputs) writable.set(source, value);
}

/**
 * Validate cached surface identities, artwork sources and Level ownership inputs before reuse.
 *
 * @param {string|null} key
 * @param {object|null} [context]
 * @returns {PIXI.DisplayObject[]|null}
 * @private
 */
function getCachedPersistentUpperSurfaceObjects(key, context = null) {
  if (!key) return null;
  const cached = _upperSurfaceObjectsPersistentCache.get(key) ?? null;
  if (!cached) return null;
  const levelPlan = fxmGetLevelTexturePlan(canvas?.scene ?? null);
  const levelTextures = getSuppressionContextLevelTextures(context);
  const tileMeshes = getSuppressionContextTileMeshes(context);
  if (
    cached.scene !== canvas?.scene ||
    cached.primary !== canvas?.primary ||
    cached.levelPlan !== levelPlan ||
    !Array.isArray(cached.objects) ||
    cached.objects.some((object) => !fxmPrimaryCanvasObjectIsLive(object)) ||
    cached.levelTextures.length !== levelTextures.length ||
    cached.levelTextures.some((object, index) => object !== levelTextures[index]) ||
    cached.tileMeshes.length !== tileMeshes.length ||
    cached.tileMeshes.some((object, index) => object !== tileMeshes[index])
  ) {
    _upperSurfaceObjectsPersistentCache.delete(key);
    return null;
  }
  for (const [source, result] of cached.sourceResults) {
    if (fxmGetComparableSourcePathResult(source, context?.sourcePathContext) !== result) {
      _upperSurfaceObjectsPersistentCache.delete(key);
      return null;
    }
  }
  for (const [source, links] of cached.surfaceOwnerLinks) {
    if (
      source.object !== links[0] ||
      source.placeable !== links[1] ||
      source.level !== links[2] ||
      source.levels !== links[3] ||
      source.document !== links[4]
    ) {
      _upperSurfaceObjectsPersistentCache.delete(key);
      return null;
    }
  }
  shareSuppressionSurfaceInputs(context, "surfaceSourceResults", "surfaceSourceResultsShared", cached.sourceResults);
  shareSuppressionSurfaceInputs(context, "surfaceOwnerLinks", "surfaceOwnerLinksShared", cached.surfaceOwnerLinks);

  cached.lastUsed = ++_upperSurfaceObjectsPersistentCacheTick;
  return cached.objects;
}

/**
 * Store an upper-surface object list in the cross-frame cache.
 *
 * @param {string|null} key
 * @param {PIXI.DisplayObject[]} objects
 * @param {object|null} [context]
 * @returns {PIXI.DisplayObject[]}
 * @private
 */
function rememberPersistentUpperSurfaceObjects(key, objects, context = null) {
  const value = Array.isArray(objects) ? objects : [];
  if (!key) return value;

  /** Share plain ownership Maps until a later refresh write requires a private copy. */
  let ownerLinks = context?.surfaceOwnerLinks;
  let shareOwnerLinks = false;
  try {
    shareOwnerLinks =
      ownerLinks instanceof Map &&
      Object.getPrototypeOf(ownerLinks) === Map.prototype &&
      !Reflect.ownKeys(ownerLinks).length &&
      ownerLinks[Symbol.iterator] === Map.prototype.entries;
    if (shareOwnerLinks) Map.prototype.has.call(ownerLinks, ownerLinks);
  } catch {
    shareOwnerLinks = false;
  }
  if (shareOwnerLinks) {
    context.surfaceOwnerLinksShared = true;
  } else ownerLinks = new Map(ownerLinks ?? []);

  _upperSurfaceObjectsPersistentCache.set(key, {
    objects: value,
    scene: canvas?.scene,
    primary: canvas?.primary,
    levelPlan: fxmGetLevelTexturePlan(canvas?.scene ?? null),
    levelTextures: getSuppressionContextLevelTextures(context),
    tileMeshes: getSuppressionContextTileMeshes(context),
    sourceResults: collectSuppressionSourceValidationRoots(context),
    surfaceOwnerLinks: ownerLinks,
    lastUsed: ++_upperSurfaceObjectsPersistentCacheTick,
  });

  if (_upperSurfaceObjectsPersistentCache.size > UPPER_SURFACE_OBJECTS_PERSISTENT_CACHE_MAX) {
    const victims = [..._upperSurfaceObjectsPersistentCache.entries()]
      .sort((a, b) => (a[1]?.lastUsed ?? 0) - (b[1]?.lastUsed ?? 0))
      .slice(0, Math.max(0, _upperSurfaceObjectsPersistentCache.size - UPPER_SURFACE_OBJECTS_PERSISTENT_CACHE_MAX));
    for (const [victim] of victims) _upperSurfaceObjectsPersistentCache.delete(victim);
  }

  return value;
}

/**
 * Retain independent source roots while preserving validation of reachable descendants.
 *
 * @param {object|null} [context]
 * @returns {Map<object|Function, object>}
 * @private
 */
function collectSuppressionSourceValidationRoots(context = null) {
  const roots = new Map();
  const covered = new Set();
  for (const [source, result] of context?.surfaceSourceResults ?? []) {
    if (covered.has(source)) continue;
    roots.set(source, result);
    covered.add(source);
    for (const descendant of result.seen) covered.add(descendant);
  }
  return roots;
}

/**
 * Clear cached preservation objects and owners. Camera-motion checks can retain the previous view and its ticker timestamp.
 *
 * @param {boolean} [retainView]
 * @returns {void}
 * @private
 */
function clearPersistentUpperSurfaceObjectsCache(retainView = false) {
  _upperSurfaceObjectsPersistentCache.clear();
  _upperSurfaceObjectsPersistentCacheTick = 0;
  if (!retainView) {
    _upperSurfaceObjectsPersistentViewKey = null;
    _upperSurfaceObjectsPersistentViewChangedAt = null;
  }
  _upperSurfaceOwnerLinkSnapshots = new WeakMap();
  _tileOwnershipSequenceKeys = new WeakMap();
}

/**
 * Return a normalized set of configured image paths for protected levels.
 *
 * @param {Set<string>|null|undefined} protectedLevelIds
 * @param {object|null} [context]
 * @returns {Set<string>}
 * @private
 */
function getProtectedLevelImagePaths(protectedLevelIds, context = null) {
  const key = getLevelIdsCacheKey(protectedLevelIds);
  const cache = context?.protectedLevelImagePathsByKey ?? null;
  if (cache?.has(key)) return cache.get(key) ?? new Set();

  const paths = new Set();
  if (protectedLevelIds?.size > 0) {
    for (const levelId of protectedLevelIds)
      addLevelConfiguredImagePaths(getSceneLevelById(levelId, canvas?.scene ?? null, context), paths);
  }

  cache?.set(key, paths);
  return paths;
}

/**
 * Create per-refresh state for region suppression calculations.
 *
 * @param {{ presyncedLiveLevelState?: boolean }} [options]
 * @returns {{ liveSurfaceState: object|null, recordPersistentSurfaceInputs: boolean, sceneLevelsByScene: WeakMap<object, Array<any>>, assignedLevelIdsByDocument: WeakMap<object, object>, levelTextures: PIXI.DisplayObject[]|null, tileMeshes: PIXI.DisplayObject[]|null, tileMeshesByTileId: {meshes:PIXI.DisplayObject[],byTileId:Map<*,PIXI.DisplayObject[]>|null}|null, protectedLevelImagePathsByKey: Map<string, Set<string>>, visibleOverlayLevelIdsByKey: Map<string, Set<string>>, visibleOverlayLevelsByKey: Map<string, Array<any>>, upperSurfaceObjectsByKey: Map<string, PIXI.DisplayObject[]>, upperSurfacePreservationByKey: Map<string, { preserveObjects: PIXI.DisplayObject[], preserveSurfaceGroups: Array<{ levelId: string, objects: PIXI.DisplayObject[], regions: object[] }> }>, definedSurfaceFootprintRegionsByLevelKey: Map<string, object[]>, suppressedUpperSurfaceObjectsByKey: Map<string, PIXI.DisplayObject[]>, visibleSurfaceObjectsByLevelKey: Map<string, PIXI.DisplayObject[]>, visibleLowerSurfaceObjectsByKey: Map<string, PIXI.DisplayObject[]>, suppressionBehaviorSummaryByDocument: WeakMap<object, object>, surfaceLookupsByMesh: WeakMap<object, object>, surfaceSourceResults: Map<object, object>, surfaceSourceResultsShared: boolean, surfaceOwnerLinks: Map<object|Function, Array<*>>, surfaceOwnerLinksShared: boolean, sourcePathContext: {nodes: WeakMap<object,object>, normalized: Map<string,string>}, levelTexturePlansByScene: WeakMap<object, object>, descriptorOptionsByRegion: WeakMap<object, object>, syncedLiveLevelSurfaceState: boolean }}
 * @private
 */
function createSuppressionRefreshContext({ presyncedLiveLevelState = false } = {}) {
  return {
    liveSurfaceState: null,
    recordPersistentSurfaceInputs: true,
    sceneLevelsByScene: new WeakMap(),
    assignedLevelIdsByDocument: new WeakMap(),
    surfaceLookupsByMesh: new WeakMap(),
    surfaceSourceResults: new Map(),
    surfaceSourceResultsShared: false,
    surfaceOwnerLinks: new Map(),
    surfaceOwnerLinksShared: false,
    sourcePathContext: fxmCreateSourcePathContext(),
    levelTexturePlansByScene: new WeakMap(),
    descriptorOptionsByRegion: new WeakMap(),
    levelTextures: null,
    tileMeshes: null,
    tileMeshesByTileId: null,
    protectedLevelImagePathsByKey: new Map(),
    visibleOverlayLevelIdsByKey: new Map(),
    visibleOverlayLevelsByKey: new Map(),
    upperSurfaceObjectsByKey: new Map(),
    upperSurfacePreservationByKey: new Map(),
    definedSurfaceFootprintRegionsByLevelKey: new Map(),
    suppressedUpperSurfaceObjectsByKey: new Map(),
    visibleSurfaceObjectsByLevelKey: new Map(),
    visibleLowerSurfaceObjectsByKey: new Map(),
    suppressionBehaviorSummaryByDocument: new WeakMap(),
    syncedLiveLevelSurfaceState: !!presyncedLiveLevelState,
  };
}

/**
 * Synchronize live Level surface state once for a region suppression refresh.
 *
 * @param {object|null} context
 * @returns {boolean|undefined} Whether synchronization completed when required.
 * @private
 */
function syncSuppressionLiveLevelState(context) {
  if (!canvas?.level || context?.syncedLiveLevelSurfaceState) return;

  if (context) context.liveSurfaceState = null;
  let synced = false;
  try {
    synced = syncCanvasLiveLevelSurfaceState()?.ready === true;
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  if (context && synced) context.syncedLiveLevelSurfaceState = true;
  return synced;
}

/**
 * Return cached Level surface meshes for a region suppression refresh.
 *
 * @param {object|null} context
 * @returns {PIXI.DisplayObject[]}
 * @private
 */
function getSuppressionContextLevelTextures(context) {
  if (Array.isArray(context?.levelTextures)) return context.levelTextures;
  const levelTextures = fxmGetPrimaryLevelTextureMeshes();
  if (context) context.levelTextures = levelTextures;
  return levelTextures;
}

/**
 * Return cached tile meshes for a region suppression refresh.
 *
 * @param {object|null} context
 * @returns {PIXI.DisplayObject[]}
 * @private
 */
function getSuppressionContextTileMeshes(context) {
  if (Array.isArray(context?.tileMeshes)) return context.tileMeshes;
  const tileMeshes = fxmGetPrimaryTileMeshes();
  if (context) context.tileMeshes = tileMeshes;
  return tileMeshes;
}

/**
 * Validate camera-independent Tile ownership once per synchronous suppression refresh.
 * @param {object|null} context
 * @returns {object[]|null}
 * @private
 */
function getSuppressionSurfaceContentPlan(context) {
  if (!context || context.syncedLiveLevelSurfaceState !== true) return null;
  if (Object.hasOwn(context, "surfaceContentPlan")) return context.surfaceContentPlan;
  const scene = canvas?.scene;
  const inferenceCache = {};
  let classificationContext = null;
  context.surfaceContentPlan = _suppressionSurfaceContent.prepare(
    {
      board: canvas,
      scene,
      primary: canvas?.primary,
      level: canvas?.level,
      levels: getSceneLevels(scene, context),
      meshes: getSuppressionContextTileMeshes(context),
      texturePlan: fxmGetLevelTexturePlan(scene),
      Mesh: globalThis.foundry?.canvas?.primary?.PrimarySpriteMesh,
      Tile: globalThis.foundry?.canvas?.placeables?.Tile,
      Document: NATIVE_TILE_DOCUMENT_CLASS,
      Canvas: NATIVE_CANVAS_CLASS,
    },
    (surface) => {
      if (!classificationContext) {
        classificationContext = createSuppressionRefreshContext({ presyncedLiveLevelState: true });
        classificationContext.recordPersistentSurfaceInputs = false;
      }
      return getStrictSurfaceLevelMatchIds(surface, classificationContext, inferenceCache, true);
    },
  );
  return context.surfaceContentPlan;
}

/**
 * Select structural overlay candidates before evaluating current visibility, bounds and reveals.
 * @param {Set<string>} levelIds
 * @param {object|null} context
 * @returns {PIXI.DisplayObject[]}
 * @private
 */
function getSuppressionOverlayTileMeshes(levelIds, context) {
  const plan = getSuppressionSurfaceContentPlan(context);
  if (!plan) return getSuppressionContextTileMeshes(context);
  const meshes = [];
  for (const record of plan) {
    if (record.levelId && !levelIds.has(record.levelId)) continue;
    meshes.push(record.mesh);
    if (!record.levelId) continue;
    const lookup = getSuppressionSurfaceLookupRecord(record.surface, context);
    if (lookup) {
      lookup.levelIds = record.levelId;
      lookup.contentPlan = true;
    }
  }
  return meshes;
}

/**
 * Index identified tile surfaces within a suppression refresh, preserving complete traversal when an ownership id is unavailable.
 *
 * @param {Tile} tile
 * @param {object|null} context
 * @returns {PIXI.DisplayObject[]}
 * @private
 */
function getSuppressionContextTileMeshesForTile(tile, context) {
  const meshes = getSuppressionContextTileMeshes(context);
  if (!meshes.length) return [tile?.mesh ?? null];
  const tileId = tile?.document?.id ?? tile?.id ?? null;
  if (!context || !tileId) return meshes;

  let index = context.tileMeshesByTileId;
  if (index?.meshes !== meshes) {
    const byTileId = new Map();
    index = { meshes, byTileId };
    for (const mesh of meshes) {
      if (!fxmPrimaryCanvasObjectIsLive(mesh)) continue;
      const linked = fxmLinkedPlaceableFromDisplayObject(mesh);
      const id = linked?.document?.id ?? linked?.id ?? null;
      if (!id) {
        index.byTileId = null;
        break;
      }
      let surfaces = byTileId.get(id);
      if (!surfaces) byTileId.set(id, (surfaces = []));
      surfaces.push(mesh);
    }
    context.tileMeshesByTileId = index;
  }
  return index.byTileId ? index.byTileId.get(tileId) ?? [] : meshes;
}

/**
 * Return cached suppression behavior metadata for a Region document.
 *
 * @param {foundry.abstract.Document|null|undefined} document
 * @param {object|null} [context]
 * @returns {{ hasWeather: boolean, particleBehaviors: object[], filterBehaviors: object[] }}
 * @private
 */
function getSuppressionBehaviorSummary(document, context = null) {
  if (!document) return { hasWeather: false, particleBehaviors: [], filterBehaviors: [] };

  const cache = context?.suppressionBehaviorSummaryByDocument ?? null;
  if (cache?.has(document)) return cache.get(document);

  const summary = {
    hasWeather: false,
    particleBehaviors: [],
    filterBehaviors: [],
  };

  for (const behavior of document.behaviors ?? []) {
    if (!behavior || behavior.disabled) continue;
    if (behavior.type === SUPPRESS_WEATHER) summary.hasWeather = true;
    else if (behavior.type === SUPPRESS_SCENE_PARTICLES) summary.particleBehaviors.push(behavior);
    else if (behavior.type === SUPPRESS_SCENE_FILTERS) summary.filterBehaviors.push(behavior);
  }

  try {
    cache?.set(document, summary);
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  return summary;
}

/**
 * Add scene Level ids represented by an arbitrary value into an output set.
 *
 * @param {*} value
 * @param {Set<string>} output
 * @param {Set<object>} [seen]
 * @param {object|null} [context]
 * @param {number} [maxMatches=Infinity]
 * @returns {void}
 * @private
 */
function addSceneLevelIdsFromValue(value, output, seen = new Set(), context = null, maxMatches = Infinity) {
  if (!value || !output || output.size >= maxMatches) return;

  if (typeof value === "string") {
    if (getSceneLevelById(value, canvas?.scene ?? null, context)) output.add(value);
    return;
  }

  if ((typeof value === "object" || typeof value === "function") && seen.has(value)) return;
  if (typeof value === "object" || typeof value === "function") seen.add(value);

  if (Array.isArray(value)) {
    for (const entry of value) {
      addSceneLevelIdsFromValue(entry, output, seen, context, maxMatches);
      if (output.size >= maxMatches) break;
    }
    return;
  }

  if (value instanceof Set || (typeof value?.[Symbol.iterator] === "function" && typeof value !== "string")) {
    try {
      for (const entry of value) {
        addSceneLevelIdsFromValue(entry, output, seen, context, maxMatches);
        if (output.size >= maxMatches) break;
      }
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
  }

  if (output.size >= maxMatches) return;
  const candidateId = fxmDocumentId(value) || fxmDocumentId(value?.document) || null;
  if (candidateId && getSceneLevelById(candidateId, canvas?.scene ?? null, context)) output.add(candidateId);
  if (output.size >= maxMatches) return;

  const nested = [
    value?.level ?? null,
    value?.levels ?? null,
    value?.document?.level ?? null,
    value?.document?.levels ?? null,
    fxmReadDocumentSnapshotValue(value, "level") ?? null,
    fxmReadDocumentSnapshotValue(value, "levels") ?? null,
  ];
  for (const entry of nested) {
    if (!entry || entry === value) continue;
    addSceneLevelIdsFromValue(entry, output, seen, context, maxMatches);
    if (output.size >= maxMatches) break;
  }
}

/**
 * Resolve the scene Level ids a live surface explicitly targets.
 *
 * @param {{ mesh?: object|null, object?: object|null, document?: foundry.abstract.Document|null, level?: object|null }} [options]
 * @param {object|null} [context]
 * @param {number} [maxMatches=Infinity]
 * @returns {Set<string>}
 * @private
 */
function resolveSurfaceLevelIds(
  { mesh = null, object = null, document = null, level = null } = {},
  context = null,
  maxMatches = Infinity,
) {
  const ids = new Set();

  const candidates = [
    level,
    mesh?.level ?? null,
    mesh?.levels ?? null,
    mesh?.object?.level ?? null,
    mesh?.object?.levels ?? null,
    object?.level ?? null,
    object?.levels ?? null,
    object?.document?.level ?? null,
    object?.document?.levels ?? null,
  ];
  const seen = new Set();
  for (const candidate of candidates) {
    addSceneLevelIdsFromValue(candidate, ids, seen, context, maxMatches);
    if (ids.size >= maxMatches) return ids;
  }

  const remainingCandidates = [
    document,
    document?.level ?? null,
    document?.levels ?? null,
    fxmReadDocumentSnapshotValue(document, "level") ?? null,
    fxmReadDocumentSnapshotValue(document, "levels") ?? null,
  ];
  for (const candidate of remainingCandidates) {
    addSceneLevelIdsFromValue(candidate, ids, seen, context, maxMatches);
    if (ids.size >= maxMatches) return ids;
  }

  const directLevels = getDocumentLevelsSet(document ?? object ?? null);
  if (directLevels?.size) {
    for (const levelId of directLevels) {
      if (getSceneLevelById(levelId, canvas?.scene ?? null, context)) ids.add(levelId);
      if (ids.size >= maxMatches) break;
    }
  }

  return ids;
}

/**
 * Return whether a single Level id or Level id set intersects a candidate set.
 *
 * @param {string|Set<string>} surfaceLevelIds
 * @param {Set<string>} candidateLevelIds
 * @returns {boolean}
 * @private
 */
function surfaceLevelIdsIntersect(surfaceLevelIds, candidateLevelIds) {
  if (typeof surfaceLevelIds === "string")
    return candidateLevelIds?.size > 0 && !!candidateLevelIds.has(surfaceLevelIds);
  if (!(surfaceLevelIds?.size > 0) || !(candidateLevelIds?.size > 0)) return false;
  for (const levelId of surfaceLevelIds) if (candidateLevelIds.has(levelId)) return true;
  return false;
}

/**
 * Resolve Level ids through the public ownership API, inspecting each linked document once.
 *
 * @param {{ mesh?: object|null, object?: object|null, document?: foundry.abstract.Document|null, level?: object|null }} [surface]
 * @param {object|null} [context]
 * @param {number} [maxMatches=Infinity]
 * @returns {Set<string>}
 * @private
 */
function resolveSurfaceIncludedLevelIds(
  { mesh = null, object = null, document = null, level = null } = {},
  context = null,
  maxMatches = Infinity,
) {
  const ids = new Set();
  const scene = canvas?.scene ?? document?.parent ?? object?.document?.parent ?? level?.parent ?? null;
  if (!scene) return ids;

  const candidates = [
    document,
    object?.document ?? null,
    object,
    mesh?.document ?? null,
    mesh?.object?.document ?? null,
    mesh?.object ?? null,
  ];
  const seenCandidates = new Set();

  const levels = getSceneLevels(scene, context);
  for (const candidate of candidates) {
    const candidateDocument = candidate?.document ?? candidate;
    if (!candidateDocument || seenCandidates.has(candidateDocument)) continue;
    seenCandidates.add(candidateDocument);
    for (const sceneLevel of levels) {
      const levelId = sceneLevel?.id ?? null;
      if (!levelId) continue;
      const included = documentIncludedInLevel(candidate, sceneLevel);
      if (included === true) ids.add(levelId);
      if (ids.size >= maxMatches) return ids;
    }
  }

  if (levels.length && ids.size >= levels.length) return new Set();
  return ids;
}

/**
 * Reuse surface lookup results within one synchronous suppression refresh.
 * @param {object} surface
 * @param {object|null} context
 * @returns {object|null}
 * @private
 */
function getSuppressionSurfaceLookupRecord(surface, context) {
  const cache = context?.surfaceLookupsByMesh;
  const { mesh = null, object = null, document = null, level = null, elevation = Number.NaN } = surface;
  if (!cache || !mesh || (typeof mesh !== "object" && typeof mesh !== "function")) return null;
  let record = cache.get(mesh);
  if (!record || record.object !== object || record.document !== document || record.level !== level) {
    record = { object, document, level, elevation, paths: null, levelIds: null };
    cache.set(mesh, record);
  } else if (!Object.is(record.elevation, elevation)) {
    record.elevation = elevation;
    record.levelIds = null;
  }
  return record;
}

/**
 * Collect comparable surface paths once for each surface tuple in a suppression refresh.
 * @param {object} surface
 * @param {object|null} [context]
 * @returns {Set<string>}
 * @private
 */
function getSuppressionSurfacePaths(surface, context = null) {
  const record = getSuppressionSurfaceLookupRecord(surface, context);
  if (record?.paths) return record.paths;
  const { mesh = null, object = null, document = null, level = null } = surface;
  const paths = new Set();
  for (const source of [mesh, object, document, level]) {
    const result = fxmGetComparableSourcePathResult(source, context?.sourcePathContext);
    if (
      context?.recordPersistentSurfaceInputs !== false &&
      source &&
      (typeof source === "object" || typeof source === "function")
    ) {
      getWritableSuppressionSurfaceInputs(context, "surfaceSourceResults", "surfaceSourceResultsShared")?.set(
        source,
        result,
      );
    }
    for (const path of result.paths) paths.add(path);
  }
  if (record) record.paths = paths;
  return paths;
}

/**
 * Resolve Level ids by matching surface paths against configured Level artwork.
 *
 * @param {object} [surface]
 * @param {object|null} [context]
 * @param {boolean} [emptyAsNull=false] Return null for empty lookups.
 * @returns {Set<string>|null}
 * @private
 */
function resolveSurfaceConfiguredLevelIds(surface = {}, context = null, emptyAsNull = false) {
  const { object = null, document = null, level = null } = surface;
  const scene = canvas?.scene ?? document?.parent ?? object?.document?.parent ?? level?.parent ?? null;
  const cache = context?.levelTexturePlansByScene;
  let plan = scene ? cache?.get(scene) : null;
  if (!plan) {
    plan = fxmGetLevelTexturePlan(scene);
    if (scene) cache?.set(scene, plan);
  }
  if (!plan.byNormalizedSrc.size) {
    rememberSuppressionSurfaceOwnerLinks(surface, context);
    return emptyAsNull ? null : new Set();
  }
  const surfacePaths = getSuppressionSurfacePaths(surface, context);
  if (!surfacePaths.size) return emptyAsNull ? null : new Set();
  const ids = fxmResolveLevelIdsFromConfiguredSources(surfacePaths, { scene, plan });
  return emptyAsNull && !ids.size ? null : ids;
}

/**
 * Retain freshly validated ownership-link snapshots when an empty artwork index makes source traversal unnecessary.
 *
 * @param {object} surface
 * @param {object|null} context
 * @returns {void}
 * @private
 */
function rememberSuppressionSurfaceOwnerLinks({ mesh, object, document, level }, context) {
  if (context?.recordPersistentSurfaceInputs === false) return;
  let links = context?.surfaceOwnerLinks;
  if (!links) return;
  for (const source of [mesh, object, document, level]) {
    if (!source || (typeof source !== "object" && typeof source !== "function") || links.has(source)) continue;
    links = getWritableSuppressionSurfaceInputs(context, "surfaceOwnerLinks", "surfaceOwnerLinksShared");
    const linkedObject = source.object;
    const linkedPlaceable = source.placeable;
    const linkedLevel = source.level;
    const linkedLevels = source.levels;
    const linkedDocument = source.document;
    let snapshot = _upperSurfaceOwnerLinkSnapshots.get(source);
    if (
      !snapshot ||
      !Object.is(snapshot[0], linkedObject) ||
      !Object.is(snapshot[1], linkedPlaceable) ||
      !Object.is(snapshot[2], linkedLevel) ||
      !Object.is(snapshot[3], linkedLevels) ||
      !Object.is(snapshot[4], linkedDocument)
    ) {
      snapshot = [linkedObject, linkedPlaceable, linkedLevel, linkedLevels, linkedDocument];
      _upperSurfaceOwnerLinkSnapshots.set(source, snapshot);
    }
    links.set(source, snapshot);
  }
}

/**
 * Resolve directly-owned Level ids from live surface fields that identify a single owner Level rather than a broad document visibility list.
 *
 * @param {{ mesh?: object|null, object?: object|null, document?: foundry.abstract.Document|null, level?: object|null }} [surface]
 * @param {object|null} [context]
 * @returns {Set<string>}
 * @private
 */
function resolveSurfaceOwnerLevelIds(
  { mesh = null, object = null, document = null, level = null } = {},
  context = null,
) {
  const ids = new Set();
  const candidates = [
    level,
    mesh?.level ?? null,
    mesh?.object?.level ?? null,
    object?.level ?? null,
    document?.level ?? null,
  ];
  const seen = new Set();
  for (const candidate of candidates) addSceneLevelIdsFromValue(candidate, ids, seen, context);
  return ids;
}

/**
 * Return whether a live surface has a direct, single-Level identity for one of the supplied ids. This intentionally avoids the broad elevation-window fallback used by general overlay preservation because Region-overhead masks must not let an intermediate Level capture the silhouette of a higher overlay.
 *
 * @param {{ mesh?: object|null, object?: object|null, document?: foundry.abstract.Document|null, level?: object|null, elevation?: number }} [surface]
 * @param {Set<string>|null|undefined} levelIds
 * @param {object|null} [context]
 * @returns {boolean}
 * @private
 */
function surfaceStrictlyTargetsLevelIds(surface = {}, levelIds, context = null) {
  if (!(levelIds?.size > 0)) return false;
  return surfaceLevelIdsIntersect(getStrictSurfaceLevelMatchIds(surface, context, null, true), levelIds);
}

/**
 * Return the strict, single-Level identity for a live surface using the same precedence as {@link surfaceStrictlyTargetsLevelIds}.
 *
 * Scan live surfaces once to identify upper Levels that contribute visible pixels.
 *
 * @param {{ mesh?: object|null, object?: object|null, document?: foundry.abstract.Document|null, level?: object|null, elevation?: number }} [surface]
 * @param {object|null} [context]
 * @param {object|null} [inferenceCache]
 * @param {boolean} [allowSingleId=false] Return an immutable single id for membership-only callers.
 * @returns {string|Set<string>}
 * @private
 */
function getStrictSurfaceLevelMatchIds(surface = {}, context = null, inferenceCache = null, allowSingleId = false) {
  const record = getSuppressionSurfaceLookupRecord(surface, context);
  if (record?.contentPlan) {
    rememberSuppressionSurfaceOwnerLinks(surface, context);
    record.contentPlan = false;
  }
  if (record?.levelIds) {
    if (typeof record.levelIds === "string") {
      return allowSingleId ? record.levelIds : (record.levelIds = new Set([record.levelIds]));
    }
    return record.levelIds;
  }
  let ownershipEntry = null;
  const { mesh = null, object = null, document = null, level = null, elevation = Number.NaN } = surface;
  const configuredIds = resolveSurfaceConfiguredLevelIds(surface, context, true);
  if (configuredIds?.size === 1)
    return rememberStrictSurfaceLevelMatchIds(configuredIds, record, ownershipEntry, allowSingleId);

  ownershipEntry = getEquivalentTileOwnershipEntry(surface, context, inferenceCache);
  if (ownershipEntry?.ids) {
    const ids =
      allowSingleId && typeof ownershipEntry.singleId === "string"
        ? ownershipEntry.singleId
        : new Set(ownershipEntry.ids);
    return rememberStrictSurfaceLevelMatchIds(ids, record, ownershipEntry, allowSingleId);
  }
  if (!ownershipEntry) {
    const ownerIds = resolveSurfaceOwnerLevelIds({ mesh, object, document, level }, context);
    if (ownerIds.size === 1) return rememberStrictSurfaceLevelMatchIds(ownerIds, record, ownershipEntry, allowSingleId);
  }

  /** Two distinct matches exclude a single-Level identity without collecting additional assignments. */
  const includedIds = resolveSurfaceIncludedLevelIds({ mesh, object, document, level }, context, 2);
  if (includedIds.size === 1)
    return rememberStrictSurfaceLevelMatchIds(includedIds, record, ownershipEntry, allowSingleId);

  const explicitIds = resolveSurfaceLevelIds({ mesh, object, document, level }, context, 2);
  if (explicitIds.size === 1)
    return rememberStrictSurfaceLevelMatchIds(explicitIds, record, ownershipEntry, allowSingleId);

  const inferredLevel = inferVisibleLevelForDocument(document ?? object ?? level ?? null, elevation, inferenceCache);
  if (inferredLevel?.id) {
    const ids = allowSingleId && typeof inferredLevel.id === "string" ? inferredLevel.id : new Set([inferredLevel.id]);
    return rememberStrictSurfaceLevelMatchIds(ids, record, ownershipEntry, allowSingleId);
  }

  const directLevelId = level?.id ?? document?.level?.id ?? object?.level?.id ?? object?.document?.level?.id ?? null;
  const ids =
    directLevelId && allowSingleId && typeof directLevelId === "string"
      ? directLevelId
      : new Set(directLevelId ? [directLevelId] : []);
  return rememberStrictSurfaceLevelMatchIds(ids, record, ownershipEntry, allowSingleId);
}

/**
 * Retain strict Level matches with independent ownership-group storage.
 *
 * @param {string|Set<string>} ids
 * @param {object|null} record
 * @param {{ids: Set<string>|null, singleId?: string}|null} ownershipEntry
 * @param {boolean} [allowSingleId=false]
 * @returns {string|Set<string>}
 * @private
 */
function rememberStrictSurfaceLevelMatchIds(ids, record, ownershipEntry, allowSingleId = false) {
  if (allowSingleId && typeof ids !== "string" && ids.size === 1) {
    const singleId = ids.values().next().value;
    if (typeof singleId === "string") ids = singleId;
  }
  if (record) record.levelIds = ids;
  if (ownershipEntry && !ownershipEntry.ids && (typeof ids === "string" || ids.size)) {
    ownershipEntry.ids = new Set(typeof ids === "string" ? [ids] : ids);
    ownershipEntry.singleId = ownershipEntry.ids.values().next().value;
  }
  return ids;
}

/**
 * Reuse equivalent native Tile ownership inputs within one synchronous surface scan.
 *
 * @param {object} surface
 * @param {object|null} context
 * @param {object|null} scanCache
 * @returns {{ids: Set<string>|null, singleId?: string}|null}
 * @private
 */
function getEquivalentTileOwnershipEntry(surface, context, scanCache) {
  if (
    !context ||
    !scanCache ||
    typeof NATIVE_TILE_DOCUMENT_CLASS !== "function" ||
    typeof NATIVE_TILE_INCLUDED_IN_LEVEL !== "function" ||
    typeof NATIVE_CANVAS_LEVEL_INFERENCE !== "function"
  )
    return null;
  try {
    const { mesh = null, object = null, document = null, level = null, elevation = Number.NaN } = surface;
    const scene = canvas?.scene;
    if (
      !scene ||
      !canvas?.level ||
      !mesh ||
      !object ||
      !Number.isFinite(elevation) ||
      !(document instanceof NATIVE_TILE_DOCUMENT_CLASS)
    )
      return null;
    if (
      document.parent !== scene ||
      document.document != null ||
      object.document !== document ||
      mesh.object !== object ||
      (mesh.document != null && mesh.document !== document) ||
      level != null ||
      mesh.level != null ||
      object.level != null ||
      document.level != null ||
      Object.prototype.hasOwnProperty.call(document, "includedInLevel") ||
      Object.prototype.hasOwnProperty.call(NATIVE_TILE_DOCUMENT_CLASS.prototype, "includedInLevel") ||
      document.includedInLevel !== NATIVE_TILE_INCLUDED_IN_LEVEL ||
      NATIVE_TILE_DOCUMENT_CLASS.prototype.includedInLevel !== NATIVE_TILE_INCLUDED_IN_LEVEL ||
      Object.prototype.hasOwnProperty.call(canvas, "inferLevelFromElevation") ||
      canvas.inferLevelFromElevation !== NATIVE_CANVAS_LEVEL_INFERENCE ||
      NATIVE_CANVAS_CLASS.prototype.inferLevelFromElevation !== NATIVE_CANVAS_LEVEL_INFERENCE
    )
      return null;

    const raw = document.levels;
    if (
      !(raw instanceof Set) ||
      Object.prototype.hasOwnProperty.call(raw, "size") ||
      !raw.size ||
      Object.getPrototypeOf(raw) !== Set.prototype ||
      raw.has !== Set.prototype.has ||
      raw[Symbol.iterator] !== Set.prototype[Symbol.iterator] ||
      (mesh.levels != null && mesh.levels !== raw) ||
      (object.levels != null && object.levels !== raw)
    )
      return null;
    if (document.schema?.has?.("levels") !== true) return null;

    let cache = scanCache.tileOwnership;
    if (!cache || cache.scene !== scene || cache.level !== canvas.level) {
      const levels = getSceneLevels(scene, context);
      cache = {
        scene,
        level: canvas.level,
        valid: levels.every((candidate) => candidate?.parent === scene),
        ids: new Set(levels.map((candidate) => candidate?.id).filter(Boolean)),
        entries: new Map(),
      };
      scanCache.tileOwnership = cache;
    }
    if (!cache.valid) return null;
    const input = getTileOwnershipSequenceKey(raw);
    if (!input) return null;
    let entries = cache.entries.get(input.key);
    if (!entries) {
      for (const levelId of input.values) if (!cache.ids.has(levelId)) return null;
      cache.entries.set(input.key, (entries = new Map()));
    }
    const key = Object.is(elevation, -0) ? "-0" : elevation;
    let entry = entries.get(key);
    if (!entry) entries.set(key, (entry = { ids: null }));
    return entry;
  } catch {
    return null;
  }
}

/**
 * Reuse an ordered assignment key after validating every current Set member.
 *
 * Stored inputs contain only strings; ownership results remain local to the current scan.
 *
 * @param {Set<string>} raw
 * @returns {{values:string[],key:string}|null}
 * @private
 */
function getTileOwnershipSequenceKey(raw) {
  const previous = _tileOwnershipSequenceKeys.get(raw);
  let values = null;
  let index = 0;
  for (const levelId of raw) {
    if (typeof levelId !== "string" || !levelId) return null;
    if (!values && (!previous || previous.values[index] !== levelId)) {
      values = previous ? previous.values.slice(0, index) : [];
    }
    if (values) values.push(levelId);
    index++;
  }
  if (!values && previous && index === previous.values.length) return previous;
  values ??= previous ? previous.values.slice(0, index) : [];
  let key = "";
  for (const value of values) key += `${value.length}:${value}`;
  const input = { values, key };
  _tileOwnershipSequenceKeys.set(raw, input);
  return input;
}

/**
 * Add strict surface Level matches that intersect a candidate Level set.
 *
 * @param {Set<string>} output
 * @param {{ mesh?: object|null, object?: object|null, document?: foundry.abstract.Document|null, level?: object|null, elevation?: number }} surface
 * @param {Set<string>} candidateLevelIds
 * @param {object|null} [context]
 * @param {object|null} [inferenceCache]
 * @returns {string|Set<string>|null}
 * @private
 */
function addStrictSurfaceLevelMatches(output, surface, candidateLevelIds, context = null, inferenceCache = null) {
  if (!(output instanceof Set) || !(candidateLevelIds?.size > 0)) return null;
  const levelIds = getStrictSurfaceLevelMatchIds(surface, context, inferenceCache, true);
  if (typeof levelIds === "string") {
    if (candidateLevelIds.has(levelIds)) output.add(levelIds);
  } else {
    for (const levelId of levelIds) {
      if (candidateLevelIds.has(levelId)) output.add(levelId);
    }
  }
  return levelIds;
}

/**
 * Return whether a live display object resolves to one of the protected level image paths.
 *
 * @param {{ mesh?: object|null, object?: object|null, document?: foundry.abstract.Document|null, level?: object|null }} [surface]
 * @param {Set<string>|null|undefined} protectedImagePaths
 * @param {object|null} [context]
 * @returns {boolean}
 * @private
 */
function surfaceUsesProtectedLevelImagePaths(surface = {}, protectedImagePaths, context = null) {
  if (!(protectedImagePaths?.size > 0)) return false;
  for (const pathValue of getSuppressionSurfacePaths(surface, context)) {
    if (protectedImagePaths.has(pathValue)) return true;
  }
  return false;
}

/**
 * Return ids for currently visible overlay Levels above a target Level.
 *
 * Scan live surfaces once per target and protected-Level combination, optionally retaining candidates for the current preservation call.
 *
 * @param {any} targetLevel
 * @param {{ protectedLevelIds?: Set<string>|null, context?: object|null, surfaceCollection?: { entries: object[], complete: boolean, inferenceCache?: object }|null }} [options]
 * @returns {Set<string>}
 * @private
 */
function getVisibleOverlayLevelIdsAboveTarget(
  targetLevel,
  { protectedLevelIds = null, context = null, surfaceCollection = null } = {},
) {
  if (!targetLevel) return new Set();

  const cacheKey = `${targetLevel?.id ?? ""}:${getLevelIdsCacheKey(protectedLevelIds)}:visible-overlays`;
  const cache = context?.visibleOverlayLevelIdsByKey ?? null;
  if (cache?.has(cacheKey)) return cache.get(cacheKey) ?? new Set();

  const remember = (ids) => {
    const value = ids instanceof Set ? ids : new Set();
    cache?.set(cacheKey, value);
    return value;
  };

  const candidateLevels = [];
  const visibleLevelIds = new Set();
  for (const level of getSceneLevels(canvas?.scene ?? null, context)) {
    const levelId = level?.id ?? null;
    if (!levelId) continue;
    if (protectedLevelIds?.has(levelId)) continue;
    if (!levelIsAboveTargetLevel(level, targetLevel)) continue;

    candidateLevels.push(level);
    if (level?.isVisible || level?.isView) visibleLevelIds.add(levelId);
  }

  if (!candidateLevels.length) return remember(visibleLevelIds);
  if (visibleLevelIds.size >= candidateLevels.length) return remember(visibleLevelIds);
  if (!canvas?.primary) return remember(visibleLevelIds);

  const candidateLevelIds = new Set(
    candidateLevels.map((level) => level?.id).filter((levelId) => levelId && !visibleLevelIds.has(levelId)),
  );
  if (!candidateLevelIds.size) return remember(visibleLevelIds);

  try {
    syncSuppressionLiveLevelState(context);
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  const allCandidatesVisible = () => visibleLevelIds.size >= candidateLevels.length;
  const collectSurfaces = Array.isArray(surfaceCollection?.entries);
  const inferenceCache = {};
  if (collectSurfaces) surfaceCollection.inferenceCache = inferenceCache;
  const viewport = getCssViewportMetrics();

  for (const mesh of getSuppressionContextLevelTextures(context)) {
    if (!collectSurfaces && allCandidatesVisible()) break;

    const object = mesh?.object ?? null;
    const liveRenderObject = resolveLiveSurfaceDisplayObject(mesh, object);
    const captureObject = displayObjectContributesVisiblePixels(mesh)
      ? mesh
      : displayObjectContributesVisiblePixels(liveRenderObject)
      ? liveRenderObject
      : null;
    if (!captureObject) continue;
    const inViewport =
      !allCandidatesVisible() && displayObjectIntersectsViewportForSuppression(captureObject, viewport);
    if (!collectSurfaces && !inViewport) continue;

    const document = mesh?.level?.document ?? mesh?.level ?? object?.document ?? object ?? null;
    const level = mesh?.level ?? object?.level ?? document?.level ?? null;
    const elevation = Number(
      mesh?.elevation ??
        document?.elevation?.bottom ??
        document?.elevation ??
        object?.document?.elevation?.bottom ??
        object?.document?.elevation ??
        Number.NaN,
    );
    const surface = { mesh, object, document, level, elevation };
    const levelIds = inViewport
      ? addStrictSurfaceLevelMatches(visibleLevelIds, surface, candidateLevelIds, context, inferenceCache)
      : null;
    if (collectSurfaces) {
      surfaceCollection.entries.push({ surface, liveRenderObject, levelIds, levelTexture: true });
    }
  }

  const overlayCandidateIds = new Set(candidateLevels.map((candidate) => candidate.id));
  for (const mesh of getSuppressionOverlayTileMeshes(overlayCandidateIds, context)) {
    if (!collectSurfaces && allCandidatesVisible()) break;

    const tileObject = fxmLinkedPlaceableFromDisplayObject(mesh);
    const liveRenderObject = resolveLiveSurfaceDisplayObject(mesh, tileObject);
    const captureObject = displayObjectContributesVisiblePixels(mesh)
      ? mesh
      : displayObjectContributesVisiblePixels(liveRenderObject)
      ? liveRenderObject
      : null;
    if (!captureObject) continue;
    const inViewport =
      !allCandidatesVisible() && displayObjectIntersectsViewportForSuppression(captureObject, viewport);
    if (!collectSurfaces && !inViewport) continue;
    if (tileObject && !tileIsActiveOnCanvasForSuppression(tileObject, context)) continue;

    const document = tileObject?.document ?? null;
    const elevation = Number(mesh?.elevation ?? document?.elevation ?? tileObject?.elevation ?? Number.NaN);
    const level = mesh?.level ?? tileObject?.level ?? document?.level ?? null;
    const surface = { mesh, object: tileObject, document: document ?? tileObject ?? null, level, elevation };
    const levelIds = inViewport
      ? addStrictSurfaceLevelMatches(visibleLevelIds, surface, candidateLevelIds, context, inferenceCache)
      : null;
    if (collectSurfaces) {
      surfaceCollection.entries.push({ surface, liveRenderObject, levelIds, levelTexture: false });
    }
  }

  if (collectSurfaces) surfaceCollection.complete = true;
  return remember(visibleLevelIds);
}

/**
 * Return all currently visible overlay Levels above a target Level.
 *
 * @param {any} targetLevel
 * @param {{ protectedLevelIds?: Set<string>|null, context?: object|null, surfaceCollection?: { entries: object[], complete: boolean, inferenceCache?: object }|null }} [options]
 * @returns {Array<any>}
 * @private
 */
function getVisibleOverlayLevelsAboveTarget(
  targetLevel,
  { protectedLevelIds = null, context = null, surfaceCollection = null } = {},
) {
  if (!targetLevel) return [];

  const cacheKey = `${targetLevel?.id ?? ""}:${getLevelIdsCacheKey(protectedLevelIds)}:visible-overlay-levels`;
  const cache = context?.visibleOverlayLevelsByKey ?? null;
  if (cache?.has(cacheKey)) return cache.get(cacheKey) ?? [];

  const visibleLevelIds = getVisibleOverlayLevelIdsAboveTarget(targetLevel, {
    protectedLevelIds,
    context,
    surfaceCollection,
  });
  const value = visibleLevelIds.size
    ? getSceneLevels(canvas?.scene ?? null, context).filter((level) => visibleLevelIds.has(level?.id ?? null))
    : [];
  cache?.set(cacheKey, value);
  return value;
}

/**
 * Return whether a live display object intersects the current CSS viewport.
 *
 * @param {PIXI.DisplayObject|null|undefined} object
 * @param {{ cssW: number, cssH: number }|null} [viewport]
 * @returns {boolean}
 * @private
 */
function displayObjectIntersectsViewportForSuppression(object, viewport = null) {
  if (!fxmPrimaryCanvasObjectIsLive(object)) return false;

  const { cssW, cssH } = viewport ?? getCssViewportMetrics();
  const padding = 8;

  try {
    const bounds = object.getBounds?.(false) ?? null;
    if (!bounds) return true;
    if (bounds.x > cssW + padding) return false;
    if (bounds.y > cssH + padding) return false;
    if (bounds.x + bounds.width < -padding) return false;
    if (bounds.y + bounds.height < -padding) return false;
    return true;
  } catch (err) {
    logger.debug("FXMaster:", err);
    return true;
  }
}

/**
 * Collect visible live canvas surfaces that belong to one of the supplied Level ids.
 *
 * This is used for object-scoped suppression on a non-current, hoverable upper Level. It avoids rebuilding a full per-Level suppression plan and instead clips the already visible upper-Level surface silhouettes into the Region suppression mask.
 *
 * @param {Set<string>|null|undefined} levelIds
 * @param {{ context?: object|null, includeTiles?: boolean }} [options]
 * @returns {PIXI.DisplayObject[]}
 * @private
 */
function collectVisibleSurfaceObjectsForLevelIds(levelIds, { context = null, includeTiles = true } = {}) {
  if (!(levelIds?.size > 0) || !canvas?.primary) return [];

  const cacheKey = `${getLevelIdsCacheKey(levelIds)}::tiles:${includeTiles ? 1 : 0}:strict`;
  const cache = context?.visibleSurfaceObjectsByLevelKey ?? null;
  if (cache?.has(cacheKey)) return cache.get(cacheKey) ?? [];

  const remember = (objects) => {
    const value = objects ?? [];
    cache?.set(cacheKey, value);
    return value;
  };

  syncSuppressionLiveLevelState(context);

  const objects = [];
  const seen = new Set();
  const push = (object) => {
    if (!object || seen.has(object)) return;
    seen.add(object);
    objects.push(object);
  };

  for (const mesh of getSuppressionContextLevelTextures(context)) {
    const object = mesh?.object ?? null;
    const liveRenderObject = resolveLiveSurfaceDisplayObject(mesh, object);
    const captureObject = displayObjectContributesVisiblePixels(mesh)
      ? mesh
      : displayObjectContributesVisiblePixels(liveRenderObject)
      ? liveRenderObject
      : null;
    if (!captureObject) continue;
    if (!displayObjectIntersectsViewportForSuppression(captureObject)) continue;

    const document = mesh?.level?.document ?? mesh?.level ?? object?.document ?? object ?? null;
    const level = mesh?.level ?? object?.level ?? document?.level ?? null;
    const elevation = Number(
      mesh?.elevation ??
        document?.elevation?.bottom ??
        document?.elevation ??
        object?.document?.elevation?.bottom ??
        object?.document?.elevation ??
        Number.NaN,
    );
    if (!surfaceStrictlyTargetsLevelIds({ mesh, object, document, level, elevation }, levelIds, context)) continue;
    push(captureObject);
  }

  if (!includeTiles) return remember(objects);

  for (const mesh of getSuppressionOverlayTileMeshes(levelIds, context)) {
    const tileObject = fxmLinkedPlaceableFromDisplayObject(mesh);
    const liveRenderObject = resolveLiveSurfaceDisplayObject(mesh, tileObject);
    const captureObject = displayObjectContributesVisiblePixels(mesh)
      ? mesh
      : displayObjectContributesVisiblePixels(liveRenderObject)
      ? liveRenderObject
      : null;
    if (!captureObject) continue;
    if (!displayObjectIntersectsViewportForSuppression(captureObject)) continue;
    if (tileObject && !tileIsActiveOnCanvasForSuppression(tileObject, context)) continue;

    const document = tileObject?.document ?? null;
    const elevation = Number(mesh?.elevation ?? document?.elevation ?? tileObject?.elevation ?? Number.NaN);
    const level = mesh?.level ?? tileObject?.level ?? document?.level ?? null;
    if (
      !surfaceStrictlyTargetsLevelIds(
        { mesh, object: tileObject, document: document ?? tileObject ?? null, level, elevation },
        levelIds,
        context,
      )
    )
      continue;
    push(captureObject);
  }

  return remember(objects);
}

/**
 * Merge display-object lists while preserving first occurrence order.
 *
 * @param  {...Array<PIXI.DisplayObject>|null|undefined} lists
 * @returns {PIXI.DisplayObject[]}
 * @private
 */
function mergeDisplayObjectLists(...lists) {
  const out = [];
  const seen = new Set();
  for (const list of lists) {
    for (const object of list ?? []) {
      if (!object || seen.has(object)) continue;
      seen.add(object);
      out.push(object);
    }
  }
  return out;
}

let resolveLiveSurfaceDisplayObject = sharedResolveLiveSurfaceDisplayObject;

/**
 * Return whether a tile currently contributes a visible live surface on the canvas.
 *
 * @param {Tile|null|undefined} tile
 * @param {object|null} [context]
 * @returns {boolean}
 * @private
 */
function tileIsActiveOnCanvasForSuppression(tile, context = null) {
  if (!tile || tile.document?.hidden) return false;
  if (!canvas?.level) return true;
  if (isDocumentOnCurrentCanvasLevel(tile.document ?? null, tile.document?.elevation ?? tile?.elevation ?? Number.NaN))
    return true;

  const meshes = getSuppressionContextTileMeshesForTile(tile, context);
  for (const mesh of meshes) {
    if (!fxmPrimaryCanvasObjectIsLive(mesh)) continue;

    const linked = fxmLinkedPlaceableFromDisplayObject(mesh);
    const linkedId = linked?.document?.id ?? linked?.id ?? null;
    const tileId = tile?.document?.id ?? tile?.id ?? null;
    if (tileId && linkedId && linkedId !== tileId) continue;
    if (!linkedId && linked && linked !== tile) continue;

    const meshVisible = mesh?.visible;
    const renderable = mesh?.renderable;
    const worldAlpha = Number(mesh?.worldAlpha ?? mesh?.alpha ?? tile?.alpha ?? tile?.document?.alpha ?? 0);
    if (meshVisible !== false && renderable !== false && worldAlpha > 0.001) return true;

    const hoverFade = getRenderedHoverFadeState(mesh, tile);
    if (hoverFade?.faded) return true;

    const fadeOcclusion = Number(Math.max(getRenderedOcclusionState(mesh)?.fade ?? 0, hoverFade?.occlusion ?? 0));
    if (Number.isFinite(fadeOcclusion) && fadeOcclusion > 0) return true;
  }

  return tile?.occluded === true;
}

/**
 * Return whether a live surface belongs to one of the currently visible overlay Levels.
 *
 * @param {{ mesh?: object|null, object?: object|null, document?: foundry.abstract.Document|null, level?: object|null, elevation?: number }} [surface]
 * @param {any|null|undefined} targetLevel
 * @param {{ protectedLevelIds?: Set<string>|null, overlayLevels?: Array<any>|null, overlayLevelIds?: Set<string>|null, context?: object|null }} [options]
 * @returns {boolean}
 * @private
 */
function surfaceBelongsToVisibleOverlayLevels(
  { mesh = null, object = null, document = null, level = null, elevation = Number.NaN } = {},
  targetLevel,
  { protectedLevelIds = null, overlayLevels = null, overlayLevelIds = null, context = null } = {},
) {
  if (!targetLevel) return false;

  const activeOverlayLevels = Array.isArray(overlayLevels)
    ? overlayLevels
    : getVisibleOverlayLevelsAboveTarget(targetLevel, { protectedLevelIds, context });
  if (!activeOverlayLevels.length) return false;

  const activeOverlayLevelIds =
    overlayLevelIds ??
    new Set(activeOverlayLevels.map((candidate) => candidate?.id).filter((id) => typeof id === "string" && id.length));
  if (!activeOverlayLevelIds.size) return false;

  const levelIds = getStrictSurfaceLevelMatchIds({ mesh, object, document, level, elevation }, context, null, true);
  if (surfaceLevelIdsIntersect(levelIds, protectedLevelIds)) return false;
  return surfaceLevelIdsIntersect(levelIds, activeOverlayLevelIds);
}

/**
 * Collect currently rendered upper-level surfaces above a target Level.
 *
 * @param {any|null|undefined} targetLevel
 * @param {{ protectedLevelIds?: Set<string>|null, context?: object|null, includeRevealed?: boolean }} [options]
 * @returns {PIXI.DisplayObject[]}
 * @private
 */
function collectUpperSurfaceObjectsForTargetLevel(
  targetLevel,
  { protectedLevelIds = null, context = null, includeRevealed = false } = {},
) {
  if (!targetLevel || !canvas?.primary) return [];

  const cacheKey = context
    ? `${targetLevel?.id ?? ""}:${getLevelIdsCacheKey(protectedLevelIds)}:revealed:${includeRevealed ? 1 : 0}`
    : null;
  const cache = context?.upperSurfaceObjectsByKey ?? null;
  if (cacheKey && cache?.has(cacheKey)) return cache.get(cacheKey) ?? [];
  const remember = (objects) => {
    const value = objects ?? [];
    if (cacheKey) cache?.set(cacheKey, value);
    return value;
  };

  let overlayLevels = null;
  if (context?.syncedLiveLevelSurfaceState !== true) {
    overlayLevels = getVisibleOverlayLevelsAboveTarget(targetLevel, { protectedLevelIds, context });
    if (!overlayLevels.length) return remember([]);
  }
  syncSuppressionLiveLevelState(context);

  /** Reuse validated ownership before repeating visible-overlay discovery. */
  const baseKey = upperSurfaceObjectsPersistentCacheKey(targetLevel, protectedLevelIds, context);
  const persistentCacheKey = baseKey ? `${baseKey}:revealed:${includeRevealed ? 1 : 0}` : null;
  const persistentObjects = getCachedPersistentUpperSurfaceObjects(persistentCacheKey, context);
  if (persistentObjects) return remember(persistentObjects);

  const surfaceCollection = overlayLevels ? null : { entries: [], complete: false };
  overlayLevels ??= getVisibleOverlayLevelsAboveTarget(targetLevel, { protectedLevelIds, context, surfaceCollection });
  if (!overlayLevels.length) return remember(rememberPersistentUpperSurfaceObjects(persistentCacheKey, [], context));

  const protectedImagePaths = getProtectedLevelImagePaths(protectedLevelIds, context);
  const overlayLevelIds = new Set(
    overlayLevels.map((candidate) => candidate?.id).filter((id) => typeof id === "string" && id.length),
  );
  const objects = [];
  const seen = new Set();
  const push = (object) => {
    if (!object || seen.has(object)) return;
    seen.add(object);
    objects.push(object);
  };

  if (surfaceCollection?.complete) {
    for (const { surface, liveRenderObject, levelIds, levelTexture } of surfaceCollection.entries) {
      const captureObject = displayObjectContributesVisiblePixels(surface.mesh)
        ? surface.mesh
        : displayObjectContributesVisiblePixels(liveRenderObject)
        ? liveRenderObject
        : null;
      if (!captureObject) continue;
      if (levelTexture && surfaceUsesProtectedLevelImagePaths(surface, protectedImagePaths, context)) continue;
      const ids = levelIds ?? getStrictSurfaceLevelMatchIds(surface, context, surfaceCollection.inferenceCache, true);
      if (surfaceLevelIdsIntersect(ids, protectedLevelIds) || !surfaceLevelIdsIntersect(ids, overlayLevelIds)) continue;
      if (!includeRevealed) {
        const revealObject = liveRenderObject ?? captureObject;
        if (getCanvasLiveLevelSurfaceRevealState(revealObject, { ...surface, mesh: revealObject }).revealed) continue;
      }
      push(captureObject);
    }
    return remember(rememberPersistentUpperSurfaceObjects(persistentCacheKey, objects, context));
  }

  for (const mesh of getSuppressionContextLevelTextures(context)) {
    const object = mesh?.object ?? null;
    const liveRenderObject = resolveLiveSurfaceDisplayObject(mesh, object);
    const captureObject = displayObjectContributesVisiblePixels(mesh)
      ? mesh
      : displayObjectContributesVisiblePixels(liveRenderObject)
      ? liveRenderObject
      : null;
    if (!captureObject) continue;
    const document = mesh?.level?.document ?? mesh?.level ?? object?.document ?? object ?? null;
    const level = mesh?.level ?? object?.level ?? document?.level ?? null;
    if (surfaceUsesProtectedLevelImagePaths({ mesh, object, document, level }, protectedImagePaths, context)) continue;
    const elevation = Number(
      mesh?.elevation ??
        document?.elevation?.bottom ??
        document?.elevation ??
        object?.document?.elevation?.bottom ??
        object?.document?.elevation ??
        Number.NaN,
    );
    if (
      !surfaceBelongsToVisibleOverlayLevels({ mesh, object, document, level, elevation }, targetLevel, {
        protectedLevelIds,
        overlayLevels,
        overlayLevelIds,
        context,
      })
    )
      continue;
    if (!includeRevealed) {
      const revealObject = liveRenderObject ?? captureObject;
      const revealState = getCanvasLiveLevelSurfaceRevealState(revealObject, {
        mesh: revealObject,
        object,
        document,
        level,
        elevation,
      });
      if (revealState.revealed) continue;
    }
    push(captureObject);
  }

  for (const mesh of getSuppressionOverlayTileMeshes(overlayLevelIds, context)) {
    const tileObject = fxmLinkedPlaceableFromDisplayObject(mesh);
    const liveRenderObject = resolveLiveSurfaceDisplayObject(mesh, tileObject);
    const captureObject = displayObjectContributesVisiblePixels(mesh)
      ? mesh
      : displayObjectContributesVisiblePixels(liveRenderObject)
      ? liveRenderObject
      : null;
    if (!captureObject) continue;

    const document = tileObject?.document ?? null;
    if (tileObject && !tileIsActiveOnCanvasForSuppression(tileObject, context)) continue;

    const elevation = Number(mesh?.elevation ?? document?.elevation ?? tileObject?.elevation ?? Number.NaN);
    const level = mesh?.level ?? tileObject?.level ?? document?.level ?? null;
    if (
      !surfaceBelongsToVisibleOverlayLevels(
        { mesh, object: tileObject, document: document ?? tileObject ?? null, level, elevation },
        targetLevel,
        { protectedLevelIds, overlayLevels, overlayLevelIds, context },
      )
    )
      continue;
    if (!includeRevealed) {
      const revealObject = liveRenderObject ?? captureObject;
      const revealState = getCanvasLiveLevelSurfaceRevealState(revealObject, {
        mesh: revealObject,
        object: tileObject,
        document: document ?? tileObject ?? null,
        level,
        elevation,
      });
      if (revealState.revealed) continue;
    }
    push(captureObject);
  }

  return remember(rememberPersistentUpperSurfaceObjects(persistentCacheKey, objects, context));
}

/**
 * Return whether a captured display object is a prepared full-canvas Level texture or its linked live render object.
 *
 * @param {PIXI.DisplayObject|null|undefined} object
 * @param {object|null} [context]
 * @returns {boolean}
 * @private
 */
function isSuppressionLevelTextureDisplayObject(object, context = null) {
  if (!object) return false;
  if (fxmIsCanvasLevelTexture(object)) return true;

  for (const texture of getSuppressionContextLevelTextures(context)) {
    if (!texture) continue;
    if (texture === object) return true;
    const linked = texture?.object ?? null;
    if (resolveLiveSurfaceDisplayObject(texture, linked) === object) return true;
  }

  return false;
}

/**
 * Resolve the strict single-Level identity of a captured surface object.
 *
 * @param {PIXI.DisplayObject|null|undefined} object
 * @param {object|null} [context]
 * @returns {string|null}
 * @private
 */
function getSuppressionSurfaceObjectLevelId(object, context = null) {
  if (!object) return null;

  const linkedObject = fxmLinkedPlaceableFromDisplayObject(object) ?? object?.object ?? null;
  const directDocument = object?.documentName ? object : null;
  const document =
    object?.level?.document ?? object?.level ?? linkedObject?.document ?? directDocument ?? linkedObject ?? null;
  const level = object?.level ?? linkedObject?.level ?? document?.level ?? null;
  const elevation = Number(
    object?.elevation ?? document?.elevation?.bottom ?? document?.elevation ?? linkedObject?.elevation ?? Number.NaN,
  );
  const levelIds = getStrictSurfaceLevelMatchIds(
    {
      mesh: object,
      object: linkedObject,
      document,
      level,
      elevation,
    },
    context,
    null,
    true,
  );
  if (typeof levelIds === "string") return levelIds;
  if (levelIds.size !== 1) return null;
  return String(levelIds.values().next().value ?? "") || null;
}

/**
 * Resolve the highest suppression target Level below an upper surface.
 *
 * @param {string|null|undefined} surfaceLevelId
 * @param {any|null|undefined} targetLevel
 * @param {Set<string>|null|undefined} protectedLevelIds
 * @param {object|null} [context]
 * @returns {string|null}
 * @private
 */
function getSuppressionSurfaceIncludedLevelId(surfaceLevelId, targetLevel, protectedLevelIds, context = null) {
  const surfaceLevel = getSceneLevelById(surfaceLevelId, canvas?.scene ?? null, context);
  const candidates = [targetLevel];
  for (const levelId of protectedLevelIds ?? [])
    candidates.push(getSceneLevelById(levelId, canvas?.scene ?? null, context));

  let includedLevel = null;
  for (const candidate of candidates) {
    if (!candidate || candidate?.id === surfaceLevel?.id) continue;
    if (surfaceLevel && !levelIsAboveTargetLevel(surfaceLevel, candidate)) continue;
    if (!includedLevel || levelIsAboveTargetLevel(candidate, includedLevel)) includedLevel = candidate;
  }

  return String(fxmDocumentId(includedLevel ?? targetLevel ?? getCanvasLevel()) ?? "") || null;
}

/**
 * Return public Define Surface Regions that describe a Level texture's footprint from a lower Level.
 *
 * @param {string|null|undefined} levelId
 * @param {object|null} [context]
 * @param {string|null|undefined} [includedLevelId]
 * @returns {object[]}
 * @private
 */
function getSuppressionSurfaceFootprintRegionsForLevel(levelId, context = null, includedLevelId = null) {
  const normalizedLevelId = String(levelId ?? "");
  const normalizedIncludedLevelId = String(includedLevelId ?? fxmDocumentId(getCanvasLevel()) ?? "");
  if (!normalizedLevelId || !normalizedIncludedLevelId) return [];

  const cacheKey = `${normalizedIncludedLevelId}:${normalizedLevelId}`;
  const cache = context?.definedSurfaceFootprintRegionsByLevelKey ?? null;
  if (cache?.has(cacheKey)) return cache.get(cacheKey) ?? [];

  const regions = getDefinedSurfaceFootprintRegionsForLevel(normalizedLevelId, {
    scene: canvas?.scene ?? null,
    includedLevel: normalizedIncludedLevelId,
    requireOcclusion: true,
    allowExposure: false,
    allowWindowFallback: false,
  }).map((document) => {
    const id = fxmDocumentId(document);
    try {
      return (id && canvas?.regions?.get?.(id)) || document;
    } catch (_err) {
      return document;
    }
  });
  cache?.set(cacheKey, regions);
  return regions;
}

/**
 * Split upper-surface preservation into concrete display objects and full-canvas Level textures which require a public Define Surface footprint clip.
 *
 * @param {any|null|undefined} targetLevel
 * @param {{ protectedLevelIds?: Set<string>|null, context?: object|null, includeRevealed?: boolean }} [options]
 * @returns {{ preserveObjects: PIXI.DisplayObject[], preserveSurfaceGroups: Array<{ levelId: string, objects: PIXI.DisplayObject[], regions: object[] }> }}
 * @private
 */
function collectUpperSurfacePreservationForTargetLevel(
  targetLevel,
  { protectedLevelIds = null, context = null, includeRevealed = true } = {},
) {
  if (!targetLevel) return { preserveObjects: [], preserveSurfaceGroups: [] };

  const cacheKey = `${targetLevel?.id ?? ""}:${getLevelIdsCacheKey(protectedLevelIds)}:revealed:${
    includeRevealed ? 1 : 0
  }`;
  const cache = context?.upperSurfacePreservationByKey ?? null;
  if (cache?.has(cacheKey)) return cache.get(cacheKey);

  const preserveObjects = [];
  const preserveSurfaceGroupsByLevel = new Map();
  const upperObjects = collectUpperSurfaceObjectsForTargetLevel(targetLevel, {
    protectedLevelIds,
    context,
    includeRevealed,
  });

  for (const object of upperObjects) {
    if (!object) continue;

    /**
     * Tiles and other concrete objects carry an alpha footprint and use the existing object-preservation path.
     */
    if (!isSuppressionLevelTextureDisplayObject(object, context)) {
      preserveObjects.push(object);
      continue;
    }

    /**
     * A full-canvas Level texture requires an exact public surface owner and a matching Define Surface footprint. Restoration without both conditions allows visible Roof and upper-Level textures to cancel suppression assigned to the viewed floor.
     */
    const levelId = getSuppressionSurfaceObjectLevelId(object, context);
    if (!levelId) continue;
    const includedLevelId = getSuppressionSurfaceIncludedLevelId(levelId, targetLevel, protectedLevelIds, context);
    const regions = getSuppressionSurfaceFootprintRegionsForLevel(levelId, context, includedLevelId);
    if (!regions.length) continue;

    let group = preserveSurfaceGroupsByLevel.get(levelId);
    if (!group) {
      group = { levelId, objects: [], regions };
      preserveSurfaceGroupsByLevel.set(levelId, group);
    }
    group.objects.push(object);
  }

  const value = {
    preserveObjects: mergeDisplayObjectLists(preserveObjects),
    preserveSurfaceGroups: Array.from(preserveSurfaceGroupsByLevel.values()),
  };
  cache?.set(cacheKey, value);
  return value;
}

/**
 * Collect visible upper-Level surfaces that belong to active suppression Levels.
 *
 * These objects participate in Level-ordered mask composition when assigned and unassigned upper surfaces overlap.
 *
 * @param {any|null|undefined} targetLevel
 * @param {{ protectedLevelIds?: Set<string>|null, preserveObjects?: PIXI.DisplayObject[]|null, preserveSurfaceGroups?: Array<{ objects?: PIXI.DisplayObject[] }>|null, context?: object|null }} [options]
 * @returns {PIXI.DisplayObject[]}
 * @private
 */
function collectSuppressedUpperSurfaceObjectsForTargetLevel(
  targetLevel,
  { protectedLevelIds = null, preserveObjects = null, preserveSurfaceGroups = null, context = null } = {},
) {
  if (!targetLevel || !(protectedLevelIds?.size > 0) || !canvas?.level) return [];

  const protectedUpperLevelIds = new Set();
  for (const levelId of protectedLevelIds) {
    if (!levelId || levelId === targetLevel.id) continue;
    const level = getSceneLevelById(levelId, canvas?.scene ?? null, context);
    if (!level) continue;
    if (!levelIsAboveTargetLevel(level, targetLevel)) continue;
    const visible =
      level?.isVisible ||
      level?.isView ||
      collectVisibleSurfaceObjectsForLevelIds(new Set([levelId]), { context, includeTiles: true }).length > 0;
    if (visible) protectedUpperLevelIds.add(levelId);
  }
  if (!protectedUpperLevelIds.size) return [];

  const cacheKey = `${targetLevel?.id ?? ""}:${getLevelIdsCacheKey(protectedUpperLevelIds)}:${getLevelIdsCacheKey(
    protectedLevelIds,
  )}`;
  const cache = context?.suppressedUpperSurfaceObjectsByKey ?? null;
  if (cache?.has(cacheKey)) return cache.get(cacheKey) ?? [];

  const remember = (objects) => {
    const value = objects ?? [];
    cache?.set(cacheKey, value);
    return value;
  };

  const preserved = Array.isArray(preserveObjects)
    ? preserveObjects
    : collectUpperSurfaceObjectsForTargetLevel(targetLevel, { protectedLevelIds, context });
  const groupedPreserved = Array.from(preserveSurfaceGroups ?? []).flatMap((group) => group?.objects ?? []);
  const preservedSet = new Set([...preserved, ...groupedPreserved].filter(Boolean));
  if (!preservedSet.size) return remember([]);

  const allUpperObjects = collectUpperSurfaceObjectsForTargetLevel(targetLevel, {
    protectedLevelIds: null,
    context,
    includeRevealed: true,
  });
  if (!allUpperObjects.length) return remember([]);

  const suppressed = allUpperObjects.filter((object) => object && !preservedSet.has(object));
  return remember(suppressed);
}

/**
 * Order overlapping upper-Level preservation and suppression by Level elevation.
 *
 * @param {{ preserveObjects?: PIXI.DisplayObject[], preserveSurfaceGroups?: Array<{ levelId?: string, objects?: PIXI.DisplayObject[], regions?: object[] }>, suppressObjects?: PIXI.DisplayObject[], context?: object|null }} [options]
 * @returns {{ surfaceOperations: Array<{ levelId: string, preserveObjects: PIXI.DisplayObject[], preserveSurfaceGroups: Array<object>, suppressObjects: PIXI.DisplayObject[] }>, preserveObjects: PIXI.DisplayObject[], preserveSurfaceGroups: Array<object>, suppressObjects: PIXI.DisplayObject[] }}
 * @private
 */
function orderSuppressionSurfaceOperations({
  preserveObjects = [],
  preserveSurfaceGroups = [],
  suppressObjects = [],
  context = null,
} = {}) {
  /** Ordering requires both preserved and suppressed surfaces. */
  if ((!preserveObjects?.length && !preserveSurfaceGroups?.length) || !suppressObjects?.length) {
    return { surfaceOperations: [], preserveObjects, preserveSurfaceGroups, suppressObjects };
  }
  const byLevel = new Map();
  const remainingPreserveObjects = [];
  const remainingPreserveSurfaceGroups = [];
  const remainingSuppressObjects = [];

  const getOperation = (levelId) => {
    const id = String(levelId ?? "").trim();
    if (!id) return null;
    let operation = byLevel.get(id);
    if (!operation) {
      operation = { levelId: id, preserveObjects: [], preserveSurfaceGroups: [], suppressObjects: [] };
      byLevel.set(id, operation);
    }
    return operation;
  };

  for (const object of preserveObjects ?? []) {
    const operation = getOperation(getSuppressionSurfaceObjectLevelId(object, context));
    if (operation) operation.preserveObjects.push(object);
    else if (object) remainingPreserveObjects.push(object);
  }

  for (const group of preserveSurfaceGroups ?? []) {
    const operation = getOperation(group?.levelId);
    if (operation) operation.preserveSurfaceGroups.push(group);
    else if (group) remainingPreserveSurfaceGroups.push(group);
  }

  for (const object of suppressObjects ?? []) {
    const operation = getOperation(getSuppressionSurfaceObjectLevelId(object, context));
    if (operation) operation.suppressObjects.push(object);
    else if (object) remainingSuppressObjects.push(object);
  }

  const operations = Array.from(byLevel.values());
  const hasPreservation = operations.some(
    (operation) => operation.preserveObjects.length || operation.preserveSurfaceGroups.length,
  );
  const hasSuppression = operations.some((operation) => operation.suppressObjects.length);
  if (!hasPreservation || !hasSuppression) {
    return {
      surfaceOperations: [],
      preserveObjects,
      preserveSurfaceGroups,
      suppressObjects,
    };
  }

  const sceneLevels = getSceneLevels(canvas?.scene ?? null, context);
  const levelOrder = new Map(sceneLevels.map((level, index) => [String(fxmDocumentId(level) ?? ""), index]));
  operations.sort((a, b) => {
    const levelA = getSceneLevelById(a.levelId, canvas?.scene ?? null, context);
    const levelB = getSceneLevelById(b.levelId, canvas?.scene ?? null, context);
    const bottomA = getLevelBottom(levelA);
    const bottomB = getLevelBottom(levelB);
    if (Number.isFinite(bottomA) && Number.isFinite(bottomB) && Math.abs(bottomA - bottomB) > 1e-4)
      return bottomA - bottomB;

    const topA = getLevelTop(levelA);
    const topB = getLevelTop(levelB);
    if (Number.isFinite(topA) && Number.isFinite(topB) && Math.abs(topA - topB) > 1e-4) return topA - topB;
    return (
      (levelOrder.get(a.levelId) ?? Number.MAX_SAFE_INTEGER) - (levelOrder.get(b.levelId) ?? Number.MAX_SAFE_INTEGER)
    );
  });

  return {
    surfaceOperations: operations,
    preserveObjects: remainingPreserveObjects,
    preserveSurfaceGroups: remainingPreserveSurfaceGroups,
    suppressObjects: remainingSuppressObjects,
  };
}

/**
 * Determine whether a region should contribute to a suppression mask for a given kind, respecting elevation and viewer gating.
 *
 * @param {PlaceableObject} placeable - The Region placeable to inspect.
 * @param {"filters"|"particles"} kind - Which pipeline is querying ("filters" or "particles").
 * @returns {boolean} True if this region should be considered for suppression for the given kind.
 * @private
 */
function regionPassesSuppressionGate(placeable, kind) {
  const doc = placeable?.document;
  if (!doc) return false;
  if (!regionDocumentCanApplyInCurrentView(doc, doc?.parent ?? canvas?.scene ?? null)) return false;

  const specificType = kind === "filters" ? SUPPRESS_SCENE_FILTERS : SUPPRESS_SCENE_PARTICLES;
  return Array.from(doc.behaviors ?? []).some(
    (behavior) =>
      behavior &&
      !behavior.disabled &&
      (behavior.type === specificType || behavior.type === SUPPRESS_WEATHER) &&
      computeRegionGatePass(placeable, { behaviorType: behavior.type, behaviorId: behavior.id }),
  );
}

/**
 * Return Region-assigned Level ids that are visible above the current view while the Region is not assigned to the current Level.
 *
 * @param {foundry.abstract.Document|null|undefined} document
 * @param {object|null} [context]
 * @returns {Set<string>}
 * @private
 */
function getAssignedNonCurrentVisibleLevelIds(document, context = null) {
  const ids = new Set();
  if (!applyRegionBehaviorsToOverheadLevels()) return ids;
  if (!canvas?.level || !document) return ids;

  const currentLevel = getCanvasLevel();
  if (!currentLevel?.id) return ids;

  const assigned = getSuppressionAssignedLevelIds(document, context);
  if (!(assigned?.size > 0)) return ids;
  if (assigned.has(currentLevel.id)) return ids;

  const scene = document?.parent ?? canvas?.scene ?? null;
  for (const levelId of assigned) {
    const level = getSceneLevelById(levelId, scene, context);
    if (!level) continue;
    if (!levelIsAboveTargetLevel(level, currentLevel)) continue;
    ids.add(levelId);
  }

  return ids;
}

/**
 * Create an empty suppression input bucket for one scene-effect pipeline.
 *
 * @returns {{ weatherRegions: Array<object>, suppressionRegions: Array<object>, soft: boolean }}
 * @private
 */
function createSuppressionInputBucket() {
  return { weatherRegions: [], suppressionRegions: [], soft: false };
}

/**
 * Build a shared suppression descriptor.
 *
 * @param {PlaceableObject} region
 * @param {{ edgeFadePercent?: number|null, suppressOnlyObjects?: boolean, preserveObjects?: PIXI.DisplayObject[], preserveSurfaceGroups?: Array<object>, preserveShapes?: object[], suppressObjects?: PIXI.DisplayObject[], surfaceOperations?: Array<object> }} [options]
 * @returns {object}
 * @private
 */
function buildSuppressionDescriptor(
  region,
  {
    edgeFadePercent = null,
    suppressOnlyObjects = false,
    preserveObjects = [],
    preserveSurfaceGroups = [],
    preserveShapes = [],
    suppressObjects = [],
    surfaceOperations = [],
  } = {},
) {
  const descriptor = edgeFadePercent == null ? { region } : { region, edgeFadePercent };
  if (suppressOnlyObjects) descriptor.suppressOnlyObjects = true;
  if (preserveObjects?.length) descriptor.preserveObjects = preserveObjects;
  if (preserveSurfaceGroups?.length) descriptor.preserveSurfaceGroups = preserveSurfaceGroups;
  if (preserveShapes?.length) descriptor.preserveShapes = preserveShapes;
  if (suppressObjects?.length) descriptor.suppressObjects = suppressObjects;
  if (surfaceOperations?.length) descriptor.surfaceOperations = surfaceOperations;
  return descriptor;
}

/**
 * Return the maximum configured edge fade across enabled suppression behaviors.
 *
 * @param {object[]} behaviors
 * @returns {number}
 * @private
 */
function getMaxSuppressionEdgeFadePercent(behaviors) {
  let edgeFadePercent = 0;
  for (const behavior of behaviors ?? []) {
    const pct = fxmGetRegionBehaviorEdgeFadePercent(behavior);
    edgeFadePercent = Math.max(edgeFadePercent, pct);
  }
  return edgeFadePercent;
}

/**
 * Build the Level-preservation options shared by suppression descriptors for one Region.
 *
 * @param {PlaceableObject} region
 * @param {object|null} [context]
 * @returns {{ suppressOnlyObjects: boolean, preserveObjects: PIXI.DisplayObject[], preserveSurfaceGroups: Array<{ levelId: string, objects: PIXI.DisplayObject[], regions: object[] }>, preserveShapes: object[], suppressObjects: PIXI.DisplayObject[], surfaceOperations: Array<object> }}
 * @private
 */
function buildSuppressionDescriptorSharedOptions(region, context = null) {
  const cache = context?.descriptorOptionsByRegion;
  if (cache?.has(region)) return cache.get(region);
  const remember = (options) => {
    cache?.set(region, options);
    return options;
  };
  const doc = region?.document;
  if (!doc)
    return {
      suppressOnlyObjects: false,
      preserveObjects: [],
      preserveSurfaceGroups: [],
      preserveShapes: [],
      suppressObjects: [],
      surfaceOperations: [],
    };

  const regionLevelIds = getSuppressionAssignedLevelIds(doc, context);
  const targetLevel = resolveSuppressionRegionTargetLevel(doc, context);
  const defaultProtectedLevelIds = getSuppressionAllowedLevelIds(doc, targetLevel, context);
  const nonCurrentObjectOnlyLevelIds = getAssignedNonCurrentVisibleLevelIds(doc, context);
  /**
   * A current-Level suppression Region preserves visible, unassigned upper-Level artwork. Full-canvas Level textures require both the live SURFACE reveal mask and the public Define Surface footprint to prevent a visible Roof or upper-Level texture from restoring the entire Region.
   *
   * Non-current Level projection retains the existing flat object path.
   */
  const objectOnlyLevelIds = nonCurrentObjectOnlyLevelIds;
  let objectOnlySuppressObjects = objectOnlyLevelIds.size
    ? collectVisibleSurfaceObjectsForLevelIds(objectOnlyLevelIds, { context, includeTiles: true })
    : [];
  let suppressOnlyObjects = objectOnlyLevelIds.size > 0;

  if (suppressOnlyObjects && !objectOnlySuppressObjects.length) return remember(null);

  const protectedLevelIds = suppressOnlyObjects ? objectOnlyLevelIds : defaultProtectedLevelIds;
  const currentLevelId = String(fxmDocumentId(getCanvasLevel()) ?? "");
  const targetLevelId = String(fxmDocumentId(targetLevel) ?? "");
  const usesCurrentViewSurfacePreservation =
    !!currentLevelId &&
    currentLevelId === targetLevelId &&
    regionLevelIds?.size > 0 &&
    regionLevelIds.has(currentLevelId);
  const upperPreservation = targetLevel
    ? usesCurrentViewSurfacePreservation
      ? collectUpperSurfacePreservationForTargetLevel(targetLevel, {
          protectedLevelIds,
          context,
          includeRevealed: true,
        })
      : {
          preserveObjects: collectUpperSurfaceObjectsForTargetLevel(targetLevel, {
            protectedLevelIds,
            context,
            includeRevealed: true,
          }),
          preserveSurfaceGroups: [],
        }
    : { preserveObjects: [], preserveSurfaceGroups: [] };
  const upperPreserveObjects = upperPreservation.preserveObjects ?? [];
  const upperPreserveSurfaceGroups = upperPreservation.preserveSurfaceGroups ?? [];
  const rawSuppressObjects = suppressOnlyObjects
    ? objectOnlySuppressObjects
    : targetLevel
    ? collectSuppressedUpperSurfaceObjectsForTargetLevel(targetLevel, {
        protectedLevelIds,
        preserveObjects: upperPreserveObjects,
        preserveSurfaceGroups: upperPreserveSurfaceGroups,
        context,
      })
    : [];
  const orderedSurfaces = suppressOnlyObjects
    ? {
        surfaceOperations: [],
        preserveObjects: upperPreserveObjects,
        preserveSurfaceGroups: upperPreserveSurfaceGroups,
        suppressObjects: rawSuppressObjects,
      }
    : orderSuppressionSurfaceOperations({
        preserveObjects: upperPreserveObjects,
        preserveSurfaceGroups: upperPreserveSurfaceGroups,
        suppressObjects: rawSuppressObjects,
        context,
      });
  return remember({
    suppressOnlyObjects,
    preserveObjects: orderedSurfaces.preserveObjects,
    preserveSurfaceGroups: orderedSurfaces.preserveSurfaceGroups,
    preserveShapes: [],
    suppressObjects: orderedSurfaces.suppressObjects,
    surfaceOperations: orderedSurfaces.surfaceOperations,
  });
}

/**
 * Collect hard-edged suppressWeather descriptors and configurable FXMaster suppression descriptors for the requested pipelines in one Region pass.
 *
 * The Level-preservation inputs are shared by particles and filters, which avoids resolving target Levels, object-only upper overlays, and preserve/ suppress surface lists twice during a single SceneMaskManager refresh.
 *
 * @param {PlaceableObject[]} regions
 * @param {Array<"filters"|"particles">} kinds
 * @param {object|null} [context]
 * @returns {{ particles: { weatherRegions: Array<object>, suppressionRegions: Array<object>, soft: boolean }, filters: { weatherRegions: Array<object>, suppressionRegions: Array<object>, soft: boolean } }}
 * @private
 */
function collectSuppressionInputsForKinds(regions, kinds = ["particles", "filters"], context = null) {
  const requested = new Set(kinds ?? []);
  const wantsParticles = requested.has("particles");
  const wantsFilters = requested.has("filters");
  const particles = createSuppressionInputBucket();
  const filters = createSuppressionInputBucket();

  if (!wantsParticles && !wantsFilters) return { particles, filters };

  for (const region of regions ?? []) {
    const doc = region?.document;
    if (!doc) continue;
    const behaviorSummary = getSuppressionBehaviorSummary(doc, context);
    const hasRelevantBehavior =
      behaviorSummary.hasWeather ||
      (wantsParticles && behaviorSummary.particleBehaviors.length > 0) ||
      (wantsFilters && behaviorSummary.filterBehaviors.length > 0);
    if (!hasRelevantBehavior) continue;
    if (!regionDocumentCanApplyInCurrentView(doc, doc?.parent ?? canvas?.scene ?? null)) continue;
    const weatherPasses =
      (wantsParticles || wantsFilters) &&
      behaviorSummary.hasWeather &&
      computeRegionGatePass(region, { behaviorType: SUPPRESS_WEATHER });

    const activeParticleBehaviors = wantsParticles
      ? behaviorSummary.particleBehaviors.filter((behavior) =>
          computeRegionGatePass(region, { behaviorType: SUPPRESS_SCENE_PARTICLES, behaviorId: behavior.id }),
        )
      : [];
    const activeFilterBehaviors = wantsFilters
      ? behaviorSummary.filterBehaviors.filter((behavior) =>
          computeRegionGatePass(region, { behaviorType: SUPPRESS_SCENE_FILTERS, behaviorId: behavior.id }),
        )
      : [];
    const particlePasses = activeParticleBehaviors.length > 0;
    const filterPasses = activeFilterBehaviors.length > 0;

    if (!weatherPasses && !particlePasses && !filterPasses) continue;

    const sharedOptions = buildSuppressionDescriptorSharedOptions(region, context);
    if (!sharedOptions) continue;
    const {
      suppressOnlyObjects,
      preserveObjects,
      preserveSurfaceGroups,
      preserveShapes,
      suppressObjects,
      surfaceOperations,
    } = sharedOptions;

    if (weatherPasses) {
      const descriptor = buildSuppressionDescriptor(region, {
        suppressOnlyObjects,
        preserveObjects,
        preserveSurfaceGroups,
        preserveShapes,
        suppressObjects,
        surfaceOperations,
      });
      if (wantsParticles) particles.weatherRegions.push(descriptor);
      if (wantsFilters) filters.weatherRegions.push(descriptor);
    }

    if (particlePasses) {
      const edgeFadePercent = getMaxSuppressionEdgeFadePercent(activeParticleBehaviors);
      if (edgeFadePercent > 0) particles.soft = true;
      particles.suppressionRegions.push(
        buildSuppressionDescriptor(region, {
          edgeFadePercent,
          suppressOnlyObjects,
          preserveObjects,
          preserveSurfaceGroups,
          preserveShapes,
          suppressObjects,
          surfaceOperations,
        }),
      );
    }

    if (filterPasses) {
      const edgeFadePercent = getMaxSuppressionEdgeFadePercent(activeFilterBehaviors);
      if (edgeFadePercent > 0) filters.soft = true;
      filters.suppressionRegions.push(
        buildSuppressionDescriptor(region, {
          edgeFadePercent,
          suppressOnlyObjects,
          preserveObjects,
          preserveSurfaceGroups,
          preserveShapes,
          suppressObjects,
          surfaceOperations,
        }),
      );
    }
  }

  return { particles, filters };
}

/**
 * Collect suppression descriptors for explicit stack operator rows.
 *
 * @param {Array<{row?: object, region?: PlaceableObject}>} operators
 * @param {"filters"|"particles"} kind
 * @param {object|null} [context]
 * @returns {{ weatherRegions: Array<object>, suppressionRegions: Array<object>, soft: boolean }}
 * @private
 */
function collectSuppressionInputsForOperatorRows(operators, kind, context = null) {
  const normalizedKind = kind === "filters" ? "filters" : "particles";
  const bucket = createSuppressionInputBucket();

  for (const entry of operators ?? []) {
    const region = entry?.region ?? null;
    const row = entry?.row ?? null;
    const doc = region?.document ?? null;
    if (!region || !doc || !row) continue;

    const behaviorType = String(row?.behaviorType ?? "");
    const suppressionKind = String(row?.suppressionKind ?? "");
    const affectsKind = suppressionKind === "all" || suppressionKind === normalizedKind;
    if (!affectsKind) continue;
    const specificType = normalizedKind === "filters" ? SUPPRESS_SCENE_FILTERS : SUPPRESS_SCENE_PARTICLES;
    if (behaviorType !== SUPPRESS_WEATHER && behaviorType !== specificType) continue;

    const sharedOptions = buildSuppressionDescriptorSharedOptions(region, context);
    if (!sharedOptions) continue;

    if (behaviorType === SUPPRESS_WEATHER) {
      bucket.weatherRegions.push(buildSuppressionDescriptor(region, sharedOptions));
      continue;
    }

    const behaviorId = String(row?.behaviorId ?? "");
    const behavior = [...(doc?.behaviors ?? [])].find((candidate) => String(candidate?.id ?? "") === behaviorId);
    const edgeFadePercent = fxmGetRegionBehaviorEdgeFadePercent(behavior);
    if (edgeFadePercent > 0) bucket.soft = true;
    bucket.suppressionRegions.push(buildSuppressionDescriptor(region, { ...sharedOptions, edgeFadePercent }));
  }

  return bucket;
}

/**
 * Ensure a RenderTexture matches the provided logical dimensions and resolution.
 *
 * @param {PIXI.RenderTexture|null} reuseRT
 * @param {{width:number,height:number,resolution:number}} spec
 * @returns {PIXI.RenderTexture}
 * @private
 */
function ensureRenderTexture(reuseRT, { width, height, resolution }) {
  const W = Math.max(1, Number(width) || 1);
  const H = Math.max(1, Number(height) || 1);
  const res = resolution || 1;

  const bad = !renderTextureMatches(reuseRT, W, H, res);

  if (!bad) return reuseRT;

  const oldRT = reuseRT ?? null;

  const rt = PIXI.RenderTexture.create({
    width: W,
    height: H,
    resolution: res,
    multisample: 0,
  });

  try {
    rt.baseTexture.scaleMode = PIXI.SCALE_MODES.LINEAR;
    rt.baseTexture.mipmap = PIXI.MIPMAP_MODES.OFF;
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  destroyRenderTextureDeferred(oldRT);
  return rt;
}

/**
 * Rebuild (or reuse) a cutout render texture by subtracting one or more silhouette render textures from a base allow mask.
 *
 * @param {PIXI.RenderTexture} baseRT
 * @param {PIXI.RenderTexture|PIXI.RenderTexture[]|null} coverageRTs
 * @param {PIXI.RenderTexture|null} reuseCutoutRT
 * @returns {PIXI.RenderTexture|null}
 * @private
 */
function rebuildCutoutFromBase(baseRT, coverageRTs, reuseCutoutRT) {
  const list = Array.isArray(coverageRTs) ? coverageRTs.filter(Boolean) : coverageRTs ? [coverageRTs] : [];
  if (!canvas?.app?.renderer || !baseRT || !list.length) return null;

  const W = Math.max(1, Number(baseRT.width) || 1);
  const H = Math.max(1, Number(baseRT.height) || 1);
  const res = baseRT.resolution || 1;
  const cutoutRT = ensureRenderTexture(reuseCutoutRT, { width: W, height: H, resolution: res });

  return composeMaskMinusCoverageRT(baseRT, list, { outRT: cutoutRT });
}

/**
 * Rebuild a tokens+tiles cutout, preferring an already-built single-coverage cutout as the base.
 *
 * When both below-tokens and below-tiles are enabled, the old path copied the base mask and then erased two coverage RTs. If a tokens-only or tiles-only cutout was already rebuilt for a sibling row, copying that intermediate cutout and erasing the remaining coverage saves one fullscreen ERASE pass.
 *
 * @param {PIXI.RenderTexture} baseRT
 * @param {PIXI.RenderTexture|null} tokensRT
 * @param {PIXI.RenderTexture|null} tilesRT
 * @param {PIXI.RenderTexture|null} reuseCutoutRT
 * @param {{ tokensCutoutRT?: PIXI.RenderTexture|null, tilesCutoutRT?: PIXI.RenderTexture|null }} [opts]
 * @returns {PIXI.RenderTexture|null}
 * @private
 */
function rebuildCombinedCutoutFromBase(
  baseRT,
  tokensRT,
  tilesRT,
  reuseCutoutRT,
  { tokensCutoutRT = null, tilesCutoutRT = null } = {},
) {
  if (!baseRT || !tokensRT || !tilesRT) return null;
  if (tokensCutoutRT) return rebuildCutoutFromBase(tokensCutoutRT, tilesRT, reuseCutoutRT);
  if (tilesCutoutRT) return rebuildCutoutFromBase(tilesCutoutRT, tokensRT, reuseCutoutRT);
  return rebuildCutoutFromBase(baseRT, [tokensRT, tilesRT], reuseCutoutRT);
}

/**
 * Manages shared scene-level allow / cutout / token masks for particles and filters.
 *
 * Access the shared masks through {@link SceneMaskManager.instance}.
 */
export class SceneMaskManager {
  constructor() {
    /** @type {PIXI.RenderTexture|null} */
    this._baseParticlesRT = null;
    /** @type {PIXI.RenderTexture|null} */
    this._baseFiltersRT = null;

    /** @type {PIXI.RenderTexture|null} */
    this._cutoutParticlesTokensRT = null;
    /** @type {PIXI.RenderTexture|null} */
    this._cutoutParticlesTilesRT = null;
    /** @type {PIXI.RenderTexture|null} */
    this._cutoutParticlesCombinedRT = null;
    /** @type {PIXI.RenderTexture|null} */
    this._cutoutFiltersTokensRT = null;
    /** @type {PIXI.RenderTexture|null} */
    this._cutoutFiltersTilesRT = null;
    /** @type {PIXI.RenderTexture|null} */
    this._cutoutFiltersCombinedRT = null;

    /** @type {PIXI.RenderTexture|null} */
    this._tokensRT = null;
    /** @type {PIXI.RenderTexture|null} */
    this._tilesRT = null;
    /** @type {PIXI.RenderTexture|null} */
    this._tilesFiltersRT = null;
    /** @type {PIXI.RenderTexture|null} */
    this._tilesVisibleRT = null;

    /**
     * Per-render-frame dedupe key for shared below-token/below-tile coverage textures. Scene particles, scene filters, region particles, region filters, and the stack compositor can all ask for the same coverage repaint during one camera frame; repainting once is enough.
     * @type {string|null}
     * @private
     */
    this._sharedCoverageRefreshFrameKey = null;
    this._sharedCoverageContentRevision = 0;
    this._screenTilePaintSerial = 0;
    this._screenTileView = null;
    this._sharedCoverageTileRestrictions = null;
    /** Independent content keys prevent token animation from invalidating unchanged tile pixels. */
    this._sharedCoverageTokenContentKey = null;
    this._sharedCoverageTokenAnimationFrame = null;
    this._lastSharedCoverageTokenAnimationFrame = null;
    this._sharedCoverageTileContentKey = null;
    this._sharedCoverageParticleTilesContentKey = null;
    this._sharedCoverageFilterTilesContentKey = null;

    /** @type {boolean} */
    this._baseParticlesSoft = false;
    /** @type {boolean} */
    this._baseFiltersSoft = false;

    /**
     * Whether each pipeline currently has any active consumers. Defaults to true to preserve existing behavior until callers declare otherwise.
     * @type {{particles:boolean, filters:boolean}}
     * @private
     */
    this._kindActive = { particles: true, filters: true };

    /**
     * Whether each pipeline currently needs "below tokens" artifacts (cutout + tokens mask). Defaults to true to preserve existing behavior until callers declare otherwise.
     * @type {{particles:boolean, filters:boolean}}
     * @private
     */
    this._belowTokensNeeded = { particles: true, filters: true };

    /**
     * Track below-tokens needs by source so scene-level managers do not accidentally override region-level requirements (and vice-versa).
     *
     * The default source is "scene" to match historical call sites.
     * @type {{particles: Map<string, boolean>, filters: Map<string, boolean>}}
     * @private
     */
    this._belowTokensSources = {
      particles: new Map([["scene", true]]),
      filters: new Map([["scene", true]]),
    };

    /**
     * Last token silhouette signature used for shared below-token coverage.
     * @type {string|null}
     * @private
     */
    this._belowTokenCoverageSignature = null;

    /**
     * Whether each pipeline currently needs "below tiles" artifacts (cutouts built from tile silhouettes).
     * @type {{particles:boolean, filters:boolean}}
     * @private
     */
    this._belowTilesNeeded = { particles: false, filters: false };

    /**
     * Track below-tiles needs by source so scene-level managers do not accidentally override region-level requirements.
     * @type {{particles: Map<string, boolean>, filters: Map<string, boolean>}}
     * @private
     */
    this._belowTilesSources = {
      particles: new Map([["scene", false]]),
      filters: new Map([["scene", false]]),
    };

    this._pendingKinds = new Set();
    this._deferredBelowObjectRefreshSerial = 0;
    this._deferredBelowObjectRefreshActive = false;

    /** @type {Map<string, object>} */
    this._stackMaskCache = new Map();

    /**
     * Coalesced refresh callback used to delay recomputation until next animation frame.
     * @type {Function}
     * @private
     */
    this._scheduleRefresh = coalesceNextFrame(
      () => {
        const kinds = this._pendingKinds.size ? [...this._pendingKinds] : ["particles", "filters"];
        this._pendingKinds.clear();
        this._refreshImpl(kinds);
      },
      { key: "fxm:sceneMaskManager" },
    );
  }

  /** @type {SceneMaskManager|undefined} */
  static #instance;

  /**
   * Singleton accessor.
   * @returns {SceneMaskManager}
   */
  static get instance() {
    if (!this.#instance) this.#instance = new this();
    return this.#instance;
  }

  /**
   * Force primary/perception state to flush before repainting live tile coverage textures.
   *
   * Shared tile masks sample the live primary tile meshes directly so non-zero native occlusion modes can contribute their current revealed shape. Repainting from stale primary state can leave shared masks one frame behind hover or occlusion updates.
   *
   * @param {{ presyncedCoreState?: boolean }} [options]
   * @returns {boolean}
   * @private
   */
  _syncDynamicCoverageSources({ presyncedCoreState = false } = {}) {
    if (hasActiveRadialRestrictWeatherTilesForMask("all", { includeOffscreen: true })) {
      return (
        syncActiveRadialRestrictWeatherTileMasksForCamera("all", { includeOffscreen: true, presyncedCoreState }) ===
        true
      );
    }
    return syncCanvasLiveLevelSurfaceState({ presyncedCoreState })?.ready === true;
  }

  /**
   * Return the active world-atlas base mask, if shared coverage should use world-space coordinates.
   *
   * @returns {PIXI.RenderTexture|null}
   * @private
   */
  _getSharedCoverageSourceMask() {
    if (this._belowTokensNeeded.filters) {
      return getMaskRenderTextureWorldAtlas(this._baseFiltersRT) ? this._baseFiltersRT : null;
    }
    if (this._belowTokensNeeded.particles && getMaskRenderTextureWorldAtlas(this._baseParticlesRT))
      return this._baseParticlesRT;

    for (const rt of [this._baseFiltersRT, this._baseParticlesRT]) {
      if (getMaskRenderTextureWorldAtlas(rt)) return rt;
    }
    return null;
  }

  /**
   * Return active below-object coverage requirements by effect pipeline.
   *
   * @returns {{filters:boolean,particles:boolean,any:boolean}}
   */
  getBelowObjectCoverageDemand() {
    const filters = !!(this._belowTokensNeeded.filters || this._belowTilesNeeded.filters);
    const particles = !!(this._belowTokensNeeded.particles || this._belowTilesNeeded.particles);
    return { filters, particles, any: filters || particles };
  }

  /**
   * Return whether a scene-mask bundle for the supplied kind uses world-atlas coordinates.
   *
   * @param {"particles"|"filters"} kind
   * @returns {boolean}
   */
  usesWorldAtlas(kind) {
    if (kind === "particles") return isMaskRenderTextureWorldAtlas(this._baseParticlesRT);
    if (kind === "filters") return isMaskRenderTextureWorldAtlas(this._baseFiltersRT);
    return false;
  }

  /**
   * Return whether shared below-object coverage is currently world-atlas based.
   *
   * @returns {boolean}
   */
  usesWorldAtlasCoverage() {
    return !!this._getSharedCoverageSourceMask();
  }

  /**
   * Return the shared coverage texture dimensions and optional world-atlas source.
   *
   * @returns {{ width:number, height:number, resolution:number, sourceMask: PIXI.RenderTexture|null }}
   * @private
   */
  _getSharedCoverageTextureSpec() {
    const sourceMask = this._getSharedCoverageSourceMask();
    if (sourceMask) {
      return {
        width: Math.max(1, Number(sourceMask.width) || 1),
        height: Math.max(1, Number(sourceMask.height) || 1),
        resolution: sourceMask.resolution || 1,
        sourceMask,
      };
    }

    const { cssW, cssH } = getCssViewportMetrics();
    return {
      width: cssW,
      height: cssH,
      resolution: safeMaskResolutionForCssArea(cssW, cssH, 1),
      sourceMask: null,
    };
  }

  /**
   * Return whether a shared coverage RenderTexture is still usable for the supplied viewport spec.
   *
   * @param {PIXI.RenderTexture|null} rt
   * @param {{ width:number, height:number, resolution:number, sourceMask?: PIXI.RenderTexture|null }} spec
   * @returns {boolean}
   * @private
   */
  _coverageTextureValid(rt, { width, height, resolution, sourceMask = null }) {
    const dimensionsValid = renderTextureMatches(rt, width, height, resolution);
    if (!dimensionsValid) return false;

    const sourceAtlas = getMaskRenderTextureWorldAtlas(sourceMask);
    const textureAtlas = getMaskRenderTextureWorldAtlas(rt);
    if (!sourceAtlas) return !textureAtlas;
    if (!textureAtlas) return false;

    const a = sourceAtlas.bounds;
    const b = textureAtlas.bounds;
    return (
      Math.abs(Number(a.x) - Number(b.x)) <= 0.001 &&
      Math.abs(Number(a.y) - Number(b.y)) <= 0.001 &&
      Math.abs(Number(a.width) - Number(b.width)) <= 0.001 &&
      Math.abs(Number(a.height) - Number(b.height)) <= 0.001 &&
      Math.abs(Number(sourceAtlas.pixelsPerWorld) - Number(textureAtlas.pixelsPerWorld)) <= 0.000001
    );
  }

  /**
   * Build a coverage key that detects camera and content changes within a frame.
   *
   * @param {{ width:number, height:number, resolution:number, needTokens:boolean, needTiles:boolean, needParticleTiles?:boolean, needFilterTiles?:boolean, sourceMask?:PIXI.RenderTexture|null, coverageSignatures?:object|null, tileSelection?:object|null }} spec
   * @returns {string}
   * @private
   */
  _sharedCoverageFrameKey({
    width,
    height,
    resolution,
    needTokens,
    needTiles,
    needParticleTiles = needTiles,
    needFilterTiles = needTiles,
    sourceMask = null,
    coverageSignatures = null,
    tileSelection = null,
  }) {
    const sourceAtlas = getMaskRenderTextureWorldAtlas(sourceMask);
    const signaturesMatchCoordinates = coverageSignatures?.includeOffscreen === !!sourceAtlas;
    const suppliedTileKey =
      signaturesMatchCoordinates && typeof coverageSignatures?.tiles === "string" ? coverageSignatures.tiles : null;
    const tileKey =
      needTokens || needTiles || needParticleTiles || needFilterTiles
        ? suppliedTileKey ?? buildBelowTileMaskCoverageSignature({ includeOffscreen: !!sourceAtlas, tileSelection })
        : "tiles:0";
    const tokenAnimation = { frame: null };
    const tokenKey = needTokens
      ? signaturesMatchCoordinates && typeof coverageSignatures?.tokens === "string"
        ? coverageSignatures.tokens
        : buildBelowTokenMaskCoverageSignature({
            includeOffscreen: !!sourceAtlas,
            tileCoverageSignature: tileKey,
            animationState: tokenAnimation,
          })
      : "tokens:0";
    this._lastSharedCoverageTokenAnimationFrame = tokenAnimation.frame;
    const surfaceState = canvas?.level
      ? getCanvasLiveLevelSurfaceState(canvas.scene, {
          presynced: true,
          includeTransientFades: false,
          cameraInvalidates: !sourceAtlas,
        })
      : null;
    const surfaceKey = surfaceState ? surfaceState.__fxmasterSignatureKey ?? surfaceState.key : "";
    this._lastSharedCoverageTokenKey = needTokens ? tokenKey : null;
    let coordinates;
    if (sourceAtlas) {
      coordinates = [
        canvas?.scene?.id ?? "scene",
        "world-atlas-coverage",
        sourceMask?.__fxmasterSceneAllowMaskCacheKey ?? "mask",
        Number(width || 0).toFixed(3),
        Number(height || 0).toFixed(3),
        Number(resolution || 1).toFixed(4),
      ];
    } else {
      const r = canvas?.app?.renderer ?? null;
      const viewW = r?.view?.width ?? r?.screen?.width ?? width ?? 0;
      const viewH = r?.view?.height ?? r?.screen?.height ?? height ?? 0;
      const M =
        canvas?.level || needTiles || needParticleTiles || needFilterTiles ? rawStageMatrix() : snappedStageMatrix();
      const cameraKey = matrixCacheKey(M);
      coordinates = [
        canvas?.scene?.id ?? "scene",
        Number(viewW || 0).toFixed(3),
        Number(viewH || 0).toFixed(3),
        Number(width || 0).toFixed(3),
        Number(height || 0).toFixed(3),
        Number(resolution || 1).toFixed(4),
        cameraKey,
      ];
    }
    const content = [...coordinates, surfaceKey];
    this._lastSharedCoverageTokenContentKey = needTokens ? [...content, tokenKey].join("|") : null;
    this._lastSharedCoverageTileContentKey = [...content, tileKey].join("|");

    return [
      ...content,
      tokenKey,
      tileKey,
      needTokens ? 1 : 0,
      needTiles ? 1 : 0,
      needParticleTiles ? 1 : 0,
      needFilterTiles ? 1 : 0,
    ].join("|");
  }

  /**
   * Repaint below-token coverage when visible token silhouettes move without a camera change.
   *
   * @returns {boolean} True when coverage was repainted.
   */
  refreshBelowTokenCoverageForMotion() {
    const needTokens = this._belowTokensNeeded.particles || this._belowTokensNeeded.filters;
    if (!needTokens) {
      this._belowTokenCoverageSignature = null;
      return false;
    }

    const signature = buildBelowTokenMaskCoverageSignature();
    if (signature === this._belowTokenCoverageSignature) return false;

    this._belowTokenCoverageSignature = signature;
    this.refreshTokensSync();
    return true;
  }

  /**
   * Destroy a shared coverage texture and clear the same-frame dedupe key.
   *
   * @param {string} key
   * @returns {void}
   * @private
   */
  _destroySharedCoverageTexture(key) {
    const texture = this[key] ?? null;
    if (!texture) return;
    this[key] = null;
    destroyRenderTextureDeferred(texture);
    if (key === "_tokensRT") {
      this._belowTokenCoverageSignature = null;
      this._sharedCoverageTokenContentKey = null;
      this._sharedCoverageTokenAnimationFrame = null;
      this._lastSharedCoverageTokenAnimationFrame = null;
    } else if (key === "_tilesVisibleRT") {
      this._sharedCoverageTileContentKey = null;
      this._screenTileView = null;
    } else if (key === "_tilesRT") this._sharedCoverageParticleTilesContentKey = null;
    else if (key === "_tilesFiltersRT") this._sharedCoverageFilterTilesContentKey = null;
    this._sharedCoverageRefreshFrameKey = null;
  }

  /** Retain the projection and canvas ownership of the last committed tile-only screen mask. */
  _rememberSharedCoverageCamera(screenTilesOnly) {
    const matrix = rawStageMatrix();
    this._sharedCoverageCameraKey = matrixCacheKey(matrix);
    if (
      !screenTilesOnly ||
      !canvas.level ||
      game.release.generation !== 14 ||
      !Number.isFinite(matrix.a) ||
      !Number.isFinite(matrix.b) ||
      !Number.isFinite(matrix.c) ||
      !Number.isFinite(matrix.d) ||
      !Number.isFinite(matrix.tx) ||
      !Number.isFinite(matrix.ty)
    ) {
      this._screenTileView = null;
      return;
    }
    const view = (this._screenTileView ??= {});
    view.board = canvas;
    view.scene = canvas.scene;
    view.level = canvas.level;
    view.renderer = canvas.app.renderer;
    view.a = matrix.a;
    view.b = matrix.b;
    view.c = matrix.c;
    view.d = matrix.d;
  }

  /** A translation already requires a full visible-tile repaint. A unique key keeps the next independent request at rest on the full validation path. */
  _usePanTilePaintKey(spec) {
    const supplied = spec.coverageSignatures;
    if (supplied?.includeOffscreen === false && typeof supplied.tiles === "string") return false;
    const view = this._screenTileView;
    if (
      !view ||
      this !== SceneMaskManager.instance ||
      !canvas.ready ||
      canvas.loading ||
      view.board !== canvas ||
      view.scene !== canvas.scene ||
      view.level !== canvas.level ||
      view.renderer !== canvas.app.renderer ||
      this.usesWorldAtlasCoverage()
    )
      return false;
    const matrix = rawStageMatrix();
    if (
      matrix.a !== view.a ||
      matrix.b !== view.b ||
      matrix.c !== view.c ||
      matrix.d !== view.d ||
      !Number.isFinite(matrix.tx) ||
      !Number.isFinite(matrix.ty) ||
      this._sharedCoverageCameraKey === matrixCacheKey(matrix)
    )
      return false;
    spec.coverageSignatures = { includeOffscreen: false, tiles: `pan-repaint:${++this._screenTilePaintSerial}` };
    return true;
  }

  /**
   * Ensure the shared below-token and below-tile coverage textures are current.
   *
   * Reuse matching camera, content and allocation state across consumers. Recalculate keys after synchronization so they describe the inputs used for rendering.
   *
   * A prepared key reuses content checks and tile restriction selection only during the synchronous render pass that validated them. Later refresh calls perform full validation even within the same animation frame.
   *
   * Caller-supplied signatures apply only before source synchronization and must match the coverage coordinate mode. A changed screen-space camera or an advanced dynamic-ring frame permits deferring tile selection, restriction checks and content keys until source synchronization when core state is already current. Token and tile captures have separate content keys; suppression targets copy the identical visible tile coverage.
   *
   * @param {{ needTokens?: boolean, needTiles?: boolean, force?: boolean, presyncedDynamicCoverage?: boolean, presyncedCoreState?: boolean, preparedCoverageKey?: string|null, coverageSignatures?:object|null }} [options]
   * @returns {{ cssW:number, cssH:number, resolution:number, refreshed:boolean, key?:string, revision?:number }}
   * @private
   */
  _ensureSharedCoverageTextures({
    needTokens = false,
    needTiles = false,
    force = false,
    presyncedDynamicCoverage = false,
    presyncedCoreState = false,
    preparedCoverageKey = null,
    coverageSignatures = null,
  } = {}) {
    const needsTokens = !!needTokens;
    const needsTiles = !!needTiles;
    const needsLiveCoverage =
      needsTiles ||
      (needsTokens && ((canvas?.scene?.tiles?.size ?? 0) > 0 || (canvas?.tiles?.placeables?.length ?? 0) > 0));
    const wantsParticleTiles = needsTiles && !!this._belowTilesNeeded.particles;
    const wantsFilterTiles = needsTiles && !!this._belowTilesNeeded.filters;
    const demandKey = `${needsTokens}:${needsTiles}:${wantsParticleTiles}:${wantsFilterTiles}`;

    if (!needsTokens && !needsTiles) {
      this._screenTileView = null;
      this._destroySharedCoverageTexture("_tokensRT");
      this._destroySharedCoverageTexture("_tilesRT");
      this._destroySharedCoverageTexture("_tilesFiltersRT");
      this._destroySharedCoverageTexture("_tilesVisibleRT");
      this._sharedCoverageRefreshFrameKey = null;
      this._sharedCoverageTileRestrictions = null;
      return { cssW: 0, cssH: 0, resolution: 1, refreshed: false };
    }

    const spec = this._getSharedCoverageTextureSpec();
    const width = spec.width;
    const height = spec.height;
    const res = spec.resolution;
    const sourceMask = spec.sourceMask;

    const tokensValid = !needsTokens || this._coverageTextureValid(this._tokensRT, spec);
    const visibleTilesValid = !needsTiles || this._coverageTextureValid(this._tilesVisibleRT, spec);
    const preparedRestrictions = this._sharedCoverageTileRestrictions;

    if (
      !force &&
      preparedCoverageKey &&
      preparedCoverageKey === this._sharedCoverageRefreshFrameKey &&
      preparedRestrictions &&
      this._sharedCoverageDemandKey === demandKey &&
      tokensValid &&
      visibleTilesValid &&
      (!preparedRestrictions.particles || this._coverageTextureValid(this._tilesRT, spec)) &&
      (!preparedRestrictions.filters || this._coverageTextureValid(this._tilesFiltersRT, spec)) &&
      this._sharedCoverageSourceMask === sourceMask &&
      this._sharedCoverageSourceKey === (sourceMask?.__fxmasterSceneAllowMaskCacheKey ?? null) &&
      (!needsTokens || !this.hasAnimatedTokenCoverageChange()) &&
      this._sharedCoverageCameraKey === matrixCacheKey(rawStageMatrix())
    ) {
      return {
        cssW: width,
        cssH: height,
        resolution: res,
        refreshed: false,
        key: preparedCoverageKey,
        revision: this._sharedCoverageContentRevision,
      };
    }

    const animatedTokensChanged =
      !force &&
      needsLiveCoverage &&
      !presyncedDynamicCoverage &&
      presyncedCoreState === true &&
      !sourceMask &&
      needsTokens &&
      this.hasAnimatedTokenCoverageChange();
    if (animatedTokensChanged) collectBelowTokenMaskTokens();

    const checkAfterSync =
      !force &&
      needsLiveCoverage &&
      !presyncedDynamicCoverage &&
      presyncedCoreState === true &&
      !sourceMask &&
      (this._sharedCoverageCameraKey !== matrixCacheKey(rawStageMatrix()) || animatedTokensChanged);

    const includeOffscreenCoverage = !!sourceMask;
    const tileSelection =
      !checkAfterSync && (wantsParticleTiles || wantsFilterTiles)
        ? createTileMaskSelection({ includeOffscreen: includeOffscreenCoverage })
        : null;
    let validatedTileSelection = tileSelection;
    let needsParticleTiles =
      !checkAfterSync &&
      wantsParticleTiles &&
      hasActiveTileRestrictionsForMask("particles", { includeOffscreen: includeOffscreenCoverage, tileSelection });
    let needsFilterTiles =
      !checkAfterSync &&
      wantsFilterTiles &&
      hasActiveTileRestrictionsForMask("filters", { includeOffscreen: includeOffscreenCoverage, tileSelection });
    let particleTilesValid = !needsParticleTiles || this._coverageTextureValid(this._tilesRT, spec);
    let filterTilesValid = !needsFilterTiles || this._coverageTextureValid(this._tilesFiltersRT, spec);
    let tilesValid = !needsTiles || (particleTilesValid && filterTilesValid && visibleTilesValid);

    const screenTilesOnly = needsTiles && !needsTokens && !sourceMask;
    let skippedTileScan = false;
    const keySpec = {
      width,
      height,
      resolution: res,
      needTokens: needsTokens,
      needTiles: needsTiles,
      needParticleTiles: needsParticleTiles,
      needFilterTiles: needsFilterTiles,
      sourceMask,
    };
    let frameKey = null;
    if (!checkAfterSync) {
      const initialSpec = { ...keySpec, coverageSignatures, tileSelection };
      if (
        screenTilesOnly &&
        visibleTilesValid &&
        !force &&
        presyncedCoreState === true &&
        presyncedDynamicCoverage === true
      )
        skippedTileScan = this._usePanTilePaintKey(initialSpec);
      frameKey = this._sharedCoverageFrameKey(initialSpec);
    }
    const reuse = () => {
      if (!needsTokens) this._destroySharedCoverageTexture("_tokensRT");
      if (!needsParticleTiles) this._destroySharedCoverageTexture("_tilesRT");
      if (!needsFilterTiles) this._destroySharedCoverageTexture("_tilesFiltersRT");
      if (!needsTiles) this._destroySharedCoverageTexture("_tilesVisibleRT");
      this._sharedCoverageRefreshFrameKey = frameKey;
      this._sharedCoverageSourceMask = sourceMask;
      this._sharedCoverageSourceKey = sourceMask?.__fxmasterSceneAllowMaskCacheKey ?? null;
      this._rememberSharedCoverageCamera(screenTilesOnly);
      this._sharedCoverageDemandKey = demandKey;
      this._sharedCoverageTileRestrictions = { particles: needsParticleTiles, filters: needsFilterTiles };
      this._sharedCoverageTokenAnimationFrame = this._lastSharedCoverageTokenAnimationFrame;

      return {
        cssW: width,
        cssH: height,
        resolution: res,
        refreshed: false,
        key: frameKey,
        revision: this._sharedCoverageContentRevision,
      };
    };
    if (!force && frameKey !== null && tokensValid && tilesValid && this._sharedCoverageRefreshFrameKey === frameKey)
      return reuse();

    if (needsLiveCoverage && !presyncedDynamicCoverage) {
      validatedTileSelection = null;
      if (!this._syncDynamicCoverageSources({ presyncedCoreState })) {
        this._sharedCoverageRefreshFrameKey = null;
        this._sharedCoverageTileRestrictions = null;
        this._scheduleDeferredBelowObjectCoverageRefresh();

        return { cssW: width, cssH: height, resolution: res, refreshed: false, deferred: true };
      }
      if (checkAfterSync) {
        const syncedSelection =
          wantsParticleTiles || wantsFilterTiles
            ? createTileMaskSelection({ includeOffscreen: includeOffscreenCoverage })
            : null;
        needsParticleTiles =
          wantsParticleTiles &&
          hasActiveTileRestrictionsForMask("particles", {
            includeOffscreen: includeOffscreenCoverage,
            tileSelection: syncedSelection,
          });
        needsFilterTiles =
          wantsFilterTiles &&
          hasActiveTileRestrictionsForMask("filters", {
            includeOffscreen: includeOffscreenCoverage,
            tileSelection: syncedSelection,
          });
        particleTilesValid = !needsParticleTiles || this._coverageTextureValid(this._tilesRT, spec);
        filterTilesValid = !needsFilterTiles || this._coverageTextureValid(this._tilesFiltersRT, spec);
        tilesValid = !needsTiles || (particleTilesValid && filterTilesValid && visibleTilesValid);
        keySpec.needParticleTiles = needsParticleTiles;
        keySpec.needFilterTiles = needsFilterTiles;
        keySpec.tileSelection = syncedSelection;
        validatedTileSelection = syncedSelection;
        if (screenTilesOnly && visibleTilesValid) skippedTileScan = this._usePanTilePaintKey(keySpec);
      }
      frameKey = this._sharedCoverageFrameKey(keySpec);
      if (!force && tokensValid && tilesValid && this._sharedCoverageRefreshFrameKey === frameKey) return reuse();
    }

    const repaintTokens =
      needsTokens &&
      (force || !tokensValid || this._sharedCoverageTokenContentKey !== this._lastSharedCoverageTokenContentKey);
    const repaintTiles =
      needsTiles &&
      (force || !visibleTilesValid || this._sharedCoverageTileContentKey !== this._lastSharedCoverageTileContentKey);
    this._sharedCoverageRefreshFrameKey = null;
    this._sharedCoverageTileRestrictions = null;
    const renderer = canvas?.app?.renderer;
    if (!renderer) return { cssW: width, cssH: height, resolution: res, refreshed: false, deferred: true };
    let complete = true;
    /** A painter may recover from a failed submission and leave only part of the mask populated. */
    const paintContent = (paint, texture, options, key) => {
      const before = getRenderTexturePassFailureRevision(renderer);
      paint(texture, options);
      if (getRenderTexturePassFailureRevision(renderer) === before) return key;
      complete = false;
      return null;
    };
    const copyTileContent = (texture, restrictionKind) => {
      if (this._sharedCoverageTileContentKey && copyMaskRenderTexture(this._tilesVisibleRT, texture))
        return this._lastSharedCoverageTileContentKey;
      return paintContent(
        repaintTilesMaskInto,
        texture,
        { mode: "suppression", restrictionKind },
        this._lastSharedCoverageTileContentKey,
      );
    };
    if (repaintTokens || repaintTiles) invalidateBelowObjectCoverageCaches();
    if (needsTokens) {
      if (repaintTokens) {
        this._sharedCoverageTokenContentKey = null;
        this._tokensRT = ensureRenderTexture(this._tokensRT, { width, height, resolution: res });
        if (sourceMask) copyMaskRenderTextureMetadata(sourceMask, this._tokensRT);
        else clearMaskRenderTextureMetadata(this._tokensRT);
        this._sharedCoverageTokenContentKey = paintContent(
          repaintTokensMaskInto,
          this._tokensRT,
          undefined,
          this._lastSharedCoverageTokenContentKey,
        );
      }
      this._belowTokenCoverageSignature = this._sharedCoverageTokenContentKey ? this._lastSharedCoverageTokenKey : null;
    } else {
      this._destroySharedCoverageTexture("_tokensRT");
    }

    if (needsTiles) {
      if (repaintTiles) {
        this._sharedCoverageTileContentKey = null;
        this._tilesVisibleRT = ensureRenderTexture(this._tilesVisibleRT, { width, height, resolution: res });
        if (sourceMask) copyMaskRenderTextureMetadata(sourceMask, this._tilesVisibleRT);
        else clearMaskRenderTextureMetadata(this._tilesVisibleRT);
        this._sharedCoverageTileContentKey = paintContent(
          repaintTilesMaskInto,
          this._tilesVisibleRT,
          {
            mode: "visible",
            batchUnoccludedRadial: skippedTileScan,
            tileSelection: !needsTokens && !sourceMask && visibleTilesValid ? validatedTileSelection : null,
          },
          this._lastSharedCoverageTileContentKey,
        );
      }
    } else {
      this._destroySharedCoverageTexture("_tilesVisibleRT");
    }

    if (needsParticleTiles) {
      if (
        repaintTiles ||
        !particleTilesValid ||
        this._sharedCoverageParticleTilesContentKey !== this._lastSharedCoverageTileContentKey
      ) {
        this._sharedCoverageParticleTilesContentKey = null;
        this._tilesRT = ensureRenderTexture(this._tilesRT, { width, height, resolution: res });
        if (sourceMask) copyMaskRenderTextureMetadata(sourceMask, this._tilesRT);
        else clearMaskRenderTextureMetadata(this._tilesRT);
        this._sharedCoverageParticleTilesContentKey = copyTileContent(this._tilesRT, "particles");
      }
    } else {
      /**
       * When no active tile restricts particles, the suppression tile mask is identical to the visible tile mask. Leave the dedicated texture null so getMasks("particles") can fall back to the shared visible mask.
       */
      this._destroySharedCoverageTexture("_tilesRT");
    }

    if (needsFilterTiles) {
      if (
        repaintTiles ||
        !filterTilesValid ||
        this._sharedCoverageFilterTilesContentKey !== this._lastSharedCoverageTileContentKey
      ) {
        this._sharedCoverageFilterTilesContentKey = null;
        this._tilesFiltersRT = ensureRenderTexture(this._tilesFiltersRT, { width, height, resolution: res });
        if (sourceMask) copyMaskRenderTextureMetadata(sourceMask, this._tilesFiltersRT);
        else clearMaskRenderTextureMetadata(this._tilesFiltersRT);
        this._sharedCoverageFilterTilesContentKey = copyTileContent(this._tilesFiltersRT, "filters");
      }
    } else {
      this._destroySharedCoverageTexture("_tilesFiltersRT");
    }

    this._sharedCoverageContentRevision = (this._sharedCoverageContentRevision + 1) >>> 0;
    if (!complete) return { cssW: width, cssH: height, resolution: res, refreshed: true };
    this._sharedCoverageRefreshFrameKey = frameKey;
    this._sharedCoverageSourceMask = sourceMask;
    this._sharedCoverageSourceKey = sourceMask?.__fxmasterSceneAllowMaskCacheKey ?? null;
    this._rememberSharedCoverageCamera(screenTilesOnly);
    this._sharedCoverageDemandKey = demandKey;
    this._sharedCoverageTileRestrictions = { particles: needsParticleTiles, filters: needsFilterTiles };
    this._sharedCoverageTokenAnimationFrame = this._lastSharedCoverageTokenAnimationFrame;
    return {
      cssW: width,
      cssH: height,
      resolution: res,
      refreshed: true,
      key: frameKey,
      revision: this._sharedCoverageContentRevision,
    };
  }

  /**
   * Reset the singleton, destroying all held render textures. Should be called during canvasInit to prevent stale RT references from surviving across canvas teardowns.
   */
  static reset() {
    if (this.#instance) {
      this.#instance.clear();
      this.#instance = undefined;
    }
  }

  /**
   * Backwards-compatible getter that returns the particle masks by default.
   * @returns {{base: PIXI.RenderTexture|null, cutout: PIXI.RenderTexture|null, cutoutTokens: PIXI.RenderTexture|null, cutoutTiles: PIXI.RenderTexture|null, cutoutCombined: PIXI.RenderTexture|null, tokens: PIXI.RenderTexture|null, tiles: PIXI.RenderTexture|null, visibleTiles: PIXI.RenderTexture|null, soft: boolean}}
   */
  get masks() {
    return this.getMasks("particles");
  }

  /**
   * Retrieve the precomputed mask bundle for a given system kind.
   *
   * `cutout` is kept as a backwards-compatible alias for the tokens-only cutout.
   *
   * @param {"particles"|"filters"} [kind="particles"]
   * @returns {{base: PIXI.RenderTexture|null, cutout: PIXI.RenderTexture|null, cutoutTokens: PIXI.RenderTexture|null, cutoutTiles: PIXI.RenderTexture|null, cutoutCombined: PIXI.RenderTexture|null, tokens: PIXI.RenderTexture|null, tiles: PIXI.RenderTexture|null, visibleTiles: PIXI.RenderTexture|null, soft: boolean}}
   */
  getMasks(kind = "particles") {
    if (kind === "filters") {
      return {
        base: this._baseFiltersRT,
        cutout: this._cutoutFiltersTokensRT,
        cutoutTokens: this._cutoutFiltersTokensRT,
        cutoutTiles: this._cutoutFiltersTilesRT,
        cutoutCombined: this._cutoutFiltersCombinedRT,
        tokens: this._tokensRT,
        tiles: this._tilesFiltersRT ?? this._tilesVisibleRT,
        visibleTiles: this._tilesVisibleRT,
        soft: !!this._baseFiltersSoft,
      };
    }
    return {
      base: this._baseParticlesRT,
      cutout: this._cutoutParticlesTokensRT,
      cutoutTokens: this._cutoutParticlesTokensRT,
      cutoutTiles: this._cutoutParticlesTilesRT,
      cutoutCombined: this._cutoutParticlesCombinedRT,
      tokens: this._tokensRT,
      tiles: this._tilesRT ?? this._tilesVisibleRT,
      visibleTiles: this._tilesVisibleRT,
      soft: !!this._baseParticlesSoft,
    };
  }

  /**
   * Declare whether a pipeline currently has active consumers. When inactive, its base and derived RTs are released to reduce VRAM pressure.
   * @param {"particles"|"filters"} kind
   * @param {boolean} active
   */
  setKindActive(kind, active) {
    if (kind !== "particles" && kind !== "filters") return;

    const next = !!active;
    const prev = !!this._kindActive[kind];
    if (prev === next) return;

    this._kindActive[kind] = next;

    if (!next) {
      if (kind === "particles") {
        destroyRenderTextureDeferred(this._baseParticlesRT);
        this._baseParticlesRT = null;
        this._baseParticlesSoft = false;

        for (const key of ["_cutoutParticlesTokensRT", "_cutoutParticlesTilesRT", "_cutoutParticlesCombinedRT"]) {
          destroyRenderTextureDeferred(this[key]);
          this[key] = null;
        }
      } else {
        try {
          this._baseFiltersRT?.destroy(true);
        } catch (err) {
          logger.debug("FXMaster:", err);
        }
        this._baseFiltersRT = null;
        this._baseFiltersSoft = false;

        for (const key of ["_cutoutFiltersTokensRT", "_cutoutFiltersTilesRT", "_cutoutFiltersCombinedRT"]) {
          try {
            this[key]?.destroy(true);
          } catch (err) {
            logger.debug("FXMaster:", err);
          }
          this[key] = null;
        }
      }

      /**
       * Shared coverage RenderTextures may still be required by region-level consumers even when the scene-level pipeline is inactive.
       */
      const needTokens = this._belowTokensNeeded.particles || this._belowTokensNeeded.filters;
      const needTiles = this._belowTilesNeeded.particles || this._belowTilesNeeded.filters;

      if (!needTokens && this._tokensRT) {
        destroyRenderTextureDeferred(this._tokensRT);
        this._tokensRT = null;
      }

      if (!needTiles) {
        for (const key of ["_tilesRT", "_tilesFiltersRT", "_tilesVisibleRT"]) {
          if (!this[key]) continue;
          destroyRenderTextureDeferred(this[key]);
          this[key] = null;
        }
      }

      return;
    }

    this.refresh(kind);
  }

  _scheduleDeferredBelowObjectCoverageRefresh() {
    if (this._deferredBelowObjectRefreshActive) return;
    this._deferredBelowObjectRefreshSerial = (this._deferredBelowObjectRefreshSerial | 0) + 1;
    const serial = this._deferredBelowObjectRefreshSerial;

    this._deferredBelowObjectRefreshActive = true;
    const run = async () => {
      try {
        for (let i = 0; i < 4; i += 1) {
          await new Promise((resolve) => requestAnimationFrame(resolve));
          if (serial !== this._deferredBelowObjectRefreshSerial) return;
          try {
            const synced = syncCanvasLiveLevelSurfaceState();
            if (synced?.ready !== true) continue;
            invalidateUpperLevelCoverageCache();
            this.refreshTokensSync({ presyncedDynamicCoverage: true });
          } catch (err) {
            logger.debug("FXMaster:", err);
          }
        }
      } finally {
        this._deferredBelowObjectRefreshActive = false;
      }
    };

    void run();
  }

  /**
   * Declare whether a pipeline needs "below tokens" artifacts (cutouts + tokens-only silhouettes).
   *
   * This overload accepts an optional `source` to allow multiple subsystems (scene vs regions) to contribute requirements without clobbering each other.
   *
   * @param {"particles"|"filters"} kind
   * @param {boolean} needed
   * @param {string} [source="scene"]
   */
  setBelowTokensNeeded(kind, needed, source = "scene") {
    if (kind !== "particles" && kind !== "filters") return;

    const src = source ?? "scene";
    const map = this._belowTokensSources?.[kind] ?? (this._belowTokensSources[kind] = new Map());
    map.set(String(src), !!needed);

    const next = [...map.values()].some(Boolean);
    const prev = !!this._belowTokensNeeded[kind];
    if (prev === next) return;

    this._belowTokensNeeded[kind] = next;

    if (!next) {
      for (const key of kind === "particles"
        ? ["_cutoutParticlesTokensRT", "_cutoutParticlesCombinedRT"]
        : ["_cutoutFiltersTokensRT", "_cutoutFiltersCombinedRT"]) {
        destroyRenderTextureDeferred(this[key]);
        this[key] = null;
      }

      const needTokens = this._belowTokensNeeded.particles || this._belowTokensNeeded.filters;
      if (!needTokens && this._tokensRT) {
        destroyRenderTextureDeferred(this._tokensRT);
        this._tokensRT = null;
      }

      return;
    }

    try {
      this.refreshTokensSync?.();
    } catch (err) {
      logger.debug("FXMaster:", err);
    }

    this._scheduleDeferredBelowObjectCoverageRefresh();

    if (this._kindActive[kind]) this.refresh(kind);
  }

  /**
   * Declare whether a pipeline needs "below tiles" artifacts (cutouts built from tile silhouettes).
   *
   * This overload accepts an optional `source` to allow multiple subsystems (scene vs regions) to contribute requirements without clobbering each other.
   *
   * @param {"particles"|"filters"} kind
   * @param {boolean} needed
   * @param {string} [source="scene"]
   */
  setBelowTilesNeeded(kind, needed, source = "scene") {
    if (kind !== "particles" && kind !== "filters") return;

    const src = source ?? "scene";
    const map = this._belowTilesSources?.[kind] ?? (this._belowTilesSources[kind] = new Map());
    map.set(String(src), !!needed);

    const next = [...map.values()].some(Boolean);
    const prev = !!this._belowTilesNeeded[kind];
    if (prev === next) return;

    this._belowTilesNeeded[kind] = next;

    if (!next) {
      for (const key of kind === "particles"
        ? ["_cutoutParticlesTilesRT", "_cutoutParticlesCombinedRT"]
        : ["_cutoutFiltersTilesRT", "_cutoutFiltersCombinedRT"]) {
        destroyRenderTextureDeferred(this[key]);
        this[key] = null;
      }

      if (kind === "particles") this._destroySharedCoverageTexture("_tilesRT");
      else this._destroySharedCoverageTexture("_tilesFiltersRT");

      const needTiles = this._belowTilesNeeded.particles || this._belowTilesNeeded.filters;
      if (!needTiles) this._destroySharedCoverageTexture("_tilesVisibleRT");

      return;
    }

    try {
      this.refreshTokensSync?.();
    } catch (err) {
      logger.debug("FXMaster:", err);
    }

    this._scheduleDeferredBelowObjectCoverageRefresh();

    if (this._kindActive[kind]) this.refresh(kind);
  }

  /**
   * Return an owned scene cutout matching a validated stack base and current coverage. The returned texture remains scene-owned and must not be retained as a stack-cache allocation.
   * @param {"particles"|"filters"} kind
   * @param {PIXI.RenderTexture|null} base
   * @param {boolean} belowTokens
   * @param {boolean} belowTiles
   * @param {PIXI.RenderTexture|null} tiles
   * @returns {PIXI.RenderTexture|null}
   * @private
   */
  _getReusableSceneCutout(kind, base, belowTokens, belowTiles, tiles) {
    if ((!belowTokens && !belowTiles) || !this._kindActive?.[kind]) return null;
    const suffix = kind === "filters" ? "Filters" : "Particles";
    const type = belowTokens && belowTiles ? "Combined" : belowTokens ? "Tokens" : "Tiles";
    const field = `_cutout${suffix}${type}RT`;
    const sourceBase = this[`_base${suffix}RT`];
    const output = this[field];
    const prior = this._cutoutContentStates?.get(field);
    const baseKey = base?.__fxmasterSceneAllowMaskCacheKey;
    const coverageKey = this._sharedCoverageRefreshFrameKey;
    if (
      !baseKey ||
      !coverageKey ||
      sourceBase?.__fxmasterSceneAllowMaskCacheKey !== baseKey ||
      prior?.base !== sourceBase ||
      prior?.output !== output ||
      prior?.key !== `${baseKey}|${coverageKey}|${this._sharedCoverageContentRevision ?? 0}`
    )
      return null;

    const sources = belowTokens && belowTiles ? [this._tokensRT, tiles] : [belowTokens ? this._tokensRT : tiles];
    if (
      prior.sources?.length !== sources.length ||
      sources.some(
        (source, index) =>
          !source || source.destroyed || source.baseTexture?.destroyed || source !== prior.sources[index],
      )
    )
      return null;

    for (const texture of [base, sourceBase, output]) {
      if (
        !renderTextureMatches(texture, base.width, base.height, base.resolution || 1) ||
        texture.valid !== true ||
        texture.baseTexture?.valid !== true ||
        getMaskRenderTextureWorldAtlas(texture) ||
        texture.rotate ||
        texture.trim ||
        texture.frame?.x !== 0 ||
        texture.frame?.y !== 0 ||
        texture.frame?.width !== texture.width ||
        texture.frame?.height !== texture.height ||
        texture.orig?.x !== 0 ||
        texture.orig?.y !== 0 ||
        texture.orig?.width !== texture.width ||
        texture.orig?.height !== texture.height ||
        texture.baseTexture?.width !== texture.width ||
        texture.baseTexture?.height !== texture.height ||
        texture.baseTexture?.resolution !== (base.resolution || 1)
      )
        return null;
    }
    if (
      output.baseTexture.scaleMode !== PIXI.SCALE_MODES.LINEAR ||
      output.baseTexture.alphaMode !== base.baseTexture.alphaMode ||
      output.baseTexture.format !== base.baseTexture.format ||
      output.baseTexture.type !== base.baseTexture.type
    )
      return null;
    return output;
  }

  /**
   * Collect suppression inputs for an ordered stack mask.
   *
   * @param {Array<object>} operators
   * @param {"particles"|"filters"} kind
   * @param {object} context
   * @returns {{weatherRegions:Array<object>,suppressionRegions:Array<object>,soft:boolean}}
   */
  _collectStackSuppressionInputs(operators, kind, context) {
    return collectSuppressionInputsForOperatorRows(operators, kind, context);
  }

  /**
   * Build or reuse the allow texture for an ordered stack mask.
   *
   * @param {object} options
   * @returns {PIXI.RenderTexture|null}
   */
  _buildStackSceneAllowMask(options) {
    return buildSceneAllowMaskRT(options);
  }

  /**
   * Retrieve a stack-row-specific mask bundle using only the supplied suppression operators.
   *
   * @param {"particles"|"filters"} kind
   * @param {Array<{row?: object, region?: PlaceableObject}>} operators
   * @param {{ belowTokens?: boolean, belowTiles?: boolean, preparedCoverageKey?: string|null, presyncedCoreState?: boolean }} [options]
   * @returns {{base: PIXI.RenderTexture|null, cutout: PIXI.RenderTexture|null, cutoutTokens: PIXI.RenderTexture|null, cutoutTiles: PIXI.RenderTexture|null, cutoutCombined: PIXI.RenderTexture|null, tokens: PIXI.RenderTexture|null, tiles: PIXI.RenderTexture|null, visibleTiles: PIXI.RenderTexture|null, soft: boolean}}
   */
  getMasksForSuppressionOperators(
    kind = "particles",
    operators = [],
    { belowTokens = false, belowTiles = false, preparedCoverageKey = null, presyncedCoreState = false } = {},
  ) {
    const normalizedKind = kind === "filters" ? "filters" : "particles";
    const useTokens = !!belowTokens;
    const useTiles = !!belowTiles;
    const operatorKey = (operators ?? [])
      .map((entry) => entry?.row?.uid ?? entry?.region?.document?.uuid ?? entry?.region?.document?.id ?? "")
      .filter(Boolean)
      .join(",");
    const { cssW, cssH } = getCssViewportMetrics();
    const res = safeMaskResolutionForCssArea(cssW, cssH, 1);
    const key = [
      canvas?.scene?.id ?? "scene",
      normalizedKind,
      operatorKey || "none",
      useTokens ? 1 : 0,
      useTiles ? 1 : 0,
      Number(cssW || 0).toFixed(3),
      Number(cssH || 0).toFixed(3),
      Number(res || 1).toFixed(4),
    ].join("|");

    let entry = this._stackMaskCache.get(key) ?? null;
    if (!entry) {
      entry = {
        base: null,
        cutoutTokens: null,
        cutoutTiles: null,
        cutoutCombined: null,
        cutoutContentKey: null,
        soft: false,
        lastUsed: 0,
      };
      this._stackMaskCache.set(key, entry);
    }

    const context = createSuppressionRefreshContext({ presyncedLiveLevelState: presyncedCoreState });
    const { weatherRegions, suppressionRegions, soft } = this._collectStackSuppressionInputs(
      operators,
      normalizedKind,
      context,
    );
    entry.base = this._buildStackSceneAllowMask({
      weatherRegions,
      suppressionRegions,
      reuseRT: entry.base,
      copySources: this._getSceneAllowMaskCopySources(),
    });
    entry.soft = !!soft;

    const coverageNeedsTokens = useTokens || this._belowTokensNeeded.particles || this._belowTokensNeeded.filters;
    const coverageNeedsTiles = useTiles || this._belowTilesNeeded.particles || this._belowTilesNeeded.filters;
    if (coverageNeedsTokens || coverageNeedsTiles) {
      this._ensureSharedCoverageTextures({
        needTokens: coverageNeedsTokens,
        needTiles: coverageNeedsTiles,
        preparedCoverageKey,
        presyncedCoreState,
      });
    }
    const tilesRT =
      normalizedKind === "filters"
        ? this._tilesFiltersRT ?? this._tilesVisibleRT
        : this._tilesRT ?? this._tilesVisibleRT;

    const destroyEntryTexture = (key) => {
      const texture = entry[key] ?? null;
      if (!texture) return;
      try {
        texture.destroy(true);
      } catch (err) {
        logger.debug("FXMaster:", err);
      }
      entry[key] = null;
    };
    const cutoutTextureValid = (texture) => {
      if (!texture || texture.destroyed || texture.baseTexture?.destroyed || !entry.base) return false;
      return (
        Math.abs(Number(texture.width ?? 0) - Number(entry.base.width ?? 0)) <= 0.001 &&
        Math.abs(Number(texture.height ?? 0) - Number(entry.base.height ?? 0)) <= 0.001 &&
        Math.abs(Number(texture.resolution || 1) - Number(entry.base.resolution || 1)) <= 0.0001
      );
    };

    const baseContentKey = String(entry.base?.__fxmasterSceneAllowMaskCacheKey ?? "");
    const coverageContentKey = [
      String(this._sharedCoverageRefreshFrameKey ?? ""),
      Number(this._sharedCoverageContentRevision || 0),
    ].join(":");
    const tileCoverageKind =
      tilesRT === this._tilesFiltersRT ? "filters" : tilesRT === this._tilesRT ? "particles" : "visible";
    const cutoutContentKey =
      entry.base && baseContentKey && coverageContentKey
        ? [
            normalizedKind,
            useTokens ? 1 : 0,
            useTiles ? 1 : 0,
            tileCoverageKind,
            baseContentKey,
            coverageContentKey,
          ].join("|")
        : null;
    const contentChanged = !cutoutContentKey || entry.cutoutContentKey !== cutoutContentKey;
    const sceneCutout = this._getReusableSceneCutout(normalizedKind, entry.base, useTokens, useTiles, tilesRT);

    if (!sceneCutout) {
      if (entry.base && useTokens && useTiles && this._tokensRT && tilesRT) {
        destroyEntryTexture("cutoutTokens");
        destroyEntryTexture("cutoutTiles");
        if (contentChanged || !cutoutTextureValid(entry.cutoutCombined)) {
          entry.cutoutCombined = rebuildCutoutFromBase(entry.base, [this._tokensRT, tilesRT], entry.cutoutCombined);
        }
      } else if (entry.base && useTokens && this._tokensRT) {
        destroyEntryTexture("cutoutTiles");
        destroyEntryTexture("cutoutCombined");
        if (contentChanged || !cutoutTextureValid(entry.cutoutTokens)) {
          entry.cutoutTokens = rebuildCutoutFromBase(entry.base, this._tokensRT, entry.cutoutTokens);
        }
      } else if (entry.base && useTiles && tilesRT) {
        destroyEntryTexture("cutoutTokens");
        destroyEntryTexture("cutoutCombined");
        if (contentChanged || !cutoutTextureValid(entry.cutoutTiles)) {
          entry.cutoutTiles = rebuildCutoutFromBase(entry.base, tilesRT, entry.cutoutTiles);
        }
      } else {
        destroyEntryTexture("cutoutTokens");
        destroyEntryTexture("cutoutTiles");
        destroyEntryTexture("cutoutCombined");
      }
    }

    if (!sceneCutout) entry.cutoutContentKey = cutoutContentKey;

    entry.lastUsed = globalThis.performance?.now?.() ?? Date.now();
    this._trimStackMaskCache();

    return {
      base: entry.base,
      cutout: sceneCutout ? (useTokens && !useTiles ? sceneCutout : null) : entry.cutoutTokens,
      cutoutTokens: sceneCutout ? (useTokens && !useTiles ? sceneCutout : null) : entry.cutoutTokens,
      cutoutTiles: sceneCutout ? (useTiles && !useTokens ? sceneCutout : null) : entry.cutoutTiles,
      cutoutCombined: sceneCutout ? (useTokens && useTiles ? sceneCutout : null) : entry.cutoutCombined,
      tokens: useTokens ? this._tokensRT : null,
      tiles: useTiles ? tilesRT : null,
      visibleTiles: useTiles ? this._tilesVisibleRT : null,
      soft: entry.soft,
    };
  }

  /**
   * Trim cached stack-row mask bundles.
   *
   * @returns {void}
   * @private
   */
  _trimStackMaskCache() {
    const maxEntries = 16;
    if (!(this._stackMaskCache instanceof Map) || this._stackMaskCache.size <= maxEntries) return;

    const victims = [...this._stackMaskCache.entries()]
      .sort((a, b) => (a[1]?.lastUsed ?? 0) - (b[1]?.lastUsed ?? 0))
      .slice(0, Math.max(0, this._stackMaskCache.size - maxEntries));

    for (const [key, entry] of victims) {
      for (const rt of [entry?.base, entry?.cutoutTokens, entry?.cutoutTiles, entry?.cutoutCombined]) {
        try {
          rt?.destroy?.(true);
        } catch (err) {
          logger.debug("FXMaster:", err);
        }
      }
      this._stackMaskCache.delete(key);
    }
  }

  /**
   * Schedule a mask refresh on the next animation frame.
   * @param {"particles"|"filters"|"all"} [kind="all"]
   */
  refresh(kind = "all") {
    if (kind === "all") {
      this._pendingKinds.add("particles");
      this._pendingKinds.add("filters");
    } else if (kind === "particles" || kind === "filters") {
      this._pendingKinds.add(kind);
    } else {
      return;
    }
    clearPersistentUpperSurfaceObjectsCache();
    this._scheduleRefresh();
  }

  /**
   * Force an immediate, synchronous refresh of masks.
   *
   * @param {"particles"|"filters"|"all"} [kind="all"]
   * @param {{ presyncedLiveLevelState?: boolean, retainPreservationView?: boolean }} [options]
   */
  refreshSync(kind = "all", { presyncedLiveLevelState = false, retainPreservationView = false } = {}) {
    clearPersistentUpperSurfaceObjectsCache(kind === "particles" && presyncedLiveLevelState && retainPreservationView);
    try {
      this._scheduleRefresh?.cancel?.();
    } catch (err) {
      logger.debug("FXMaster:", err);
    }

    const kinds = kind === "all" ? ["particles", "filters"] : [kind];
    this._refreshImpl(kinds, { presyncedLiveLevelState });
  }

  /**
   * Refresh derived cutouts only when their base, coverage, or output changes.
   * @param {"particles"|"filters"} kind
   * @returns {void}
   * @private
   */
  _refreshKindCutouts(kind) {
    const suffix = kind === "filters" ? "Filters" : "Particles";
    const base = this[`_base${suffix}RT`];
    const tiles = (kind === "filters" ? this._tilesFiltersRT : this._tilesRT) ?? this._tilesVisibleRT;
    const tokens = this._belowTokensNeeded[kind] ? this._tokensRT : null;
    const tileCoverage = this._belowTilesNeeded[kind] ? tiles : null;
    const states = (this._cutoutContentStates ??= new Map());

    const baseKey = base?.__fxmasterSceneAllowMaskCacheKey;
    const coverageKey = this._sharedCoverageRefreshFrameKey;
    const contentKey =
      baseKey && coverageKey ? `${baseKey}|${coverageKey}|${this._sharedCoverageContentRevision ?? 0}` : null;
    const refresh = (type, sources, build) => {
      const field = `_cutout${suffix}${type}RT`;
      const output = this[field];
      if (!this._kindActive[kind] || !base || sources.some((source) => !source)) {
        if (output) destroyRenderTextureDeferred(output);
        this[field] = null;
        states.delete(field);
        return;
      }
      const prior = states.get(field);
      if (
        contentKey &&
        prior?.key === contentKey &&
        prior.base === base &&
        prior.output === output &&
        sources.every(
          (source, i) => source === prior.sources[i] && !source.destroyed && !source.baseTexture?.destroyed,
        ) &&
        renderTextureMatches(output, base.width, base.height, base.resolution || 1)
      ) {
        return;
      }
      this[field] = build(output);

      states.set(field, { key: contentKey, base, sources, output: this[field] });
    };
    refresh("Tokens", [tokens], (output) => rebuildCutoutFromBase(base, tokens, output));
    refresh("Tiles", [tileCoverage], (output) => rebuildCutoutFromBase(base, tileCoverage, output));
    refresh("Combined", [tokens, tileCoverage], (output) =>
      rebuildCombinedCutoutFromBase(base, tokens, tileCoverage, output, {
        tokensCutoutRT: this[`_cutout${suffix}TokensRT`],
        tilesCutoutRT: this[`_cutout${suffix}TilesRT`],
      }),
    );
  }

  /**
   * Return owned masks that can supply an identical suppression result.
   * @returns {PIXI.RenderTexture[]}
   * @private
   */
  _getSceneAllowMaskCopySources() {
    return [
      this._baseParticlesRT,
      this._baseFiltersRT,
      ...Array.from(this._stackMaskCache?.values() ?? [], (entry) => entry.base),
    ].filter(Boolean);
  }

  /**
   * Reuse validated coverage during one synchronous effects update.
   * @param {Function} callback
   * @param {{ presyncedCoreState?: boolean }} [options]
   * @returns {*}
   */
  withCoverageRefresh(callback, { presyncedCoreState = false } = {}) {
    const previous = this._coverageRefreshContext;
    this._coverageRefreshContext = { presyncedCoreState, key: null };
    try {
      return callback();
    } finally {
      this._coverageRefreshContext = previous;
    }
  }

  /** Return whether the current synchronous update has prepared shared coverage. */
  hasPreparedCoverageRefresh() {
    return !!this._coverageRefreshContext?.key;
  }

  /** Return whether participating dynamic rings have advanced since shared token coverage was validated. */
  hasAnimatedTokenCoverageChange() {
    const previous = this._sharedCoverageTokenAnimationFrame;
    const current = canvas?.app?.ticker?.lastTime;
    return !!this._tokensRT && Number.isFinite(previous) && Number.isFinite(current) && previous !== current;
  }

  /** Return whether the current prepared screen-space update can validate advanced rings after synchronization. */
  canDeferAnimatedTokenCoverageRefresh() {
    return (
      this._coverageRefreshContext?.presyncedCoreState === true &&
      this.hasAnimatedTokenCoverageChange() &&
      !this.usesWorldAtlasCoverage()
    );
  }

  /**
   * Synchronously validate shared coverage and derived cutouts without rebuilding base allow masks.
   *
   * This is intended for sub-pixel camera translation updates and token/tile motion, where rebuilding suppression geometry would be wasted work but stale coverage silhouettes would cause visible sliding or jitter in below-object masks.
   *
   * @param {{ presyncedDynamicCoverage?: boolean, presyncedCoreState?: boolean, force?: boolean, coverageSignatures?:{tokens?:string|null,tiles?:string|null,includeOffscreen:boolean}|null }} [options] Fresh signatures may be shared only within the calling synchronous request.
   * @returns {object|undefined} Coverage result, including the key prepared for a synchronous render pass.
   */
  refreshTokensSync({
    presyncedDynamicCoverage = false,
    presyncedCoreState = this._coverageRefreshContext?.presyncedCoreState === true,
    force = false,
    coverageSignatures = null,
  } = {}) {
    if (!canvas?.ready) return;

    const needTokens = this._belowTokensNeeded.particles || this._belowTokensNeeded.filters;
    const needTiles = this._belowTilesNeeded.particles || this._belowTilesNeeded.filters;

    if (!needTokens && !needTiles) {
      return this._ensureSharedCoverageTextures({ needTokens, needTiles, force });
    }

    const coverage = this._ensureSharedCoverageTextures({
      needTokens,
      needTiles,
      force,
      presyncedDynamicCoverage,
      presyncedCoreState,
      coverageSignatures,
      preparedCoverageKey: this._coverageRefreshContext?.key ?? null,
    });
    if (this._coverageRefreshContext) this._coverageRefreshContext.key = coverage?.key ?? null;

    this._refreshKindCutouts("particles");
    this._refreshKindCutouts("filters");
    return coverage;
  }

  /**
   * Internal implementation of the mask refresh pipeline.
   *
   * @param {Array<"particles"|"filters">} kinds
   * @param {{ presyncedLiveLevelState?: boolean }} [options]
   * @private
   */
  _refreshImpl(kinds = ["particles", "filters"], { presyncedLiveLevelState = false } = {}) {
    if (!canvas?.ready) return;

    const regions = getRegionEffectPlaceablesForCurrentView(canvas?.scene ?? null);
    const suppressionContext = createSuppressionRefreshContext({ presyncedLiveLevelState });
    const activeSuppressionKinds = [];
    if (kinds.includes("particles") && this._kindActive.particles) activeSuppressionKinds.push("particles");
    if (kinds.includes("filters") && this._kindActive.filters) activeSuppressionKinds.push("filters");
    let suppressionInputsByKind = null;
    const getSuppressionInputsByKind = () => {
      suppressionInputsByKind ??= collectSuppressionInputsForKinds(regions, activeSuppressionKinds, suppressionContext);
      return suppressionInputsByKind;
    };

    if (kinds.includes("particles")) {
      if (!this._kindActive.particles) {
        destroyRenderTextureDeferred(this._baseParticlesRT);
        this._baseParticlesRT = null;
        this._baseParticlesSoft = false;

        for (const key of ["_cutoutParticlesTokensRT", "_cutoutParticlesTilesRT", "_cutoutParticlesCombinedRT"]) {
          destroyRenderTextureDeferred(this[key]);
          this[key] = null;
        }
      } else {
        const { weatherRegions, suppressionRegions, soft } = getSuppressionInputsByKind().particles;
        this._baseParticlesRT = buildSceneAllowMaskRT({
          weatherRegions,
          suppressionRegions,
          reuseRT: this._baseParticlesRT,
          copySources: this._getSceneAllowMaskCopySources(),
        });
        this._baseParticlesSoft = soft;
      }
    }

    if (kinds.includes("filters")) {
      if (!this._kindActive.filters) {
        try {
          this._baseFiltersRT?.destroy(true);
        } catch (err) {
          logger.debug("FXMaster:", err);
        }
        this._baseFiltersRT = null;
        this._baseFiltersSoft = false;

        for (const key of ["_cutoutFiltersTokensRT", "_cutoutFiltersTilesRT", "_cutoutFiltersCombinedRT"]) {
          try {
            this[key]?.destroy(true);
          } catch (err) {
            logger.debug("FXMaster:", err);
          }
          this[key] = null;
        }
      } else {
        const { weatherRegions, suppressionRegions, soft } = getSuppressionInputsByKind().filters;
        this._baseFiltersRT = buildSceneAllowMaskRT({
          weatherRegions,
          suppressionRegions,
          reuseRT: this._baseFiltersRT,
          copySources: this._getSceneAllowMaskCopySources(),
        });
        this._baseFiltersSoft = soft;
      }
    }

    /**
     * Shared coverage RenderTextures are maintained only when at least one active consumer requires them.
     */
    const needTokens = this._belowTokensNeeded.particles || this._belowTokensNeeded.filters;
    const needTiles = this._belowTilesNeeded.particles || this._belowTilesNeeded.filters;

    const coverage = this._ensureSharedCoverageTextures({
      needTokens,
      needTiles,
      presyncedCoreState: presyncedLiveLevelState,
      preparedCoverageKey: this._coverageRefreshContext?.key ?? null,
    });
    if (this._coverageRefreshContext) this._coverageRefreshContext.key = coverage?.key ?? null;

    for (const kind of kinds) this._refreshKindCutouts(kind);
  }

  /**
   * Destroy and clear all derived masks (cutouts and shared coverage RTs), but leave base allow masks untouched.
   * @private
   */
  _cleanupArtifacts() {
    this._screenTileView = null;
    this._sharedCoverageSourceMask = null;
    this._sharedCoverageTokenContentKey = null;
    this._sharedCoverageTokenAnimationFrame = null;
    this._lastSharedCoverageTokenAnimationFrame = null;
    this._sharedCoverageTileContentKey = null;
    this._sharedCoverageParticleTilesContentKey = null;
    this._sharedCoverageFilterTilesContentKey = null;
    this._cutoutContentStates?.clear();
    for (const key of [
      "_cutoutParticlesTokensRT",
      "_cutoutParticlesTilesRT",
      "_cutoutParticlesCombinedRT",
      "_cutoutFiltersTokensRT",
      "_cutoutFiltersTilesRT",
      "_cutoutFiltersCombinedRT",
      "_tokensRT",
      "_tilesRT",
      "_tilesFiltersRT",
      "_tilesVisibleRT",
    ]) {
      if (!this[key]) continue;
      try {
        this[key].destroy(true);
      } catch (err) {
        logger.debug("FXMaster:", err);
      }
      this[key] = null;
    }
    this._sharedCoverageRefreshFrameKey = null;
    this._sharedCoverageTileRestrictions = null;
  }

  /**
   * Fully clear the manager:
   * - Cancels any pending refresh
   * - Destroys and nulls out base and derived render textures
   */
  clear() {
    try {
      this._scheduleRefresh?.cancel?.();
    } catch (err) {
      logger.debug("FXMaster:", err);
    }

    const destroyRT = (key) => {
      const rt = this[key];
      if (!rt) return;
      try {
        rt.destroy(true);
      } catch (err) {
        logger.debug("FXMaster:", err);
      }
      this[key] = null;
    };

    destroyRT("_baseParticlesRT");
    destroyRT("_baseFiltersRT");
    _suppressionSurfaceContent.clear();
    clearPersistentUpperSurfaceObjectsCache();
    this._baseParticlesSoft = false;
    this._baseFiltersSoft = false;
    try {
      clearSceneSuppressionSoftMaskCache();
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
    if (this._stackMaskCache instanceof Map) {
      for (const entry of this._stackMaskCache.values()) {
        for (const rt of [entry?.base, entry?.cutoutTokens, entry?.cutoutTiles, entry?.cutoutCombined]) {
          try {
            rt?.destroy?.(true);
          } catch (err) {
            logger.debug("FXMaster:", err);
          }
        }
      }
      this._stackMaskCache.clear();
    }
    this._cleanupArtifacts();
  }

  /**
   * Return whether a live suppression behavior can affect the current view.
   *
   * @param {"particles"|"filters"} kind
   * @returns {boolean}
   */
  hasSuppressionRegions(kind = "particles") {
    const normalizedKind = kind === "filters" ? "filters" : "particles";
    const regions = getRegionEffectPlaceablesForCurrentView(canvas?.scene ?? null);
    return regions.some((region) => regionPassesSuppressionGate(region, normalizedKind));
  }

  /**
   * Return whether active suppression Regions for a pipeline can affect at least one of the supplied scene-effect Level ids.
   *
   * Empty or missing selections mean the scene effect applies to all Levels, so this falls back to the broader suppression-presence test. The check is used by hot camera-move paths to avoid rebuilding scene-level allow masks for a Region whose assigned Level cannot suppress any currently active scene particle/filter Level.
   *
   * @param {"particles"|"filters"} [kind="particles"]
   * @param {Set<string>|string[]|null|undefined} [selectedLevelIds=null]
   * @returns {boolean}
   */
  hasSuppressionRegionsForLevelSelection(kind = "particles", selectedLevelIds = null) {
    const normalizedKind = kind === "filters" ? "filters" : "particles";
    const selected = selectedLevelIds instanceof Set ? selectedLevelIds : new Set(selectedLevelIds ?? []);
    if (!selected.size) return this.hasSuppressionRegions(normalizedKind);

    const regions = getRegionEffectPlaceablesForCurrentView(canvas?.scene ?? null);
    let context = null;

    for (const region of regions ?? []) {
      if (!regionPassesSuppressionGate(region, normalizedKind)) continue;
      const doc = region.document;
      context ??= createSuppressionRefreshContext();
      const regionLevels = getSuppressionAssignedLevelIds(doc, context);
      if (!regionLevels?.size) return true;

      const targetLevel = resolveSuppressionRegionTargetLevel(doc, context);
      const allowedLevelIds = getSuppressionAllowedLevelIds(doc, targetLevel, context);
      for (const levelId of allowedLevelIds) {
        if (selected.has(String(levelId))) return true;
      }
    }

    return false;
  }
}

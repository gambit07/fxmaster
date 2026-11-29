import { getRenderedHoverFadeState, getRenderedOcclusionState } from "./native-render-state.js";
import {
  displayObjectHasVisiblePixels as _fxmDisplayObjectContributesVisiblePixels,
  resolveLiveSurfaceDisplayObject as _fxmResolveLiveSurfaceDisplayObject,
  getTokenCenterPoint as getTokenCenterPointForLevelSurfaceReveal,
  getTokenCenterPoint as getLiveLevelSurfaceTokenCenter,
  resolveTilePlaceable as resolveTilePlaceableFromLevelSurfaceCandidate,
} from "./canvas-helpers.js";
/**
 * FXMaster: Version Compatibility Helpers
 *
 * Centralises Foundry version differences around flag update operators. V13 uses legacy "-=key" / "==key" update syntax, while V14+ prefers explicit DataFieldOperator instances.
 */

import { ALL_LEVELS_SELECTION, packageId } from "../constants.js";
import { logger } from "../logger.js";
import { localTransformChainKey, textureContentKey } from "./render-state.js";
import { getCssViewportMetrics, snappedStageMatrix } from "./viewport.js";
import { applyRegionBehaviorsToOverheadLevels } from "../settings-access.js";
import {
  fxmCollectionValues,
  fxmGetPrimaryLevelTextureMeshes,
  fxmGetPrimaryTileMeshes,
  fxmGetDocumentElevationWindow,
  fxmGetDocumentLevelIds,
  fxmDocumentIncludedInLevel,
  fxmDocumentLocatedInLevel,
  fxmDocumentId,
  fxmGetLevelConfiguredImagePaths,
  fxmGetLevelTexturePlan,
  fxmClearLevelTexturePlanCache,
  fxmGetSceneLevelById,
  fxmGetSceneLevels as fxmGetSceneLevelsPublic,
  fxmGetSceneSurfaces,
  fxmReadDocumentSnapshotValue,
  fxmLevelBottom as _fxmLevelBottom,
  fxmLevelIsAbove,
  fxmLevelTop as _fxmLevelTop,
  fxmResolveLevelIdsFromConfiguredSources,
  fxmCollectComparableSourcePaths,
  fxmLinkedPlaceableFromDisplayObject,
  fxmSceneHasSurfaces,
} from "./foundry-public.js";

/**
 * Check whether a key name is one of Foundry's legacy special keys.
 * @param {string} key
 * @returns {boolean}
 */
export function isLegacyOperatorKey(key) {
  return typeof key === "string" && (key.startsWith("-=") || key.startsWith("=="));
}

/**
 * Module-scoped cache for the V14+ ForcedDeletion operator singleton.
 * @type {foundry.data.operators.ForcedDeletion|null|undefined}
 */
let _cachedForcedDeletion;

/**
 * Get a V14+ ForcedDeletion operator instance.
 *
 * Prefers Foundry DataFieldOperator APIs when available.
 *
 * @returns {foundry.data.operators.ForcedDeletion|null}
 */
export function getForcedDeletionOperator() {
  const ForcedDeletion = foundry?.data?.operators?.ForcedDeletion;
  if (!ForcedDeletion) return null;

  if (_cachedForcedDeletion !== undefined) return _cachedForcedDeletion;

  if (typeof ForcedDeletion.create === "function") {
    _cachedForcedDeletion = ForcedDeletion.create();
    return _cachedForcedDeletion;
  }
  try {
    _cachedForcedDeletion = new ForcedDeletion();
    return _cachedForcedDeletion;
  } catch {
    _cachedForcedDeletion = null;
    return null;
  }
}

/**
 * Module-scoped reference to the V14+ ForcedReplacement factory.
 * @type {Function|null|undefined}
 */
let _cachedReplacementFactory;

const CANVAS_PAN_AFTER_HOOK_KEY = "__fxmasterCanvasPanAfterHook";
const CANVAS_PAN_AFTER_CALLBACKS_KEY = "__fxmasterCanvasPanAfterCallbacks";
const CANVAS_PAN_AFTER_ORIGINAL_KEY = "__fxmasterOriginalPan";

let canvasPanAfterHookInstalled = false;
const canvasPanAfterCallbacks = new Set();

/**
 * Register a callback after camera pan processing.
 * @param {Function} callback
 * @returns {boolean}
 */
export function installCanvasPanAfterHook(callback) {
  const CanvasClass = globalThis.foundry?.canvas?.Canvas;
  const proto = CanvasClass?.prototype ?? null;
  const currentPan = proto?.pan;

  if (currentPan?.[CANVAS_PAN_AFTER_HOOK_KEY] === true) {
    const callbacks = currentPan[CANVAS_PAN_AFTER_CALLBACKS_KEY];
    if (typeof callback === "function" && callbacks instanceof Set) callbacks.add(callback);
    if (callbacks instanceof Set) {
      canvasPanAfterHookInstalled = true;
      return true;
    }
  }

  if (typeof callback === "function") canvasPanAfterCallbacks.add(callback);
  if (canvasPanAfterHookInstalled) return true;
  if (typeof currentPan !== "function") return false;

  const hasFxmasterWrapper = currentPan?.[CANVAS_PAN_AFTER_HOOK_KEY] === true;
  const storedOriginal = currentPan?.[CANVAS_PAN_AFTER_ORIGINAL_KEY];
  const originalPan = hasFxmasterWrapper && typeof storedOriginal === "function" ? storedOriginal : currentPan;

  const wrappedPan = function fxmasterCanvasPanAfterHook(...args) {
    let result;
    try {
      result = originalPan.apply(this, args);
    } finally {
      for (const cb of canvasPanAfterCallbacks) {
        try {
          cb(this, args);
        } catch (err) {
          logger.debug("FXMaster:", err);
        }
      }
    }
    return result;
  };

  wrappedPan[CANVAS_PAN_AFTER_HOOK_KEY] = true;
  wrappedPan[CANVAS_PAN_AFTER_CALLBACKS_KEY] = canvasPanAfterCallbacks;
  wrappedPan[CANVAS_PAN_AFTER_ORIGINAL_KEY] = originalPan;
  proto.pan = wrappedPan;
  canvasPanAfterHookInstalled = true;
  return true;
}

/**
 * Dispatch the current pointer position through the active event path.
 * @returns {boolean}
 */
export function dispatchCanvasPointerMoveNow() {
  try {
    const events = globalThis.canvas?.app?.renderer?.events ?? null;
    const rootPointerEvent = events?.rootPointerEvent ?? null;
    const domElement = events?.domElement ?? null;
    const PointerEventCtor = globalThis.PointerEvent ?? null;
    if (!events?.supportsPointerEvents || !rootPointerEvent || !domElement) return false;
    if (events.supportsTouchEvents && rootPointerEvent.pointerType === "touch") return false;
    if (typeof PointerEventCtor !== "function") return false;

    domElement.dispatchEvent(
      new PointerEventCtor("pointermove", {
        pointerId: rootPointerEvent.pointerId,
        pointerType: rootPointerEvent.pointerType,
        isPrimary: rootPointerEvent.isPrimary,
        clientX: rootPointerEvent.clientX,
        clientY: rootPointerEvent.clientY,
        pageX: rootPointerEvent.pageX,
        pageY: rootPointerEvent.pageY,
        altKey: rootPointerEvent.altKey,
        ctrlKey: rootPointerEvent.ctrlKey,
        metaKey: rootPointerEvent.metaKey,
        shiftKey: rootPointerEvent.shiftKey,
        bubbles: true,
        cancelable: true,
      }),
    );
    return true;
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  }
}

/** Legacy initialization entry point retained for extension compatibility. */
export function installTileRefreshStateGuard() {
  return true;
}

/**
 * Get a V14+ ForcedReplacement operator for a replacement value.
 *
 * Prefers Foundry DataFieldOperator APIs when available.
 *
 * @param {*} replacement
 * @returns {foundry.data.operators.ForcedReplacement|null}
 */
export function getForcedReplacementOperator(replacement) {
  const ForcedReplacement = foundry?.data?.operators?.ForcedReplacement;
  if (!ForcedReplacement) return null;

  if (_cachedReplacementFactory === undefined) {
    if (typeof ForcedReplacement.create === "function") {
      _cachedReplacementFactory = ForcedReplacement.create.bind(ForcedReplacement);
    } else {
      _cachedReplacementFactory = null;
    }
  }

  if (typeof _cachedReplacementFactory === "function") {
    try {
      return _cachedReplacementFactory(replacement);
    } catch {}
  }

  return null;
}

/**
 * Add a "delete this key" operator to an update object in a way which is compatible with both V13 and V14+ Foundry.
 *
 * @param {object} update - The update object to mutate.
 * @param {string} key - The key to delete.
 * @returns {object} The same update object.
 */
export function addDeletionKey(update, key) {
  const op = getForcedDeletionOperator();
  if (op) update[key] = op;
  else update[`-=${key}`] = null;
  return update;
}

/**
 * Add a "replace this key" operator to an update object in a way which is compatible with both V13 and V14+ Foundry.
 *
 * @param {object} update - The update object to mutate.
 * @param {string} key - The key to replace.
 * @param {*} replacement - The replacement value.
 * @returns {object} The same update object.
 */
export function addReplacementKey(update, key, replacement) {
  const op = getForcedReplacementOperator(replacement);
  if (op) update[key] = op;
  else update[`==${key}`] = replacement;
  return update;
}

/**
 * Create an update object which replaces a specific key.
 * @param {string} key
 * @param {*} replacement
 * @returns {object}
 */
export function replacementUpdate(key, replacement) {
  return addReplacementKey({}, key, replacement);
}

/**
 * Create an update object which deletes a specific key.
 * @param {string} key
 * @returns {object}
 */
export function deletionUpdate(key) {
  return addDeletionKey({}, key);
}

/**
 * Reset a namespaced flag on a document, removing stale keys not present in the next value before calling `setFlag`.
 *
 * @param {foundry.abstract.Document} document
 * @param {string} key
 * @param {*} value
 * @returns {Promise<foundry.abstract.Document>}
 */
export async function resetFlag(document, key, value) {
  if (typeof value === "object" && !Array.isArray(value) && value !== null) {
    const oldFlags = document.getFlag(packageId, key);
    const keys = oldFlags ? Object.keys(oldFlags) : [];
    for (const k of keys) {
      if (isLegacyOperatorKey(k)) continue;
      if (Object.prototype.hasOwnProperty.call(value, k)) continue;
      addDeletionKey(value, k);
    }
  }
  return document.setFlag(packageId, key, value);
}

/**
 * Return the currently viewed Level document, if any.
 *
 * @returns {foundry.documents.Level|null}
 */
export function getCanvasLevel() {
  return canvas?.level ?? null;
}

/**
 * Return whether one native Scene Level sits above another.
 *
 * @param {foundry.documents.Level|null|undefined} candidate
 * @param {foundry.documents.Level|null|undefined} target
 * @returns {boolean}
 * @private
 */
function _fxmLevelIsAbove(candidate, target) {
  if (fxmLevelIsAbove(candidate, target)) return true;
  if (!candidate || !target) return false;

  const candidateBottom = _fxmLevelBottom(candidate);
  const targetBottom = _fxmLevelBottom(target);
  if (Number.isFinite(candidateBottom) && Number.isFinite(targetBottom)) return candidateBottom > targetBottom + 1e-4;

  const candidateTop = _fxmLevelTop(candidate);
  const targetTop = _fxmLevelTop(target);
  if (Number.isFinite(candidateTop) && Number.isFinite(targetTop)) return candidateTop > targetTop + 1e-4;

  return false;
}

/**
 * Return whether an arbitrary level-like value resolves to a specific Level id.
 *
 * @param {*} value
 * @param {string} levelId
 * @returns {boolean}
 * @private
 */
function _fxmValueTargetsLevelId(value, levelId) {
  if (!value || !levelId) return false;
  const id = fxmDocumentId(value) || fxmDocumentId(value?.document);
  if (id === levelId) return true;

  const levels = getDocumentLevelsSet(value?.document ?? value ?? null);
  return !!levels?.has(levelId);
}

/**
 * Collect texture/source paths from a PIXI object, document, or nested texture.
 *
 * @param {*} value
 * @param {Set<string>} output
 * @param {Set<object>} [seen]
 * @returns {void}
 * @private
 */
function _fxmCollectComparableSourcePaths(value, output) {
  fxmCollectComparableSourcePaths(value, output);
}

/**
 * Resolve Level ids by matching a live surface's texture source against native Level background/foreground artwork.
 *
 * @param {{ mesh?: object|null, object?: object|null, document?: foundry.abstract.Document|null, level?: object|null }} surface
 * @returns {Set<string>}
 * @private
 */
function _fxmResolveSurfaceConfiguredLevelIds({ mesh = null, object = null, document = null, level = null } = {}) {
  const surfacePaths = new Set();
  for (const value of [mesh, object, document, level]) _fxmCollectComparableSourcePaths(value, surfacePaths);
  if (!surfacePaths.size) return new Set();
  return fxmResolveLevelIdsFromConfiguredSources(surfacePaths, {
    scene: canvas?.scene ?? document?.parent ?? object?.document?.parent ?? level?.parent ?? null,
  });
}

/**
 * Return whether a live canvas surface can be associated with a specific native Level id.
 *
 * @param {{ mesh?: object|null, object?: object|null, document?: foundry.abstract.Document|null, level?: object|null, elevation?: number }} surface
 * @param {string} levelId
 * @returns {boolean}
 * @private
 */
function _fxmLiveSurfaceTargetsLevelId(
  { mesh = null, object = null, document = null, level = null, elevation = Number.NaN } = {},
  levelId,
) {
  if (!levelId) return false;

  const configuredIds = _fxmResolveSurfaceConfiguredLevelIds({ mesh, object, document, level });
  if (configuredIds.size) return configuredIds.has(levelId);

  const directCandidates = [
    level,
    mesh?.level ?? null,
    mesh?.object?.level ?? null,
    object?.level ?? null,
    object?.document?.level ?? null,
    document?.level ?? null,
  ];
  for (const candidate of directCandidates) if (_fxmValueTargetsLevelId(candidate, levelId)) return true;

  const documentCandidates = [
    document,
    object?.document ?? null,
    object,
    mesh?.document ?? null,
    mesh?.object?.document ?? null,
    mesh?.object ?? null,
  ];

  const sceneLevel = fxmGetSceneLevelById(
    levelId,
    document?.parent ?? object?.document?.parent ?? canvas?.scene ?? null,
  );
  if (sceneLevel) {
    for (const candidate of documentCandidates) {
      const included = fxmDocumentIncludedInLevel(candidate, sceneLevel);
      if (included !== null) return included;
    }
  }

  for (const candidate of documentCandidates) {
    const levels = getDocumentLevelsSet(candidate);
    if (levels?.has(levelId)) return true;
  }

  const inferred = inferVisibleLevelForDocument(document ?? object?.document ?? object ?? level ?? null, elevation);
  return inferred?.id === levelId;
}

/**
 * Return whether a native Level has any live visible primary surface in the current canvas view.
 *
 * Level documents are not always marked isVisible while their V14 overlay meshes are still rendered/hoverable. Scene and Region runtimes need to stay alive for those live surfaces, but this check stays intentionally cheap and only samples the primary Level/tile collections.
 *
 * @param {foundry.documents.Level|null|undefined} level
 * @returns {boolean}
 * @private
 */
function _fxmLevelHasLiveVisibleCanvasSurface(level) {
  const levelId = fxmDocumentId(level);
  if (!levelId || !canvas?.primary) return false;

  for (const mesh of fxmGetPrimaryLevelTextureMeshes()) {
    const object = mesh?.object ?? null;
    const liveObject = _fxmResolveLiveSurfaceDisplayObject(mesh, object);
    const captureObject = _fxmDisplayObjectContributesVisiblePixels(mesh)
      ? mesh
      : _fxmDisplayObjectContributesVisiblePixels(liveObject)
      ? liveObject
      : null;
    if (!captureObject) continue;

    const document = mesh?.level?.document ?? mesh?.level ?? object?.document ?? object ?? null;
    const surfaceLevel = mesh?.level ?? object?.level ?? document?.level ?? null;
    const elevation = Number(
      mesh?.elevation ??
        document?.elevation?.bottom ??
        document?.elevation ??
        object?.document?.elevation?.bottom ??
        object?.document?.elevation ??
        Number.NaN,
    );
    if (_fxmLiveSurfaceTargetsLevelId({ mesh, object, document, level: surfaceLevel, elevation }, levelId)) return true;
  }

  for (const mesh of fxmGetPrimaryTileMeshes()) {
    const tileObject = fxmLinkedPlaceableFromDisplayObject(mesh);
    const document = tileObject?.document ?? null;
    if (document?.hidden) continue;

    const liveObject = _fxmResolveLiveSurfaceDisplayObject(mesh, tileObject);
    const captureObject = _fxmDisplayObjectContributesVisiblePixels(mesh)
      ? mesh
      : _fxmDisplayObjectContributesVisiblePixels(liveObject)
      ? liveObject
      : null;
    if (!captureObject) continue;

    const elevation = Number(mesh?.elevation ?? document?.elevation ?? tileObject?.elevation ?? Number.NaN);
    const surfaceLevel = mesh?.level ?? tileObject?.level ?? document?.level ?? null;
    if (
      _fxmLiveSurfaceTargetsLevelId(
        { mesh, object: tileObject, document: document ?? tileObject ?? null, level: surfaceLevel, elevation },
        levelId,
      )
    )
      return true;
  }

  return false;
}

/**
 * Return the Region documents attached to a Scene in a Collection-safe way.
 *
 * @param {foundry.documents.Scene|null|undefined} scene
 * @returns {foundry.documents.Region[]}
 * @private
 */
function _fxmSceneRegionDocuments(scene) {
  return fxmCollectionValues(scene?.regions ?? null);
}

/**
 * Build a lightweight Region placeable adapter for Region documents whose live PlaceableObject is not currently materialized by the canvas Level view.
 *
 * The FXMaster region mask/effect code only needs `id` and `document`; live canvas Region placeables are still preferred whenever Foundry exposes them.
 *
 * @param {foundry.documents.Region|null|undefined} document
 * @returns {{id:string, document: foundry.documents.Region, _fxmDocumentRegionAdapter: true}|null}
 * @private
 */
function _fxmRegionDocumentAdapter(document) {
  const id = fxmDocumentId(document) || null;
  if (!id) return null;
  return { id, document, _fxmDocumentRegionAdapter: true };
}

/**
 * Resolve a Region document to a live placeable when possible, otherwise to a lightweight adapter that can still be used for document-shape masks.
 *
 * @param {foundry.documents.Region|null|undefined} document
 * @returns {PlaceableObject|{id:string, document: foundry.documents.Region, _fxmDocumentRegionAdapter: true}|null}
 */
export function getRegionPlaceableOrDocumentAdapter(document) {
  if (!document) return null;
  const live = document?.object ?? canvas?.regions?.get?.(fxmDocumentId(document)) ?? null;
  if (live) return live;
  return _fxmRegionDocumentAdapter(document);
}

/**
 * Return whether a Region document is assigned only to non-current upper Levels that can still contribute visible/hoverable overlay surfaces in this view.
 *
 * @param {foundry.documents.Region|null|undefined} document
 * @param {foundry.documents.Scene|null|undefined} scene
 * @returns {boolean}
 * @private
 */
function _fxmRegionTargetsNonCurrentVisibleUpperLevel(document, scene) {
  if (!document || !canvas?.level) return false;

  const currentLevel = getCanvasLevel();
  if (!currentLevel?.id) return false;

  const assigned = getDocumentAssignedLevelIds(document, scene ?? document?.parent ?? canvas?.scene ?? null);
  if (!(assigned?.size > 0)) return false;
  if (assigned.has(currentLevel.id)) return false;

  const levels = getSceneLevels(scene ?? document?.parent ?? canvas?.scene ?? null);
  for (const levelId of assigned) {
    const level = levels.find((candidate) => candidate?.id === levelId);
    if (!level) continue;
    if (_fxmLevelIsAbove(level, currentLevel)) return true;
  }

  return false;
}

/**
 * Return whether a Region document is assigned to the currently viewed native Scene Level, or has no explicit native Level assignment. Unassigned Regions keep the pre-Level behavior and are treated as current-view effects.
 *
 * @param {foundry.documents.Region|null|undefined} document
 * @returns {boolean}
 */
export function regionDocumentTargetsCurrentCanvasLevel(document) {
  if (!document || !canvas?.level) return true;

  const currentLevel = getCanvasLevel();
  if (!currentLevel?.id) return true;

  const assigned = getDocumentAssignedLevelIds(document, document?.parent ?? canvas?.scene ?? null);
  if (assigned?.size) return assigned.has(currentLevel.id);

  return true;
}

/**
 * Return whether a Region document should contribute visual FXMaster Region behaviors in the current native Level view. The current Level is always allowed; non-current overhead Levels are allowed only by the world setting.
 *
 * @param {foundry.documents.Region|null|undefined} document
 * @param {foundry.documents.Scene|null|undefined} scene
 * @returns {boolean}
 */
export function regionDocumentCanApplyInCurrentView(document, scene = canvas?.scene ?? null) {
  if (!document || !canvas?.level) return true;
  if (regionDocumentTargetsCurrentCanvasLevel(document)) return true;
  if (!applyRegionBehaviorsToOverheadLevels()) return false;
  return _fxmRegionTargetsNonCurrentVisibleUpperLevel(document, scene ?? document?.parent ?? canvas?.scene ?? null);
}

/**
 * Return live Region placeables plus document adapters for Regions assigned to non-current upper Levels that are still visible/hoverable in the active native Level view.
 *
 * Foundry V14 may not materialize a Region placeable for a Region assigned only to an upper Level while the viewed Level is lower. FXMaster still needs those Region definitions so their particles, filters, and suppression can affect the visible upper-Level overlay surface.
 *
 * @param {foundry.documents.Scene|null|undefined} [scene=canvas?.scene ?? null]
 * @returns {Array<PlaceableObject|{id:string, document: foundry.documents.Region, _fxmDocumentRegionAdapter: true}>}
 */
export function getRegionEffectPlaceablesForCurrentView(scene = canvas?.scene ?? null) {
  const out = [];
  const seen = new Set();

  const push = (placeable) => {
    const id = fxmDocumentId(placeable) || fxmDocumentId(placeable?.document) || null;
    if (!id || seen.has(id)) return;
    if (!regionDocumentCanApplyInCurrentView(placeable?.document ?? null, scene)) return;
    seen.add(id);
    out.push(placeable);
  };

  for (const placeable of canvas?.regions?.placeables ?? []) push(placeable);

  if (!scene || !canvas?.level) return out;

  for (const document of _fxmSceneRegionDocuments(scene)) {
    const id = fxmDocumentId(document) || null;
    if (!id || seen.has(id)) continue;
    if (!regionDocumentCanApplyInCurrentView(document, scene)) continue;
    const adapter = getRegionPlaceableOrDocumentAdapter(document);
    if (adapter) push(adapter);
  }

  return out;
}

/**
 * Resolve the scene foreground threshold without touching deprecated Scene#foregroundElevation accessors.
 *
 * Foundry V14+ replaces the foreground elevation concept with the currently viewed Level document. For scenes without native Levels, the source foreground elevation is read directly from document source data to avoid compatibility warnings.
 *
 * @param {foundry.documents.Scene|null|undefined} [scene]
 * @returns {number}
 */
export function getSceneForegroundElevation(scene = canvas?.scene ?? null) {
  const activeLevelTop = Number(getCanvasLevel()?.elevation?.top ?? Number.NaN);
  if (Number.isFinite(activeLevelTop)) return activeLevelTop;

  const firstLevelTop = Number(scene?.firstLevel?.elevation?.top ?? Number.NaN);
  if (Number.isFinite(firstLevelTop)) return firstLevelTop;

  const foundryGeneration = Number(
    globalThis.game?.release?.generation ?? String(globalThis.game?.version ?? "").split(".")[0],
  );
  if (!Number.isFinite(foundryGeneration) || foundryGeneration < 14) {
    const legacyValue = Number(scene?.foregroundElevation ?? Number.NaN);
    if (Number.isFinite(legacyValue)) return legacyValue;
  }

  const snapshotValue = Number(fxmReadDocumentSnapshotValue(scene, "foregroundElevation") ?? Number.NaN);
  if (Number.isFinite(snapshotValue)) return snapshotValue;

  return Number.NaN;
}

/**
 * Return the configured occlusion modes for a tile or tile document without touching deprecated accessors.
 *
 * @param {Tile|foundry.documents.Tile|null|undefined} tileOrDoc
 * @returns {unknown}
 */
export function getTileOcclusionModes(tileOrDoc) {
  const doc = tileOrDoc?.document ?? tileOrDoc ?? null;
  const modes = doc?.occlusion?.modes;
  if (modes !== undefined) return modes;

  const foundryGeneration = Number(
    globalThis.game?.release?.generation ?? String(globalThis.game?.version ?? "").split(".")[0],
  );
  if (!Number.isFinite(foundryGeneration) || foundryGeneration < 14) {
    const legacyDocMode = doc?.occlusion?.mode ?? tileOrDoc?.occlusion?.mode;
    if (legacyDocMode !== undefined) return legacyDocMode;
  }

  const snapshotMode =
    fxmReadDocumentSnapshotValue(doc, ["occlusion", "mode"]) ??
    fxmReadDocumentSnapshotValue(tileOrDoc, ["occlusion", "mode"]);
  if (snapshotMode !== undefined) return snapshotMode;

  const legacyMode = doc?.occlusionMode ?? tileOrDoc?.occlusionMode;
  if (legacyMode !== undefined) return legacyMode;

  return 0;
}

/**
 * Return whether a tile exposes any active occlusion mode.
 *
 * @param {Tile|foundry.documents.Tile|null|undefined} tileOrDoc
 * @returns {boolean}
 */
export function tileHasActiveOcclusion(tileOrDoc) {
  const modes = getTileOcclusionModes(tileOrDoc);
  const noneMode = CONST?.TILE_OCCLUSION_MODES?.NONE;

  const isActiveMode = (mode) => {
    const n = Number(mode);
    if (!Number.isFinite(n)) return false;
    if (noneMode !== undefined && n === Number(noneMode)) return false;
    return n > 0;
  };

  if (typeof modes === "number") return isActiveMode(modes);
  if (Array.isArray(modes)) return modes.some(isActiveMode);
  if (typeof modes?.has === "function") {
    if (noneMode !== undefined && modes.has(noneMode) && modes.size === 1) return false;
    try {
      for (const mode of modes) if (isActiveMode(mode)) return true;
      return false;
    } catch {
      return false;
    }
  }
  if (modes && typeof modes[Symbol.iterator] === "function") {
    try {
      for (const mode of modes) if (isActiveMode(mode)) return true;
      return false;
    } catch {
      return false;
    }
  }

  return isActiveMode(modes);
}

/**
 * Return whether a tile should be treated as overhead for masking and weather-occlusion logic.
 *
 * @param {Tile|foundry.documents.Tile|null|undefined} tileOrDoc
 * @returns {boolean}
 */
export function isTileOverhead(tileOrDoc) {
  const doc = tileOrDoc?.document ?? tileOrDoc ?? null;
  if (!doc) return false;

  const sourceOverhead =
    fxmReadDocumentSnapshotValue(doc, "overhead") ?? fxmReadDocumentSnapshotValue(tileOrDoc, "overhead");
  if (sourceOverhead !== undefined) return sourceOverhead === true;

  const tileElevation = Number(doc?.elevation ?? tileOrDoc?.elevation ?? Number.NaN);
  const foregroundElevation = getSceneForegroundElevation(doc?.parent ?? canvas?.scene ?? null);
  if (Number.isFinite(tileElevation) && Number.isFinite(foregroundElevation)) {
    return tileElevation >= foregroundElevation;
  }

  return false;
}

/**
 * Build a cached public-field Level texture plan.
 *
 * @param {foundry.documents.Scene|null|undefined} [scene=canvas?.scene ?? null]
 * @returns {object}
 */
export function getSceneLevelTexturePlan(scene = canvas?.scene ?? null) {
  return fxmGetLevelTexturePlan(scene);
}

/** @returns {void} */
export function clearSceneLevelTexturePlanCache() {
  fxmClearLevelTexturePlanCache();
}

/**
 * Return configured public background/foreground image paths for a Level.
 *
 * @param {foundry.documents.Level|null|undefined} level
 * @param {{foregroundOnly?:boolean,scene?:foundry.documents.Scene|null}} [options]
 * @returns {Set<string>}
 */
export function getConfiguredLevelImagePaths(level, options = {}) {
  return fxmGetLevelConfiguredImagePaths(level, options);
}

/**
 * Add configured public background/foreground image paths for a Level.
 *
 * @param {foundry.documents.Level|null|undefined} level
 * @param {Set<string>} output
 * @param {{foregroundOnly?:boolean,scene?:foundry.documents.Scene|null}} [options]
 * @returns {void}
 */
export function addConfiguredLevelImagePaths(level, output, options = {}) {
  if (!(output instanceof Set)) return;
  for (const path of getConfiguredLevelImagePaths(level, options)) output.add(path);
}

/**
 * Resolve Level ids by matching source paths against the cached public-field Level texture plan.
 *
 * @param {Set<string>} sourcePaths
 * @param {{foregroundOnly?:boolean,scene?:foundry.documents.Scene|null}} [options]
 * @returns {Set<string>}
 */
export function getLevelIdsForConfiguredImagePaths(sourcePaths, options = {}) {
  return fxmResolveLevelIdsFromConfiguredSources(sourcePaths, options);
}

/**
 * Normalize a document levels collection into a Set of Level ids.
 *
 * @param {foundry.abstract.Document|null|undefined} document
 * @returns {Set<string>|null}
 */
export function getDocumentLevelsSet(document) {
  const publicIds = fxmGetDocumentLevelIds(document);
  if (publicIds?.size) return publicIds;

  const raw = document?.levels ?? fxmReadDocumentSnapshotValue(document, "levels") ?? null;
  if (!raw) return null;
  if (raw instanceof Set) return raw;
  if (Array.isArray(raw)) return new Set(raw.filter((id) => typeof id === "string" && id.length));
  if (typeof raw[Symbol.iterator] === "function") {
    try {
      return new Set(Array.from(raw).filter((id) => typeof id === "string" && id.length));
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Return whether a document is included in a specific native Level, preferring Foundry's public document ownership API when available.
 *
 * @param {foundry.abstract.Document|null|undefined} document
 * @param {foundry.documents.Level|null|undefined} level
 * @returns {boolean|null}
 */
export function documentIncludedInLevel(document, level) {
  return fxmDocumentIncludedInLevel(document, level);
}

/**
 * Return whether a document is authored in a specific native Level using Foundry v14.364's public location API when available.
 *
 * Token ownership differs from inclusion because Level visibility can include a lower-Level Token in the viewed Level without changing its source Level.
 *
 * @param {foundry.abstract.Document|null|undefined} document
 * @param {foundry.documents.Level|null|undefined} level
 * @returns {boolean|null}
 */
export function documentLocatedInLevel(document, level) {
  return fxmDocumentLocatedInLevel(document, level);
}

/**
 * Resolve Level IDs using Foundry's public document-ownership method.
 *
 * @param {foundry.abstract.Document|null|undefined} document
 * @param {foundry.documents.Scene|null|undefined} [scene=canvas?.scene ?? null]
 * @returns {Set<string>|null}
 * @private
 */
function getDocumentIncludedLevelIds(document, scene = canvas?.scene ?? null) {
  const ids = new Set();
  let sawAnswer = false;
  const levels = getSceneLevels(scene ?? document?.parent ?? canvas?.scene ?? null);
  for (const level of levels) {
    const levelId = fxmDocumentId(level).trim();
    if (!levelId) continue;
    const included = documentIncludedInLevel(document, level);
    if (included !== null) sawAnswer = true;
    if (included === true) ids.add(levelId);
  }
  if (!ids.size) return sawAnswer ? new Set() : null;
  return ids.size < levels.length ? ids : null;
}

/**
 * Public wrapper for Foundry Scene#getSurfaces. This is intended for Region-defined surfaces; Level artwork pixels still use FXMaster masks.
 *
 * @param {foundry.documents.Scene|null|undefined} [scene=canvas?.scene ?? null]
 * @param {object} [options={}]
 * @returns {Array}
 */
export function getSceneSurfaces(scene = canvas?.scene ?? null, options = {}) {
  return fxmGetSceneSurfaces(scene, options);
}

/**
 * Return whether the scene has public Region-defined surfaces matching options.
 *
 * @param {foundry.documents.Scene|null|undefined} [scene=canvas?.scene ?? null]
 * @param {object} [options={}]
 * @returns {boolean}
 */
export function sceneHasSurfaces(scene = canvas?.scene ?? null, options = {}) {
  return fxmSceneHasSurfaces(scene, options);
}

/**
 * Return Region documents attached to a Scene in a Collection-safe way.
 *
 * @param {foundry.documents.Scene|null|undefined} [scene=canvas?.scene ?? null]
 * @returns {foundry.documents.Region[]}
 */
export function getSceneRegionDocuments(scene = canvas?.scene ?? null) {
  return _fxmSceneRegionDocuments(scene);
}

/**
 * Resolve a Region document by id across live canvas placeables and Scene embedded Region collections. Foundry versions expose embedded collections through slightly different helpers, so Region-level gates should not rely on only Collection#get.
 *
 * @param {string|null|undefined} regionId
 * @param {foundry.documents.Scene|null|undefined} [scene=canvas?.scene ?? null]
 * @returns {foundry.documents.Region|null}
 */
export function getSceneRegionDocumentById(regionId, scene = canvas?.scene ?? null) {
  const id = String(regionId ?? "").trim();
  if (!id) return null;

  try {
    const live = canvas?.regions?.get?.(id) ?? null;
    if (live?.document) return live.document;
  } catch (_err) {
    /** Canvas Regions may be unavailable during setup/teardown. */
  }

  const collection = scene?.regions ?? null;
  try {
    const direct = collection?.get?.(id) ?? null;
    if (direct) return direct?.document ?? direct;
  } catch (_err) {
    /** Some collection-like accessors do not implement get(id). */
  }

  for (const document of _fxmSceneRegionDocuments(scene)) {
    if (fxmDocumentId(document) === id) return document;
  }

  return null;
}

/**
 * Return native Scene Level ids that a document effectively targets. Explicit Level assignments are preferred; when Foundry stores Region assignment as an elevation window instead of a levels array, infer the matching Level ids from that window. A null result means the document is not level-limited.
 *
 * @param {foundry.abstract.Document|null|undefined} document
 * @param {foundry.documents.Scene|null|undefined} [scene=canvas?.scene ?? null]
 * @returns {Set<string>|null}
 */
export function getDocumentAssignedLevelIds(document, scene = canvas?.scene ?? null) {
  const explicit = getDocumentLevelsSet(document);
  if (explicit?.size) return explicit;

  const included = getDocumentIncludedLevelIds(document, scene);
  if (included?.size) return included;

  const window = getDocumentElevationWindow(document);
  if (!window) return null;

  const ids = new Set();
  for (const level of getSceneLevels(scene ?? document?.parent ?? canvas?.scene ?? null)) {
    const levelId = fxmDocumentId(level).trim();
    if (!levelId) continue;

    const bottom = _fxmLevelBottom(level);
    const top = _fxmLevelTop(level);
    const windowMin = Number.isFinite(Number(window.min)) ? Number(window.min) : Number.NEGATIVE_INFINITY;
    const windowMax = Number.isFinite(Number(window.max)) ? Number(window.max) : Number.POSITIVE_INFINITY;
    const levelMin = Number.isFinite(bottom) ? bottom : Number.NEGATIVE_INFINITY;
    const levelMax = Number.isFinite(top) ? top : Number.POSITIVE_INFINITY;
    const overlapMin = Math.max(windowMin, levelMin);
    const overlapMax = Math.min(windowMax, levelMax);
    if (overlapMax - overlapMin > 1e-4) ids.add(levelId);
  }

  if (!ids.size) {
    const inferredElevation = Number.isFinite(Number(window.min))
      ? Number(window.min)
      : Number.isFinite(Number(window.max))
      ? Number(window.max)
      : Number.NaN;
    const inferred = inferVisibleLevelForDocument(document, inferredElevation);
    if (inferred?.id) ids.add(inferred.id);
  }

  return ids.size ? ids : null;
}

const LEVEL_INFERENCE_CACHE_ENTRY = Symbol("levelInferenceCacheEntry");

/**
 * Infer the visible Level document for a given embedded document elevation.
 *
 * Equivalent Level sets share results only within the supplied synchronous surface scan. Instance overrides and nonstandard assignment collections retain the ordinary resolver path.
 *
 * @param {foundry.abstract.Document|null|undefined} document
 * @param {number} elevation
 * @param {object|null} [inferenceCache]
 * @returns {foundry.documents.Level|null}
 */
export function inferVisibleLevelForDocument(document, elevation, inferenceCache = null) {
  const infer = canvas?.inferLevelFromElevation;
  const levelElevation = Number(elevation ?? document?.elevation ?? document?.parent?.elevation ?? Number.NaN);
  if (typeof infer !== "function" || !Number.isFinite(levelElevation)) return null;

  let entry = null;
  const elevationKey = Object.is(levelElevation, -0) ? "-0" : levelElevation;
  if (
    inferenceCache &&
    canvas?.level &&
    !Object.prototype.hasOwnProperty.call(canvas, "inferLevelFromElevation") &&
    Object.getPrototypeOf(canvas)?.inferLevelFromElevation === infer
  ) {
    const doc = document?.document ?? document ?? null;
    const raw = doc?.levels ?? document?.levels ?? null;
    if (
      raw instanceof Set &&
      raw.size > 0 &&
      Object.getPrototypeOf(raw) === Set.prototype &&
      raw[Symbol.iterator] === Set.prototype[Symbol.iterator]
    ) {
      if (
        inferenceCache.canvas !== canvas ||
        inferenceCache.scene !== canvas.scene ||
        inferenceCache.level !== canvas.level ||
        inferenceCache.infer !== infer ||
        !inferenceCache.entries
      ) {
        Object.assign(inferenceCache, {
          canvas,
          scene: canvas.scene,
          level: canvas.level,
          infer,
          entries: new Map(),
        });
      }
      let node = inferenceCache.entries;
      for (const levelId of raw) {
        if (typeof levelId !== "string" || !levelId) {
          node = null;
          break;
        }
        let next = node.get(levelId);
        if (!next) node.set(levelId, (next = new Map()));
        node = next;
      }
      if (node) {
        entry = node.get(LEVEL_INFERENCE_CACHE_ENTRY);
        if (!entry) {
          entry = { levels: new Set(raw), results: new Map() };
          node.set(LEVEL_INFERENCE_CACHE_ENTRY, entry);
        }
        if (entry.results.has(elevationKey)) return entry.results.get(elevationKey);
      }
    }
  }
  const levels = entry ? new Set(entry.levels) : getDocumentLevelsSet(document);
  const options = levels?.size ? { levels } : undefined;
  try {
    const result = infer.call(canvas, levelElevation, options) ?? null;
    if (entry && result) entry.results.set(elevationKey, result);
    return result;
  } catch {
    return null;
  }
}

/**
 * Return whether a document belongs to the currently viewed canvas level.
 *
 * When native Levels are inactive, this always returns true.
 *
 * @param {foundry.abstract.Document|null|undefined} document
 * @param {number} [elevation]
 * @returns {boolean}
 */
export function isDocumentOnCurrentCanvasLevel(document, elevation) {
  const currentLevel = getCanvasLevel();
  if (!currentLevel) return true;

  const included = documentIncludedInLevel(document, currentLevel);
  if (included !== null) return included;

  const levels = getDocumentLevelsSet(document);
  if (levels?.size) return levels.has(currentLevel.id);

  const inferredLevel = inferVisibleLevelForDocument(document, elevation ?? document?.elevation ?? Number.NaN);
  if (!inferredLevel) return true;
  return inferredLevel.id === currentLevel.id;
}

/** Small epsilon used to place level-scoped FX just inside a level boundary. */
const OCCLUSION_EPSILON = 1e-4;

/** @param {number} value @returns {number} */
function nextElevationDown(value) {
  return typeof Math.nextDown === "function" ? Math.nextDown(value) : value - OCCLUSION_EPSILON;
}

/** @param {number} value @returns {number} */
function nextElevationUp(value) {
  return typeof Math.nextUp === "function" ? Math.nextUp(value) : value + OCCLUSION_EPSILON;
}

/**
 * Return a normalized elevation window for a document or level-like source.
 *
 * Supports both modern `{bottom, top}` ranges and legacy scalar elevations.
 *
 * @param {foundry.abstract.Document|object|null|undefined} document
 * @returns {{min:number,max:number}|null}
 */
function getDocumentElevationWindow(document) {
  return fxmGetDocumentElevationWindow(document);
}

/**
 * Resolve a scalar occlusion elevation from an elevation window.
 *
 * Region and level-scoped FX should sit just inside the top of their own level so upper levels can occlude them while same-level content does not incorrectly behave as a roof.
 *
 * @param {{min:number,max:number}|null|undefined} window
 * @returns {number|null}
 */
function resolveOcclusionElevationFromWindow(window) {
  if (!window) return null;

  const min = Number(window.min);
  const max = Number(window.max);

  if (Number.isFinite(min) && Number.isFinite(max)) {
    const lo = Math.min(min, max);
    const hi = Math.max(min, max);
    if (Math.abs(hi - lo) <= OCCLUSION_EPSILON) return hi;
    const nearTop = nextElevationDown(hi);
    return nearTop > lo ? nearTop : lo + (hi - lo) * 0.5;
  }

  if (Number.isFinite(max)) return nextElevationDown(max);
  if (Number.isFinite(min)) return nextElevationUp(min);
  return null;
}

/**
 * Normalize the scene's level collection into an array.
 *
 * Foundry V14 can expose native scene Levels through several accessors depending on canvas state and document preparation. This helper treats every accessor as a source of Level documents, while de-duplicating by id.
 *
 * @param {Scene|null|undefined} scene
 * @returns {foundry.documents.Level[]}
 */
export function getSceneLevels(scene) {
  return fxmGetSceneLevelsPublic(scene);
}

function getSceneLevelIds(scene = canvas?.scene ?? null) {
  const ids = getSceneLevels(scene)
    .map((level) => fxmDocumentId(level).trim())
    .filter(Boolean);
  return Array.from(new Set(ids));
}

/**
 * Return the implicit native Level id for scenes that contain exactly one Level.
 *
 * Single-level scenes do not need an explicit stored level selector: an empty selector already means "all levels", which maps to the scene's current native level in Foundry V14. This helper is retained for compatibility with older imports but intentionally returns an empty selection.
 *
 * @param {Scene|null|undefined} [_scene=canvas?.scene ?? null]
 * @returns {string[]}
 */
export function resolveSingleSceneLevelSelection(_scene = canvas?.scene ?? null) {
  return [];
}

/**
 * Normalize an effect option bag's Level selection.
 *
 * Empty selections mean "all levels". A single-level scene also behaves as all levels, so redundant Level ids are not stored; the native V14 compositor can treat that redundant mask path differently from the no-selection path.
 *
 * This mutates and returns the provided options object.
 *
 * @param {object|null|undefined} options
 * @param {Scene|null|undefined} [scene=canvas?.scene ?? null]
 * @returns {object}
 */
export function normalizeSceneLevelSelection(options = {}, scene = canvas?.scene ?? null) {
  const out = options && typeof options === "object" ? options : {};
  const sceneLevelIds = getSceneLevelIds(scene);

  if (out.levels == null || out.levels === "" || out.levels === ALL_LEVELS_SELECTION) {
    delete out.levels;
    return out;
  }

  const selected = getSelectedSceneLevelIds(out.levels, scene);
  if (
    !selected?.size ||
    sceneLevelIds.length === 1 ||
    (sceneLevelIds.length > 1 && selected.size >= sceneLevelIds.length)
  ) {
    delete out.levels;
    return out;
  }

  out.levels = Array.from(selected);
  return out;
}

/**
 * Backwards-compatible name for Level selection normalization.
 *
 * @param {object|null|undefined} options
 * @param {Scene|null|undefined} [scene=canvas?.scene ?? null]
 * @returns {object}
 */
export function ensureSingleSceneLevelSelection(options = {}, scene = canvas?.scene ?? null) {
  return normalizeSceneLevelSelection(options, scene);
}

/**
 * Normalize a scene-effect level selection into a Set of selected Level ids.
 *
 * Empty selections mean "all levels" and therefore return null.
 *
 * @param {*} value
 * @param {Scene|null|undefined} [scene=canvas?.scene ?? null]
 * @returns {Set<string>|null}
 */
export function getSelectedSceneLevelIds(value, scene = canvas?.scene ?? null) {
  const raw =
    value instanceof Set
      ? Array.from(value)
      : Array.isArray(value)
      ? value
      : value == null || value === ""
      ? []
      : [value];
  const ids = raw.map(String).filter((id) => id.length && id !== ALL_LEVELS_SELECTION);
  if (!ids.length) return null;

  const sceneLevelIds = new Set(getSceneLevelIds(scene));
  if (sceneLevelIds.size <= 1) return null;

  const filtered = ids.filter((id) => sceneLevelIds.has(id));
  return filtered.length ? new Set(filtered) : null;
}

/**
 * Return whether a scene-scoped effect should be active on the currently viewed canvas level.
 *
 * Effects with no explicit level selection apply to all levels. If native scene levels are inactive (or no current level is available yet), the effect remains active.
 *
 * @param {object|null|undefined} options
 * @param {Scene|null|undefined} [scene=canvas?.scene ?? null]
 * @returns {boolean}
 */
export function isEffectActiveForCurrentCanvasLevel(options, scene = canvas?.scene ?? null) {
  const selectedLevels = getSelectedSceneLevelIds(options?.levels, scene);
  if (!selectedLevels?.size) return true;

  const sceneLevelIds = getSceneLevelIds(scene);
  if (sceneLevelIds.length === 1) return true;

  const currentLevel = getCanvasLevel();
  if (!currentLevel?.id) return true;
  return selectedLevels.has(currentLevel.id);
}

/**
 * Return whether a native Scene Level should keep a Level-limited scene effect alive in the current view.
 *
 * Foundry V14 can leave both lower and upper Level documents visible at once. A scene particle assigned to a non-current Level still needs its runtime whenever that Level contributes visible canvas surfaces; the stack compositor clips the rendered output back to the selected surface masks and restores any unselected visible Levels in draw order.
 *
 * @param {foundry.documents.Level|null|undefined} level
 * @param {foundry.documents.Level|null|undefined} currentLevel
 * @returns {boolean}
 */
function isSceneLevelVisibleOverlayForCurrentView(level, currentLevel) {
  if (!level) return false;
  if (level.id && currentLevel?.id && level.id === currentLevel.id) return true;
  if (level.isVisible || level.isView) return true;
  return _fxmLevelHasLiveVisibleCanvasSurface(level);
}

export function isEffectActiveForCurrentOrVisibleCanvasLevel(options, scene = canvas?.scene ?? null) {
  const selectedLevels = getSelectedSceneLevelIds(options?.levels, scene);
  if (!selectedLevels?.size) return true;

  const sceneLevelIds = getSceneLevelIds(scene);
  if (sceneLevelIds.length <= 1) return true;

  const currentLevel = getCanvasLevel();
  if (!currentLevel?.id) return true;
  if (selectedLevels.has(currentLevel.id)) return true;

  for (const level of getSceneLevels(scene)) {
    if (!level?.id || !selectedLevels.has(level.id)) continue;
    if (isSceneLevelVisibleOverlayForCurrentView(level, currentLevel)) return true;
  }

  return false;
}

/**
 * Resolve the elevation at which a document-scoped FX row should participate in occlusion.
 *
 * Scene-scoped weather-like FX intentionally live at the layer fallback elevation (usually `Infinity`). Region-scoped FX, however, need to sit within their assigned level so upper native scene levels can continue to cover them.
 *
 * @param {foundry.abstract.Document|null|undefined} document
 * @param {{ fallback?: number, preferForeground?: boolean }} [options]
 * @returns {number}
 */
export function resolveDocumentOcclusionElevation(document, { fallback = Infinity, preferForeground = false } = {}) {
  const scene = document?.parent ?? canvas?.scene ?? null;

  let elevation = resolveOcclusionElevationFromWindow(getDocumentElevationWindow(document));

  if (!Number.isFinite(elevation)) {
    const currentLevel = getCanvasLevel();
    const levels = getDocumentLevelsSet(document);
    let levelDoc = null;

    if (levels?.size) {
      if (currentLevel?.id && levels.has(currentLevel.id)) levelDoc = currentLevel;
      if (!levelDoc) {
        for (const candidate of getSceneLevels(scene)) {
          if (!candidate?.id || !levels.has(candidate.id)) continue;
          levelDoc = candidate;
          break;
        }
      }
    }

    if (!levelDoc && document) {
      const representativeElevation = Number(
        document?.elevation?.top ??
          fxmReadDocumentSnapshotValue(document, ["elevation", "top"]) ??
          document?.elevation?.bottom ??
          fxmReadDocumentSnapshotValue(document, ["elevation", "bottom"]) ??
          document?.elevation ??
          fxmReadDocumentSnapshotValue(document, "elevation") ??
          Number.NaN,
      );
      levelDoc = inferVisibleLevelForDocument(document, representativeElevation) ?? null;
    }

    elevation = resolveOcclusionElevationFromWindow(getDocumentElevationWindow(levelDoc));
  }

  const finiteFallback = Number(fallback);
  if (!Number.isFinite(elevation)) elevation = finiteFallback;

  if (preferForeground) {
    const foregroundElevation = Number(getSceneForegroundElevation(scene));
    if (Number.isFinite(foregroundElevation)) {
      const foregroundBound = nextElevationDown(foregroundElevation);
      return Number.isFinite(elevation) ? Math.min(elevation, foregroundBound) : foregroundBound;
    }
  }

  return Number.isFinite(elevation) ? elevation : Infinity;
}

/**
 * Return whether two elevations should be treated as the same surface.
 *
 * @param {number} a
 * @param {number} b
 * @returns {boolean}
 * @private
 */
function sameSurfaceElevation(a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  return Math.abs(a - b) <= 0.01;
}

/**
 * Return Foundry's active primary hover-fade elevation without triggering the deprecated V14 PrimaryCanvasGroup#hoverFadeElevation compatibility path. V14 returns the current Level base elevation from that getter, so this helper reads the same public Level value directly.
 *
 * @returns {number}
 */
export function getCanvasPrimaryHoverFadeElevation() {
  const board = globalThis.canvas;
  const generation = Number(globalThis.game?.release?.generation);
  const value = generation === 14 ? board?.level?.elevation?.base : board?.primary?.hoverFadeElevation;
  return typeof value === "number" && Number.isFinite(value) ? value : Number.NaN;
}

/**
 * Return whether a live native-level surface should use simple mouse-hit hover detection. Full-scene Level texture meshes contain almost every mouse point, so hit-testing them directly makes all upper level images look permanently revealed. Placeable tiles can still use direct hit-tests, while level images need an explicit V14 hover/fade signal.
 *
 * @param {object|null|undefined} linkedObject
 * @param {foundry.abstract.Document|null|undefined} document
 * @param {object|null|undefined} hoverFadeState
 * @returns {boolean}
 * @private
 */
function liveLevelSurfaceAllowsMouseHoverReveal(linkedObject, document, hoverFadeState) {
  void hoverFadeState;
  if (resolveTilePlaceableFromLevelSurfaceCandidate(linkedObject)) return true;
  if (document?.constructor?.documentName === "Tile" || document?.documentName === "Tile") return true;

  /**
   * Non-tile level images are handled by the stricter hoverFadeElevation path in getCanvasLiveLevelSurfaceRevealState.
   */
  return false;
}

/**
 * Return whether a live surface contains a specific canvas point.
 *
 * @param {PIXI.DisplayObject|null|undefined} mesh
 * @param {{x:number, y:number}|PIXI.Point|null|undefined} point
 * @param {{ useTextureThreshold?: boolean }} [options]
 * @returns {boolean}
 * @private
 */
function liveSurfaceContainsPoint(mesh, point, { useTextureThreshold = false } = {}) {
  if (!mesh || mesh.destroyed || mesh.visible === false || mesh.renderable === false) return false;
  if (!point || !Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return false;

  const baseThreshold = Number(mesh?.textureAlphaThreshold ?? 0) || 0;
  const threshold = useTextureThreshold ? Math.max(baseThreshold, 0.05) : baseThreshold;

  try {
    return !!mesh.containsCanvasPoint?.(point, threshold);
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  }
}

/**
 * Return whether the current mouse position is meaningfully inside a live surface.
 *
 * Edge-triggered native hover checks can report a hit a few pixels before the underlying surface is visibly revealed. Sampling a small cross of nearby points delays reveal handling until the cursor is actually within the surface area.
 *
 * @param {PIXI.DisplayObject|null|undefined} mesh
 * @param {{ useTextureThreshold?: boolean, inset?: number, requiredHits?: number }} [options]
 * @param {object|null} [revealContext]
 * @returns {boolean}
 * @private
 */
function liveSurfaceContainsRevealMousePoint(
  mesh,
  { useTextureThreshold = false, inset = 2.5, requiredHits = 3 } = {},
  revealContext = null,
) {
  if (!mesh || mesh.destroyed || mesh.visible === false || mesh.renderable === false) return false;

  const mousePosition = revealContext ? revealContext.mousePosition : canvas?.mousePosition ?? null;
  if (!mousePosition) return false;
  if (requiredHits > 0 && nativeSurfaceCrossMissesCanvasBounds(mesh, mousePosition, inset)) return false;

  let samplePoints = revealContext?.sampleInset === inset ? revealContext.samplePoints : null;
  if (!samplePoints) {
    samplePoints = [
      mousePosition,
      { x: mousePosition.x + inset, y: mousePosition.y },
      { x: mousePosition.x - inset, y: mousePosition.y },
      { x: mousePosition.x, y: mousePosition.y + inset },
      { x: mousePosition.x, y: mousePosition.y - inset },
    ];
    if (revealContext) {
      revealContext.sampleInset = inset;
      revealContext.samplePoints = samplePoints;
    }
  }

  let hits = 0;
  const pointOptions = revealContext
    ? revealContext.pointOptions[useTextureThreshold ? 1 : 0]
    : { useTextureThreshold };
  for (const point of samplePoints) {
    if (!liveSurfaceContainsPoint(mesh, point, pointOptions)) continue;
    hits += 1;
  }

  return hits >= requiredHits;
}

/**
 * Reject hover samples outside the canvas bounds used by the native surface hit test.
 *
 * @param {PIXI.DisplayObject} mesh
 * @param {{x:number,y:number}} point
 * @param {number} inset
 * @returns {boolean}
 * @private
 */
function nativeSurfaceCrossMissesCanvasBounds(mesh, point, inset) {
  const PrimarySpriteMesh = globalThis.foundry?.canvas?.primary?.PrimarySpriteMesh;
  if (
    typeof PrimarySpriteMesh !== "function" ||
    !(mesh instanceof PrimarySpriteMesh) ||
    mesh.containsCanvasPoint !== PrimarySpriteMesh.prototype.containsCanvasPoint ||
    !Number.isFinite(point.x) ||
    !Number.isFinite(point.y) ||
    !Number.isFinite(inset) ||
    inset < 0
  )
    return false;
  try {
    const bounds = mesh.canvasBounds;
    if (
      !bounds ||
      !Number.isFinite(bounds.x) ||
      !Number.isFinite(bounds.y) ||
      !Number.isFinite(bounds.width) ||
      !Number.isFinite(bounds.height) ||
      bounds.width < 0 ||
      bounds.height < 0
    )
      return false;
    return (
      point.x + inset < bounds.x ||
      point.x - inset > bounds.x + bounds.width ||
      point.y + inset < bounds.y ||
      point.y - inset > bounds.y + bounds.height
    );
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  }
}

/**
 * Return whether the mouse position falls within a live surface's world-space bounds.
 *
 * Cached native-Level textures do not always expose a reliable `containsCanvasPoint` reveal hit test during hover-fade. A bounds fallback anchored to the hovered surface elevation keeps suppression refresh in sync with the actual roof reveal state.
 *
 * @param {PIXI.DisplayObject|null|undefined} mesh
 * @param {{ inset?: number }} [options]
 * @param {object|null} [revealContext]
 * @returns {boolean}
 * @private
 */
function liveSurfaceBoundsContainMousePoint(mesh, { inset = 2.5 } = {}, revealContext = null) {
  if (!mesh || mesh.destroyed || mesh.visible === false || mesh.renderable === false) return false;

  const mousePosition = revealContext ? revealContext.mousePosition : canvas?.mousePosition ?? null;
  if (!mousePosition) return false;

  try {
    const bounds = mesh.getBounds?.(false);
    if (!bounds) return false;
    return (
      mousePosition.x >= bounds.x - inset &&
      mousePosition.x <= bounds.x + bounds.width + inset &&
      mousePosition.y >= bounds.y - inset &&
      mousePosition.y <= bounds.y + bounds.height + inset
    );
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  }
}

/**
 * Return whether a controlled token should explicitly reveal a live upper-Level surface.
 *
 * @param {PIXI.DisplayObject|null|undefined} mesh
 * @param {{ tileObject?: Tile|null, elevation?: number }} [options]
 * @param {object|null} [revealContext]
 * @returns {boolean}
 * @private
 */
function liveSurfaceIsExplicitlyRevealedByControlledToken(
  mesh,
  { tileObject = null, elevation = Number.NaN } = {},
  revealContext = null,
) {
  if (!mesh || mesh.destroyed || mesh.visible === false || mesh.renderable === false) return false;

  const surfaceElevation = Number.isFinite(Number(elevation))
    ? Number(elevation)
    : Number(mesh?.elevation ?? tileObject?.document?.elevation ?? tileObject?.elevation ?? Number.NaN);

  if (revealContext) {
    for (const sample of getLiveSurfaceRevealTokenSamples(revealContext)) {
      if (!sample.prepared) {
        sample.prepared = true;
        const token = sample.token;
        if (!token || token.destroyed || token?.document?.hidden) continue;
        sample.center = getTokenCenterPointForLevelSurfaceReveal(token);
        if (!sample.center) continue;
        sample.elevation = Number(token?.elevation ?? token?.document?.elevation ?? Number.NaN);
      }
      if (!sample.center) continue;
      if (Number.isFinite(surfaceElevation) && Number.isFinite(sample.elevation)) {
        if (surfaceElevation < sample.elevation || sameSurfaceElevation(surfaceElevation, sample.elevation)) continue;
      }
      if (liveSurfaceContainsPoint(mesh, sample.center, revealContext.pointOptions[tileObject ? 1 : 0])) return true;
    }
    return false;
  }

  for (const token of canvas?.tokens?.controlled ?? []) {
    if (!token || token.destroyed || token?.document?.hidden) continue;

    const tokenCenter = getTokenCenterPointForLevelSurfaceReveal(token);
    if (!tokenCenter) continue;

    const tokenElevation = Number(token?.elevation ?? token?.document?.elevation ?? Number.NaN);
    if (Number.isFinite(surfaceElevation) && Number.isFinite(tokenElevation)) {
      if (surfaceElevation < tokenElevation || sameSurfaceElevation(surfaceElevation, tokenElevation)) continue;
    }

    if (!liveSurfaceContainsPoint(mesh, tokenCenter, { useTextureThreshold: !!tileObject })) continue;
    return true;
  }

  return false;
}

/**
 * Inspect current surface reveal state from live fade, geometric hover and controlled-token inputs.
 *
 * @param {PIXI.DisplayObject|null|undefined} surface
 * @param {{ mesh?: PIXI.DisplayObject|null, object?: object|null, document?: foundry.abstract.Document|null, level?: object|null, elevation?: number }} [options]
 * @returns {{ revealed: boolean, hovered: boolean, explicit: boolean, faded: boolean, fading: boolean, occluded: boolean, fadeOcclusion: number, alpha: number }}
 */
export function getCanvasLiveLevelSurfaceRevealState(surface, options = {}) {
  return inspectLiveSurfaceRevealState(surface, options);
}

/**
 * Inspect current fade, hover and controlled-token reveal inputs for a surface.
 *
 * @param {PIXI.DisplayObject|null|undefined} surface
 * @param {object} [options]
 * @param {object|null} [revealContext]
 * @returns {object}
 * @private
 */
function inspectLiveSurfaceRevealState(
  surface,
  { mesh = null, object = null, document = null, level = null, elevation = Number.NaN } = {},
  revealContext = null,
) {
  const liveMesh = mesh ?? surface?.mesh ?? surface ?? null;
  if (!liveMesh || liveMesh.destroyed) {
    return writeLiveSurfaceRevealState(revealContext?.revealState, false, false, false, false, false, false, 0, 0);
  }

  const tileObject = object ?? resolveTilePlaceableFromLevelSurfaceCandidate(liveMesh);
  const tileMesh = tileObject?.mesh ?? null;
  const secondaryMesh = tileMesh && tileMesh !== liveMesh && !tileMesh.destroyed ? tileMesh : null;

  const surfaceElevation = Number.isFinite(Number(elevation))
    ? Number(elevation)
    : Number(
        liveMesh?.elevation ??
          tileMesh?.elevation ??
          level?.elevation?.bottom ??
          document?.elevation?.bottom ??
          document?.elevation ??
          tileObject?.document?.elevation?.bottom ??
          tileObject?.document?.elevation ??
          tileObject?.elevation ??
          Number.NaN,
      );
  const primaryHoverFade = getRenderedHoverFadeState(liveMesh);
  const secondaryHoverFade = secondaryMesh ? getRenderedHoverFadeState(secondaryMesh) : null;
  const hoverFadeState = primaryHoverFade ?? secondaryHoverFade;
  const fadeOcclusion = Math.max(
    getRenderedOcclusionState(liveMesh)?.fade ?? 0,
    getRenderedOcclusionState(tileMesh)?.fade ?? 0,
    hoverFadeState?.occlusion ?? 0,
  );
  const alpha = Number(
    liveMesh?.worldAlpha ??
      liveMesh?.alpha ??
      tileMesh?.worldAlpha ??
      tileMesh?.alpha ??
      tileObject?.alpha ??
      tileObject?.document?.alpha ??
      1,
  );
  const hoverFadeElevation = revealContext ? revealContext.hoverFadeElevation : getCanvasPrimaryHoverFadeElevation();
  const allowMouseHoverReveal = liveLevelSurfaceAllowsMouseHoverReveal(
    tileObject ?? object ?? null,
    document ?? tileObject?.document ?? null,
    hoverFadeState,
  );
  const useTextureThreshold = liveMesh === tileMesh || !!tileObject;
  const mouseOptions = revealContext
    ? revealContext.pointOptions[useTextureThreshold ? 1 : 0]
    : { useTextureThreshold };
  const boundsOptions = revealContext?.boundsOptions;
  const hoveredByHitTest =
    allowMouseHoverReveal &&
    (liveSurfaceContainsRevealMousePoint(liveMesh, mouseOptions, revealContext) ||
      (!!secondaryMesh && liveSurfaceContainsRevealMousePoint(secondaryMesh, mouseOptions, revealContext)));
  const hoveredByElevation =
    Number.isFinite(hoverFadeElevation) &&
    Number.isFinite(surfaceElevation) &&
    sameSurfaceElevation(surfaceElevation, hoverFadeElevation) &&
    (hoverFadeState?.hovered === true || !!tileObject) &&
    (liveSurfaceBoundsContainMousePoint(liveMesh, boundsOptions, revealContext) ||
      (!!secondaryMesh && liveSurfaceBoundsContainMousePoint(secondaryMesh, boundsOptions, revealContext)));
  const hoveredByState =
    hoverFadeState?.hovered === true &&
    (liveSurfaceBoundsContainMousePoint(liveMesh, boundsOptions, revealContext) ||
      (!!secondaryMesh && liveSurfaceBoundsContainMousePoint(secondaryMesh, boundsOptions, revealContext)));
  const hovered = hoveredByHitTest || hoveredByElevation || hoveredByState;
  const tokenOptions = revealContext?.tokenOptions ?? { tileObject, elevation: surfaceElevation };
  if (revealContext) {
    tokenOptions.tileObject = tileObject;
    tokenOptions.elevation = surfaceElevation;
  }
  const explicit =
    liveSurfaceIsExplicitlyRevealedByControlledToken(liveMesh, tokenOptions, revealContext) ||
    (!!secondaryMesh && liveSurfaceIsExplicitlyRevealedByControlledToken(secondaryMesh, tokenOptions, revealContext));
  const faded = hoverFadeState?.faded === true;
  const fading = hoverFadeState?.fading === true;
  const occluded =
    liveMesh?.occluded === true ||
    secondaryMesh?.occluded === true ||
    tileObject?.occluded === true ||
    object?.occluded === true ||
    document?.occluded === true ||
    level?.occluded === true;
  const revealed =
    hovered || explicit || faded || occluded || (Number.isFinite(fadeOcclusion) && fadeOcclusion > 0.001);

  return writeLiveSurfaceRevealState(
    revealContext?.revealState,
    revealed,
    hovered,
    explicit,
    faded,
    fading,
    occluded,
    Number.isFinite(fadeOcclusion) ? fadeOcclusion : 0,
    Number.isFinite(alpha) ? alpha : 1,
  );
}

/**
 * Fill a scan-local reveal result or return an independent public result.
 *
 * @param {object|null|undefined} result
 * @param {boolean} revealed
 * @param {boolean} hovered
 * @param {boolean} explicit
 * @param {boolean} faded
 * @param {boolean} fading
 * @param {boolean} occluded
 * @param {number} fadeOcclusion
 * @param {number} alpha
 * @returns {object}
 * @private
 */
function writeLiveSurfaceRevealState(
  result,
  revealed,
  hovered,
  explicit,
  faded,
  fading,
  occluded,
  fadeOcclusion,
  alpha,
) {
  if (!result) return { revealed, hovered, explicit, faded, fading, occluded, fadeOcclusion, alpha };
  result.revealed = revealed;
  result.hovered = hovered;
  result.explicit = explicit;
  result.faded = faded;
  result.fading = fading;
  result.occluded = occluded;
  result.fadeOcclusion = fadeOcclusion;
  result.alpha = alpha;
  return result;
}

/**
 * Share pointer and token inputs during one synchronous surface inspection.
 *
 * @param {number} hoverFadeElevation
 * @returns {object}
 * @private
 */
function createLiveSurfaceRevealContext(hoverFadeElevation) {
  return {
    hoverFadeElevation,
    mousePosition: canvas?.mousePosition ?? null,
    sampleInset: Number.NaN,
    samplePoints: null,
    controlledTokens: null,
    boundsOptions: {},
    pointOptions: [{ useTextureThreshold: false }, { useTextureThreshold: true }],
    surfaceOptions: { mesh: null, object: null, document: null, level: null, elevation: Number.NaN },
    tokenOptions: { tileObject: null, elevation: Number.NaN },
    revealState: {},
  };
}

/**
 * Retain controlled-token records for lazy sampling during one synchronous inspection.
 *
 * @param {object} revealContext
 * @returns {Array<{token:object,center:object|null,elevation:number,prepared:boolean}>}
 * @private
 */
function getLiveSurfaceRevealTokenSamples(revealContext) {
  if (revealContext.controlledTokens) return revealContext.controlledTokens;
  const samples = [];
  for (const token of canvas?.tokens?.controlled ?? []) {
    samples.push({ token, center: null, elevation: Number.NaN, prepared: false });
  }
  revealContext.controlledTokens = samples;
  return samples;
}

/**
 * Return whether a Pixi render texture can be rebound safely.
 *
 * @param {PIXI.RenderTexture|null|undefined} texture
 * @returns {boolean}
 * @private
 */
function fxmCanBindRenderTexture(texture) {
  if (!texture || texture.destroyed) return false;
  const baseTexture = texture.baseTexture ?? null;
  if (!baseTexture || baseTexture.destroyed) return false;
  return true;
}

/**
 * Prepare the renderer for a manual cached-container render.
 *
 * @param {PIXI.Renderer|null|undefined} renderer
 * @returns {boolean}
 * @private
 */
function fxmPrepareManualCachedContainerRender(renderer) {
  const renderTextureSystem = renderer?.renderTexture ?? null;
  if (!renderTextureSystem || typeof renderTextureSystem.bind !== "function") return false;

  const current = renderTextureSystem.current ?? null;
  if (!current || fxmCanBindRenderTexture(current)) return true;

  try {
    renderTextureSystem.bind(null);
    return true;
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  }
}

const cachedRenderTransformOrigin = { x: 0, y: 0 };
const cachedRenderTransformPoint = { x: 0, y: 0 };

/**
 * Refresh the display transform hierarchy before direct rendering.
 * @param {PIXI.Container|null|undefined} container
 * @returns {boolean}
 * @private
 */
function fxmRefreshCachedContainerTransformsForRender(container) {
  if (!container || container.destroyed || typeof container.toGlobal !== "function") return false;

  try {
    container.toGlobal(cachedRenderTransformOrigin, cachedRenderTransformPoint, false);
    for (const child of container.children ?? []) {
      if (!child || child.destroyed || child.visible === false) continue;
      child.updateTransform?.();
    }
    return true;
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  }
}

/**
 * Flush pending perception and primary surface updates before sampling live native-Level overlays.
 *
 * Suppression masks rely on the currently rendered upper-level surfaces. Hover-fade and controlled-token reveals are driven by live primary state and can lag one frame behind document state unless pending render flags are applied first. When Foundry's core tickers have already run, callers may skip those broader updates while still flushing the auto-render-disabled occlusion mask if it is dirty.
 *
 * During canvas startup, Foundry can briefly report a ready canvas while Tile placeables are not yet attached to their owning layer. Applying perception render flags in that window can call Tile._refreshState against an undefined layer and black out the canvas. In that case the sync is deferred to a later frame.
 *
 * @param {{ presyncedCoreState?: boolean }} [options]
 * @returns {{ ready: boolean, occlusionChanged: boolean, occlusionRevision: number }}
 */
export function syncCanvasLiveLevelSurfaceState({ presyncedCoreState = false } = {}) {
  const activeCanvas = globalThis.canvas ?? null;
  const unavailable = () => ({
    ready: false,
    occlusionChanged: false,
    occlusionRevision: canvasLiveLevelSurfaceOcclusionRevision,
  });

  try {
    if (!activeCanvas?.ready || !activeCanvas?.scene || !activeCanvas?.primary || activeCanvas.primary.destroyed)
      return unavailable();

    if (!presyncedCoreState) {
      const tileLayer = activeCanvas?.tiles ?? null;
      if (!activeCanvas?.perception || !tileLayer || tileLayer.destroyed) return unavailable();

      const generation = Number(globalThis.game?.release?.generation);
      if (generation !== 13 && generation !== 14) return unavailable();
      const ready = (tile) => {
        if (!tile || tile.destroyed) return true;
        const layer = tile.layer;
        if (layer !== tileLayer || layer.destroyed || tile.document?.parent !== activeCanvas.scene) return false;
        return generation === 14 ? !!tile.controls?.handles : !!(tile.frame?.border && tile.frame?.handle);
      };
      for (const tile of tileLayer.placeables) if (!ready(tile)) return unavailable();
      for (const tile of tileLayer.preview?.children ?? []) if (!ready(tile)) return unavailable();

      activeCanvas.perception.applyRenderFlags?.();
      activeCanvas.primary.update?.();
      activeCanvas.primary.refreshPrimarySpriteMesh?.();
    }
  } catch (err) {
    logger.debug("FXMaster:", err);
    return unavailable();
  }

  /**
   * CanvasOcclusionMask is a CachedContainer with autoRender disabled. Rendering occurs only when Foundry marks the mask dirty so subsequent Level-texture capture samples the same SURFACE state as the primary canvas shader. Incrementing a local revision before rendering preserves an invalidation signal after CachedContainer#render clears renderDirty, including token-aperture movement that leaves public occluded-surface membership unchanged.
   */
  let occlusionChanged = false;
  try {
    const occlusionMask = activeCanvas?.masks?.occlusion ?? null;
    const renderer = activeCanvas?.app?.renderer ?? null;
    if (occlusionMask?.renderDirty && renderer && typeof occlusionMask.render === "function") {
      if (!fxmCanBindRenderTexture(occlusionMask.renderTexture)) return unavailable();
      if (!fxmPrepareManualCachedContainerRender(renderer)) return unavailable();
      if (!fxmRefreshCachedContainerTransformsForRender(occlusionMask)) return unavailable();
      occlusionChanged = true;
      canvasLiveLevelSurfaceOcclusionRevision += 1;
      occlusionMask.render(renderer);
    }
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  return {
    ready: true,
    occlusionChanged,
    occlusionRevision: canvasLiveLevelSurfaceOcclusionRevision,
  };
}

/**
 * Synchronize weather masks before effect sampling.
 * @param {{ presyncedCoreState?: boolean, forceDirty?: boolean }} [options]
 * @returns {{ ready: boolean, occlusionChanged: boolean, occlusionRevision: number, depthChanged: boolean, depthRevision: number }}
 */
export function syncCanvasNativeWeatherOcclusionState({ presyncedCoreState = false, forceDirty = false } = {}) {
  const liveState = syncCanvasLiveLevelSurfaceState({ presyncedCoreState });
  const unavailable = () => ({
    ready: false,
    occlusionChanged: liveState?.occlusionChanged === true,
    occlusionRevision: Number(liveState?.occlusionRevision ?? canvasLiveLevelSurfaceOcclusionRevision),
    depthChanged: false,
    depthRevision: canvasNativeWeatherDepthRevision,
  });

  if (liveState?.ready !== true) return unavailable();

  const activeCanvas = globalThis.canvas ?? null;
  let depthChanged = false;
  try {
    const depthMask = activeCanvas?.masks?.depth ?? null;
    const renderer = activeCanvas?.app?.renderer ?? null;
    if (forceDirty && depthMask && "renderDirty" in depthMask) depthMask.renderDirty = true;
    if (depthMask?.renderDirty && renderer && typeof depthMask.render === "function") {
      if (!fxmCanBindRenderTexture(depthMask.renderTexture)) return unavailable();
      if (!fxmPrepareManualCachedContainerRender(renderer)) return unavailable();
      depthChanged = true;
      canvasNativeWeatherDepthRevision += 1;
      depthMask.render(renderer);
    }
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  return {
    ready: true,
    occlusionChanged: liveState?.occlusionChanged === true,
    occlusionRevision: Number(liveState?.occlusionRevision ?? canvasLiveLevelSurfaceOcclusionRevision),
    depthChanged,
    depthRevision: canvasNativeWeatherDepthRevision,
  };
}

/**
 * Resolve the live display object and linked placeable/document for a native Level surface.
 *
 * @param {{ mesh?: object|null, object?: object|null }} [surface]
 * @returns {{ mesh: PIXI.DisplayObject|null, linkedObject: object|null }}
 * @private
 */
function resolveLiveLevelSurfaceMembers({ mesh = null, object = null } = {}) {
  const linkedObject = object ?? fxmLinkedPlaceableFromDisplayObject(mesh);
  const linkedMesh = linkedObject?.mesh ?? linkedObject?.primaryMesh ?? linkedObject?.sprite ?? null;
  const displayObject = linkedMesh ?? mesh ?? linkedObject ?? null;
  return { mesh: displayObject, linkedObject };
}

/**
 * Return whether a live surface contains a canvas point.
 *
 * @param {PIXI.DisplayObject|null|undefined} mesh
 * @param {{x:number,y:number}|PIXI.Point|null|undefined} point
 * @param {{ useTextureThreshold?: boolean }} [options]
 * @returns {boolean}
 * @private
 */
function liveLevelSurfaceContainsPoint(mesh, point, { useTextureThreshold = false } = {}) {
  if (!mesh || mesh.destroyed || mesh.visible === false || mesh.renderable === false) return false;
  if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return false;
  if (typeof mesh?.containsCanvasPoint !== "function") return false;

  const baseThreshold = Number(mesh?.textureAlphaThreshold ?? 0) || 0;
  const threshold = useTextureThreshold ? Math.max(baseThreshold, 0.05) : baseThreshold;

  try {
    return !!mesh.containsCanvasPoint(point, threshold);
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  }
}

/**
 * Return whether the current mouse position is meaningfully inside a live surface.
 *
 * Edge-triggered hover checks can report a hit before the roof has visibly revealed. A small cross-sample keeps suppression refresh aligned with the actually visible reveal.
 *
 * @param {PIXI.DisplayObject|null|undefined} mesh
 * @param {{ useTextureThreshold?: boolean, inset?: number, requiredHits?: number }} [options]
 * @returns {boolean}
 * @private
 */
function liveLevelSurfaceContainsRevealMousePoint(
  mesh,
  { useTextureThreshold = false, inset = 2.5, requiredHits = 3 } = {},
) {
  const mousePosition = canvas?.mousePosition ?? null;
  if (!mousePosition) return false;

  const samplePoints = [
    mousePosition,
    { x: mousePosition.x + inset, y: mousePosition.y },
    { x: mousePosition.x - inset, y: mousePosition.y },
    { x: mousePosition.x, y: mousePosition.y + inset },
    { x: mousePosition.x, y: mousePosition.y - inset },
  ];

  let hits = 0;
  for (const point of samplePoints) {
    if (!liveLevelSurfaceContainsPoint(mesh, point, { useTextureThreshold })) continue;
    hits += 1;
  }

  return hits >= requiredHits;
}

/**
 * Resolve the live hover-fade state object for a native Level surface.
 *
 * @param {PIXI.DisplayObject|null|undefined} mesh
 * @param {object|null|undefined} linkedObject
 * @returns {object|null}
 * @private
 */
function getLiveLevelSurfaceHoverFadeState(mesh, linkedObject) {
  return getRenderedHoverFadeState(mesh, linkedObject, linkedObject?.mesh);
}

/**
 * Resolve the current fade/occlusion amount for a native Level surface.
 *
 * @param {PIXI.DisplayObject|null|undefined} mesh
 * @param {object|null|undefined} linkedObject
 * @returns {number}
 * @private
 */
function getLiveLevelSurfaceFadeOcclusion(mesh, linkedObject) {
  return Math.max(
    getRenderedOcclusionState(mesh)?.fade ?? 0,
    getRenderedOcclusionState(linkedObject?.mesh)?.fade ?? 0,
    getLiveLevelSurfaceHoverFadeState(mesh, linkedObject)?.occlusion ?? 0,
  );
}

/**
 * Resolve the effective elevation for a live native-Level surface.
 *
 * @param {{ mesh?: object|null, object?: object|null, document?: foundry.abstract.Document|null, level?: object|null, elevation?: number }} [surface]
 * @returns {number}
 * @private
 */
function getLiveLevelSurfaceElevation({
  mesh = null,
  object = null,
  document = null,
  level = null,
  elevation = Number.NaN,
} = {}) {
  const linkedObject = object ?? fxmLinkedPlaceableFromDisplayObject(mesh);
  const documentElevation = document?.elevation;
  const linkedElevation = linkedObject?.document?.elevation;
  for (const value of [
    elevation,
    mesh?.elevation,
    level?.elevation?.bottom,
    typeof documentElevation === "object" ? documentElevation?.bottom : documentElevation,
    typeof linkedElevation === "object" ? linkedElevation?.bottom : linkedElevation,
    linkedObject?.elevation,
  ]) {
    if (typeof value === "number" && !Number.isNaN(value)) return value;
  }
  return Number.NaN;
}

/**
 * Return whether a live upper-Level surface is currently revealed by hover or a controlled token.
 *
 * Native scene-level suppression preserves visible higher-level roofs by restoring their live surfaces on top of lower-level suppression regions. When that roof is hovered or explicitly revealed for a controlled token, the restore pass must stand down so the lower-level suppression can show through immediately.
 *
 * @param {{ mesh?: object|null, object?: object|null, document?: foundry.abstract.Document|null, level?: object|null, elevation?: number }} [surface]
 * @returns {boolean}
 */
export function isLiveLevelSurfaceRevealActive({
  mesh = null,
  object = null,
  document = null,
  level = null,
  elevation = Number.NaN,
} = {}) {
  const { mesh: displayObject, linkedObject } = resolveLiveLevelSurfaceMembers({ mesh, object });
  if (!displayObject || displayObject.destroyed) return false;
  if (displayObject.visible === false || displayObject.renderable === false) return false;

  const hoverFadeState = getLiveLevelSurfaceHoverFadeState(displayObject, linkedObject);
  if (hoverFadeState?.faded) return true;

  const surfaceDocument = linkedObject?.document ?? object?.document ?? document ?? null;
  const allowMouseHoverReveal = liveLevelSurfaceAllowsMouseHoverReveal(linkedObject, surfaceDocument, hoverFadeState);
  const fadeOcclusion = getLiveLevelSurfaceFadeOcclusion(displayObject, linkedObject);
  if (Number.isFinite(fadeOcclusion) && fadeOcclusion > 0) {
    if (allowMouseHoverReveal && liveLevelSurfaceContainsRevealMousePoint(displayObject, { useTextureThreshold: true }))
      return true;
    if (linkedObject?.occluded === true || displayObject?.occluded === true) return true;
  }

  if (allowMouseHoverReveal && liveLevelSurfaceContainsRevealMousePoint(displayObject, { useTextureThreshold: true }))
    return true;

  const surfaceElevation = getLiveLevelSurfaceElevation({
    mesh: displayObject,
    object: linkedObject,
    document: surfaceDocument,
    level: level ?? displayObject?.level ?? linkedObject?.level ?? linkedObject?.document?.level ?? null,
    elevation,
  });
  const surfaceLevelIds = getDocumentLevelsSet(surfaceDocument ?? linkedObject ?? null);

  for (const token of canvas?.tokens?.controlled ?? []) {
    if (!token || token.destroyed || token?.document?.hidden) continue;

    const tokenCenter = getLiveLevelSurfaceTokenCenter(token);
    if (!tokenCenter) continue;
    if (!liveLevelSurfaceContainsPoint(displayObject, tokenCenter, { useTextureThreshold: true })) continue;

    const tokenElevation = Number(token?.elevation ?? token?.document?.elevation ?? Number.NaN);
    if (
      Number.isFinite(surfaceElevation) &&
      Number.isFinite(tokenElevation) &&
      surfaceElevation <= tokenElevation + 0.01
    )
      continue;

    const tokenLevels = getDocumentLevelsSet(token?.document ?? null);
    if (surfaceLevelIds?.size && tokenLevels?.size) {
      let sharesLevel = false;
      for (const levelId of tokenLevels) {
        if (!surfaceLevelIds.has(levelId)) continue;
        sharesLevel = true;
        break;
      }
      if (sharesLevel) continue;
    }

    return true;
  }

  return false;
}

/**
 * Monotonic revision of Foundry's rendered occlusion mask.
 *
 * The public occluded-surface set describes membership, but a controlled-token aperture can move within the same surface without changing that set. Foundry marks CanvasOcclusionMask dirty for those updates; preserving a revision when the dirty mask is rendered gives suppression masks a compact content-change signal without using raw pointer coordinates.
 *
 * @type {number}
 * @private
 */
let canvasLiveLevelSurfaceOcclusionRevision = 0;
let canvasNativeWeatherDepthRevision = 0;

/**
 * Same-frame cache for the sampled native-Level surface signature.
 *
 * Foundry applies primary and perception updates before FXMaster's low-priority tickers. Multiple FXMaster consumers can therefore reuse one sample for the same rendered frame instead of repeating Level-texture, Tile, and reveal-state inspection.
 *
 * @type {{ frameTime: number, values: Map<string, { key: string, forceRefresh: boolean }> }}
 * @private
 */
const canvasLiveLevelSurfaceStateFrameCache = {
  frameTime: Number.NaN,
  values: new Map(),
};

let liveSurfaceScreenView = null;
let liveSurfaceScreenFrameSerial = 0;

/**
 * Identify changed screen coordinates without retaining a surface snapshot across moving frames.
 *
 * @param {Scene|null|undefined} scene
 * @param {object|null} level
 * @param {number} frameTime
 * @returns {string|null}
 * @private
 */
function movingLiveSurfaceScreenFrameKey(scene, level, frameTime) {
  if (scene !== canvas?.scene || !level || !Number.isFinite(frameTime)) return null;
  const primary = canvas?.primary;
  const stage = canvas?.stage;
  const renderer = canvas?.app?.renderer;
  const ticker = canvas?.app?.ticker;
  if (!primary || !stage || !renderer || !ticker) return null;
  let viewKey;
  try {
    const matrix = snappedStageMatrix();
    const viewport = getCssViewportMetrics();
    const values = [matrix.a, matrix.b, matrix.c, matrix.d, matrix.tx, matrix.ty];
    if (!values.every(Number.isFinite) || !(viewport.cssW > 0 && viewport.cssH > 0)) return null;
    viewKey = `${viewport.key}:${values.join(":")}`;
  } catch (err) {
    logger.debug("FXMaster:", err);
    return null;
  }
  const prior = liveSurfaceScreenView;
  if (
    !prior ||
    prior.scene !== scene ||
    prior.level !== level ||
    prior.primary !== primary ||
    prior.stage !== stage ||
    prior.renderer !== renderer ||
    prior.ticker !== ticker
  ) {
    liveSurfaceScreenView = {
      scene,
      level,
      primary,
      stage,
      renderer,
      ticker,
      viewKey,
      frameTime,
      changedAt: null,
      serial: ++liveSurfaceScreenFrameSerial,
    };
    return null;
  }
  const changed = prior.viewKey !== viewKey;
  if (changed || prior.frameTime !== frameTime) {
    prior.changedAt = changed ? frameTime : null;
    prior.viewKey = viewKey;
    prior.frameTime = frameTime;
    prior.serial = ++liveSurfaceScreenFrameSerial;
  }
  return prior.changedAt === frameTime ? `fxm-moving-surface:${prior.serial}` : null;
}

/**
 * @type {WeakMap<Set<string>, {values:string[],key:string}>}
 */
const liveSurfaceLevelIdKeys = new WeakMap();

/** Retain validated signature fragments independently for settled and transient fade sampling. */
const liveSurfaceSignatureRows = {
  levels: [new WeakMap(), new WeakMap()],
  tiles: [new WeakMap(), new WeakMap()],
  scenes: new WeakMap(),
};
const LIVE_SURFACE_SIGNATURE_HISTORY_MAX = 8;
let liveSurfaceSignatureScene = null;
let liveSurfaceSignaturePrimary = null;
let liveSurfaceSignatureSerial = 0;

/**
 * Release signature records when the active scene or primary group changes.
 *
 * @returns {void}
 * @private
 */
function prepareLiveSurfaceSignatureCache() {
  const scene = canvas?.scene ?? null;
  const primary = canvas?.primary ?? null;
  if (scene === liveSurfaceSignatureScene && primary === liveSurfaceSignaturePrimary) return;
  liveSurfaceSignatureScene = scene;
  liveSurfaceSignaturePrimary = primary;
  liveSurfaceSignatureRows.levels = [new WeakMap(), new WeakMap()];
  liveSurfaceSignatureRows.tiles = [new WeakMap(), new WeakMap()];
  liveSurfaceSignatureRows.scenes = new WeakMap();
}

/**
 * Format a Level texture signature from sampled inputs.
 *
 * @param {object} input
 * @param {boolean} includeTransientFades
 * @returns {string}
 * @private
 */
function formatLiveLevelTextureSignature(input, includeTransientFades) {
  const {
    levelId,
    textureId,
    visible,
    renderable,
    alpha,
    fadeOcclusion,
    fading,
    faded,
    transformKey,
    textureKey,
    anchorX,
    anchorY,
  } = input;
  const alphaKey = Number.isFinite(alpha) ? alpha.toFixed(3) : "NaN";
  const fadeKey = includeTransientFades
    ? Number.isFinite(fadeOcclusion)
      ? fadeOcclusion.toFixed(3)
      : "NaN"
    : faded
    ? "settled-faded"
    : "settled-visible";
  return `lt:${levelId}:${textureId}:${visible}:${renderable}:${alphaKey}:${fadeKey}:${
    includeTransientFades && fading ? 1 : 0
  }:${faded ? 1 : 0}:${transformKey}:${textureKey}:${anchorX}:${anchorY}`;
}

/**
 * Validate current Level texture inputs before reusing a formatted signature.
 *
 * @param {object} mesh
 * @param {string|number} levelId
 * @param {string|number} textureId
 * @param {number} visible
 * @param {number} renderable
 * @param {number} alpha
 * @param {number} fadeOcclusion
 * @param {boolean} fading
 * @param {boolean} faded
 * @param {string} transformKey
 * @param {string} textureKey
 * @param {number} anchorX
 * @param {number} anchorY
 * @param {boolean} includeTransientFades
 * @returns {string}
 * @private
 */
function liveLevelTextureSignature(
  mesh,
  levelId,
  textureId,
  visible,
  renderable,
  alpha,
  fadeOcclusion,
  fading,
  faded,
  transformKey,
  textureKey,
  anchorX,
  anchorY,
  includeTransientFades,
) {
  const cache = liveSurfaceSignatureRows.levels[includeTransientFades ? 1 : 0];
  const cacheable =
    mesh &&
    (typeof mesh === "object" || typeof mesh === "function") &&
    (typeof levelId === "string" || typeof levelId === "number") &&
    (typeof textureId === "string" || typeof textureId === "number") &&
    typeof anchorX === "number" &&
    typeof anchorY === "number";
  const previous = cacheable ? cache.get(mesh) : null;
  if (
    previous &&
    previous.levelId === levelId &&
    previous.textureId === textureId &&
    previous.visible === visible &&
    previous.renderable === renderable &&
    previous.alpha === alpha &&
    previous.fadeOcclusion === fadeOcclusion &&
    previous.fading === fading &&
    previous.faded === faded &&
    previous.transformKey === transformKey &&
    previous.textureKey === textureKey &&
    previous.anchorX === anchorX &&
    previous.anchorY === anchorY
  )
    return previous.key;
  const input = {
    levelId,
    textureId,
    visible,
    renderable,
    alpha,
    fadeOcclusion,
    fading,
    faded,
    transformKey,
    textureKey,
    anchorX,
    anchorY,
  };
  input.key = formatLiveLevelTextureSignature(input, includeTransientFades);
  if (cacheable) cache.set(mesh, input);
  return input.key;
}

/**
 * Format a Tile signature from sampled inputs.
 *
 * @param {object} input
 * @param {boolean} includeTransientFades
 * @returns {string}
 * @private
 */
function formatLiveTileSignature(input, includeTransientFades) {
  const {
    tileId,
    levelId,
    visible,
    renderable,
    alpha,
    fadeOcclusion,
    revealed,
    hovered,
    explicit,
    faded,
    transformKey,
    textureKey,
    elevation,
    assignedLevelsKey,
    anchorX,
    anchorY,
  } = input;
  const alphaKey = Number.isFinite(alpha) ? alpha.toFixed(3) : "NaN";
  const fadeKey = includeTransientFades
    ? Number.isFinite(fadeOcclusion)
      ? fadeOcclusion.toFixed(3)
      : "NaN"
    : faded
    ? "settled-faded"
    : revealed
    ? "settled-revealed"
    : "settled-visible";
  return `tile:${tileId}:${levelId}:${visible}:${renderable}:${alphaKey}:${fadeKey}:${revealed ? 1 : 0}:${
    hovered ? 1 : 0
  }:${explicit ? 1 : 0}:${
    faded ? 1 : 0
  }:${transformKey}:${textureKey}:${elevation}:${assignedLevelsKey}:${anchorX}:${anchorY}`;
}

/**
 * Validate current Tile inputs before reusing a formatted signature.
 *
 * @param {object} mesh
 * @param {string|number} tileId
 * @param {string|number} levelId
 * @param {number} visible
 * @param {number} renderable
 * @param {number} alpha
 * @param {number} fadeOcclusion
 * @param {object} revealState
 * @param {string} transformKey
 * @param {string} textureKey
 * @param {number} elevation
 * @param {string} assignedLevelsKey
 * @param {number} anchorX
 * @param {number} anchorY
 * @param {boolean} includeTransientFades
 * @returns {string}
 * @private
 */
function liveTileSignature(
  mesh,
  tileId,
  levelId,
  visible,
  renderable,
  alpha,
  fadeOcclusion,
  revealState,
  transformKey,
  textureKey,
  elevation,
  assignedLevelsKey,
  anchorX,
  anchorY,
  includeTransientFades,
) {
  const { revealed, hovered, explicit, faded } = revealState;
  const cache = liveSurfaceSignatureRows.tiles[includeTransientFades ? 1 : 0];
  const cacheable =
    mesh &&
    (typeof mesh === "object" || typeof mesh === "function") &&
    (typeof tileId === "string" || typeof tileId === "number") &&
    (typeof levelId === "string" || typeof levelId === "number") &&
    typeof anchorX === "number" &&
    typeof anchorY === "number";
  const previous = cacheable ? cache.get(mesh) : null;
  if (
    previous &&
    previous.tileId === tileId &&
    previous.levelId === levelId &&
    previous.visible === visible &&
    previous.renderable === renderable &&
    previous.alpha === alpha &&
    previous.fadeOcclusion === fadeOcclusion &&
    previous.revealed === revealed &&
    previous.hovered === hovered &&
    previous.explicit === explicit &&
    previous.faded === faded &&
    previous.transformKey === transformKey &&
    previous.textureKey === textureKey &&
    previous.elevation === elevation &&
    previous.assignedLevelsKey === assignedLevelsKey &&
    previous.anchorX === anchorX &&
    previous.anchorY === anchorY
  )
    return previous.key;
  const input = {
    tileId,
    levelId,
    visible,
    renderable,
    alpha,
    fadeOcclusion,
    revealed,
    hovered,
    explicit,
    faded,
    transformKey,
    textureKey,
    elevation,
    assignedLevelsKey,
    anchorX,
    anchorY,
  };
  input.key = formatLiveTileSignature(input, includeTransientFades);
  if (cacheable) cache.set(mesh, input);
  return input.key;
}

/**
 * Reuse a complete signature while every ordered scene fragment remains equal.
 *
 * @param {Scene|null|undefined} scene
 * @param {boolean} includeTransientFades
 * @param {string[]} parts
 * @returns {string}
 * @private
 */
function joinLiveSurfaceSignatures(scene, includeTransientFades, parts) {
  const cacheable = scene && (typeof scene === "object" || typeof scene === "function");
  let sceneCache = cacheable ? liveSurfaceSignatureRows.scenes.get(scene) : null;
  const mode = includeTransientFades ? 1 : 0;
  const previous = sceneCache?.states[mode];
  let unchanged = !!previous && previous.parts.length === parts.length;
  if (unchanged) {
    for (let i = 0; i < parts.length; i++) {
      if (previous.parts[i] !== parts[i]) {
        unchanged = false;
        break;
      }
    }
  }
  if (unchanged) return previous.key;
  const key = parts.join("|");
  if (cacheable) {
    if (!sceneCache) {
      sceneCache = { states: [null, null], settledKeys: new Map() };
      liveSurfaceSignatureRows.scenes.set(scene, sceneCache);
    }
    const state = { parts, key };
    if (!includeTransientFades) {
      let compactKey = sceneCache.settledKeys.get(key);
      if (compactKey) sceneCache.settledKeys.delete(key);
      else compactKey = `fxm-surface:${++liveSurfaceSignatureSerial}`;
      sceneCache.settledKeys.set(key, compactKey);
      if (sceneCache.settledKeys.size > LIVE_SURFACE_SIGNATURE_HISTORY_MAX) {
        sceneCache.settledKeys.delete(sceneCache.settledKeys.keys().next().value);
      }
      state.compactKey = compactKey;
    }
    sceneCache.states[mode] = state;
  }
  return key;
}

/**
 * Encode current Level assignments without cloning unchanged native string sets.
 *
 * @param {object|null|undefined} document
 * @returns {string}
 * @private
 */
function liveSurfaceAssignedLevelIdsKey(document) {
  const doc = document?.document ?? document ?? null;
  const raw = doc?.levels ?? document?.levels ?? null;
  if (
    raw instanceof Set &&
    Object.getPrototypeOf(raw) === Set.prototype &&
    !Object.hasOwn(raw, Symbol.iterator) &&
    raw[Symbol.iterator] === Set.prototype.values
  ) {
    const previous = liveSurfaceLevelIdKeys.get(raw);
    let unchanged = !!previous;
    let index = 0;
    let normalized = true;
    for (const value of raw) {
      if (typeof value !== "string" || !value) {
        normalized = false;
        break;
      }
      if (unchanged && previous.values[index] !== value) unchanged = false;
      index++;
    }
    if (normalized) {
      if (unchanged && index === previous.values.length) return previous.key;
      const values = Array.from(raw);
      const key = values.slice().sort().join(",");
      liveSurfaceLevelIdKeys.set(raw, { values, key });
      return key;
    }
  }
  return Array.from(fxmGetDocumentLevelIds(document) ?? [])
    .sort()
    .join(",");
}

/** Invalidate reusable pixels when native rendered state is unavailable. */
let unvalidatedLiveSurfaceRevision = 0;

/**
 * Inspect the current live native-Level surface state.
 *
 * The result includes a stable signature and optional transient hover-fade state for dynamic Tile-coverage refreshes. Scene-suppression consumers disable transient fade sampling because native Level SURFACE reveals are dirty-state driven and rebuilding a full viewport suppression mask for every frame of an unrelated Tile fade is prohibitively expensive. Raw mouse coordinates are excluded because Foundry changes the occluded-surface set only when the pointer crosses a relevant Define Surface boundary, while `canvas.mousePosition` changes for every pointer event anywhere on the canvas.
 *
 * @param {Scene|null|undefined} [scene=canvas?.scene ?? null]
 * @param {{ presynced?: boolean, includeTransientFades?: boolean, cameraInvalidates?: boolean }} [options] Screen-space consumers can replace signature inspection with a fresh frame key after camera-coordinate changes.
 * @returns {{ key: string, forceRefresh: boolean }}
 */
export function getCanvasLiveLevelSurfaceState(
  scene = canvas?.scene ?? null,
  { presynced = false, includeTransientFades = true, cameraInvalidates = false } = {},
) {
  /**
   * Foundry's occlusion mask remains an autoRender=false CachedContainer after core tickers apply primary and perception state. Dirty-only rendering keeps surface-aware suppression synchronized with the current alpha channel without repeating broader core updates.
   */
  const liveState = syncCanvasLiveLevelSurfaceState({ presyncedCoreState: presynced });
  const { occlusionRevision } = liveState;

  const currentLevel = getCanvasLevel();
  const occlusionMask = canvas?.masks?.occlusion ?? null;
  const occludedSurfaces = Array.from(occlusionMask?.occludedSurfaces ?? []);
  const occludedSurfaceKeys = occludedSurfaces
    .map((surface) => {
      const key = String(surface?.key ?? "");
      const regionId = String(surface?.region?.id ?? surface?.region?._id ?? "");
      const elevation = Number(surface?.elevation ?? Number.NaN);
      const elevationKey = Number.isFinite(elevation) ? elevation.toFixed(3) : "NaN";
      return `${key}:${regionId}:${elevationKey}`;
    })
    .sort();
  const frameTime = Number(canvas?.app?.ticker?.lastTime ?? Number.NaN);
  const frameCacheKey = Number.isFinite(frameTime)
    ? `${scene?.id ?? ""}:${currentLevel?.id ?? ""}:${includeTransientFades ? 1 : 0}:${frameTime.toFixed(
        3,
      )}:${occlusionRevision}:${occludedSurfaceKeys.join(",")}`
    : "";
  if (cameraInvalidates && presynced && !includeTransientFades && liveState.ready === true && frameCacheKey) {
    const movingKey = movingLiveSurfaceScreenFrameKey(scene, currentLevel, frameTime);
    if (movingKey) return { key: `${movingKey}:${frameCacheKey}`, forceRefresh: false };
  }
  if (presynced && frameCacheKey) {
    if (canvasLiveLevelSurfaceStateFrameCache.frameTime !== frameTime) {
      canvasLiveLevelSurfaceStateFrameCache.frameTime = frameTime;
      canvasLiveLevelSurfaceStateFrameCache.values.clear();
    }
    const cached = canvasLiveLevelSurfaceStateFrameCache.values.get(frameCacheKey);
    if (cached) return cached;
  }

  const parts = [];
  prepareLiveSurfaceSignatureCache();
  let forceRefresh = false;
  const hoverFadeElevation = getCanvasPrimaryHoverFadeElevation();
  const revealContext = createLiveSurfaceRevealContext(hoverFadeElevation);
  const hoverKey = Number.isFinite(hoverFadeElevation) ? hoverFadeElevation.toFixed(3) : "NaN";
  parts.push(`scene:${scene?.id ?? ""}`);
  parts.push(`current:${currentLevel?.id ?? ""}`);
  parts.push(`hover:${hoverKey}`);
  parts.push(`occlusion-revision:${occlusionRevision}`);

  /**
   * Foundry exposes the exact live Define Surface entries written into the CanvasOcclusionMask alpha channel. Direct key inclusion allows token selection, token movement, hover, and token-layer state to invalidate suppression masks without reconstructing core's surface-selection algorithm.
   */
  parts.push(`occluded-surfaces:${occludedSurfaceKeys.join(",")}`);

  for (const level of getSceneLevels(scene)) {
    const levelId = level?.id ?? "";
    if (!levelId) continue;
    const bottom = Number(level?.elevation?.bottom ?? Number.NaN);
    const top = Number(level?.elevation?.top ?? Number.NaN);
    const bottomKey = Number.isFinite(bottom) ? bottom.toFixed(3) : "NaN";
    const topKey = Number.isFinite(top) ? top.toFixed(3) : "NaN";
    parts.push(`lvl:${levelId}:${level?.isView ? 1 : 0}:${level?.isVisible ? 1 : 0}:${bottomKey}:${topKey}`);
  }

  for (const [index, mesh] of fxmGetPrimaryLevelTextureMeshes().entries()) {
    if (!mesh) continue;
    const object = mesh?.object ?? null;
    const liveMesh = object === canvas?.primary ? mesh : object?.mesh ?? object?.primaryMesh ?? object?.sprite ?? mesh;
    /**
     * Foundry v14 exposes Define Surface hover and token membership through CanvasOcclusionMask#occludedSurfaces. Full-scene Level textures require per-frame sampling only for live fade state and rendered mesh properties, without repeated geometric mouse or controlled-token hit tests.
     */
    const hoverFadeState = getRenderedHoverFadeState(liveMesh) ?? getRenderedHoverFadeState(mesh) ?? null;
    const levelId =
      mesh?.level?.id ??
      mesh?.level?.document?.id ??
      mesh?.object?.level?.id ??
      mesh?.object?.document?.level?.id ??
      "";
    const alpha = Number(liveMesh?.worldAlpha ?? liveMesh?.alpha ?? mesh?.worldAlpha ?? mesh?.alpha ?? 1);
    const renderedState = getRenderedOcclusionState(liveMesh);
    const secondaryState = liveMesh === mesh ? renderedState : getRenderedOcclusionState(mesh);
    if (!renderedState || !secondaryState) {
      forceRefresh = true;
      parts.push(`unvalidated:${++unvalidatedLiveSurfaceRevision}`);
    }
    const fadeOcclusion = Math.max(renderedState?.fade ?? 0, secondaryState?.fade ?? 0, hoverFadeState?.occlusion ?? 0);
    const fading = hoverFadeState?.fading === true;
    const faded = hoverFadeState?.faded === true;
    if (
      includeTransientFades &&
      (fading || (Number.isFinite(fadeOcclusion) && fadeOcclusion > 0.001 && fadeOcclusion < 0.999))
    ) {
      forceRefresh = true;
    }

    const textureId =
      liveMesh?.texture?.baseTexture?.cacheId ??
      liveMesh?.texture?.baseTexture?.resource?.url ??
      liveMesh?.texture?.baseTexture?.resource?.src ??
      liveMesh?.texture?.baseTexture?.uid ??
      mesh?.texture?.baseTexture?.cacheId ??
      mesh?.texture?.baseTexture?.resource?.url ??
      mesh?.texture?.baseTexture?.resource?.src ??
      mesh?.texture?.baseTexture?.uid ??
      index;
    const visible = liveMesh?.visible === false ? 0 : 1;
    const renderable = liveMesh?.renderable === false ? 0 : 1;
    parts.push(
      liveLevelTextureSignature(
        mesh,
        levelId,
        textureId,
        visible,
        renderable,
        alpha,
        fadeOcclusion,
        fading,
        faded,
        localTransformChainKey(liveMesh, canvas?.stage),
        textureContentKey(liveMesh?.texture ?? mesh?.texture),
        liveMesh?.anchor?.x ?? 0,
        liveMesh?.anchor?.y ?? 0,
        !!includeTransientFades,
      ),
    );
  }

  const tileMeshes = fxmGetPrimaryTileMeshes();
  for (const [index, mesh] of tileMeshes.entries()) {
    if (!mesh) continue;
    const tileObject = fxmLinkedPlaceableFromDisplayObject(mesh);
    const liveMesh = tileObject?.mesh ?? mesh;
    const document = tileObject?.document ?? tileObject ?? null;
    const elevation = Number(mesh?.elevation ?? document?.elevation ?? tileObject?.elevation ?? Number.NaN);
    const level = mesh?.level ?? tileObject?.level ?? document?.level ?? null;
    const surfaceOptions = revealContext.surfaceOptions;
    surfaceOptions.mesh = liveMesh;
    surfaceOptions.object = tileObject;
    surfaceOptions.document = document;
    surfaceOptions.level = level;
    surfaceOptions.elevation = elevation;
    const revealState = inspectLiveSurfaceRevealState(liveMesh, surfaceOptions, revealContext);
    const tileId = tileObject?.document?.id ?? tileObject?.id ?? index;
    const levelId = mesh?.level?.id ?? tileObject?.level?.id ?? tileObject?.document?.level?.id ?? "";
    const alpha = Number(
      liveMesh?.worldAlpha ??
        liveMesh?.alpha ??
        mesh?.worldAlpha ??
        mesh?.alpha ??
        tileObject?.alpha ??
        tileObject?.document?.alpha ??
        0,
    );
    const fadeOcclusion = Number(revealState.fadeOcclusion);
    if (!getRenderedOcclusionState(liveMesh) || (liveMesh !== mesh && !getRenderedOcclusionState(mesh))) {
      forceRefresh = true;
      parts.push(`unvalidated:${++unvalidatedLiveSurfaceRevision}`);
    }
    if (
      includeTransientFades &&
      (revealState.fading || (Number.isFinite(fadeOcclusion) && fadeOcclusion > 0.001 && fadeOcclusion < 0.999))
    ) {
      forceRefresh = true;
    }

    const visible = liveMesh?.visible === false ? 0 : 1;
    const renderable = liveMesh?.renderable === false ? 0 : 1;
    parts.push(
      liveTileSignature(
        mesh,
        tileId,
        levelId,
        visible,
        renderable,
        alpha,
        fadeOcclusion,
        revealState,
        localTransformChainKey(liveMesh, canvas?.stage),
        textureContentKey(liveMesh?.texture ?? mesh?.texture),
        elevation,
        liveSurfaceAssignedLevelIdsKey(document),
        liveMesh?.anchor?.x ?? 0,
        liveMesh?.anchor?.y ?? 0,
        !!includeTransientFades,
      ),
    );
  }

  const value = { key: joinLiveSurfaceSignatures(scene, includeTransientFades, parts), forceRefresh };
  if (!includeTransientFades) {
    const state = liveSurfaceSignatureRows.scenes.get(scene)?.states[0];
    if (state?.key === value.key && state.compactKey) {
      Object.defineProperty(value, "__fxmasterSignatureKey", { value: state.compactKey });
    }
  }
  if (presynced && frameCacheKey) canvasLiveLevelSurfaceStateFrameCache.values.set(frameCacheKey, value);
  return value;
}

/**
 * Build a lightweight signature describing the current live native-Level surface state.
 *
 * Scene suppression masks need to refresh when visible level overlays change without a camera move, such as hover-fade reveals or controlled-token transparency on upper levels.
 *
 * @param {Scene|null|undefined} [scene=canvas?.scene ?? null]
 * @param {{ presynced?: boolean, includeTransientFades?: boolean }} [options]
 * @returns {string}
 */
export function buildCanvasLiveLevelSurfaceSignature(scene = canvas?.scene ?? null, options = {}) {
  return getCanvasLiveLevelSurfaceState(scene, options).key;
}

/** Return a display label for a scene Level. */
export function getSceneLevelLabel(level) {
  const candidates = [level?.name, level?.id];

  for (const candidate of candidates) {
    if (candidate == null) continue;
    const text = String(candidate).trim();
    if (text) return text;
  }

  return String(level?.id ?? game.i18n.localize("FXMASTER.Common.Unknown"));
}

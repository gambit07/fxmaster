import { tokenIsDirectlyHovered } from "./token-helpers.js";
import { getRenderedHoverFadeState, getRenderedOcclusionState } from "./native-render-state.js";
import {
  displayObjectHasVisiblePixels as _displayObjectHasVisiblePixels,
  getTokenCenterPoint as _getTokenCenterPoint,
  resolveTilePlaceable as _resolveTilePlaceable,
  destroyTextureDeferred as _destroyTextureDeferred,
} from "./canvas-helpers.js";
import { renderTexturePass } from "./render-texture-pass.js";
import { SceneObjectCaptureBatch } from "./scene-object-capture-batch.js";
import { LiveTileMaskBatch } from "./live-tile-mask-batch.js";
import { TileSpriteContent } from "./tile-sprite-content.js";
import { DynamicRingMaskBatch } from "./dynamic-ring-mask-batch.js";
import { CutoutMaskPass } from "./cutout-mask-pass.js";
import { SceneMaskPass } from "./scene-mask-pass.js";
import { SurfaceCoveragePass } from "./surface-coverage-pass.js";
import { packageId } from "../constants.js";
import { logger } from "../logger.js";
import { renderTextureSize, renderTextureMatches } from "./render-textures.js";
import { matrixCacheKey, textureContentKey } from "./render-state.js";
import {
  traceRegionShapePIXI,
  traceRegionShapePath2D,
  regionMaskTraceShapes,
  regionMaskGeometrySignature,
  estimateRegionInradius,
  getEventGate,
  getRegionElevationWindow,
  inRangeElev,
  regionWorldBounds,
  regionWorldBoundsAligned,
} from "./geometry.js";
import {
  getCssViewportMetrics,
  rawStageMatrix,
  getRendererMaxTextureSize,
  safeMaskResolutionForCssArea,
  safeResolutionForCssArea,
  snappedStageMatrix,
  projectRectToQuad,
  projectedQuadBounds,
  matrixPreservesAxisAlignment,
} from "./viewport.js";
import {
  fxmDocumentIncludedInLevel,
  fxmDocumentLocatedInLevel,
  fxmGetPrimaryLevelTextureMeshes,
  fxmGetPrimaryTileMeshes,
  fxmPrimaryCanvasObjectIsLive,
  fxmLevelBottom,
  fxmLevelIsAbove,
  fxmLevelTop,
  fxmReadRegionBehaviorRuntimeState,
  fxmResolveLevelIdsFromConfiguredSources,
  fxmGetLevelTexturePlan,
  fxmCollectComparableSourcePaths,
  fxmGetComparableSourcePathResult,
  fxmCreateSourcePathContext,
  fxmLinkedPlaceableFromDisplayObject,
  fxmGetCanvasLevelTextureSurfaceOcclusion,
  fxmGetPlaceableTargetAlphaCompat,
  fxmUpdateDisplayObjectWorldTransform,
  fxmDisplayObjectTransformSignature,
} from "./foundry-public.js";
import {
  getCanvasLevel,
  getCanvasPrimaryHoverFadeElevation,
  getCanvasLiveLevelSurfaceRevealState,
  getCanvasLiveLevelSurfaceState,
  getDocumentLevelsSet,
  getSceneLevels,
  getTileOcclusionModes,
  dispatchCanvasPointerMoveNow,
  inferVisibleLevelForDocument,
  isDocumentOnCurrentCanvasLevel,
  syncCanvasNativeWeatherOcclusionState,
} from "./compat.js";

let _tmpRTCopySprite = null;
let _tmpCutoutMaskPass = null;
let _tmpTokensEraseSprite = null;
let _tmpTileMaskClearContainer = null;
let _tmpTileMaskSpriteContainer = null;
let _tmpLiveTileMaskBatch = null;
let _tileSpriteContent = null;
let _tmpDynamicRingMaskBatch = null;
let _sceneObjectCaptureBatch = null;
/**
 * @type {WeakMap<object|Function, object>}
 */
let _preservedObjectCacheKeys = new WeakMap();
/** Monotonic identities prevent cache-key collisions after signature caches are cleared. */
let _nativePreservedObjectSerial = 0;
let _tmpTileWeatherRevealSolidRT = null;
let _tmpTileWeatherRevealVisibleRT = null;
let _tmpTileWeatherRevealPass = null;
let _tmpTileWeatherRevealSprite = null;
let _tmpTileWeatherRevealFilter = null;
let _tmpTileRadialRevealShapeContainer = null;
let _tmpTileRadialRevealGraphics = null;
let _tmpTileRadialVisibleRT = null;
let _tmpTileRadialVisibleSprite = null;
let _tmpTokenMaskContainer = null;
let _tmpTokenLevelCoverRT = null;
let _tmpTokenLevelCutoutRT = null;
let _tmpTokenLevelEraseSprite = null;
let _tmpTokenLevelCoverContainer = null;
const _tmpTokenLevelCoverSprites = [];
let _tmpOrderedTokenMaskContainer = null;
const _tmpOrderedTokenCoverSprites = [];
let _tmpComposeTilesCoverageRT = null;
let _tmpUpperLevelCoverageRT = null;
let _tmpUpperLevelCoverageObjectRT = null;
let _tmpUpperLevelCoverageEraseSprite = null;
let _tmpUpperLevelCoverageProxyContainer = null;
let _tmpUpperLevelCoverageProxySprite = null;
let _tmpUpperLevelCoverageSurfaceSprite = null;
let _tmpUpperLevelCoverageSurfaceFilter = null;
let _tmpUpperLevelCoveragePass = null;
let _tmpUpperLevelCoverageCacheKey = null;
let _tmpUpperLevelCoverageCacheValue = undefined;

/** Compact identities remain unique when coverage caches are cleared. */
let _belowObjectCoverageSerial = 0;

/** @type {WeakMap<object, {values:Array<*>, signature:string, key:string}>} */
let _tileCoverageSignatureCache = new WeakMap();

/** @type {WeakMap<object, {values:Array<*>, signature:string, key:string}>} */
let _tokenCoverageSignatureCache = new WeakMap();
const _orderedTokenMaskEligibility = Symbol("orderedTokenMaskEligibility");
const TILE_WEATHER_REVEAL_FRAGMENT = `
  precision highp float;
  varying vec2 vTextureCoord;
  uniform sampler2D uSampler;
  uniform sampler2D occlusionSampler;
  void main() {
    float solid = texture2D(uSampler, vTextureCoord).a;
    float visible = texture2D(occlusionSampler, vTextureCoord).a;
    float coverage = max(solid - visible, 0.0);
    gl_FragColor = vec4(coverage);
  }
`;
const TILE_WEATHER_REVEAL_FILTER_FRAGMENT = `
  precision highp float;
  varying vec2 vTextureCoord;
  uniform sampler2D uSampler;
  uniform sampler2D occlusionSampler;
  uniform vec4 inputSize;
  uniform vec4 outputFrame;
  uniform vec2 viewSize;
  void main() {
    float solid = texture2D(uSampler, vTextureCoord).a;
    vec2 visibleUv = (vTextureCoord * inputSize.xy + outputFrame.xy) / viewSize;
    float visible = texture2D(occlusionSampler, visibleUv).a;
    float coverage = max(solid - visible, 0.0);
    gl_FragColor = vec4(coverage);
  }
`;
const TILE_WEATHER_REVEAL_UV_MATRIX = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
let _coverageTransformKeyCache = new WeakMap();
let _tokenTextureKeyCache = new WeakMap();

let _tileOccludedTokensFrameKey = null;
let _tileOccludedTokensFrameValue = null;

/** Region-mask softening scratch objects. */
let _tmpRegionCanvasSprite = null;

let _tmpSceneSuppressionSprite = null;
let _tmpSceneSuppressionHardMaskRT = null;
let _sceneSuppressionSoftCache = new Map();
let _sceneSuppressionSoftCacheTick = 0;

let _sceneAllowOverlayObjectRT = null;
let _sceneAllowOverlayObjectScratchRT = null;
let _sceneAllowOverlayRegionRT = null;
const _sceneAllowBinaryRegionClips = new WeakMap();
let _sceneAllowOverlayCoverageRT = null;
let _sceneAllowOverlayCoverageScratchRT = null;
let _sceneAllowOverlayCompositeRT = null;
let _sceneAllowOverlaySprite = null;
let _sceneAllowOverlayCoverageSprite = null;
let _sceneAllowOverlayFilter = null;
let _sceneAllowClipPass = null;
let _sceneAllowSurfacePass = null;
let _sceneAllowOverlaySurfaceSprite = null;
let _sceneAllowOverlaySurfaceFilter = null;
let _sceneAllowOverlayClearGfx = null;
let _sceneAllowOverlayShapeGfx = null;

/** Maximum device-independent pixel density used for cached world-space suppression masks. */
const SCENE_SUPPRESSION_SOFT_MAX_PIXELS_PER_WORLD = 1;
/** Maximum texture span for a cached world-space suppression mask. */
const SCENE_SUPPRESSION_SOFT_MAX_TEXTURE_SPAN = 3072;
/** Maximum texel budget for a cached world-space suppression mask. */
const SCENE_SUPPRESSION_SOFT_MAX_TEXTURE_AREA = 2_000_000;
/** Maximum device-independent pixel density used for scene-level world mask atlases. */
const SCENE_MASK_WORLD_ATLAS_MAX_PIXELS_PER_WORLD = 1;
/** Minimum device-independent pixel density used for scene-level world mask atlases. */
const SCENE_MASK_WORLD_ATLAS_MIN_PIXELS_PER_WORLD = 0.125;
/** Maximum texel budget for a scene-level world mask atlas. */
const SCENE_MASK_WORLD_ATLAS_MAX_TEXTURE_AREA = 8_000_000;

/**
 * Resolve configured Level ids using validated source results without copying covered roots.
 *
 * @param {{mesh?: unknown, object?: unknown, document?: unknown, level?: unknown}} surface
 * @param {foundry.documents.Level[]} levels
 * @param {object|null} [context]
 * @returns {Set<string>}
 * @private
 */
function _resolveSurfaceConfiguredLevelIds(surface, levels, context = null) {
  if (context?.texturePlans?.size > 0) {
    const scene =
      surface?.document?.parent ?? surface?.object?.document?.parent ?? surface?.level?.parent ?? canvas?.scene ?? null;
    const plan = context.texturePlans.get(scene);
    if (plan && plan.byNormalizedSrc.size === 0) return new Set();
  }

  const sourcePaths = context?.sourcePaths ?? null;
  let paths = null;
  let seen = null;
  let borrowed = true;
  for (const key of ["mesh", "object", "document", "level"]) {
    const value = surface?.[key];
    if (!value || seen?.has(value)) continue;
    if (paths === null) {
      const result = fxmGetComparableSourcePathResult(value, sourcePaths);
      paths = result.paths;
      seen = result.seen;
      continue;
    }
    if (borrowed) {
      paths = new Set(paths);
      seen = new Set(seen);
      borrowed = false;
    }
    fxmCollectComparableSourcePaths(value, paths, seen, sourcePaths);
  }
  if (!paths?.size) return new Set();

  const scene =
    surface?.document?.parent ?? surface?.object?.document?.parent ?? surface?.level?.parent ?? canvas?.scene ?? null;
  let plan = context?.texturePlans?.get(scene);
  if (!plan) {
    plan = fxmGetLevelTexturePlan(scene);
    context?.texturePlans?.set(scene, plan);
  }
  const ids = fxmResolveLevelIdsFromConfiguredSources(paths, { scene, plan });
  if (ids.size && Array.isArray(levels) && levels.length) {
    const allowed = context?.allowedLevelIds ?? new Set(levels.map((level) => level?.id).filter(Boolean));
    return new Set(Array.from(ids).filter((id) => allowed.has(id)));
  }
  return ids;
}

function _setsIntersect(a, b) {
  if (!(a?.size > 0) || !(b?.size > 0)) return false;
  for (const value of a) if (b.has(value)) return true;
  return false;
}

/**
 * Resolve authored Level ids from a surface document or linked placeable.
 *
 * @param {{mesh?: unknown, object?: unknown, document?: unknown, level?: unknown}} surface
 * @returns {Set<string>}
 * @private
 */
function _resolveSurfaceExplicitLevelIds(surface) {
  const ids = new Set();
  const candidates = [
    surface?.document,
    surface?.object?.document,
    surface?.object,
    surface?.mesh?.document,
    surface?.mesh?.object?.document,
    surface?.mesh?.object,
    surface?.level,
  ];

  for (const candidate of candidates) {
    const levels = getDocumentLevelsSet(candidate);
    if (!(levels?.size > 0)) continue;
    for (const levelId of levels) ids.add(levelId);
  }

  return ids;
}

/**
 * Return whether a surface is authored for the currently viewed Level.
 *
 * @param {{mesh?: unknown, object?: unknown, document?: unknown, level?: unknown}} surface
 * @param {{currentLevel?: foundry.documents.Level|null}} context
 * @returns {boolean}
 * @private
 */
function _surfaceHasCurrentLevelMembership(surface, context) {
  const currentLevel = context?.currentLevel ?? null;
  const currentLevelId = currentLevel?.id ?? null;
  if (!currentLevelId) return false;

  for (const candidate of [
    surface?.document,
    surface?.object?.document,
    surface?.object,
    surface?.mesh?.document,
    surface?.mesh?.object?.document,
    surface?.mesh?.object,
    surface?.level,
  ]) {
    const included = fxmDocumentIncludedInLevel(candidate, currentLevel);
    if (included === true) return true;
  }

  return _resolveSurfaceExplicitLevelIds(surface).has(currentLevelId);
}

function _levelIsAbove(candidate, target) {
  return fxmLevelIsAbove(candidate, target);
}

function _hasCanvasMousePositionForReveal() {
  const point = canvas?.mousePosition ?? null;
  return Number.isFinite(Number(point?.x)) && Number.isFinite(Number(point?.y));
}

function _levelSurfaceRevealExposesBelowObjectMask(reveal) {
  if (!reveal?.revealed) return false;
  if (reveal?.explicit) return true;
  if (!_hasCanvasMousePositionForReveal()) return false;
  if (reveal?.hovered || reveal?.faded || reveal?.fading || reveal?.occluded) return true;
  const fadeOcclusion = Number(reveal?.fadeOcclusion ?? 0);
  return Number.isFinite(fadeOcclusion) && fadeOcclusion > 0.001;
}

function _displayObjectUsesSurfaceOcclusion(object) {
  const surfaceMode = Number(globalThis.CONST?.OCCLUSION_MODES?.SURFACE);
  const occlusionMode = Number(object?.occlusionMode ?? 0);
  return Number.isFinite(surfaceMode) && !!(occlusionMode & surfaceMode);
}

function _resolveLiveSurfaceObject(primaryObject, linkedObject) {
  for (const object of [
    linkedObject?.mesh ?? null,
    linkedObject?.primaryMesh ?? null,
    linkedObject?.sprite ?? null,
    primaryObject ?? null,
    linkedObject ?? null,
  ]) {
    if (fxmPrimaryCanvasObjectIsLive(object)) return object;
  }
  return null;
}

function _displayObjectIntersectsCssViewport(object) {
  if (!object || object.destroyed) return false;
  const { cssW, cssH } = getCssViewportMetrics();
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

function _upperLevelCoverageFrameKey(likeRT) {
  const stageMatrix = _tileMaskStageMatrix(likeRT);
  const transformKey = matrixCacheKey(stageMatrix);
  const atlas = getMaskRenderTextureWorldAtlas(likeRT);
  const maskSpaceKey = atlas
    ? ["world", atlas.bounds.x, atlas.bounds.y, atlas.bounds.width, atlas.bounds.height, atlas.pixelsPerWorld]
        .map((value) => (typeof value === "string" ? value : Number(value).toFixed(4)))
        .join(",")
    : "screen";
  const hoverFadeElevation = getCanvasPrimaryHoverFadeElevation();
  const hoverKey = Number.isFinite(hoverFadeElevation) ? hoverFadeElevation.toFixed(3) : "none";
  let surfaceStateKey = "surface-state-unavailable";
  try {
    const surfaceState = getCanvasLiveLevelSurfaceState(canvas?.scene ?? null, {
      presynced: true,
      includeTransientFades: false,
      cameraInvalidates: !atlas,
    });
    surfaceStateKey = surfaceState.__fxmasterSignatureKey ?? surfaceState.key;
  } catch (err) {
    logger.debug("FXMaster:", err);
  }
  const width = Number.isFinite(Number(likeRT?.width)) ? Number(likeRT.width).toFixed(3) : "";
  const height = Number.isFinite(Number(likeRT?.height)) ? Number(likeRT.height).toFixed(3) : "";
  const resolution = Number(likeRT?.resolution ?? 1).toFixed(3);
  return [
    canvas?.scene?.id ?? "scene",
    getCanvasLevel()?.id ?? "level",
    width,
    height,
    resolution,
    maskSpaceKey,
    transformKey,
    hoverKey,
    surfaceStateKey,
  ].join(":");
}

/**
 * Return whether a live primary surface belongs to unrevealed visible Levels above the current view.
 *
 * @param {{mesh?: unknown, object?: unknown, document?: unknown, level?: unknown, elevation?: number}} surface
 * @param {{levels: foundry.documents.Level[], currentLevel: foundry.documents.Level, overlayLevelIds: Set<string>}} context
 * @returns {boolean}
 * @private
 */
function _surfaceBelongsToUpperVisibleLevels(surface, context) {
  if (!(context?.overlayLevelIds?.size > 0)) return false;

  const configuredIds = _resolveSurfaceConfiguredLevelIds(surface, context.levels, context);
  if (configuredIds.size)
    return _setsIntersect(configuredIds, context.overlayLevelIds) && !configuredIds.has(context.currentLevel?.id);

  if (_surfaceHasCurrentLevelMembership(surface, context)) return false;

  const inferred = inferVisibleLevelForDocument(
    surface.document ?? surface.object ?? surface.level ?? null,
    surface.elevation,
  );
  if (inferred?.id) return context.overlayLevelIds.has(inferred.id);

  return false;
}

/**
 * Ensure a scratch upper-level coverage RT matches another RT.
 *
 * @param {PIXI.RenderTexture} outRT
 * @returns {PIXI.RenderTexture|null}
 * @private
 */
function _ensureUpperLevelCoverageRT(outRT) {
  if (!outRT) return null;
  const width = Math.max(1, Number(outRT.width) || 1);
  const height = Math.max(1, Number(outRT.height) || 1);
  const resolution = outRT.resolution || 1;
  const bad = !renderTextureMatches(_tmpUpperLevelCoverageRT, width, height, resolution);

  if (!bad) return copyMaskRenderTextureMetadata(outRT, _tmpUpperLevelCoverageRT);

  const oldRT = _tmpUpperLevelCoverageRT;
  _tmpUpperLevelCoverageRT = PIXI.RenderTexture.create({ width, height, resolution, multisample: 0 });
  try {
    _tmpUpperLevelCoverageRT.baseTexture.scaleMode = PIXI.SCALE_MODES.LINEAR;
    _tmpUpperLevelCoverageRT.baseTexture.mipmap = PIXI.MIPMAP_MODES.OFF;
  } catch (err) {
    logger.debug("FXMaster:", err);
  }
  _destroyTextureDeferred(oldRT);
  return copyMaskRenderTextureMetadata(outRT, _tmpUpperLevelCoverageRT);
}

/**
 * Ensure a module-level scratch RT matches a reference render texture.
 *
 * @param {PIXI.RenderTexture|null} scratchRT
 * @param {PIXI.RenderTexture} likeRT
 * @returns {PIXI.RenderTexture|null}
 * @private
 */
function _ensureScratchRTLike(scratchRT, likeRT) {
  if (!likeRT) return null;
  const width = Math.max(1, Number(likeRT.width) || 1);
  const height = Math.max(1, Number(likeRT.height) || 1);
  const resolution = likeRT.resolution || 1;
  const bad = !renderTextureMatches(scratchRT, width, height, resolution);

  if (!bad) return scratchRT;

  const oldRT = scratchRT ?? null;
  const rt = PIXI.RenderTexture.create({ width, height, resolution, multisample: 0 });
  try {
    rt.baseTexture.scaleMode = PIXI.SCALE_MODES.LINEAR;
    rt.baseTexture.mipmap = PIXI.MIPMAP_MODES.OFF;
  } catch (err) {
    logger.debug("FXMaster:", err);
  }
  _destroyTextureDeferred(oldRT);
  return rt;
}

/**
 * Collect active upper-Level surfaces that can cover lower-Level tile masks.
 * @param {{ includeOffscreen?: boolean }} [options]
 * @returns {object[]}
 * @private
 */
function _collectUnrevealedUpperLevelSurfaceObjectsForCurrentView({ includeOffscreen = false } = {}) {
  const currentLevel = getCanvasLevel();
  if (!canvas?.level || !currentLevel?.id || !canvas?.primary) return [];

  const levels = getSceneLevels(canvas?.scene ?? null);
  const overlayLevels = levels.filter((level) => {
    const id = level?.id ?? null;
    if (!id || id === currentLevel.id) return false;
    if (!(level?.isVisible || level?.isView)) return false;
    return _levelIsAbove(level, currentLevel);
  });
  const overlayLevelIds = new Set(overlayLevels.map((level) => level?.id).filter(Boolean));
  if (!overlayLevelIds.size) return [];

  const context = {
    levels,
    currentLevel,
    overlayLevelIds,
    allowedLevelIds: new Set(levels.map((level) => level?.id).filter(Boolean)),
    sourcePaths: fxmCreateSourcePathContext(),
    texturePlans: new Map(),
  };
  const objects = [];
  const seen = new Set();
  const push = (object) => {
    if (!object || seen.has(object)) return;
    seen.add(object);
    objects.push(object);
  };

  for (const mesh of fxmGetPrimaryLevelTextureMeshes()) {
    const object = mesh?.object ?? null;
    const liveObject = _resolveLiveSurfaceObject(mesh, object);
    const captureObject = _displayObjectHasVisiblePixels(mesh)
      ? mesh
      : _displayObjectHasVisiblePixels(liveObject)
      ? liveObject
      : null;
    if (!captureObject) continue;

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
    if (!_surfaceBelongsToUpperVisibleLevels({ mesh, object, document, level, elevation }, context)) continue;

    const revealObject = liveObject ?? captureObject;
    if (!_displayObjectUsesSurfaceOcclusion(revealObject)) {
      const reveal = getCanvasLiveLevelSurfaceRevealState(revealObject, {
        mesh: revealObject,
        object,
        document,
        level,
        elevation,
      });
      if (_levelSurfaceRevealExposesBelowObjectMask(reveal)) continue;
    }

    push(captureObject);
  }

  const tileMeshes = fxmGetPrimaryTileMeshes();

  for (const mesh of tileMeshes) {
    const tileObject = _resolveTilePlaceable(mesh);
    if (!tileObject || tileObject.document?.hidden) continue;

    const liveObject = _resolveLiveSurfaceObject(mesh, tileObject);
    const captureObject = _displayObjectHasVisiblePixels(mesh)
      ? mesh
      : _displayObjectHasVisiblePixels(liveObject)
      ? liveObject
      : null;
    if (!captureObject) continue;

    const document = tileObject.document ?? null;
    const level = mesh?.level ?? tileObject?.level ?? document?.level ?? null;
    const elevation = Number(mesh?.elevation ?? document?.elevation ?? tileObject?.elevation ?? Number.NaN);
    if (
      !_surfaceBelongsToUpperVisibleLevels(
        { mesh, object: tileObject, document: document ?? tileObject, level, elevation },
        context,
      )
    )
      continue;

    const revealObject = liveObject ?? captureObject;
    const reveal = getCanvasLiveLevelSurfaceRevealState(revealObject, {
      mesh: revealObject,
      object: tileObject,
      document: document ?? tileObject,
      level,
      elevation,
    });
    if (_levelSurfaceRevealExposesBelowObjectMask(reveal)) continue;

    push(captureObject);
  }

  return includeOffscreen ? objects : objects.filter(_displayObjectIntersectsCssViewport);
}

/**
 * Render an upper-Level surface in the target mask coordinate space.
 * @param {object} object
 * @param {object} renderTexture
 * @returns {boolean}
 * @private
 */
function _renderUpperLevelSurfaceProxyIntoRT(object, renderTexture) {
  const renderer = canvas?.app?.renderer;
  const texture = object?.texture ?? null;
  if (!renderer || !texture || !renderTexture || texture?.destroyed || texture?.baseTexture?.destroyed) return false;
  if (object?.constructor?.name !== "PrimarySpriteMesh" && !String(object?.name ?? "").startsWith("Level."))
    return false;

  const container = (_tmpUpperLevelCoverageProxyContainer ??= new PIXI.Container());
  const sprite = (_tmpUpperLevelCoverageProxySprite ??= new PIXI.Sprite(PIXI.Texture.EMPTY));
  try {
    container.removeChildren();
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  container.transform.setFromMatrix(_tileMaskStageMatrix(renderTexture));
  container.roundPixels = false;
  sprite.texture = texture;
  sprite.anchor.set(object?.anchor?.x ?? 0, object?.anchor?.y ?? 0);
  sprite.transform.setFromMatrix(stageLocalMatrixOf(object));
  sprite.alpha = Math.max(0, Math.min(1, Number(object?.worldAlpha ?? object?.alpha ?? 1) || 1));
  sprite.blendMode = PIXI.BLEND_MODES.NORMAL;
  sprite.roundPixels = false;
  sprite.filters = null;
  container.addChild(sprite);

  try {
    renderTexturePass(renderer, container, { renderTexture, clear: false, skipUpdateTransform: false });
    return true;
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  } finally {
    try {
      container.removeChildren();
      sprite.texture = PIXI.Texture.EMPTY;
      sprite.transform.setFromMatrix(new PIXI.Matrix());
      sprite.alpha = 1;
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
  }
}

/**
 * Return the texture-coordinate transform used for surface visibility sampling.
 * @param {object} renderTexture
 * @returns {Float32Array}
 * @private
 */
function _upperLevelCoverageMaskUvToScreenUv(renderTexture) {
  const renderer = canvas?.app?.renderer ?? null;
  const screenWidth = Math.max(1, Number(renderer?.screen?.width ?? renderTexture?.width) || 1);
  const screenHeight = Math.max(1, Number(renderer?.screen?.height ?? renderTexture?.height) || 1);
  const atlas = getMaskRenderTextureWorldAtlas(renderTexture);

  if (!atlas) {
    const width = Math.max(1, Number(renderTexture?.width) || screenWidth);
    const height = Math.max(1, Number(renderTexture?.height) || screenHeight);
    return new Float32Array([width / screenWidth, 0, 0, 0, height / screenHeight, 0, 0, 0, 1]);
  }

  const bounds = atlas.bounds;
  const stage = rawStageMatrix();
  return new Float32Array([
    (stage.a * bounds.width) / screenWidth,
    (stage.b * bounds.width) / screenHeight,
    0,
    (stage.c * bounds.height) / screenWidth,
    (stage.d * bounds.height) / screenHeight,
    0,
    (stage.a * bounds.x + stage.c * bounds.y + stage.tx) / screenWidth,
    (stage.b * bounds.x + stage.d * bounds.y + stage.ty) / screenHeight,
    1,
  ]);
}

/**
 * Return shared resources for upper-Level visibility compositing.
 * @returns {{ sprite: object, filter: object }}
 * @private
 */
function _getUpperLevelCoverageSurfaceSprite() {
  if (!_tmpUpperLevelCoverageSurfaceSprite) _tmpUpperLevelCoverageSurfaceSprite = new PIXI.Sprite(PIXI.Texture.EMPTY);
  if (!_tmpUpperLevelCoverageSurfaceFilter) {
    _tmpUpperLevelCoverageSurfaceFilter = new PIXI.Filter(
      `
      precision ${PIXI.Program.defaultVertexPrecision} float;
      attribute vec2 aVertexPosition;
      uniform mat3 projectionMatrix;
      uniform vec4 inputSize;
      uniform vec4 outputFrame;
      uniform mat3 maskUvToScreenUv;
      varying vec2 vTextureCoord;
      varying vec2 vOcclusionCoord;
      void main() {
        vec2 position = aVertexPosition * max(outputFrame.zw, vec2(0.0)) + outputFrame.xy;
        gl_Position = vec4((projectionMatrix * vec3(position, 1.0)).xy, 0.0, 1.0);
        vTextureCoord = aVertexPosition * (outputFrame.zw * inputSize.zw);
        vOcclusionCoord = (maskUvToScreenUv * vec3(aVertexPosition, 1.0)).xy;
      }
    `,
      `
      precision ${PIXI.Program.defaultFragmentPrecision} float;
      varying vec2 vTextureCoord;
      varying vec2 vOcclusionCoord;
      uniform sampler2D uSampler;
      uniform sampler2D occlusionSampler;
      uniform float occlusionElevation;
      uniform float unoccludedAlpha;
      uniform float occludedAlpha;
      void main() {
        float sourceAlpha = texture2D(uSampler, vTextureCoord).a;
        vec2 boundedUv = clamp(vOcclusionCoord, vec2(0.0), vec2(1.0));
        float inBounds = step(0.0, vOcclusionCoord.x) * step(vOcclusionCoord.x, 1.0)
          * step(0.0, vOcclusionCoord.y) * step(vOcclusionCoord.y, 1.0);
        float surfaceDepth = texture2D(occlusionSampler, boundedUv).a;
        float occluded = inBounds * step(surfaceDepth, occlusionElevation - (0.5 / 255.0));
        float alpha = sourceAlpha * mix(unoccludedAlpha, occludedAlpha, occluded);
        gl_FragColor = vec4(alpha, alpha, alpha, alpha);
      }
    `,
      {
        occlusionSampler: PIXI.Texture.EMPTY,
        occlusionElevation: 1,
        unoccludedAlpha: 1,
        occludedAlpha: 0,
        maskUvToScreenUv: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]),
      },
    );
  }

  return { sprite: _tmpUpperLevelCoverageSurfaceSprite, filter: _tmpUpperLevelCoverageSurfaceFilter };
}

/**
 * Composite upper-Level coverage through the current surface-visibility mask.
 * @param {object} targetRT
 * @param {object} sourceRT
 * @param {object} object
 * @param {{ texture: object, elevation: number }} surface
 * @returns {boolean}
 * @private
 */
function _compositeUpperLevelSurfaceCoverageIntoRT(targetRT, sourceRT, object, surface) {
  const renderer = canvas?.app?.renderer;
  if (!renderer || !targetRT || !sourceRT || !surface?.texture || !Number.isFinite(surface?.elevation)) return false;

  const { sprite, filter } = _getUpperLevelCoverageSurfaceSprite();
  sprite.texture = sourceRT;
  sprite.position.set(0, 0);
  sprite.width = Math.max(1, Number(targetRT.width) || 1);
  sprite.height = Math.max(1, Number(targetRT.height) || 1);
  sprite.alpha = 1;
  sprite.blendMode = PIXI.BLEND_MODES.NORMAL;
  filter.uniforms.occlusionSampler = surface.texture;
  filter.uniforms.occlusionElevation = surface.elevation;
  filter.uniforms.unoccludedAlpha = Math.max(0, Math.min(1, Number(object?.unoccludedAlpha ?? 1) || 0));
  filter.uniforms.occludedAlpha = Math.max(0, Math.min(1, Number(object?.occludedAlpha ?? 0) || 0));
  filter.uniforms.maskUvToScreenUv = _upperLevelCoverageMaskUvToScreenUv(targetRT);
  const direct = (_tmpUpperLevelCoveragePass ??= new SurfaceCoveragePass(filter.program.fragmentSrc));
  if (direct.render(renderer, sourceRT, targetRT, filter.uniforms, filter.resolution)) {
    sprite.texture = PIXI.Texture.EMPTY;
    filter.uniforms.occlusionSampler = PIXI.Texture.EMPTY;
    return true;
  }

  sprite.filters = [filter];

  try {
    renderTexturePass(renderer, sprite, { renderTexture: targetRT, clear: false, skipUpdateTransform: false });
    return true;
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  } finally {
    sprite.filters = null;
    sprite.texture = PIXI.Texture.EMPTY;
    filter.uniforms.occlusionSampler = PIXI.Texture.EMPTY;
  }
}

/**
 * Render an upper-Level surface into the shared coverage texture.
 * @param {object} object
 * @param {object} coverageRT
 * @returns {boolean}
 * @private
 */
function _renderUpperLevelSurfaceCoverageIntoRT(object, coverageRT) {
  const renderer = canvas?.app?.renderer;
  if (!renderer || !object || object.destroyed || !coverageRT) return false;

  const surface = fxmGetCanvasLevelTextureSurfaceOcclusion(object);
  const targetRT = surface
    ? copyMaskRenderTextureMetadata(
        coverageRT,
        (_tmpUpperLevelCoverageObjectRT = _ensureScratchRTLike(_tmpUpperLevelCoverageObjectRT, coverageRT)),
      )
    : coverageRT;
  if (!targetRT) return false;
  if (surface) clearTileMaskRenderTexture(targetRT);

  let rendered = _renderUpperLevelSurfaceProxyIntoRT(object, targetRT);
  if (!rendered) {
    try {
      const parentToStage = object?.parent ? stageLocalMatrixOf(object.parent) : new PIXI.Matrix();
      const transform = _multiplyMaskMatrices(_tileMaskStageMatrix(targetRT), parentToStage);
      renderTexturePass(renderer, object, {
        renderTexture: targetRT,
        clear: false,
        transform,
        skipUpdateTransform: false,
      });
      rendered = true;
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
  }

  if (!rendered || !surface) return rendered;
  return _compositeUpperLevelSurfaceCoverageIntoRT(coverageRT, targetRT, object, surface);
}

/**
 * Capture unrevealed upper-level surfaces into a scratch coverage texture.
 *
 * @param {PIXI.RenderTexture} likeRT
 * @returns {PIXI.RenderTexture|null}
 * @private
 */
function _captureUnrevealedUpperLevelCoverageRT(likeRT) {
  const renderer = canvas?.app?.renderer;
  const coverageRT = _ensureUpperLevelCoverageRT(likeRT);
  if (!renderer || !coverageRT) return null;

  const cacheKey = _upperLevelCoverageFrameKey(likeRT);
  if (_tmpUpperLevelCoverageCacheKey === cacheKey) {
    if (_tmpUpperLevelCoverageCacheValue === null) return null;
    if (_tmpUpperLevelCoverageCacheValue && !_tmpUpperLevelCoverageCacheValue.destroyed)
      return _tmpUpperLevelCoverageCacheValue;
  }

  const remember = (value) => {
    _tmpUpperLevelCoverageCacheKey = cacheKey;
    _tmpUpperLevelCoverageCacheValue = value ?? null;
    return value ?? null;
  };

  const objects = _collectUnrevealedUpperLevelSurfaceObjectsForCurrentView({
    includeOffscreen: !!getMaskRenderTextureWorldAtlas(likeRT),
  });
  if (!objects.length) return remember(null);

  let rendered = false;
  if (objects.length > 1) {
    try {
      rendered = _renderLevelCoverProxies(coverageRT, objects, PIXI.BLEND_MODES.NORMAL, true);
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
  }
  if (!rendered) {
    const renderIndividually = () => {
      clearTileMaskRenderTexture(coverageRT);
      rendered = false;
      for (const object of objects) {
        if (!object || object.destroyed) continue;
        if (_renderUpperLevelSurfaceCoverageIntoRT(object, coverageRT)) rendered = true;
      }
    };
    if (!_supportsLevelCoverBatchTarget(coverageRT)) {
      renderIndividually();
      return remember(rendered ? coverageRT : null);
    }
    clearTileMaskRenderTexture(coverageRT);
    let pending = [];
    let retryIndividually = false;
    const flush = () => {
      if (!pending.length) return true;
      if (!_renderLevelCoverProxies(coverageRT, pending, PIXI.BLEND_MODES.NORMAL, false)) return false;
      pending = [];
      rendered = true;
      return true;
    };
    try {
      for (const object of objects) {
        if (!object || object.destroyed) continue;
        if (_canRenderLevelCoverProxy(object, coverageRT)) {
          pending.push(object);
          continue;
        }
        if (!flush()) {
          retryIndividually = true;
          break;
        }
        if (_renderUpperLevelSurfaceCoverageIntoRT(object, coverageRT)) rendered = true;
      }
      if (!retryIndividually && !flush()) retryIndividually = true;
    } catch (err) {
      logger.debug("FXMaster:", err);
      retryIndividually = true;
    }
    if (retryIndividually) renderIndividually();
  }

  return remember(rendered ? coverageRT : null);
}
/**
 * Erase unrevealed upper-level coverage from a tile mask so lower tiles do not punch visible holes through an opaque higher level surface.
 *
 * @param {PIXI.RenderTexture} outRT
 * @returns {void}
 * @private
 */
function _eraseUnrevealedUpperLevelCoverageFromMask(outRT) {
  if (!canvas?.level || !outRT || !canvas?.app?.renderer) return;
  const coverageRT = _captureUnrevealedUpperLevelCoverageRT(outRT);
  if (!coverageRT) return;

  const sprite = (_tmpUpperLevelCoverageEraseSprite ??= new PIXI.Sprite(PIXI.Texture.EMPTY));
  const previousBlendMode = sprite.blendMode;
  const previousAlpha = sprite.alpha;
  sprite.texture = coverageRT;
  sprite.position.set(0, 0);
  sprite.scale.set(1, 1);
  sprite.width = outRT.width;
  sprite.height = outRT.height;
  sprite.alpha = 1;
  sprite.blendMode = PIXI.BLEND_MODES.ERASE;

  try {
    renderTexturePass(canvas.app.renderer, sprite, { renderTexture: outRT, clear: false, skipUpdateTransform: false });
  } catch (err) {
    logger.debug("FXMaster:", err);
  } finally {
    try {
      sprite.blendMode = previousBlendMode;
      sprite.alpha = previousAlpha;
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
  }
}

/**
 * Ensure a reusable scene-allow overlay render texture matches the requested viewport spec.
 *
 * @param {PIXI.RenderTexture|null} reuseRT
 * @param {{ width: number, height: number, resolution: number }} spec
 * @returns {PIXI.RenderTexture}
 * @private
 */
function _ensureSceneAllowOverlayRT(reuseRT, { width, height, resolution }) {
  const W = Math.max(1, Number(width) || 1);
  const H = Math.max(1, Number(height) || 1);
  const res = resolution || 1;

  const bad = !renderTextureMatches(reuseRT, W, H, res);

  if (!bad) return reuseRT;

  const oldRT = reuseRT ?? null;
  const rt = PIXI.RenderTexture.create({ width: W, height: H, resolution: res, multisample: 0 });
  try {
    rt.baseTexture.scaleMode = PIXI.SCALE_MODES.LINEAR;
    rt.baseTexture.mipmap = PIXI.MIPMAP_MODES.OFF;
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  _destroyTextureDeferred(oldRT);
  return rt;
}

/**
 * Return the shared sprite/filter pair used to restore preserved overlay alpha into a scene allow mask.
 *
 * @returns {{ sprite: PIXI.Sprite, filter: PIXI.Filter }}
 * @private
 */
function _getSceneAllowOverlayRestoreSprite() {
  if (!_sceneAllowOverlaySprite) _sceneAllowOverlaySprite = new PIXI.Sprite(PIXI.Texture.EMPTY);
  if (!_sceneAllowOverlayFilter) {
    _sceneAllowOverlayFilter = new PIXI.Filter(
      undefined,
      `
      varying vec2 vTextureCoord;
      uniform sampler2D uSampler;
      uniform sampler2D clipSampler;
      uniform sampler2D coverageSampler;
      uniform float useCoverage;
      void main() {
        float srcA = texture2D(uSampler, vTextureCoord).a;
        float clipA = texture2D(clipSampler, vTextureCoord).r;
        float coverageA = mix(1.0, texture2D(coverageSampler, vTextureCoord).r, useCoverage);
        float outA = srcA * clipA * coverageA;
        gl_FragColor = vec4(outA, outA, outA, outA);
      }
    `,
      {
        clipSampler: PIXI.Texture.EMPTY,
        coverageSampler: PIXI.Texture.WHITE,
        useCoverage: 0,
      },
    );
  }

  return { sprite: _sceneAllowOverlaySprite, filter: _sceneAllowOverlayFilter };
}

/**
 * Return shared resources for applying surface visibility to a captured Level texture.
 * @returns {{ sprite: object, filter: object }}
 * @private
 */
function _getSceneAllowOverlaySurfaceSprite() {
  if (!_sceneAllowOverlaySurfaceSprite) _sceneAllowOverlaySurfaceSprite = new PIXI.Sprite(PIXI.Texture.EMPTY);
  if (!_sceneAllowOverlaySurfaceFilter) {
    _sceneAllowOverlaySurfaceFilter = new PIXI.Filter(
      `
      precision ${PIXI.Program.defaultVertexPrecision} float;
      attribute vec2 aVertexPosition;
      uniform mat3 projectionMatrix;
      uniform vec4 inputSize;
      uniform vec4 outputFrame;
      uniform vec2 screenDimensions;
      varying vec2 vTextureCoord;
      varying vec2 vMaskTextureCoord;
      void main() {
        vec2 position = aVertexPosition * max(outputFrame.zw, vec2(0.0)) + outputFrame.xy;
        gl_Position = vec4((projectionMatrix * vec3(position, 1.0)).xy, 0.0, 1.0);
        vTextureCoord = aVertexPosition * (outputFrame.zw * inputSize.zw);
        vMaskTextureCoord = (aVertexPosition * outputFrame.zw + outputFrame.xy) / screenDimensions;
      }
    `,
      `
      precision ${PIXI.Program.defaultFragmentPrecision} float;
      varying vec2 vTextureCoord;
      varying vec2 vMaskTextureCoord;
      uniform sampler2D uSampler;
      uniform sampler2D occlusionSampler;
      uniform float occlusionElevation;
      void main() {
        float srcA = texture2D(uSampler, vTextureCoord).a;
        float surfaceDepth = texture2D(occlusionSampler, vMaskTextureCoord).a;
        float occluded = step(surfaceDepth, occlusionElevation - (0.5 / 255.0));
        float outA = srcA * (1.0 - occluded);
        gl_FragColor = vec4(outA, outA, outA, outA);
      }
    `,
      {
        occlusionSampler: PIXI.Texture.EMPTY,
        occlusionElevation: 1,
        screenDimensions: [1, 1],
      },
    );
  }

  return { sprite: _sceneAllowOverlaySurfaceSprite, filter: _sceneAllowOverlaySurfaceFilter };
}

/**
 * Render a prepared scene-mask sprite through a compatible direct pass or its existing filter.
 * @param {PIXI.Renderer} renderer
 * @param {PIXI.Sprite} sprite
 * @param {PIXI.Filter} filter
 * @param {PIXI.RenderTexture} target
 * @private
 */
function _renderSceneAllowFilteredSprite(renderer, sprite, filter, target) {
  const pass =
    filter === _sceneAllowOverlaySurfaceFilter
      ? (_sceneAllowSurfacePass ??= new SceneMaskPass(filter, "surface"))
      : (_sceneAllowClipPass ??= new SceneMaskPass(filter, "clip"));
  if (pass.render(renderer, sprite.texture, target)) {
    return;
  }

  renderTexturePass(renderer, sprite, { renderTexture: target, clear: false });
}

/**
 * Composite a captured Level texture into the scene-allow mask with surface visibility.
 * @param {object} targetRT
 * @param {object} sourceRT
 * @param {{ texture: object, elevation: number }} surface
 * @returns {boolean}
 * @private
 */
function _compositeCapturedLevelSurfaceIntoSceneAllowRT(targetRT, sourceRT, surface) {
  const renderer = canvas?.app?.renderer;
  if (!renderer || !targetRT || !sourceRT || !surface?.texture || !Number.isFinite(surface?.elevation)) return false;

  const { sprite, filter } = _getSceneAllowOverlaySurfaceSprite();
  const screen = renderer.screen ?? null;
  const screenWidth = Math.max(1, Number(screen?.width ?? targetRT.width) || 1);
  const screenHeight = Math.max(1, Number(screen?.height ?? targetRT.height) || 1);

  sprite.texture = sourceRT;
  sprite.position.set(0, 0);
  sprite.width = Math.max(1, Number(targetRT.width) || 1);
  sprite.height = Math.max(1, Number(targetRT.height) || 1);
  sprite.alpha = 1;
  sprite.blendMode = PIXI.BLEND_MODES.NORMAL;
  filter.uniforms.occlusionSampler = surface.texture;
  filter.uniforms.occlusionElevation = surface.elevation;
  filter.uniforms.screenDimensions[0] = screenWidth;
  filter.uniforms.screenDimensions[1] = screenHeight;
  sprite.filters = [filter];

  try {
    _renderSceneAllowFilteredSprite(renderer, sprite, filter, targetRT);
    return true;
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  } finally {
    sprite.filters = null;
    sprite.texture = PIXI.Texture.EMPTY;
  }
}

/**
 * Clear a reusable scene-allow overlay render texture to transparent black. Compatible renderers bind and clear the texture without submitting empty geometry.
 *
 * @param {PIXI.RenderTexture|null|undefined} rt
 * @returns {boolean}
 * @private
 */
function _clearSceneAllowOverlayRT(rt) {
  const renderer = canvas?.app?.renderer;
  if (!renderer || !rt) return false;
  const system = renderer.renderTexture;
  const prototype = PIXI.RenderTextureSystem?.prototype;
  const canClearDirectly =
    prototype &&
    system instanceof PIXI.RenderTextureSystem &&
    system.bind === prototype.bind &&
    system.clear === prototype.clear &&
    rt instanceof PIXI.RenderTexture &&
    rt.valid &&
    !rt.destroyed &&
    rt.baseTexture?.valid &&
    !rt.baseTexture.destroyed &&
    rt.baseTexture.framebuffer &&
    Number.isFinite(rt.baseTexture.resolution) &&
    rt.baseTexture.resolution > 0 &&
    !renderer.context?.isLost &&
    renderer.projection &&
    renderer.objectRenderer &&
    typeof renderer.batch?.flush === "function";

  if (canClearDirectly) {
    try {
      renderer.batch.flush();
      renderer.projection.transform = null;
      renderer.objectRenderer.renderingToScreen = false;
      system.bind(rt);
      system.clear();
      rt.baseTexture.update();

      return true;
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
  }

  if (!_sceneAllowOverlayClearGfx) _sceneAllowOverlayClearGfx = new PIXI.Graphics();

  try {
    _sceneAllowOverlayClearGfx.clear();
    renderTexturePass(renderer, _sceneAllowOverlayClearGfx, { renderTexture: rt, clear: true });
    return true;
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  }
}

/**
 * Capture a set of live display objects into a CSS-space render texture.
 *
 * @param {PIXI.RenderTexture} rt
 * @param {PIXI.DisplayObject[]|null|undefined} objects
 * @returns {boolean}
 * @private
 */
function _captureDisplayObjectsIntoSceneAllowRT(rt, objects, { forceAlpha = false } = {}) {
  const renderer = canvas?.app?.renderer;
  if (!renderer || !rt) return false;
  if (!_clearSceneAllowOverlayRT(rt)) return false;

  const sources = Array.isArray(objects) ? objects.filter((object) => object && !object.destroyed) : [];
  const batch = (_sceneObjectCaptureBatch ??= new SceneObjectCaptureBatch());

  try {
    const result = batch.render(renderer, rt, sources, {
      forceAlpha,
      surfaceForObject: fxmGetCanvasLevelTextureSurfaceOcclusion,
    });
    if (result !== null) {
      return result;
    }
  } catch (error) {
    logger.debug("FXMaster:", error);
    if (!_clearSceneAllowOverlayRT(rt)) return false;
  }

  let rendered = false;
  for (const object of objects ?? []) {
    if (!object || object.destroyed) continue;

    let previousAlpha;
    let changedAlpha = false;
    if (forceAlpha && typeof object.alpha === "number") {
      previousAlpha = object.alpha;
      object.alpha = 1;
      changedAlpha = true;
    }

    try {
      const levelSurface = fxmGetCanvasLevelTextureSurfaceOcclusion(object);
      if (levelSurface) {
        _sceneAllowOverlayObjectScratchRT = _ensureScratchRTLike(_sceneAllowOverlayObjectScratchRT, rt);
        if (_sceneAllowOverlayObjectScratchRT && _clearSceneAllowOverlayRT(_sceneAllowOverlayObjectScratchRT)) {
          renderTexturePass(renderer, object, {
            renderTexture: _sceneAllowOverlayObjectScratchRT,
            clear: false,
            skipUpdateTransform: true,
          });
          if (_compositeCapturedLevelSurfaceIntoSceneAllowRT(rt, _sceneAllowOverlayObjectScratchRT, levelSurface)) {
            rendered = true;
            continue;
          }
        }
      }

      renderTexturePass(renderer, object, {
        renderTexture: rt,
        clear: false,
        skipUpdateTransform: true,
      });
      rendered = true;
    } catch (err) {
      logger.debug("FXMaster:", err);
    } finally {
      if (changedAlpha) {
        try {
          object.alpha = previousAlpha;
        } catch (err) {
          logger.debug("FXMaster:", err);
        }
      }
    }
  }

  return rendered;
}

/**
 * Render the union of multiple Region geometries into a CSS-space mask. Matching resolution-1 targets receive the first Region directly; later Regions keep isolated holes.
 *
 * @param {PIXI.RenderTexture} targetRT
 * @param {PIXI.RenderTexture} scratchRT
 * @param {Array<PlaceableObject|foundry.documents.Region|object>|null|undefined} regions
 * @param {PIXI.Matrix} stageMatrix
 * @returns {boolean}
 * @private
 */
function _renderBinaryRegionUnionMaskRT(targetRT, scratchRT, regions, stageMatrix) {
  const renderer = canvas?.app?.renderer;
  if (!renderer || !targetRT || !scratchRT) return false;

  const footprintRegions = Array.isArray(regions) ? regions.filter(Boolean) : [];
  if (!footprintRegions.length) return false;

  const directSeed =
    targetRT.valid &&
    !targetRT.destroyed &&
    !targetRT.baseTexture?.destroyed &&
    targetRT.resolution === 1 &&
    scratchRT.resolution === 1 &&
    !targetRT.multisample &&
    !scratchRT.multisample &&
    Number.isInteger(targetRT.width) &&
    Number.isInteger(targetRT.height) &&
    renderTextureMatches(scratchRT, targetRT.width, targetRT.height, 1) &&
    !targetRT.frame?.x &&
    !targetRT.frame?.y &&
    !scratchRT.frame?.x &&
    !scratchRT.frame?.y &&
    targetRT.frame?.width === targetRT.width &&
    targetRT.frame?.height === targetRT.height &&
    scratchRT.frame?.width === scratchRT.width &&
    scratchRT.frame?.height === scratchRT.height &&
    targetRT.baseTexture?.width === targetRT.width &&
    targetRT.baseTexture?.height === targetRT.height &&
    scratchRT.baseTexture?.width === scratchRT.width &&
    scratchRT.baseTexture?.height === scratchRT.height;

  const sprite = (_sceneAllowOverlayCoverageSprite ??= new PIXI.Sprite(PIXI.Texture.EMPTY));
  let rendered = false;

  try {
    sprite.position.set(0, 0);
    sprite.width = Math.max(1, Number(targetRT.width) || 1);
    sprite.height = Math.max(1, Number(targetRT.height) || 1);
    sprite.alpha = 1;
    sprite.blendMode = PIXI.BLEND_MODES.NORMAL;
    sprite.filters = null;

    for (const region of footprintRegions) {
      if (!rendered && directSeed) {
        _renderBinaryRegionMaskRT(targetRT, region, stageMatrix);

        rendered = true;
        continue;
      }
      _renderBinaryRegionMaskRT(scratchRT, region, stageMatrix);
      sprite.texture = scratchRT;
      renderTexturePass(renderer, sprite, { renderTexture: targetRT, clear: !rendered });

      rendered = true;
    }
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  } finally {
    sprite.texture = PIXI.Texture.EMPTY;
    sprite.filters = null;
    sprite.blendMode = PIXI.BLEND_MODES.NORMAL;
  }

  return rendered;
}

/**
 * Reuse an unchanged binary clip within one suppression entry's operation sequence.
 * @param {PIXI.RenderTexture} rt
 * @param {object} region
 * @param {PIXI.Matrix} stageMatrix
 * @param {object} spec
 * @returns {void}
 * @private
 */
function _renderSceneAllowBinaryRegionClip(rt, region, stageMatrix, spec) {
  const renderer = canvas?.app?.renderer;
  const base = rt?.baseTexture;
  const dirtyId = base?.dirtyId;
  let key = null;
  try {
    const matrix = [stageMatrix.a, stageMatrix.b, stageMatrix.c, stageMatrix.d, stageMatrix.tx, stageMatrix.ty];
    if (
      renderer &&
      !renderer.context?.isLost &&
      rt?.valid &&
      !rt.destroyed &&
      base?.valid &&
      !base.destroyed &&
      Number.isSafeInteger(dirtyId) &&
      matrix.every(Number.isFinite)
    ) {
      const rect = (value) => (value ? [value.x, value.y, value.width, value.height] : null);
      key = JSON.stringify([
        regionMaskTraceShapes(region),
        matrix,
        rt.width,
        rt.height,
        rt.resolution,
        rect(rt.frame),
        rect(rt.filterFrame),
        base.width,
        base.height,
        base.resolution,
        rt.multisample,
        renderer.CONTEXT_UID,
      ]);
    }
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  const previous = _sceneAllowBinaryRegionClips.get(spec);
  if (
    key !== null &&
    previous?.key === key &&
    previous.renderer === renderer &&
    previous.rt === rt &&
    previous.base === base &&
    previous.dirtyId === dirtyId
  ) {
    return;
  }

  _sceneAllowBinaryRegionClips.delete(spec);
  _renderBinaryRegionMaskRT(rt, region, stageMatrix);
  if (key !== null && Number.isSafeInteger(base?.dirtyId) && base.dirtyId > dirtyId) {
    _sceneAllowBinaryRegionClips.set(spec, { renderer, rt, base, key, dirtyId: base.dirtyId });
  }
}

/**
 * Restore Level textures inside their surface footprints and an active suppression Region.
 * @param {object} sceneAllowRT
 * @param {object} region
 * @param {object} stageMatrix
 * @param {Array<{ levelId?: string, objects?: object[], regions?: object[] }>|null|undefined} groups
 * @param {{ width: number, height: number, resolution: number }} spec
 * @returns {boolean}
 * @private
 */
function _restorePreservedSurfaceGroupsIntoSceneAllowMask(sceneAllowRT, region, stageMatrix, groups, spec) {
  const { width, height, resolution } = spec;
  const renderer = canvas?.app?.renderer;
  if (!renderer || !sceneAllowRT || !region) return false;

  const surfaceGroups = Array.isArray(groups)
    ? groups.filter(
        (group) =>
          Array.isArray(group?.objects) &&
          group.objects.some(Boolean) &&
          Array.isArray(group?.regions) &&
          group.regions.some(Boolean),
      )
    : [];
  if (!surfaceGroups.length) return false;

  const textureSpec = { width, height, resolution };
  _sceneAllowOverlayObjectRT = _ensureSceneAllowOverlayRT(_sceneAllowOverlayObjectRT, textureSpec);
  _sceneAllowOverlayRegionRT = _ensureSceneAllowOverlayRT(_sceneAllowOverlayRegionRT, textureSpec);
  _sceneAllowOverlayCoverageRT = _ensureSceneAllowOverlayRT(_sceneAllowOverlayCoverageRT, textureSpec);
  _sceneAllowOverlayCoverageScratchRT = _ensureSceneAllowOverlayRT(_sceneAllowOverlayCoverageScratchRT, textureSpec);

  _renderSceneAllowBinaryRegionClip(_sceneAllowOverlayRegionRT, region, stageMatrix, spec);

  const { sprite, filter } = _getSceneAllowOverlayRestoreSprite();
  let restored = false;

  try {
    sprite.position.set(0, 0);
    sprite.width = Math.max(1, Number(width) || 1);
    sprite.height = Math.max(1, Number(height) || 1);
    sprite.alpha = 1;
    sprite.blendMode = PIXI.BLEND_MODES.NORMAL;
    filter.uniforms.clipSampler = _sceneAllowOverlayRegionRT;
    filter.uniforms.useCoverage = 1;
    sprite.filters = [filter];

    for (const group of surfaceGroups) {
      const objects = group.objects.filter(Boolean);
      const footprintRegions = group.regions.filter(Boolean);
      if (!objects.length || !footprintRegions.length) continue;
      if (!_captureDisplayObjectsIntoSceneAllowRT(_sceneAllowOverlayObjectRT, objects)) continue;
      if (
        !_renderBinaryRegionUnionMaskRT(
          _sceneAllowOverlayCoverageRT,
          _sceneAllowOverlayCoverageScratchRT,
          footprintRegions,
          stageMatrix,
        )
      )
        continue;

      sprite.texture = _sceneAllowOverlayObjectRT;
      filter.uniforms.coverageSampler = _sceneAllowOverlayCoverageRT;
      _renderSceneAllowFilteredSprite(renderer, sprite, filter, sceneAllowRT);
      restored = true;
    }
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  } finally {
    sprite.filters = null;
    sprite.texture = PIXI.Texture.EMPTY;
    filter.uniforms.coverageSampler = PIXI.Texture.WHITE;
    filter.uniforms.useCoverage = 0;
  }

  return restored;
}

/**
 * Restore preserved overlay objects into a scene allow mask inside a specific region clip.
 *
 * Preserved overlay surfaces should remain unsuppressed when a suppression region only applies to lower Levels beneath them. The object alpha is multiplied by the hard binary region clip so only pixels inside the suppression region are restored.
 *
 * @param {PIXI.RenderTexture} sceneAllowRT
 * @param {PlaceableObject} region
 * @param {PIXI.Matrix} stageMatrix
 * @param {PIXI.DisplayObject[]|null|undefined} objects
 * @param {{ width: number, height: number, resolution: number }} spec
 * @returns {boolean}
 * @private
 */
function _restorePreservedOverlayObjectsIntoSceneAllowMask(sceneAllowRT, region, stageMatrix, objects, spec) {
  const { width, height, resolution } = spec;
  const renderer = canvas?.app?.renderer;
  if (!renderer || !sceneAllowRT || !region) return false;

  const preserveObjects = Array.isArray(objects) ? objects.filter(Boolean) : [];
  if (!preserveObjects.length) return false;

  _sceneAllowOverlayObjectRT = _ensureSceneAllowOverlayRT(_sceneAllowOverlayObjectRT, { width, height, resolution });
  _sceneAllowOverlayRegionRT = _ensureSceneAllowOverlayRT(_sceneAllowOverlayRegionRT, { width, height, resolution });

  const capturedObjects = _captureDisplayObjectsIntoSceneAllowRT(_sceneAllowOverlayObjectRT, preserveObjects);
  if (!capturedObjects) return false;

  _renderSceneAllowBinaryRegionClip(_sceneAllowOverlayRegionRT, region, stageMatrix, spec);

  const { sprite, filter } = _getSceneAllowOverlayRestoreSprite();
  sprite.texture = _sceneAllowOverlayObjectRT;
  sprite.position.set(0, 0);
  sprite.width = Math.max(1, Number(width) || 1);
  sprite.height = Math.max(1, Number(height) || 1);
  sprite.alpha = 1;
  sprite.blendMode = PIXI.BLEND_MODES.NORMAL;
  filter.uniforms.clipSampler = _sceneAllowOverlayRegionRT;
  filter.uniforms.coverageSampler = PIXI.Texture.WHITE;
  filter.uniforms.useCoverage = 0;
  sprite.filters = [filter];

  try {
    _renderSceneAllowFilteredSprite(renderer, sprite, filter, sceneAllowRT);
    return true;
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  } finally {
    sprite.filters = null;
  }
}

/**
 * Capture simple world-space preservation shapes into a CSS-space render texture.
 *
 * @param {PIXI.RenderTexture} rt
 * @param {Array<object>|null|undefined} shapes
 * @param {PIXI.Matrix} stageMatrix
 * @returns {boolean}
 * @private
 */
function _capturePreserveShapesIntoSceneAllowRT(rt, shapes, stageMatrix) {
  const renderer = canvas?.app?.renderer;
  if (!renderer || !rt) return false;

  const preserveShapes = Array.isArray(shapes) ? shapes.filter(Boolean) : [];
  if (!preserveShapes.length) return false;
  if (!_clearSceneAllowOverlayRT(rt)) return false;

  if (!_sceneAllowOverlayShapeGfx) _sceneAllowOverlayShapeGfx = new PIXI.Graphics();
  const gfx = _sceneAllowOverlayShapeGfx;
  let drew = false;

  try {
    gfx.clear();
    gfx.transform.setFromMatrix(stageMatrix ?? new PIXI.Matrix());
    gfx.blendMode = PIXI.BLEND_MODES.NORMAL;
    gfx.beginFill(0xffffff, 1);

    for (const shape of preserveShapes) {
      const type = String(shape?.type ?? "");
      if (type === "circle") {
        const x = Number(shape?.x);
        const y = Number(shape?.y);
        const radius = Number(shape?.radius);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(radius) || radius <= 0) continue;
        gfx.drawCircle(x, y, radius);
        drew = true;
      } else if (type === "rect") {
        const x = Number(shape?.x);
        const y = Number(shape?.y);
        const width = Number(shape?.width);
        const height = Number(shape?.height);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) continue;
        if (width <= 0 || height <= 0) continue;
        gfx.drawRect(x, y, width, height);
        drew = true;
      }
    }

    gfx.endFill();
    if (!drew) return false;

    renderTexturePass(renderer, gfx, { renderTexture: rt, clear: false, skipUpdateTransform: false });
    return true;
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  } finally {
    try {
      gfx.clear();
      gfx.transform.setFromMatrix(new PIXI.Matrix());
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
  }
}

/**
 * Restore preserved world-space shapes into a scene allow mask inside a Region clip. This protects a small lower-Level reveal aperture without restoring an entire lower-Level background/foreground surface.
 *
 * @param {PIXI.RenderTexture} sceneAllowRT
 * @param {PlaceableObject} region
 * @param {PIXI.Matrix} stageMatrix
 * @param {Array<object>|null|undefined} shapes
 * @param {{ width: number, height: number, resolution: number }} spec
 * @returns {boolean}
 * @private
 */
function _restorePreservedShapesIntoSceneAllowMask(sceneAllowRT, region, stageMatrix, shapes, spec) {
  const { width, height, resolution } = spec;
  const renderer = canvas?.app?.renderer;
  if (!renderer || !sceneAllowRT || !region) return false;

  const preserveShapes = Array.isArray(shapes) ? shapes.filter(Boolean) : [];
  if (!preserveShapes.length) return false;

  _sceneAllowOverlayObjectRT = _ensureSceneAllowOverlayRT(_sceneAllowOverlayObjectRT, { width, height, resolution });
  _sceneAllowOverlayRegionRT = _ensureSceneAllowOverlayRT(_sceneAllowOverlayRegionRT, { width, height, resolution });

  const capturedShapes = _capturePreserveShapesIntoSceneAllowRT(
    _sceneAllowOverlayObjectRT,
    preserveShapes,
    stageMatrix,
  );
  if (!capturedShapes) return false;

  _renderSceneAllowBinaryRegionClip(_sceneAllowOverlayRegionRT, region, stageMatrix, spec);

  const { sprite, filter } = _getSceneAllowOverlayRestoreSprite();
  sprite.texture = _sceneAllowOverlayObjectRT;
  sprite.position.set(0, 0);
  sprite.width = Math.max(1, Number(width) || 1);
  sprite.height = Math.max(1, Number(height) || 1);
  sprite.alpha = 1;
  sprite.blendMode = PIXI.BLEND_MODES.NORMAL;
  filter.uniforms.clipSampler = _sceneAllowOverlayRegionRT;
  filter.uniforms.coverageSampler = PIXI.Texture.WHITE;
  filter.uniforms.useCoverage = 0;
  sprite.filters = [filter];

  try {
    _renderSceneAllowFilteredSprite(renderer, sprite, filter, sceneAllowRT);
    return true;
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  } finally {
    sprite.filters = null;
  }
}

/**
 * Erase protected overlay-object silhouettes from a scene allow mask inside a specific Region clip.
 *
 * This runs after unassigned upper-level overlays are restored. The object alpha is first clipped into a reusable intermediate render texture, then erased with a plain sprite pass. Keeping the final ERASE pass filter-free avoids a driver/PIXI edge case where filtered ERASE sprites can fail to punch the restored allow-mask pixels back out.
 *
 * @param {PIXI.RenderTexture} sceneAllowRT
 * @param {PlaceableObject} region
 * @param {PIXI.Matrix} stageMatrix
 * @param {PIXI.DisplayObject[]|null|undefined} objects
 * @param {{width:number,height:number,resolution:number,edgeFadePercent?:number}} spec
 * @returns {boolean}
 * @private
 */
function _eraseSuppressedOverlayObjectsFromSceneAllowMask(sceneAllowRT, region, stageMatrix, objects, spec) {
  const { width, height, resolution, edgeFadePercent = 0 } = spec;
  const renderer = canvas?.app?.renderer;
  if (!renderer || !sceneAllowRT || !region) return false;

  const suppressObjects = Array.isArray(objects) ? objects.filter(Boolean) : [];
  if (!suppressObjects.length) return false;

  _sceneAllowOverlayObjectRT = _ensureSceneAllowOverlayRT(_sceneAllowOverlayObjectRT, { width, height, resolution });
  _sceneAllowOverlayRegionRT = _ensureSceneAllowOverlayRT(_sceneAllowOverlayRegionRT, { width, height, resolution });
  _sceneAllowOverlayCompositeRT = _ensureSceneAllowOverlayRT(_sceneAllowOverlayCompositeRT, {
    width,
    height,
    resolution,
  });

  const capturedObjects = _captureDisplayObjectsIntoSceneAllowRT(_sceneAllowOverlayObjectRT, suppressObjects);
  if (!capturedObjects) return false;

  if (edgeFadePercent > 0) {
    _sceneAllowBinaryRegionClips.delete(spec);
    if (!_renderSceneSuppressionClipMaskRT(_sceneAllowOverlayRegionRT, region, stageMatrix, edgeFadePercent))
      return false;
  } else _renderSceneAllowBinaryRegionClip(_sceneAllowOverlayRegionRT, region, stageMatrix, spec);
  if (!_clearSceneAllowOverlayRT(_sceneAllowOverlayCompositeRT)) return false;

  const { sprite, filter } = _getSceneAllowOverlayRestoreSprite();

  try {
    sprite.texture = _sceneAllowOverlayObjectRT;
    sprite.position.set(0, 0);
    sprite.width = Math.max(1, Number(width) || 1);
    sprite.height = Math.max(1, Number(height) || 1);
    sprite.alpha = 1;
    sprite.blendMode = PIXI.BLEND_MODES.NORMAL;
    filter.uniforms.clipSampler = _sceneAllowOverlayRegionRT;
    filter.uniforms.coverageSampler = PIXI.Texture.WHITE;
    filter.uniforms.useCoverage = 0;
    sprite.filters = [filter];

    _renderSceneAllowFilteredSprite(renderer, sprite, filter, _sceneAllowOverlayCompositeRT);

    sprite.filters = null;
    sprite.texture = _sceneAllowOverlayCompositeRT;
    sprite.position.set(0, 0);
    sprite.width = Math.max(1, Number(width) || 1);
    sprite.height = Math.max(1, Number(height) || 1);
    sprite.alpha = 1;
    sprite.blendMode = PIXI.BLEND_MODES.ERASE;

    renderTexturePass(renderer, sprite, { renderTexture: sceneAllowRT, clear: false });
    return true;
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  } finally {
    sprite.filters = null;
    sprite.blendMode = PIXI.BLEND_MODES.NORMAL;
    sprite.texture = PIXI.Texture.EMPTY;
  }
}

/** @type {{ solids: PIXI.Graphics, holes: PIXI.Graphics }|null} */
let _regionMaskGfx = null;

/** @type {Map<object, {signature:string, solids:PIXI.Graphics, holes:PIXI.Graphics, hasHoles:boolean}>} */
const _regionMaskGeometryCache = new Map();

/** @returns {{ solids: PIXI.Graphics, holes: PIXI.Graphics }} */
export function _getRegionMaskGfx() {
  if (_regionMaskGfx?.solids && _regionMaskGfx?.holes) return _regionMaskGfx;
  _regionMaskGfx = { solids: new PIXI.Graphics(), holes: new PIXI.Graphics() };
  return _regionMaskGfx;
}

/** Release retained region paths when canvas mask resources are cleared. */
function _clearRegionMaskGeometryCache() {
  for (const entry of _regionMaskGeometryCache.values()) {
    if (!entry.solids.destroyed) entry.solids.destroy();
    if (!entry.holes.destroyed) entry.holes.destroy();
  }
  _regionMaskGeometryCache.clear();
}

/**
 * Reuse region paths while their current shape data remains identical.
 * @param {object} region
 * @returns {{solids:PIXI.Graphics, holes:PIXI.Graphics, hasHoles:boolean}}
 */
function _getRegionMaskGeometry(region) {
  const shapes = regionMaskTraceShapes(region);
  const key = region?.document ?? region;
  let signature = null;
  try {
    if (
      key &&
      typeof key === "object" &&
      shapes.every((shape) => typeof shape?.drawShape !== "function" || typeof shape.toObject === "function")
    ) {
      signature = JSON.stringify(
        shapes.map((shape) => (typeof shape?.toObject === "function" ? shape.toObject() : shape)),
      );
    }
  } catch {
    signature = null;
  }

  let entry = _regionMaskGeometryCache.get(key);
  if (entry?.solids.destroyed || entry?.holes.destroyed) {
    if (!entry.solids.destroyed) entry.solids.destroy();
    if (!entry.holes.destroyed) entry.holes.destroy();
    _regionMaskGeometryCache.delete(key);
    entry = null;
  }
  if (signature != null && entry?.signature === signature) {
    _regionMaskGeometryCache.delete(key);
    _regionMaskGeometryCache.set(key, entry);
    return entry;
  }

  const graphics =
    signature == null ? _getRegionMaskGfx() : entry ?? { solids: new PIXI.Graphics(), holes: new PIXI.Graphics() };
  const { solids, holes } = graphics;
  solids.clear();
  holes.clear();
  solids.beginFill(0xffffff, 1);
  holes.beginFill(0xffffff, 1);
  let hasHoles = false;
  for (const shape of shapes) {
    if (shape?.hole) {
      traceRegionShapePIXI(holes, shape);
      hasHoles = true;
    } else traceRegionShapePIXI(solids, shape);
  }
  solids.endFill();
  holes.endFill();

  if (signature == null) return { solids, holes, hasHoles };
  entry = { signature, solids, holes, hasHoles };
  _regionMaskGeometryCache.delete(key);
  _regionMaskGeometryCache.set(key, entry);
  while (_regionMaskGeometryCache.size > 64) {
    const oldestKey = _regionMaskGeometryCache.keys().next().value;
    const oldest = _regionMaskGeometryCache.get(oldestKey);
    oldest.solids.destroy();
    oldest.holes.destroy();
    _regionMaskGeometryCache.delete(oldestKey);
  }
  return entry;
}

/** @type {{ bg: PIXI.Graphics, scene: PIXI.Graphics, solids: PIXI.Graphics, holes: PIXI.Graphics }|null} */
let _sceneAllowMaskGfx = null;

/** @returns {{ bg: PIXI.Graphics, scene: PIXI.Graphics, solids: PIXI.Graphics, holes: PIXI.Graphics }} */
export function _getSceneAllowMaskGfx() {
  if (_sceneAllowMaskGfx?.bg && _sceneAllowMaskGfx?.scene && _sceneAllowMaskGfx?.solids && _sceneAllowMaskGfx?.holes)
    return _sceneAllowMaskGfx;
  _sceneAllowMaskGfx = {
    bg: new PIXI.Graphics(),
    scene: new PIXI.Graphics(),
    solids: new PIXI.Graphics(),
    holes: new PIXI.Graphics(),
  };
  return _sceneAllowMaskGfx;
}

/**
 * Interpret a `belowTokens` option consistently. Supports booleans, `{ value: boolean }`, and legacy truthy/falsy values.
 * @param {*} v
 * @returns {boolean}
 * @private
 */
export function _belowTokensEnabled(v) {
  if (v === true) return true;
  if (v && typeof v === "object" && "value" in v) return !!v.value;
  return !!v;
}

/**
 * Interpret a `belowTiles` option consistently. Supports booleans, `{ value: boolean }`, and legacy truthy/falsy values.
 * @param {*} v
 * @returns {boolean}
 * @private
 */
export function _belowTilesEnabled(v) {
  if (v === true) return true;
  if (v && typeof v === "object" && "value" in v) return !!v.value;
  return !!v;
}

/**
 * Interpret a `belowForeground` option consistently. Supports booleans, `{ value: boolean }`, and legacy truthy/falsy values.
 * @param {*} v
 * @returns {boolean}
 * @private
 */
export function _belowForegroundEnabled(v) {
  if (v === true) return true;
  if (v && typeof v === "object" && "value" in v) return !!v.value;
  return !!v;
}

/**
 * RenderTexture pool.
 */
export class RTPool {
  /** Configure per-size and total retention limits. */
  constructor({ maxPerKey = 8, maxTextures = 32, maxBytes = 64 * 1024 * 1024 } = {}) {
    this._pool = new Map();
    this._retained = new Map();
    this._retainedBytes = 0;
    this._maxPerKey = Math.max(1, maxPerKey | 0);
    this._maxTextures = Math.max(1, maxTextures | 0);
    this._maxBytes = Math.max(0, Number(maxBytes) || 0);
  }

  /** Build a key from physical dimensions and resolution. */
  _key(w, h, res = 1) {
    const size = renderTextureSize(w, h, res);
    return `${size.pixelWidth}x${size.pixelHeight}@${size.resolution}`;
  }

  /** Acquire a compatible texture without retaining ownership in the pool. */
  acquire(w, h, res = 1) {
    const size = renderTextureSize(w, h, res);
    const key = this._key(w, h, res);
    const list = this._pool.get(key);
    while (list?.length) {
      const rt = list.pop();
      const record = this._retained.get(rt);
      if (record) this._retainedBytes -= record.bytes;
      this._retained.delete(rt);
      if (!list.length) this._pool.delete(key);
      if (!rt.destroyed && !rt.baseTexture?.destroyed) return rt;
    }
    return PIXI.RenderTexture.create({ width: size.width, height: size.height, resolution: size.resolution });
  }

  /** Release a texture and evict the oldest retained allocations over budget. */
  release(rt) {
    if (!rt || rt.destroyed || rt.baseTexture?.destroyed || this._retained.has(rt)) return;
    const size = renderTextureSize(rt.width, rt.height, rt.resolution);
    const key = this._key(rt.width, rt.height, rt.resolution);
    const bytes = size.pixelWidth * size.pixelHeight * 4;
    const list = this._pool.get(key) ?? [];
    list.push(rt);
    this._pool.set(key, list);
    this._retained.set(rt, { key, bytes });
    this._retainedBytes += bytes;
    while (list.length > this._maxPerKey) this._evict(list[0]);
    while (this._retained.size > this._maxTextures || this._retainedBytes > this._maxBytes) {
      const oldest = this._retained.keys().next().value;
      if (!oldest) break;
      this._evict(oldest);
    }
  }

  /** Remove and destroy one retained allocation. */
  _evict(rt) {
    const record = this._retained.get(rt);
    if (!record) return;
    this._retained.delete(rt);
    this._retainedBytes -= record.bytes;
    const list = this._pool.get(record.key);
    const index = list?.indexOf(rt) ?? -1;
    if (index >= 0) list.splice(index, 1);
    if (!list?.length) this._pool.delete(record.key);
    try {
      rt.destroy(true);
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
  }

  /** Destroy every retained texture. */
  drain() {
    for (const rt of this._retained.keys()) this._evict(rt);
    this._pool.clear();
    this._retainedBytes = 0;
  }
}

/** @type {PIXI.Sprite[]} */
const _tokenSpritePool = [];

/** @type {PIXI.Sprite[]} */
const _tileSpritePool = [];

/**
 * Return a stable key for viewport-dependent below-object calculations.
 *
 * @returns {string}
 * @private
 */
function _belowObjectViewportFrameKey() {
  const ticker = canvas?.app?.ticker ?? null;
  const frameTime = Number(ticker?.lastTime ?? 0) || 0;
  const matrix = snappedStageMatrix();
  const matrixKey = matrix
    ? [matrix.a, matrix.b, matrix.c, matrix.d, matrix.tx, matrix.ty]
        .map((value) => (Number.isFinite(Number(value)) ? Number(value).toFixed(3) : "NaN"))
        .join(",")
    : "no-matrix";
  return [canvas?.scene?.id ?? "scene", frameTime.toFixed(3), matrixKey].join("|");
}

/**
 * Return whether a screen-space bounds object intersects the CSS viewport.
 *
 * @param {{x:number,y:number,width:number,height:number}|null|undefined} bounds
 * @param {number} [padding=8]
 * @returns {boolean}
 * @private
 */
function _cssBoundsIntersectsViewport(bounds, padding = 8) {
  if (!bounds) return true;
  const x = Number(bounds.x);
  const y = Number(bounds.y);
  const width = Number(bounds.width);
  const height = Number(bounds.height);
  const finite = Number.isFinite;
  if (!finite(x) || !finite(y) || !finite(width) || !finite(height)) return true;
  if (width <= 0 || height <= 0) return false;

  const { cssW, cssH } = getCssViewportMetrics();
  if (x > cssW + padding) return false;
  if (y > cssH + padding) return false;
  if (x + width < -padding) return false;
  if (y + height < -padding) return false;
  return true;
}

/**
 * Return whether a live display object intersects the CSS viewport.
 *
 * @param {PIXI.DisplayObject|null|undefined} object
 * @param {number} [padding=8]
 * @returns {boolean}
 * @private
 */
function _displayObjectIntersectsViewportForMask(object, padding = 8) {
  if (!object || object.destroyed) return false;
  try {
    const bounds = object.getBounds?.(false) ?? null;
    return _cssBoundsIntersectsViewport(bounds, padding);
  } catch (err) {
    logger.debug("FXMaster:", err);
    return true;
  }
}

/**
 * Return whether world-space bounds intersect the current CSS viewport after camera transform.
 *
 * @param {{x?:number,y?:number,width?:number,height?:number,left?:number,right?:number,top?:number,bottom?:number}|null|undefined} bounds
 * @param {number} [padding=8]
 * @returns {boolean}
 * @private
 */
function _worldBoundsIntersectsViewportForMask(bounds, padding = 8) {
  if (!bounds) return true;

  const x0 = Number(bounds.x ?? bounds.left);
  const y0 = Number(bounds.y ?? bounds.top);
  const x1 = Number(bounds.right ?? (Number.isFinite(Number(bounds.width)) ? x0 + Number(bounds.width) : Number.NaN));
  const y1 = Number(
    bounds.bottom ?? (Number.isFinite(Number(bounds.height)) ? y0 + Number(bounds.height) : Number.NaN),
  );
  if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(x1) || !Number.isFinite(y1)) return true;

  const matrix = snappedStageMatrix();
  if (!matrix) return true;

  const input = new PIXI.Point();
  const output = new PIXI.Point();
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let corner = 0; corner < 4; corner++) {
    input.set(corner === 0 || corner === 3 ? x0 : x1, corner < 2 ? y0 : y1);
    const point = matrix.apply(input, output);
    const x = Number(point.x);
    const y = Number(point.y);
    if (Number.isFinite(x)) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
    }
    if (Number.isFinite(y)) {
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return true;

  return _cssBoundsIntersectsViewport(
    {
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY,
    },
    padding,
  );
}

/**
 * Return whether a token can affect a CSS-space below-token mask this frame.
 *
 * @param {Token|null|undefined} token
 * @returns {boolean}
 * @private
 */
function _tokenIntersectsViewportForMask(token) {
  if (!token || token.destroyed) return false;
  const object = token.mesh ?? token;
  if (_displayObjectIntersectsViewportForMask(object)) return true;
  return _worldBoundsIntersectsViewportForMask(token.bounds ?? token.document?.bounds ?? null);
}

/**
 * Return whether a tile candidate can affect a CSS-space below-tile mask this frame.
 *
 * @param {{ tile?: Tile|null, mesh?: PIXI.DisplayObject|null }|Tile|null|undefined} candidate
 * @returns {boolean}
 * @private
 */
function _tileCandidateIntersectsViewportForMask(candidate) {
  const tile = _getTileMaskCandidateTile(candidate);
  const mesh = _getTileMaskCandidateMesh(candidate);
  if (mesh && _displayObjectIntersectsViewportForMask(mesh)) return true;
  if (tile?.mesh && tile.mesh !== mesh && _displayObjectIntersectsViewportForMask(tile.mesh)) return true;
  return _worldBoundsIntersectsViewportForMask(tile?.bounds ?? tile?.document?.bounds ?? null);
}

/**
 * Return whether at least one active tile mask candidate has visible coverage in the current viewport.
 *
 * @param {{ mode?: "visible"|"suppression"|"weatherReveal", restrictionKind?: "particles"|"filters"|"weather", shouldIncludeTile?: ((tile: Tile) => boolean)|null }} [opts]
 * @returns {boolean}
 */
export function hasTileMaskCoverage({ mode = "visible", restrictionKind = "weather", shouldIncludeTile = null } = {}) {
  for (const candidate of getTileMaskCandidates({ shouldIncludeTile })) {
    if (mode === "weatherReveal") {
      if (getTileWeatherRevealMaskAlpha(candidate, { restrictionKind }) > 0.001) return true;
      continue;
    }

    if (mode === "suppression") {
      if (getTileSuppressionMaskAlpha(candidate, { restrictionKind }) > 0.001) return true;
      continue;
    }

    if (getTileVisibleMaskAlpha(candidate) > 0.001) return true;
  }
  return false;
}

/**
 * Return whether any active tile needs a dedicated suppression mask for the requested pipeline.
 *
 * Without restrictive tiles, the suppression tile mask is identical to the visible tile mask, so callers can reuse visible coverage and avoid an extra full-viewport repaint.
 *
 * @param {"particles"|"filters"|"weather"} [restrictionKind="weather"]
 * @param {{ includeOffscreen?: boolean, tileSelection?: object|null }} [opts] Selection may be reused only within the same synchronous validation.
 * @returns {boolean}
 */
export function hasActiveTileRestrictionsForMask(restrictionKind = "weather", opts = {}) {
  const kind = restrictionKind === "particles" || restrictionKind === "filters" ? restrictionKind : "weather";
  const includeOffscreen = opts.includeOffscreen === true;
  const tileSelection = opts.tileSelection;
  const candidates =
    tileSelection?.includeOffscreen === includeOffscreen && Array.isArray(tileSelection.candidates)
      ? tileSelection.candidates
      : getTileMaskCandidates({ includeOffscreen });
  for (const candidate of candidates) {
    if (!tileRestrictsWeatherForMask(candidate, kind)) continue;
    const suppressionAlpha = getTileSuppressionMaskAlpha(candidate, { restrictionKind: kind });
    if (suppressionAlpha <= 0.001) continue;

    /**
     * Fully visible restrictive tiles produce the same coverage as the visible tile mask. A dedicated suppression repaint is only needed when the restrictive tile is partially faded/hover-revealed or otherwise less opaque than its suppressive contribution.
     */
    const visibleAlpha = getTileVisibleMaskAlpha(candidate);
    if (Math.abs(suppressionAlpha - visibleAlpha) > 0.001) return true;
  }
  return false;
}

/**
 * Return a sprite from the pool or create a new one.
 * @param {PIXI.Texture} tex
 * @returns {PIXI.Sprite}
 * @private
 */
function _acquireTokenSprite(tex) {
  const spr = _tokenSpritePool.pop() ?? new PIXI.Sprite();
  spr.texture = tex;
  return spr;
}

/**
 * Return a tile sprite from the pool or create a new one.
 * @param {PIXI.Texture} tex
 * @returns {PIXI.Sprite}
 * @private
 */
function _acquireTileSprite(tex) {
  const spr = _tileSpritePool.pop() ?? new PIXI.Sprite();
  spr.texture = tex;
  return spr;
}

/** Acquire reusable mask content without retaining any live visibility decision. */
function _acquireTileSpriteContent(icon, texture) {
  const content = (_tileSpriteContent ??= new TileSpriteContent());
  return content.acquire(icon, texture, canvas?.scene, canvas?.primary);
}

/**
 * Flush pending token render state before token silhouette sampling.
 *
 * @param {Token|null|undefined} token
 * @returns {void}
 * @private
 */
function _syncTokenMaskTransform(token) {
  if (!token || token.destroyed) return;

  try {
    token.applyRenderFlags?.();
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  try {
    fxmUpdateDisplayObjectWorldTransform(token, { skipChildren: true });
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  try {
    fxmUpdateDisplayObjectWorldTransform(token.mesh);
  } catch (err) {
    logger.debug("FXMaster:", err);
  }
}

/**
 * Return token drag previews that are currently rendered instead of the original placeable.
 *
 * @returns {Token[]}
 * @private
 */
function _collectDraggingTokenPreviewsForMask() {
  const previews = [];
  for (const token of canvas?.tokens?.preview?.children ?? []) {
    if (!token || token.destroyed) continue;
    if (token.visible === false || token.renderable === false) continue;
    if (token.isPreview !== true && token.previewType !== "dragging") continue;
    previews.push(token);
  }
  return previews;
}

/**
 * Return token objects that should contribute to below-token coverage.
 *
 * During drag, Foundry renders a preview token while the original token placeable can remain at the previous position. The visible preview replaces the original token in below-token coverage so silhouettes follow the rendered token during movement.
 *
 * @returns {Token[]}
 */
export function collectBelowTokenMaskTokens() {
  const previews = _collectDraggingTokenPreviewsForMask();
  const previewDocumentIds = new Set(
    previews.map((token) => token?.document?.id ?? token?.id ?? null).filter((id) => id !== null && id !== undefined),
  );
  const tokens = [];

  for (const token of canvas?.tokens?.placeables ?? []) {
    const tokenId = token?.document?.id ?? token?.id ?? null;
    if (tokenId && previewDocumentIds.has(tokenId)) continue;
    tokens.push(token);
  }

  tokens.push(...previews);
  for (const token of tokens) _syncTokenMaskTransform(token);
  return tokens;
}

/**
 * Serialize token coverage fields using the existing bounds precision.
 * @param {Array<*>} values
 * @returns {string}
 * @private
 */
function _formatTokenCoverageSignature(values) {
  const parts = values.slice(0, 6);
  parts.push(
    values[6]
      ? values
          .slice(7, 11)
          .map((value) => value.toFixed(3))
          .join(",")
      : "no-bounds",
  );
  parts.push(...values.slice(11));
  return parts.join(":");
}

/**
 * Reuse compact token identities after comparing freshly read fields and the existing serialized precision.
 * @param {object|null} token
 * @param {Array<*>} values
 * @returns {string}
 * @private
 */
function _tokenCoverageSignature(token, values) {
  const cacheable = token && (typeof token === "object" || typeof token === "function");
  const cached = cacheable ? _tokenCoverageSignatureCache.get(token) : null;
  if (_coverageComponentFieldsMatch(values, cached?.values)) return cached.key;

  const signature = _formatTokenCoverageSignature(values);
  const key = cached?.signature === signature ? cached.key : `token:${++_belowObjectCoverageSerial}`;
  if (cacheable) {
    const primitive = values.every(
      (value) => value === null || (typeof value !== "object" && typeof value !== "function"),
    );
    if (primitive) _tokenCoverageSignatureCache.set(token, { values, signature, key });
    else _tokenCoverageSignatureCache.delete(token);
  }
  return key;
}

/**
 * Compare freshly sampled primitive fields without treating unchanged NaN values as mutations.
 * @param {Array<*>} values
 * @param {Array<*>|undefined} previous
 * @returns {boolean}
 * @private
 */
function _coverageComponentFieldsMatch(values, previous) {
  if (!previous || previous.length !== values.length) return false;
  for (let index = 0; index < values.length; index++) {
    const value = values[index];
    const prior = previous[index];
    if (value !== prior && !(Number.isNaN(value) && Number.isNaN(prior))) return false;
  }
  return true;
}

/**
 * Reuse transform serialization after recomputing the complete local transform chain.
 * @param {PIXI.DisplayObject} mesh
 * @returns {string}
 * @private
 */
function _coverageTransformKey(mesh) {
  const matrix = stageLocalMatrixOf(mesh);
  const values = [matrix.a, matrix.b, matrix.c, matrix.d, matrix.tx, matrix.ty];
  const cached = _coverageTransformKeyCache.get(mesh);
  if (_coverageComponentFieldsMatch(values, cached?.values)) return cached.key;
  const key = matrixCacheKey(matrix);
  if (values.every((value) => typeof value === "number")) _coverageTransformKeyCache.set(mesh, { values, key });
  else _coverageTransformKeyCache.delete(mesh);
  return key;
}

/**
 * Reuse texture serialization after sampling pixel revisions, validity, rotation, and atlas rectangles.
 * @param {PIXI.Texture|null|undefined} texture
 * @returns {string}
 * @private
 */
function _tokenTextureKey(texture) {
  if (!texture) return "";
  const base = texture.baseTexture;
  const values = [
    base?.uid ?? base?.cacheId ?? base?.resource?.url ?? "",
    base?.dirtyId ?? 0,
    base?.valid === false ? 0 : 1,
    texture.valid === false ? 0 : 1,
    texture.rotate ?? 0,
  ];
  for (const rect of [texture.frame, texture.orig, texture.trim]) {
    values.push(!!rect);
    if (!rect) continue;
    for (const field of ["x", "y", "width", "height"]) {
      const value = rect[field];
      values.push(typeof value === "number" ? value : `${value}`);
    }
  }
  const cacheable =
    (typeof texture === "object" || typeof texture === "function") &&
    values.every((value) => value === null || (typeof value !== "object" && typeof value !== "function"));
  const cached = _tokenTextureKeyCache.get(texture);
  if (cacheable && _coverageComponentFieldsMatch(values, cached?.values)) return cached.key;
  const parts = values.slice(0, 5);
  for (let index = 5; index < values.length; ) {
    if (values[index++]) {
      parts.push(`${values[index]},${values[index + 1]},${values[index + 2]},${values[index + 3]}`);
      index += 4;
    } else parts.push("");
  }
  const key = parts.join(":");
  if (cacheable) _tokenTextureKeyCache.set(texture, { values, key });
  else _tokenTextureKeyCache.delete(texture);
  return key;
}

/**
 * Build a compact signature for tokens that participate in below-token coverage.
 *
 * @param {{ includeOffscreen?: boolean, tileCoverageSignature?: string, animationState?: {frame:number|null} }} [opts] An animation state receives the ticker time represented by participating dynamic rings, or null.
 * @returns {string}
 */
export function buildBelowTokenMaskCoverageSignature(opts = {}) {
  const includeOffscreen = opts.includeOffscreen === true;
  const parts = [];
  let ringFrame = null;
  for (const token of collectBelowTokenMaskTokens()) {
    if (!token || token.destroyed) continue;
    if (!includeOffscreen && !_tokenIntersectsViewportForMask(token)) continue;
    if (!_tokenParticipatesInBelowTokenMask(token)) continue;

    const tokenId = token?.document?.uuid ?? token?.document?.id ?? token?.id ?? "";
    const source = token.isPreview === true || token.previewType === "dragging" ? "preview" : "placeable";
    const mesh = token?.mesh ?? token;
    let transformKey = "";
    try {
      transformKey = _coverageTransformKey(mesh);
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
    const bounds = token?.bounds ?? null;
    const boundsValues = bounds
      ? [bounds.x, bounds.y, bounds.width, bounds.height].map((value) => Number(value || 0))
      : [0, 0, 0, 0];
    const fields = [
      tokenId,
      source,
      token.visible === false ? 0 : 1,
      token.renderable === false ? 0 : 1,
      token?.document?.hidden ? 1 : 0,
      transformKey,
      !!bounds,
      ...boundsValues,
      _tokenTextureKey(mesh?.texture),
      mesh?.anchor?.x ?? 0,
      mesh?.anchor?.y ?? 0,
      mesh?.elevation ?? token?.document?.elevation ?? 0,
      mesh?.sortLayer ?? 0,
      mesh?.sort ?? 0,
      mesh?.zIndex ?? 0,
      mesh?._lastSortedIndex ?? 0,
    ];
    let ringKey = "";
    if (token.hasDynamicRing) {
      ringFrame = canvas?.app?.ticker?.lastTime ?? 0;
      ringKey = `ring:${ringFrame}`;
    }
    parts.push(`${_tokenCoverageSignature(token, fields)}:${ringKey}`);
  }
  if (parts.length) {
    const tileSignature = opts.tileCoverageSignature ?? buildBelowTileMaskCoverageSignature({ includeOffscreen });
    parts.push(`tile-covers:${tileSignature}`);
  }
  const levelCovers = parts.length && getCanvasLevel() ? fxmGetPrimaryLevelTextureMeshes() : [];
  if (levelCovers.length) {
    const state = getCanvasLiveLevelSurfaceState(canvas?.scene, {
      presynced: true,
      includeTransientFades: false,
      cameraInvalidates: !includeOffscreen,
    });
    parts.push(`level-covers:${state.__fxmasterSignatureKey ?? state.key}`);
    for (const [index, cover] of levelCovers.entries()) {
      parts.push(
        [
          "cover-alpha-order",
          index,
          cover?.elevation,
          cover?.sortLayer,
          cover?.sort,
          cover?.zIndex,
          cover?._lastSortedIndex,
          cover?.unoccludedAlpha,
          cover?.occludedAlpha,
          getRenderedOcclusionState(cover)?.surface,
        ].join(":"),
      );
    }
    if (includeOffscreen && canvas?.masks?.occlusion?.occludedSurfaces?.size) {
      parts.push(`surface-camera:${matrixCacheKey(rawStageMatrix())}`);
    }
  }
  if (opts.animationState) opts.animationState.frame = ringFrame;
  return parts.sort().join("|");
}

/**
 * Build a compact signature for the token subjects represented by Foundry's tile occlusion mask.
 *
 * @returns {string}
 * @private
 */
function _buildTileOcclusionSubjectSignature() {
  const parts = [];
  const tokens = collectTileRadialOcclusionTokens();

  for (const token of tokens) {
    const tokenId = token?.document?.uuid ?? token?.document?.id ?? token?.id ?? "";
    const center = getTokenRadialOcclusionCenter(token);
    const radius = getTokenRadialOcclusionRadius(token);
    const losPoints = token?.vision?.los?.points;
    const pointCount = Number(losPoints?.length ?? 0) || 0;
    let losHash = 2166136261;
    for (let index = 0; index < pointCount; index += 1) {
      const value = Math.round((Number(losPoints[index]) || 0) * 100);
      losHash = Math.imul(losHash ^ value, 16777619);
    }
    const losKey = `${pointCount}:${losHash >>> 0}`;

    parts.push(
      [
        tokenId,
        token?.document?.hidden ? 1 : 0,
        token?.visible === false ? 0 : 1,
        token?.interactive === false ? 0 : 1,
        token?.controlled ? 1 : 0,
        canvas?.tokens?.hover === token ? 1 : 0,
        Number(center?.x ?? 0).toFixed(2),
        Number(center?.y ?? 0).toFixed(2),
        Number(radius ?? 0).toFixed(2),
        Number(token?.document?.elevation ?? token?.elevation ?? 0).toFixed(3),
        token?.vision?.active ? 1 : 0,
        pointCount,
        losKey,
      ].join(":"),
    );
  }

  return parts.sort().join("|");
}

/**
 * Serialize a tile's coverage fields using the existing numeric precision.
 * @param {Array<*>} values
 * @returns {string}
 * @private
 */
function _formatTileCoverageSignature(values) {
  const parts = values.slice(0, 10);
  parts.push(
    values
      .slice(10, 14)
      .map((value) => value.toFixed(3))
      .join(","),
  );
  for (let index = 14; index < values.length; index++) {
    const rounded = index === 16 || index === 17 || (index >= 22 && index <= 26);
    parts.push(rounded ? values[index].toFixed(4) : values[index]);
  }
  return parts.join(":");
}

/**
 * Reuse compact tile identities after comparing freshly read fields and the existing serialized precision.
 * @param {object|null} object
 * @param {Array<*>} values
 * @returns {string}
 * @private
 */
function _tileCoverageSignature(object, values) {
  const cacheable = object && (typeof object === "object" || typeof object === "function");
  const cached = cacheable ? _tileCoverageSignatureCache.get(object) : null;
  if (_coverageComponentFieldsMatch(values, cached?.values)) return cached.key;

  const signature = _formatTileCoverageSignature(values);
  const key = cached?.signature === signature ? cached.key : `tile:${++_belowObjectCoverageSerial}`;
  if (cacheable) {
    const primitive = values.every(
      (value) => value === null || (typeof value !== "object" && typeof value !== "function"),
    );
    if (primitive) _tileCoverageSignatureCache.set(object, { values, signature, key });
    else _tileCoverageSignatureCache.delete(object);
  }
  return key;
}

/** Force fresh coverage when rendered state cannot be validated. */
let _unvalidatedTileCoverageRevision = 0;

/**
 * Build a compact signature for visible tiles used by token and tile coverage masks.
 *
 * @param {{ includeOffscreen?: boolean, tileSelection?: object|null }} [opts] Selection may be reused only within the same synchronous validation.
 * @returns {string}
 */
export function buildBelowTileMaskCoverageSignature(opts = {}) {
  const includeOffscreen = opts.includeOffscreen === true;
  const mask = canvas?.masks?.occlusion ?? null;
  const parts = [
    `mask:${mask?.renderDirty ? 1 : 0}:${mask?.vision ? 1 : 0}`,
    `tokens:${Number(canvas?.tokens?.occlusionMode ?? 0)}:${canvas?.tokens?.highlightObjects ? 1 : 0}`,
    `subjects:${_buildTileOcclusionSubjectSignature()}`,
  ];
  const tileParts = [];
  let hasSpatialCover = false;

  const tileSelection = opts.tileSelection;
  const candidates =
    tileSelection?.includeOffscreen === includeOffscreen && Array.isArray(tileSelection.candidates)
      ? tileSelection.candidates
      : getTileMaskCandidates({ includeOffscreen });
  for (const candidate of candidates) {
    const tile = _getTileMaskCandidateTile(candidate);
    const mesh = _getTileMaskCandidateMesh(candidate);
    if (!tile) continue;
    hasSpatialCover ||= tileHasSpatialOcclusionMode(candidate);

    const hoverFade = getRenderedHoverFadeState(mesh, tile, candidate);
    const occlusionState = getRenderedOcclusionState(mesh);
    if (!occlusionState) parts.push(`unvalidated:${++_unvalidatedTileCoverageRevision}`);
    const bounds = tile?.bounds ?? tile?.document?.bounds ?? null;
    let transformKey = "";
    try {
      transformKey = _coverageTransformKey(mesh ?? tile);
    } catch (err) {
      logger.debug("FXMaster:", err);
    }

    let maskOccluded = false;
    try {
      maskOccluded = !!mesh && typeof mask?.occluded?.has === "function" && mask.occluded.has(mesh);
    } catch (err) {
      logger.debug("FXMaster:", err);
    }

    tileParts.push(
      _tileCoverageSignature(mesh ?? tile, [
        tile?.document?.uuid ?? tile?.document?.id ?? tile?.id ?? "",
        transformKey,
        textureContentKey(mesh?.texture),
        mesh?.anchor?.x ?? 0,
        mesh?.anchor?.y ?? 0,
        mesh?.elevation ?? tile?.document?.elevation ?? 0,
        mesh?.sortLayer ?? 0,
        mesh?.sort ?? tile?.document?.sort ?? 0,
        mesh?.zIndex ?? 0,
        mesh?._lastSortedIndex ?? 0,
        Number(bounds?.x || 0),
        Number(bounds?.y || 0),
        Number(bounds?.width || 0),
        Number(bounds?.height || 0),
        mesh?.visible === false ? 0 : 1,
        mesh?.renderable === false ? 0 : 1,
        Number(mesh?.worldAlpha ?? mesh?.alpha ?? tile?.alpha ?? tile?.document?.alpha ?? 0),
        Number(getTileVisibleMaskAlpha(candidate)),
        mesh?.occluded || tile?.occluded || maskOccluded ? 1 : 0,
        hoverFade?.hovered ? 1 : 0,
        hoverFade?.faded ? 1 : 0,
        hoverFade?.fading ? 1 : 0,
        Number(hoverFade?.occlusion ?? 0),
        Number(occlusionState?.fade ?? 0),
        Number(occlusionState?.radial ?? 0),
        Number(occlusionState?.vision ?? 0),
        Number(occlusionState?.surface ?? 0),
        tileOcclusionModesKey(getTileOcclusionModes(tile?.document ?? tile ?? null)),
        tileDocumentRestrictsParticles(candidate) ? 1 : 0,
        tileDocumentRestrictsFilters(candidate) ? 1 : 0,
      ]),
    );
  }

  parts.push(`tiles:${tileParts.sort().join("|")}`);
  if (tileParts.length && (!includeOffscreen || hasSpatialCover))
    parts.push(`tile-camera:${matrixCacheKey(rawStageMatrix())}`);
  return parts.join("#");
}

/**
 * Return sprites to the token pool for reuse, reducing allocation churn during frequent mask repaints.
 * @param {PIXI.Sprite[]} sprites
 */
export function releaseTokenSprites(sprites) {
  for (const spr of sprites) {
    if (!spr || spr.destroyed) continue;
    try {
      spr.texture = PIXI.Texture.EMPTY;
      if (spr.parent) spr.parent.removeChild(spr);
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
    _tokenSpritePool.push(spr);
  }
}

/**
 * Return sprites to the tile pool for reuse, reducing allocation churn during repeated tile-mask repaints.
 * @param {PIXI.Sprite[]} sprites
 */
export function releaseTileSprites(sprites) {
  for (const spr of sprites) {
    if (!spr || spr.destroyed) continue;
    try {
      if (_tileSpriteContent?.release(spr)) continue;
      spr.texture = PIXI.Texture.EMPTY;
      if (spr.parent) spr.parent.removeChild(spr);
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
    _tileSpritePool.push(spr);
  }
}

/**
 * Collect token sprites in world space for alpha masking.
 *
 * @param {{ tokens?: Token[], respectOcclusion?: boolean, excludeOccludedByTiles?: boolean, excludedTokens?: Set<Token>|null, shouldIncludeToken?: (t: Token) => boolean, includeOffscreen?: boolean }} [opts]
 * @returns {PIXI.Sprite[]}
 */
export function collectTokenAlphaSprites(opts = {}) {
  const respectOcc = !!opts.respectOcclusion;
  const excludeOccludedByTiles = !!opts.excludeOccludedByTiles;
  const shouldInclude = typeof opts.shouldIncludeToken === "function" ? opts.shouldIncludeToken : null;
  const includeOffscreen = opts.includeOffscreen === true;
  const excludedTokens =
    opts.excludedTokens instanceof Set ? opts.excludedTokens : excludeOccludedByTiles ? getTileOccludedTokens() : null;

  const out = [];
  for (const t of opts.tokens ?? collectBelowTokenMaskTokens()) {
    if (!opts[_orderedTokenMaskEligibility]) {
      if (!includeOffscreen && !_tokenIntersectsViewportForMask(t)) continue;
      if (!_tokenParticipatesInBelowTokenMask(t)) continue;
    }

    if (t.hasDynamicRing) continue;

    if (respectOcc && _isTokenOccludedByOverhead(t)) continue;
    if (excludedTokens?.has(t)) continue;
    if (shouldInclude && !shouldInclude(t)) continue;

    const icon = t.mesh ?? t;
    const tex = icon?.texture;
    if (!tex?.baseTexture?.valid) continue;

    const spr = _acquireTokenSprite(tex);
    try {
      spr.anchor.set(icon.anchor?.x ?? 0.5, icon.anchor?.y ?? 0.5);
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
    try {
      const stageLocal = stageLocalMatrixOf(icon);
      const vals = [stageLocal.a, stageLocal.b, stageLocal.c, stageLocal.d, stageLocal.tx, stageLocal.ty];
      if (!vals.every(Number.isFinite)) {
        spr.destroy(true);
        continue;
      }
      if (vals.some((v) => Math.abs(v) > 1e7)) {
        spr.destroy(true);
        continue;
      }
      spr.transform.setFromMatrix(stageLocal);
    } catch {
      try {
        spr.destroy(true);
      } catch (err) {
        logger.debug("FXMaster:", err);
      }
      continue;
    }
    out.push(spr);
  }
  return out;
}

/**
 * Resolve the tile placeable represented by a tile-mask candidate.
 *
 * @param {{ tile?: Tile|null }|Tile|null|undefined} candidate
 * @returns {Tile|null}
 * @private
 */
function _getTileMaskCandidateTile(candidate) {
  return candidate?.tile ?? candidate ?? null;
}

/**
 * Resolve the live mesh represented by a tile-mask candidate.
 *
 * @param {{ tile?: Tile|null, mesh?: PIXI.DisplayObject|null }|Tile|null|undefined} candidate
 * @returns {PIXI.DisplayObject|null}
 * @private
 */
function _getTileMaskCandidateMesh(candidate) {
  return candidate?.mesh ?? candidate?.tile?.mesh ?? null;
}

/**
 * Return the live primary-tile surfaces that currently participate in tile masking.
 *
 * Native Levels can render multiple live primary meshes for the same Tile document. Those meshes must be preserved individually so below-tiles masking follows every rendered surface instead of collapsing back to a single placeable mesh. The primary-mesh helper already returns unique live objects.
 *
 * @returns {Array<{ tile: Tile, mesh: PIXI.DisplayObject|null }>}
 * @private
 */
function _getPrimaryTileMaskCandidates() {
  const candidates = [];
  const primaryTileMeshes = fxmGetPrimaryTileMeshes();

  for (const mesh of primaryTileMeshes) {
    const tile = _resolveTilePlaceable(mesh);
    if (!tile) continue;
    candidates.push({ tile, mesh });
  }

  if (candidates.length) return candidates;

  const seenMeshes = new Set(primaryTileMeshes);
  for (const tile of canvas?.tiles?.placeables ?? []) {
    const mesh = tile?.mesh ?? null;
    if (mesh && seenMeshes.has(mesh)) continue;
    if (mesh) seenMeshes.add(mesh);
    candidates.push({ tile, mesh });
  }

  return candidates;
}

/**
 * Return whether a tile candidate is currently rendered or otherwise active on the live canvas.
 *
 * Upper-level tiles can remain relevant for masking even when they do not belong to the currently viewed Level because their primary mesh is still rendered into the scene. Hover-revealed or occluded tiles also remain active so Restricts Weather handling continues to match the live canvas.
 *
 * @param {{ tile?: Tile|null, mesh?: PIXI.DisplayObject|null }|Tile|null|undefined} candidate
 * @returns {boolean}
 * @private
 */
function _tileCandidateIsActiveOnCanvas(candidate) {
  const tile = _getTileMaskCandidateTile(candidate);
  const mesh = _getTileMaskCandidateMesh(candidate);
  if (!tile) return false;

  const meshVisible = mesh?.visible;
  const renderable = mesh?.renderable;
  const worldAlpha = Number(mesh?.worldAlpha ?? mesh?.alpha ?? tile?.alpha ?? tile?.document?.alpha ?? 0);
  const visible = mesh
    ? meshVisible !== false && renderable !== false
    : (typeof tile?.isVisible === "boolean" ? tile.isVisible : tile?.visible) !== false;
  if (visible && worldAlpha > 0.001) return true;

  const hoverFadeState = getRenderedHoverFadeState(mesh, tile);
  if (hoverFadeState?.faded) return true;

  const fadeOcclusion = getTileFadeOcclusionAmount(candidate);
  if (Number.isFinite(fadeOcclusion) && fadeOcclusion > 0) return true;

  if (tile?.occluded === true) return true;
  return false;
}

/**
 * Return whether a tile is eligible to participate in tile masking.
 *
 * Document-hidden tiles never contribute. Hover-revealed tiles remain eligible so suppression masks can preserve Restricts Weather semantics even while the tile is visually faded or temporarily not renderable.
 *
 * @param {{ tile?: Tile|null, mesh?: PIXI.DisplayObject|null }|Tile|null|undefined} candidate
 * @returns {boolean}
 */
function tileIsEligibleForMask(candidate) {
  const tile = _getTileMaskCandidateTile(candidate);
  if (!tile || tile.document?.hidden) return false;
  if (!canvas?.level) return true;
  if (isDocumentOnCurrentCanvasLevel(tile.document ?? null, tile.document?.elevation ?? tile?.elevation ?? Number.NaN))
    return true;
  return _tileCandidateIsActiveOnCanvas(candidate);
}

/**
 * Return whether a tile document explicitly Restricts Weather.
 *
 * FXMaster's transparent-tile weather masking and below-tiles suppression should follow the authored {@link TileDocument#restrictions}. Live placeable or mesh flags can remain truthy during native hover-fade and occlusion updates even after the author disables Restrict Weather, which would keep transparent tile coverage masked unexpectedly. Treat only an explicit document `weather === true` value as restrictive; undefined and other legacy fallbacks are handled as false for masking.
 *
 * @param {{ tile?: Tile|null, mesh?: PIXI.DisplayObject|null }|Tile|null|undefined} candidate
 * @returns {boolean}
 */
export function tileDocumentRestrictsWeather(candidate) {
  const tile = _getTileMaskCandidateTile(candidate);
  return tile?.document?.restrictions?.weather === true;
}

/**
 * Read an FXMaster tile restriction flag, accepting both booleans and migrated string/number values.
 *
 * @param {{ tile?: Tile|null, mesh?: PIXI.DisplayObject|null }|Tile|null|undefined} candidate
 * @param {string} key
 * @returns {boolean}
 */
function tileDocumentHasFxMasterRestrictionFlag(candidate, key) {
  const tile = _getTileMaskCandidateTile(candidate);
  const doc = tile?.document ?? null;
  const value = doc?.getFlag?.(packageId, key) ?? doc?.flags?.[packageId]?.[key];
  return value === true || value === "true" || value === 1 || value === "1";
}

/**
 * Return whether a tile restricts FXMaster particles. Core Restricts Weather remains broad and therefore also restricts particles.
 *
 * @param {{ tile?: Tile|null, mesh?: PIXI.DisplayObject|null }|Tile|null|undefined} candidate
 * @returns {boolean}
 */
export function tileDocumentRestrictsParticles(candidate) {
  return (
    tileDocumentRestrictsWeather(candidate) || tileDocumentHasFxMasterRestrictionFlag(candidate, "restrictsParticles")
  );
}

/**
 * Return whether a tile restricts FXMaster filters. Core Restricts Weather remains broad and therefore also restricts filters.
 *
 * @param {{ tile?: Tile|null, mesh?: PIXI.DisplayObject|null }|Tile|null|undefined} candidate
 * @returns {boolean}
 */
export function tileDocumentRestrictsFilters(candidate) {
  return (
    tileDocumentRestrictsWeather(candidate) || tileDocumentHasFxMasterRestrictionFlag(candidate, "restrictsFilters")
  );
}

/**
 * Return whether a tile restricts weather effects for FXMaster masking.
 *
 * @param {{ tile?: Tile|null, mesh?: PIXI.DisplayObject|null }|Tile|null|undefined} candidate
 * @param {"particles"|"filters"|"weather"|null} [kind="weather"]
 * @returns {boolean}
 */
export function tileRestrictsWeatherForMask(candidate, kind = "weather") {
  if (kind === "particles") return tileDocumentRestrictsParticles(candidate);
  if (kind === "filters") return tileDocumentRestrictsFilters(candidate);
  return tileDocumentRestrictsWeather(candidate);
}

/**
 * Resolve the configured alpha a tile should fade toward when occluded or hover-faded.
 *
 * Foundry stores this on the tile document, but active primary meshes may also carry the live uniform on their shader or filter stack. The live mesh is probed first so mask rebuilds track the currently rendered tile state as closely as possible.
 *
 * @param {{ tile?: Tile|null, mesh?: PIXI.DisplayObject|null }|Tile|null|undefined} candidate
 * @returns {number}
 */
function getTileOcclusionAlpha(candidate) {
  const tile = _getTileMaskCandidateTile(candidate);
  const mesh = _getTileMaskCandidateMesh(candidate);
  const renderedAlpha = mesh?.occludedAlpha;
  const configuredAlpha = tile?.document?.occlusion?.alpha;
  let value = Number(renderedAlpha);
  if (!Number.isFinite(value)) value = Number(configuredAlpha);
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1;
}

/**
 * Resolve the unoccluded alpha a tile is currently rendered with.
 *
 * Modern Foundry overhead tiles are rendered by an occludable sampler which tracks both the unoccluded alpha and the current FADE occlusion amount independently. Scene mask generation needs the unoccluded alpha specifically so hover-fade math can reconstruct the live visible alpha instead of sampling the placeable's static target alpha.
 *
 * @param {{ tile?: Tile|null, mesh?: PIXI.DisplayObject|null }|Tile|null|undefined} candidate
 * @returns {number}
 */
function getTileUnoccludedAlpha(candidate) {
  const tile = _getTileMaskCandidateTile(candidate);
  const mesh = _getTileMaskCandidateMesh(candidate);
  const value = Number(mesh?.unoccludedAlpha);
  if (Number.isFinite(value)) return Math.max(0, Math.min(1, value));

  let alpha = fxmGetPlaceableTargetAlphaCompat(tile);
  if (!Number.isFinite(alpha)) {
    alpha = Number(tile?.alpha ?? tile?.document?.alpha ?? mesh?.alpha ?? mesh?.worldAlpha ?? 1);
  }

  return Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 1));
}

/**
 * Resolve the current full-tile fade or hover occlusion amount.
 *
 * Rendered fade channels and hover animation are read through the audited adapter.
 *
 * @param {{ tile?: Tile|null, mesh?: PIXI.DisplayObject|null }|Tile|null|undefined} candidate
 * @returns {number|null}
 */
function getTileFadeOcclusionAmount(candidate) {
  const tile = _getTileMaskCandidateTile(candidate);
  const mesh = _getTileMaskCandidateMesh(candidate);
  const hoverFadeState = getRenderedHoverFadeState(mesh, tile, candidate);
  const renderedFade = getRenderedOcclusionState(mesh)?.fade;
  const hoveredFade = hoverFadeState?.occlusion;
  const fade = Number(renderedFade);
  let amount = Number.isFinite(fade) ? Math.max(0, Math.min(1, fade)) : null;
  const hover = Number(hoveredFade);
  if (Number.isFinite(hover)) amount = Math.max(amount ?? 0, Math.max(0, Math.min(1, hover)));
  return amount;
}

/**
 * Apply live hover or occlusion fade state from the tile mesh to a mask alpha estimate.
 *
 * Hover fading in modern Foundry is tracked separately from the placeable's base alpha. When the mesh exposes a hover-fade occlusion amount, blend from the unoccluded alpha toward the tile's configured occlusion alpha so the mask tracks native fade behavior.
 *
 * @param {{ tile?: Tile|null, mesh?: PIXI.DisplayObject|null }|Tile|null|undefined} candidate
 * @param {number} alpha
 * @returns {number}
 */
function applyTileHoverFadeAlpha(candidate, alpha) {
  const occlusionAmount = getTileFadeOcclusionAmount(candidate);
  if (!Number.isFinite(occlusionAmount)) return alpha;

  const t = Math.max(0, Math.min(1, occlusionAmount));
  const occludedAlpha = getTileOcclusionAlpha(candidate);
  return alpha * (1 - t + t * occludedAlpha);
}

/**
 * Return the current visual alpha of a tile for mask composition.
 *
 * The result follows the live tile fade state so below-tiles effects can appear when an overhead tile is hovered or otherwise revealed.
 *
 * @param {{ tile?: Tile|null, mesh?: PIXI.DisplayObject|null }|Tile|null|undefined} candidate
 * @returns {number}
 */
function getTileVisibleMaskAlpha(candidate) {
  if (!tileIsEligibleForMask(candidate)) return 0;

  const tile = _getTileMaskCandidateTile(candidate);
  const mesh = _getTileMaskCandidateMesh(candidate);
  let alpha = applyTileHoverFadeAlpha(candidate, getTileUnoccludedAlpha(candidate));

  let liveVisualAlpha = Number.POSITIVE_INFINITY;
  for (const raw of [mesh?.worldAlpha, mesh?.alpha, tile?.worldAlpha, tile?.alpha]) {
    const value = Number(raw);
    if (Number.isFinite(value)) liveVisualAlpha = Math.min(liveVisualAlpha, Math.max(0, Math.min(1, value)));
  }

  if (Number.isFinite(liveVisualAlpha)) {
    alpha = Number.isFinite(alpha) ? Math.min(alpha, liveVisualAlpha) : liveVisualAlpha;
  }

  if (!Number.isFinite(alpha)) {
    alpha = Number(mesh?.worldAlpha ?? mesh?.alpha ?? tile?.worldAlpha ?? tile?.alpha ?? tile?.document?.alpha ?? 1);
  }

  const renderable = mesh?.renderable;
  const meshVisible = mesh?.visible;
  alpha = Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 0));

  if (mesh) {
    if (meshVisible === false || renderable === false) return 0;
  } else {
    const visible = typeof tile?.isVisible === "boolean" ? tile.isVisible : tile?.visible;
    if (visible === false) return 0;
  }
  return alpha > 0.001 ? alpha : 0;
}

/**
 * Return the alpha contribution a tile should make to a tile-suppression mask.
 *
 * Tile restrictions use separate ordered masks, so below-tile coverage follows the live visual alpha.
 *
 * @param {{ tile?: Tile|null, mesh?: PIXI.DisplayObject|null }|Tile|null|undefined} candidate
 * @returns {number}
 */
function getTileSuppressionMaskAlpha(candidate) {
  return getTileVisibleMaskAlpha(candidate);
}

/**
 * Return the alpha contribution a tile should make to a reveal mask for Restricts Weather handling.
 *
 * The returned alpha tracks the amount of the tile that has faded away. Effects above tiles remain visible over opaque artwork, while revealed portions of a restricting tile suppress effects behind it.
 *
 * @param {{ tile?: Tile|null, mesh?: PIXI.DisplayObject|null }|Tile|null|undefined} candidate
 * @returns {number}
 */
function getTileWeatherRevealMaskAlpha(candidate, { restrictionKind = "weather" } = {}) {
  if (!tileIsEligibleForMask(candidate)) return 0;
  if (!tileRestrictsWeatherForMask(candidate, restrictionKind)) return 0;

  const visibleAlpha = getTileVisibleMaskAlpha(candidate);
  const revealAlpha = Math.max(0, Math.min(1, 1 - visibleAlpha));
  return revealAlpha > 0.001 ? revealAlpha : 0;
}

function foundryGenerationAtLeast14() {
  const value = Number(globalThis.game?.release?.generation ?? String(globalThis.game?.version ?? "").split(".")[0]);
  return Number.isFinite(value) && value >= 14;
}

function tileOcclusionModeValues(modes) {
  if (modes === undefined || modes === null) return [];
  if (typeof modes === "number" || typeof modes === "string") return [modes];
  if (Array.isArray(modes)) return modes;
  if (typeof modes?.[Symbol.iterator] === "function") {
    try {
      return Array.from(modes);
    } catch {
      return [];
    }
  }
  return [modes];
}

function tileOcclusionModesKey(modes) {
  const values = tileOcclusionModeValues(modes)
    .map((value) => Number(value))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  return values.length ? values.join(",") : "0";
}

function tileOcclusionModesInclude(modes, mode) {
  const target = Number(mode);
  if (!Number.isFinite(target) || target <= 0) return false;

  const bitmaskMode = foundryGenerationAtLeast14();
  const values = tileOcclusionModeValues(modes);
  for (const value of values) {
    const n = Number(value);
    if (!Number.isFinite(n)) continue;
    if (bitmaskMode) {
      if ((n & target) !== 0) return true;
      continue;
    }
    if (n === target) return true;
  }

  return false;
}

function tileHasSpatialOcclusionMode(candidate) {
  const tile = _getTileMaskCandidateTile(candidate);
  const modes = getTileOcclusionModes(tile?.document ?? tile ?? null);
  const M = CONST?.OCCLUSION_MODES ?? CONST?.TILE_OCCLUSION_MODES ?? {};
  return (
    tileOcclusionModesInclude(modes, M.SURFACE) ||
    tileOcclusionModesInclude(modes, M.RADIAL) ||
    tileOcclusionModesInclude(modes, M.VISION)
  );
}

function tileHasRadialOcclusionMode(candidate) {
  const tile = _getTileMaskCandidateTile(candidate);
  const modes = getTileOcclusionModes(tile?.document ?? tile ?? null);
  const M = CONST?.OCCLUSION_MODES ?? CONST?.TILE_OCCLUSION_MODES ?? {};
  return tileOcclusionModesInclude(modes, M.RADIAL);
}

function tileRestrictsAnyMaskKind(candidate, kind) {
  if (kind === "all") {
    return (
      tileRestrictsWeatherForMask(candidate, "weather") ||
      tileRestrictsWeatherForMask(candidate, "particles") ||
      tileRestrictsWeatherForMask(candidate, "filters")
    );
  }
  return tileRestrictsWeatherForMask(candidate, kind);
}

/** Retain weak handles to later positive candidates for fresh restriction checks. */
const NATIVE_RADIAL_TILE_WITNESS_MIN_INDEX = 32;
const _nativeRadialTileRestrictionWitnesses = new WeakMap();
let _nativeRadialTileRestrictionWitnessesRecorded = false;

/**
 * Validate current membership, ownership, restrictions and eligibility for a prior positive candidate.
 * @param {PIXI.DisplayObject} mesh
 * @param {Array<object>} objects
 * @param {Function} Mesh
 * @param {Function} Tile
 * @param {string} kind
 * @param {boolean} includeOffscreen
 * @returns {boolean}
 * @private
 */
function validateNativeRadialTileRestrictionWitness(mesh, objects, Mesh, Tile, kind, includeOffscreen) {
  if (!mesh || !Array.prototype.includes.call(objects, mesh) || !fxmPrimaryCanvasObjectIsLive(mesh)) return false;
  const tile = _resolveTilePlaceable(mesh);
  if (mesh.constructor !== Mesh || tile?.constructor !== Tile || tile.document?.documentName !== "Tile") return false;
  const candidate = { tile, mesh };
  return (
    tileHasRadialOcclusionMode(candidate) &&
    tileRestrictsAnyMaskKind(candidate, kind) &&
    (includeOffscreen === true || _tileCandidateIntersectsViewportForMask(candidate)) &&
    tileIsEligibleForMask(candidate)
  );
}

/**
 * Recheck a remembered candidate using the current native registry and eligibility inputs.
 * @param {string} kind
 * @param {boolean} includeOffscreen
 * @returns {boolean}
 * @private
 */
function hasValidatedNativeRadialTileRestrictionWitness(kind, includeOffscreen) {
  const primary = canvas?.primary;
  const witnesses = _nativeRadialTileRestrictionWitnesses.get(primary);
  const witness = witnesses?.get(kind);
  if (!witness) return false;
  try {
    const types = globalThis.foundry?.canvas;
    const Group = types?.groups?.PrimaryCanvasGroup;
    const Mesh = types?.primary?.PrimarySpriteMesh;
    const Tile = types?.placeables?.Tile;
    const objects = Object.getOwnPropertyDescriptor(primary, "objects")?.value;
    if (
      Group &&
      Mesh &&
      Tile &&
      primary.constructor === Group &&
      !primary.destroyed &&
      Array.isArray(objects) &&
      Object.getPrototypeOf(objects) === Array.prototype &&
      !Object.hasOwn(objects, Symbol.iterator) &&
      !Object.hasOwn(objects, "filter") &&
      !Object.hasOwn(objects, "constructor") &&
      validateNativeRadialTileRestrictionWitness(witness.deref(), objects, Mesh, Tile, kind, includeOffscreen)
    )
      return true;
  } catch {}
  witnesses.delete(kind);
  return false;
}

/**
 * Remember later positive candidates without retaining negative query results.
 * @param {object} primary
 * @param {Array<object>} objects
 * @param {{tile: Tile, mesh: PIXI.DisplayObject}} candidate
 * @param {string} kind
 * @returns {boolean}
 * @private
 */
function rememberNativeRadialTileRestrictionWitness(primary, objects, candidate, kind) {
  if (
    typeof WeakRef === "function" &&
    (kind === "all" || kind === "weather" || kind === "particles" || kind === "filters") &&
    Array.prototype.indexOf.call(objects, candidate.mesh) >= NATIVE_RADIAL_TILE_WITNESS_MIN_INDEX
  ) {
    let witnesses = _nativeRadialTileRestrictionWitnesses.get(primary);
    if (!witnesses) _nativeRadialTileRestrictionWitnesses.set(primary, (witnesses = new Map()));
    witnesses.set(kind, new WeakRef(candidate.mesh));
    _nativeRadialTileRestrictionWitnessesRecorded = true;
  }
  return true;
}

/**
 * Inspect current native Tile restrictions, revalidating a prior positive candidate before a full scan. Return null when compatibility discovery is required.
 * @param {string} kind
 * @param {boolean} includeOffscreen
 * @returns {boolean|null}
 * @private
 */
function getNativeRadialTileRestrictionPresence(kind, includeOffscreen) {
  try {
    const primary = canvas?.primary;
    const types = globalThis.foundry?.canvas;
    const Group = types?.groups?.PrimaryCanvasGroup;
    const Mesh = types?.primary?.PrimarySpriteMesh;
    const Tile = types?.placeables?.Tile;
    if (!Group || !Mesh || !Tile || primary?.constructor !== Group || primary.destroyed) return null;

    const objects = Object.getOwnPropertyDescriptor(primary, "objects")?.value;
    if (
      !Array.isArray(objects) ||
      Object.getPrototypeOf(objects) !== Array.prototype ||
      Object.hasOwn(objects, Symbol.iterator) ||
      Object.hasOwn(objects, "filter") ||
      Object.hasOwn(objects, "constructor")
    )
      return null;

    const candidate = { tile: null, mesh: null };
    let foundTile = false;
    for (const mesh of objects) {
      if (!fxmPrimaryCanvasObjectIsLive(mesh)) continue;
      const tile = _resolveTilePlaceable(mesh);
      if (!tile) continue;
      if (mesh.constructor !== Mesh || tile.constructor !== Tile || tile.document?.documentName !== "Tile") return null;
      foundTile = true;
      candidate.tile = tile;
      candidate.mesh = mesh;
      if (!tileHasRadialOcclusionMode(candidate) || !tileRestrictsAnyMaskKind(candidate, kind)) continue;
      if (includeOffscreen !== true && !_tileCandidateIntersectsViewportForMask(candidate)) continue;
      if (tileIsEligibleForMask(candidate))
        return rememberNativeRadialTileRestrictionWitness(primary, objects, candidate, kind);
    }
    return foundTile ? false : null;
  } catch {
    return null;
  }
}

/**
 * Return whether radial weather restriction requires camera-synchronized masks.
 *
 * Check document restrictions and radial mode before sampling live eligibility and viewport coverage.
 *
 * @param {"particles"|"filters"|"weather"|"all"} [kind="weather"]
 * @param {{ includeOffscreen?: boolean }} [options]
 * @returns {boolean}
 */
export function hasActiveRadialRestrictWeatherTilesForMask(kind = "weather", { includeOffscreen = true } = {}) {
  if (!foundryGenerationAtLeast14()) return false;
  if (
    _nativeRadialTileRestrictionWitnessesRecorded &&
    hasValidatedNativeRadialTileRestrictionWitness(kind, includeOffscreen)
  )
    return true;
  const nativePresence = getNativeRadialTileRestrictionPresence(kind, includeOffscreen);
  if (nativePresence !== null) return nativePresence;

  for (const candidate of _getPrimaryTileMaskCandidates()) {
    if (!tileHasRadialOcclusionMode(candidate)) continue;
    if (!tileRestrictsAnyMaskKind(candidate, kind)) continue;
    if (includeOffscreen !== true && !_tileCandidateIntersectsViewportForMask(candidate)) continue;
    if (tileIsEligibleForMask(candidate)) return true;
  }

  return false;
}

/**
 * Synchronize radial weather masks before repainting weather restrictions.
 * @param {"particles"|"filters"|"weather"|"all"} [kind="weather"]
 * @param {object} [options]
 * @param {boolean} [options.includeOffscreen]
 * @param {boolean} [options.forceDirty]
 * @param {boolean} [options.dispatchPointerMove]
 * @param {boolean} [options.presyncedCoreState]
 * @returns {boolean}
 */
export function syncActiveRadialRestrictWeatherTileMasksForCamera(
  kind = "weather",
  { includeOffscreen = true, forceDirty = true, dispatchPointerMove = false, presyncedCoreState = false } = {},
) {
  if (!hasActiveRadialRestrictWeatherTilesForMask(kind, { includeOffscreen })) return false;

  if (dispatchPointerMove) dispatchCanvasPointerMoveNow();

  const activeCanvas = globalThis.canvas ?? null;
  try {
    activeCanvas?.perception?.update?.({
      refreshOcclusion: true,
      refreshOcclusionMask: true,
      refreshOcclusionStates: true,
    });
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  if (forceDirty) {
    try {
      const occlusionMask = activeCanvas?.masks?.occlusion ?? null;
      const depthMask = activeCanvas?.masks?.depth ?? null;
      if (occlusionMask && "renderDirty" in occlusionMask) occlusionMask.renderDirty = true;
      if (depthMask && "renderDirty" in depthMask) depthMask.renderDirty = true;
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
  }

  try {
    return syncCanvasNativeWeatherOcclusionState({ presyncedCoreState, forceDirty })?.ready === true;
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  }
}

function tileHasNonRadialSpatialOcclusionMode(candidate) {
  const tile = _getTileMaskCandidateTile(candidate);
  const modes = getTileOcclusionModes(tile?.document ?? tile ?? null);
  const M = CONST?.OCCLUSION_MODES ?? CONST?.TILE_OCCLUSION_MODES ?? {};
  return tileOcclusionModesInclude(modes, M.SURFACE) || tileOcclusionModesInclude(modes, M.VISION);
}

/**
 * Return the fractional alpha reduction inside a radial tile aperture.
 * @param {{ tile?: Tile|null, mesh?: PIXI.DisplayObject|null }|Tile|null|undefined} candidate
 * @returns {number}
 */
function getTileRadialVisibleRevealAlpha(candidate) {
  const unoccludedAlpha = getTileUnoccludedAlpha(candidate);
  const occludedAlpha = getTileOcclusionAlpha(candidate);
  const fadeAmount = getTileFadeOcclusionAmount(candidate);
  const outsideAlpha = Number.isFinite(fadeAmount)
    ? unoccludedAlpha * (1 - fadeAmount) + occludedAlpha * fadeAmount
    : unoccludedAlpha;
  if (!(outsideAlpha > 0.001)) return 0;

  const alpha = 1 - Math.max(0, Math.min(1, occludedAlpha / outsideAlpha));
  return alpha > 0.001 ? alpha : 0;
}

function collectTileRadialOcclusionTokens() {
  const layer = canvas?.tokens ?? null;
  if (!layer) return [];

  if (typeof layer._getOccludableTokens === "function") {
    try {
      return layer._getOccludableTokens().filter((token) => token && !token.destroyed && !token?.document?.hidden);
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
  }

  const tokens = new Set();
  for (const token of layer.controlled ?? []) tokens.add(token);
  if (layer.hover) tokens.add(layer.hover);
  for (const token of layer.ownedTokens ?? []) tokens.add(token);
  return Array.from(tokens).filter((token) => token && !token.destroyed && !token?.document?.hidden);
}

function getTokenRadialOcclusionCenter(token) {
  const center = token?.center ?? token?.bounds?.center ?? null;
  if (Number.isFinite(Number(center?.x)) && Number.isFinite(Number(center?.y))) return center;

  const bounds = token?.bounds ?? null;
  const x = Number(bounds?.x);
  const y = Number(bounds?.y);
  const width = Number(bounds?.width);
  const height = Number(bounds?.height);
  if ([x, y, width, height].every(Number.isFinite)) return new PIXI.Point(x + width / 2, y + height / 2);
  return null;
}

function getTokenRadialOcclusionRadius(token) {
  const configuredRadius = Number(token?.document?.occludable?.radius ?? 0);
  let lightRadius = Number.NaN;
  try {
    lightRadius =
      typeof token?.getLightRadius === "function" ? Number(token.getLightRadius(configuredRadius)) : configuredRadius;
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  const bounds = token?.bounds ?? null;
  const fallbackRadius = Math.max(Number(bounds?.width ?? 0), Number(bounds?.height ?? 0)) / 2;
  return Math.max(
    0,
    ...[token?.externalRadius, lightRadius, configuredRadius, fallbackRadius].map(Number).filter(Number.isFinite),
  );
}

function circleIntersectsWorldBounds(center, radius, bounds) {
  if (!bounds) return true;

  const left = Number(bounds.left ?? bounds.x);
  const top = Number(bounds.top ?? bounds.y);
  const right = Number(
    bounds.right ?? (Number.isFinite(Number(bounds.width)) ? left + Number(bounds.width) : Number.NaN),
  );
  const bottom = Number(
    bounds.bottom ?? (Number.isFinite(Number(bounds.height)) ? top + Number(bounds.height) : Number.NaN),
  );
  if (![left, top, right, bottom].every(Number.isFinite)) return true;

  const x = Number(center?.x);
  const y = Number(center?.y);
  const r = Math.max(0, Number(radius) || 0);
  if (![x, y].every(Number.isFinite)) return false;

  const closestX = Math.max(left, Math.min(x, right));
  const closestY = Math.max(top, Math.min(y, bottom));
  const dx = x - closestX;
  const dy = y - closestY;
  return dx * dx + dy * dy <= r * r;
}

function collectRadialOcclusionTokensForTile(candidate, occludableTokens = collectTileRadialOcclusionTokens()) {
  const tile = _getTileMaskCandidateTile(candidate);
  const mesh = _getTileMaskCandidateMesh(candidate);
  const tileElevation = Number(mesh?.elevation ?? tile?.document?.elevation ?? tile?.elevation ?? Number.NaN);
  const tileBounds = tile?.bounds ?? tile?.document?.bounds ?? null;
  const out = [];

  for (const token of occludableTokens) {
    const tokenElevation = Number(token?.document?.elevation ?? token?.elevation ?? Number.NaN);
    if (Number.isFinite(tileElevation) && Number.isFinite(tokenElevation) && tokenElevation >= tileElevation) continue;

    const center = getTokenRadialOcclusionCenter(token);
    if (!center) continue;

    const radius = getTokenRadialOcclusionRadius(token);
    if (!(radius > 0.001)) continue;
    if (!circleIntersectsWorldBounds(center, radius, tileBounds)) continue;

    out.push({ center, radius });
  }

  return out;
}

/**
 * Return the current set of tile surfaces that participate in tile masking.
 *
 * All eligible tiles participate by default. `includeBackground` is retained for API compatibility.
 *
 * @param {{ includeBackground?: boolean, shouldIncludeTile?: (t: Tile) => boolean, includeOffscreen?: boolean, tileIds?: Set<string>|null }} [opts]
 * @returns {Array<{ tile: Tile, mesh: PIXI.DisplayObject|null }>}
 */
function getTileMaskCandidates(opts = {}) {
  const candidates = _getPrimaryTileMaskCandidates();
  const shouldInclude = typeof opts.shouldIncludeTile === "function" ? opts.shouldIncludeTile : null;
  const tileIds = opts.tileIds instanceof Set ? opts.tileIds : null;
  void opts.includeBackground;
  const includeOffscreen = opts.includeOffscreen === true;
  return candidates.filter((candidate) => {
    let tile = null;
    if (tileIds) {
      tile = _getTileMaskCandidateTile(candidate);
      if (!tileIds.has(tile?.document?.id ?? tile?.id)) return false;
    }
    if (!includeOffscreen && !_tileCandidateIntersectsViewportForMask(candidate)) return false;
    tile ??= _getTileMaskCandidateTile(candidate);
    if (!tileIsEligibleForMask(candidate)) return false;
    return !shouldInclude || !!shouldInclude(tile);
  });
}

/** Resolve active restriction surfaces once per world-space contact scan, including faded roofs. */
export function getContactRestrictionMeshes(tileIds) {
  if (!tileIds.size) return [];
  const surfaces = [];
  for (const candidate of getTileMaskCandidates({ includeOffscreen: true, tileIds })) {
    const { tile, mesh } = candidate;
    if (!mesh || mesh.destroyed || !mesh.texture?.valid || typeof mesh.containsCanvasPoint !== "function") continue;
    if (!_tileCandidateIsActiveOnCanvas(candidate)) continue;
    surfaces.push({
      id: tile.document.id,
      mesh,
      elevation: mesh.elevation ?? tile.document.elevation,
      threshold: Math.max(0.05, mesh.textureAlphaThreshold ?? 0),
    });
  }
  return surfaces;
}

/**
 * Select live tile candidates for synchronous restriction, signature and initial tile-paint work. A selection expires before source synchronization, an earlier render or a later refresh.
 * @param {{ includeOffscreen?: boolean }} [options]
 * @returns {{ includeOffscreen:boolean, candidates:Array<{tile:Tile, mesh:PIXI.DisplayObject|null}> }}
 */
export function createTileMaskSelection({ includeOffscreen = false } = {}) {
  includeOffscreen = includeOffscreen === true;
  return { includeOffscreen, candidates: getTileMaskCandidates({ includeOffscreen }) };
}

/**
 * Render an empty clear pass into a tile mask render texture.
 *
 * @param {PIXI.RenderTexture} outRT
 * @returns {void}
 */
function clearTileMaskRenderTexture(outRT) {
  const r = canvas?.app?.renderer;
  if (!r || !outRT) return;
  const cont = (_tmpTileMaskClearContainer ??= new PIXI.Container());
  try {
    cont.removeChildren();
    renderTexturePass(r, cont, { renderTexture: outRT, clear: true, skipUpdateTransform: false });
  } catch (err) {
    logger.debug("FXMaster:", err);
  }
}

function _tileMaskStageMatrix(outRT = null) {
  return _maskRenderTextureMatrix(outRT, rawStageMatrix());
}

/**
 * Render pooled tile sprites into a mask render texture.
 *
 * @param {PIXI.RenderTexture} outRT
 * @param {PIXI.Sprite[]} sprites
 * @param {{ clear?: boolean, blendMode?: number }} [opts]
 * @returns {boolean}
 */
function renderTileSpritesIntoRT(outRT, sprites, { clear = true, blendMode = PIXI.BLEND_MODES.NORMAL } = {}) {
  let container;
  try {
    const renderer = canvas?.app?.renderer;
    if (!renderer || !outRT) return false;
    container = _tmpTileMaskSpriteContainer ??= new PIXI.Container();
    container.removeChildren();
    container.transform.setFromMatrix(_tileMaskStageMatrix(outRT));
    container.roundPixels = false;
    for (const sprite of sprites ?? []) {
      if (!sprite) continue;
      sprite.blendMode = blendMode;
      sprite.roundPixels = false;
      container.addChild(sprite);
    }
    if (!container.children.length) {
      if (clear) clearTileMaskRenderTexture(outRT);
      return false;
    }
    try {
      renderTexturePass(renderer, container, { renderTexture: outRT, clear, skipUpdateTransform: false });
      return true;
    } catch (error) {
      logger.debug("FXMaster:", error);
      return false;
    }
  } finally {
    try {
      container?.removeChildren();
    } finally {
      releaseTileSprites(sprites ?? []);
    }
  }
}

function renderRadialOcclusionShapesIntoRT(
  outRT,
  circles,
  { clear = true, blendMode = PIXI.BLEND_MODES.NORMAL, alpha = 1 } = {},
) {
  const r = canvas?.app?.renderer;
  if (!r || !outRT) return false;
  if (!Array.isArray(circles) || !circles.length) {
    if (clear) clearTileMaskRenderTexture(outRT);
    return false;
  }

  const cont = (_tmpTileRadialRevealShapeContainer ??= new PIXI.Container());
  const gfx = (_tmpTileRadialRevealGraphics ??= new PIXI.Graphics());

  try {
    cont.removeChildren();
    gfx.clear();
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  cont.transform.setFromMatrix(_tileMaskStageMatrix(outRT));
  cont.roundPixels = false;
  gfx.roundPixels = false;
  gfx.blendMode = blendMode;

  try {
    gfx.beginFill(0xffffff, Math.max(0, Math.min(1, Number(alpha) || 0)));
    for (const { center, radius } of circles) {
      if (!Number.isFinite(Number(center?.x)) || !Number.isFinite(Number(center?.y))) continue;
      if (!(Number(radius) > 0.001)) continue;
      gfx.drawCircle(Number(center.x), Number(center.y), Number(radius));
    }
    gfx.endFill();
  } catch (err) {
    logger.debug("FXMaster:", err);
    try {
      gfx.clear();
    } catch {}
    if (clear) clearTileMaskRenderTexture(outRT);
    return false;
  }

  cont.addChild(gfx);

  let rendered = false;
  try {
    renderTexturePass(r, cont, { renderTexture: outRT, clear, skipUpdateTransform: false });
    rendered = true;
  } catch (err) {
    logger.debug("FXMaster:", err);
  } finally {
    try {
      cont.removeChildren();
      gfx.clear();
      gfx.blendMode = PIXI.BLEND_MODES.NORMAL;
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
  }

  return rendered;
}

/**
 * Render radial tile visibility directly in destination mask coordinates. Consecutive tiles without radial cuts share a sprite submission. Cut tiles retain individual scratch passes and draw order.
 * @param {PIXI.RenderTexture} outRT
 * @param {Array<{ tile: Tile, mesh: PIXI.DisplayObject|null }>} candidates
 * @param {{ clear?: boolean, restrictionKind?: "particles"|"filters"|"weather", batchUnoccludedRadial?: boolean }} [options]
 * @returns {boolean}
 */
function renderRadialVisibleTilesIntoRT(
  outRT,
  candidates,
  { clear = true, restrictionKind = "weather", batchUnoccludedRadial = false } = {},
) {
  const renderer = canvas?.app?.renderer;
  if (!renderer || !outRT || !Array.isArray(candidates) || !candidates.length) {
    if (clear) clearTileMaskRenderTexture(outRT);
    return false;
  }

  const occludableTokens = collectTileRadialOcclusionTokens();
  if (batchUnoccludedRadial && !occludableTokens.length) {
    const sprites = collectTileAlphaSpritesFromCandidates(candidates, { mode: "visible", restrictionKind });
    const rendered = sprites.length > 0 && renderTileSpritesIntoRT(outRT, sprites, { clear });
    if (!rendered && clear) clearTileMaskRenderTexture(outRT);
    return rendered;
  }

  _tmpTileRadialVisibleRT = _ensureScratchRTLike(_tmpTileRadialVisibleRT, outRT);
  const tileRT = copyMaskRenderTextureMetadata(outRT, _tmpTileRadialVisibleRT);
  if (!tileRT) {
    if (clear) clearTileMaskRenderTexture(outRT);
    return false;
  }

  const sprite = (_tmpTileRadialVisibleSprite ??= new PIXI.Sprite(PIXI.Texture.EMPTY));
  let rendered = false;
  let pendingSprites = [];
  const flushPendingSprites = () => {
    if (!pendingSprites.length) return;
    const sprites = pendingSprites;
    pendingSprites = [];
    rendered = renderTileSpritesIntoRT(outRT, sprites, { clear: clear && !rendered }) || rendered;
  };

  for (const candidate of candidates) {
    const tileSprites = collectTileAlphaSpritesFromCandidates([candidate], {
      mode: "visible",
      restrictionKind,
    });
    const revealAlpha = getTileRadialVisibleRevealAlpha(candidate);
    const circles = revealAlpha > 0.001 ? collectRadialOcclusionTokensForTile(candidate, occludableTokens) : [];

    if (!circles.length) {
      pendingSprites.push(...tileSprites);
      continue;
    }

    flushPendingSprites();
    if (!renderTileSpritesIntoRT(tileRT, tileSprites, { clear: true })) continue;
    renderRadialOcclusionShapesIntoRT(tileRT, circles, {
      clear: false,
      blendMode: PIXI.BLEND_MODES.ERASE,
      alpha: revealAlpha,
    });

    try {
      sprite.texture = tileRT;
      sprite.alpha = 1;
      sprite.anchor.set(0, 0);
      sprite.blendMode = PIXI.BLEND_MODES.NORMAL;
      sprite.position.set(0, 0);
      sprite.scale.set(1, 1);
      sprite.rotation = 0;
      sprite.roundPixels = false;
      renderTexturePass(renderer, sprite, {
        renderTexture: outRT,
        clear: clear && !rendered,
        skipUpdateTransform: false,
      });
      rendered = true;
    } catch (err) {
      logger.debug("FXMaster:", err);
    } finally {
      sprite.texture = PIXI.Texture.EMPTY;
    }
  }

  flushPendingSprites();
  if (!rendered && clear) clearTileMaskRenderTexture(outRT);
  return rendered;
}

/**
 * Render only the artwork coverage exposed by live Tile fading or spatial occlusion.
 * @param {PIXI.RenderTexture} outRT
 * @param {PIXI.RenderTexture} solidRT
 * @param {PIXI.RenderTexture} visibleRT
 * @returns {boolean}
 */
function renderTileWeatherRevealDifference(outRT, solidRT, visibleRT) {
  const renderer = canvas?.app?.renderer;
  if (!renderer || !solidRT || !visibleRT) return false;
  const uniforms = {
    occlusionSampler: visibleRT,
    occlusionElevation: 1,
    unoccludedAlpha: 1,
    occludedAlpha: 0,
    maskUvToScreenUv: TILE_WEATHER_REVEAL_UV_MATRIX,
  };
  const pass = (_tmpTileWeatherRevealPass ??= new SurfaceCoveragePass(TILE_WEATHER_REVEAL_FRAGMENT));
  if (pass.render(renderer, solidRT, outRT, uniforms, outRT.resolution, true)) return true;

  const sprite = (_tmpTileWeatherRevealSprite ??= new PIXI.Sprite(PIXI.Texture.EMPTY));
  try {
    const filter = (_tmpTileWeatherRevealFilter ??= new PIXI.Filter(undefined, TILE_WEATHER_REVEAL_FILTER_FRAGMENT, {
      occlusionSampler: PIXI.Texture.EMPTY,
      viewSize: new Float32Array(2),
    }));
    sprite.texture = solidRT;
    sprite.anchor.set(0, 0);
    sprite.position.set(0, 0);
    sprite.scale.set(1, 1);
    sprite.blendMode = PIXI.BLEND_MODES.NORMAL;
    sprite.filters = [filter];
    filter.resolution = outRT.resolution;
    filter.uniforms.occlusionSampler = visibleRT;
    filter.uniforms.viewSize[0] = outRT.width;
    filter.uniforms.viewSize[1] = outRT.height;
    renderTexturePass(renderer, sprite, { renderTexture: outRT, clear: true, skipUpdateTransform: false });
    return true;
  } catch (error) {
    logger.debug("FXMaster:", error);
    clearTileMaskRenderTexture(outRT);
    return false;
  } finally {
    sprite.filters = null;
    sprite.texture = PIXI.Texture.EMPTY;
    if (_tmpTileWeatherRevealFilter) _tmpTileWeatherRevealFilter.uniforms.occlusionSampler = PIXI.Texture.EMPTY;
  }
}

/**
 * Return whether a tile candidate exposes a live mesh that can be rendered directly into a mask RT.
 *
 * @param {{ tile?: Tile|null, mesh?: PIXI.DisplayObject|null }|Tile|null|undefined} candidate
 * @returns {boolean}
 */
function tileCandidateHasRenderableLiveMesh(candidate) {
  const mesh = _getTileMaskCandidateMesh(candidate);
  const tex = mesh?.texture;
  if (!mesh || mesh.destroyed || !tex?.baseTexture?.valid) return false;

  const renderable = mesh?.renderable;
  const meshVisible = mesh?.visible;
  if (meshVisible === false || renderable === false) return false;
  return true;
}

/**
 * Render live tile meshes into a mask render texture.
 *
 * Keep live meshes in canvas coordinates so spatial occlusion samples the same pixels as the visible tile. World-mask atlases apply only the additional screen-to-atlas projection.
 *
 * @param {PIXI.RenderTexture} outRT
 * @param {{ includeBackground?: boolean, shouldIncludeTile?: (t: Tile) => boolean, candidates?: Array<{ tile: Tile, mesh: PIXI.DisplayObject|null }>, restrictWeather?: boolean|null, restrictionKind?: "particles"|"filters"|"weather", clear?: boolean, blendMode?: number }} [opts]
 * @returns {boolean}
 */
function renderLiveTileMeshesIntoRT(
  outRT,
  {
    includeBackground = false,
    shouldIncludeTile = null,
    candidates = null,
    restrictWeather = null,
    restrictionKind = "weather",
    clear = true,
    blendMode = PIXI.BLEND_MODES.NORMAL,
  } = {},
) {
  const r = canvas?.app?.renderer;
  if (!r || !outRT) return false;

  const tileCandidates = Array.isArray(candidates)
    ? candidates
    : getTileMaskCandidates({ includeBackground, shouldIncludeTile });
  const stageTransform = _maskRenderTextureWorldMatrix(outRT);
  if (stageTransform) stageTransform.append(rawStageMatrix().invert());
  const meshes = [];
  for (const candidate of tileCandidates) {
    const mesh = _getTileMaskCandidateMesh(candidate);
    if (
      typeof restrictWeather === "boolean" &&
      tileRestrictsWeatherForMask(candidate, restrictionKind) !== restrictWeather
    )
      continue;
    if (
      tileCandidateHasRenderableLiveMesh(candidate) &&
      fxmUpdateDisplayObjectWorldTransform(mesh, { updateParents: true })
    )
      meshes.push(mesh);
  }

  const batch = (_tmpLiveTileMaskBatch ??= new LiveTileMaskBatch());
  let rendered = false;
  const renderIndividual = (mesh) => {
    const prevBlendMode = mesh.blendMode;
    try {
      mesh.blendMode = blendMode;
      renderTexturePass(r, mesh, {
        renderTexture: outRT,
        clear: clear && !rendered,
        transform: stageTransform,
        skipUpdateTransform: true,
      });
      rendered = true;
    } catch (err) {
      logger.debug("FXMaster:", err);
    } finally {
      try {
        mesh.blendMode = prevBlendMode;
      } catch (err) {
        logger.debug("FXMaster:", err);
      }
    }
  };
  let group = [];
  const seen = new Set();
  const flush = () => {
    if (!group.length) return;
    let result = null;
    try {
      result = batch.render(r, outRT, group, { transform: stageTransform, clear: clear && !rendered, blendMode });
    } catch (error) {
      logger.debug("FXMaster:", error);
      result = false;
    }
    if (result === null) for (const mesh of group) renderIndividual(mesh);
    else rendered = result || rendered;
    group = [];
    seen.clear();
  };
  for (const mesh of meshes) {
    if (seen.has(mesh)) flush();
    if (batch.canRenderMesh(mesh, outRT)) {
      group.push(mesh);
      seen.add(mesh);
    } else {
      flush();
      renderIndividual(mesh);
    }
  }
  flush();

  if (!rendered && clear) clearTileMaskRenderTexture(outRT);
  return rendered;
}

/**
 * Collect tile sprites in world space for alpha masking.
 *
 * All eligible scene tiles now participate by default. Four mask modes are supported:
 * - `suppression`: tiles contribute by their live visual alpha; ordered restriction masks handle weather separately.
 * - `visible`: tiles contribute only by their current visual alpha.
 * - `weatherReveal`: Restricts Weather tiles contribute by their revealed amount, so only transparent portions suppress effects behind the tile.
 * - `solid`: tiles contribute fully, ignoring live fade state while still respecting the source texture alpha.
 *
 * @param {Array<{ tile: Tile, mesh: PIXI.DisplayObject|null }>} candidates
 * @param {{ mode?: "suppression"|"visible"|"weatherReveal"|"solid" }} [opts]
 * @returns {PIXI.Sprite[]}
 */
function collectTileAlphaSpritesFromCandidates(candidates, { mode = "suppression", restrictionKind = "weather" } = {}) {
  const resolvedMode =
    mode === "visible"
      ? "visible"
      : mode === "weatherReveal"
      ? "weatherReveal"
      : mode === "solid"
      ? "solid"
      : "suppression";

  const out = [];
  for (const candidate of candidates ?? []) {
    const icon = _getTileMaskCandidateMesh(candidate) ?? _getTileMaskCandidateTile(candidate);
    const tex = icon?.texture;
    if (!tex?.baseTexture?.valid) continue;

    const alpha =
      resolvedMode === "visible"
        ? getTileVisibleMaskAlpha(candidate)
        : resolvedMode === "weatherReveal"
        ? getTileWeatherRevealMaskAlpha(candidate, { restrictionKind })
        : resolvedMode === "solid"
        ? 1
        : getTileSuppressionMaskAlpha(candidate, { restrictionKind });
    if (!(alpha > 0.001)) continue;

    const spr = _acquireTileSpriteContent(icon, tex) ?? _acquireTileSprite(tex);
    spr.alpha = Math.max(0, Math.min(1, alpha));
    try {
      spr.anchor.set(icon.anchor?.x ?? 0.5, icon.anchor?.y ?? 0.5);
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
    try {
      const stageLocal = stageLocalMatrixOf(icon);
      const vals = [stageLocal.a, stageLocal.b, stageLocal.c, stageLocal.d, stageLocal.tx, stageLocal.ty];
      if (!vals.every(Number.isFinite)) {
        releaseTileSprites([spr]);
        continue;
      }
      if (vals.some((v) => Math.abs(v) > 1e7)) {
        releaseTileSprites([spr]);
        continue;
      }
      if (!_tileSpriteContent?.applyTransform(spr, stageLocal)) spr.transform.setFromMatrix(stageLocal);
    } catch {
      releaseTileSprites([spr]);
      continue;
    }
    out.push(spr);
  }
  return out;
}

/**
 * Collect tile sprites in world space for alpha masking.
 *
 * All eligible scene tiles now participate by default. Four mask modes are supported:
 * - `suppression`: tiles contribute by their live visual alpha; ordered restriction masks handle weather separately.
 * - `visible`: tiles contribute only by their current visual alpha.
 * - `weatherReveal`: Restricts Weather tiles contribute by their revealed amount, so only transparent portions suppress effects behind the tile.
 * - `solid`: tiles contribute fully, ignoring live fade state while still respecting the source texture alpha.
 *
 * @param {{ includeBackground?: boolean, shouldIncludeTile?: (t: Tile) => boolean, includeOffscreen?: boolean, mode?: "suppression"|"visible"|"weatherReveal"|"solid", restrictionKind?: "particles"|"filters"|"weather" }} [opts]
 * @returns {PIXI.Sprite[]}
 */
export function collectTileAlphaSprites(opts = {}) {
  const includeBackground = !!opts.includeBackground;
  const shouldInclude = typeof opts.shouldIncludeTile === "function" ? opts.shouldIncludeTile : null;
  const includeOffscreen = opts.includeOffscreen === true;
  const restrictionKind =
    opts.restrictionKind === "particles" || opts.restrictionKind === "filters" ? opts.restrictionKind : "weather";
  const mode =
    opts.mode === "visible"
      ? "visible"
      : opts.mode === "weatherReveal"
      ? "weatherReveal"
      : opts.mode === "solid"
      ? "solid"
      : "suppression";

  const candidates = getTileMaskCandidates({ includeBackground, shouldIncludeTile: shouldInclude, includeOffscreen });
  return collectTileAlphaSpritesFromCandidates(candidates, { mode, restrictionKind });
}

/**
 * Compute a display object's transform relative to `canvas.stage`.
 * @param {PIXI.DisplayObject} displayObject
 * @returns {PIXI.Matrix}
 */
export function stageLocalMatrixOf(displayObject) {
  const chain = [];
  let obj = displayObject;
  while (obj && obj !== canvas.stage) {
    chain.push(obj);
    obj = obj.parent;
  }
  const M = new PIXI.Matrix();
  for (let i = chain.length - 1; i >= 0; i--) {
    const tr = chain[i]?.transform;

    /**
     * PIXI updates `localTransform` during `updateTransform()`. Mask repaints can run before the next render tick. When available, `updateLocalTransform()` forces a recompute so that token cutouts stay synchronized with token motion.
     */
    try {
      if (tr && typeof tr.updateLocalTransform === "function") tr.updateLocalTransform();
    } catch {}

    const lt = tr?.localTransform || PIXI.Matrix.IDENTITY;
    M.append(lt);
  }
  return M;
}

/**
 * Read current token display visibility after pending render flags have been applied.
 *
 * Placeable and mesh visibility reflect the rendered state without repeating perception tests or changing detection filters. Level reveal decisions remain in the coverage participation checks.
 *
 * @param {Token|null|undefined} token
 * @returns {boolean}
 * @private
 */
function _isTokenCurrentlyVisible(token) {
  if (!token || token.destroyed) return false;

  const tokenMesh = token.mesh ?? null;
  if (tokenMesh?.destroyed) return false;

  if (token.visible === true) return true;
  if (token.worldVisible === true) return true;
  if (tokenMesh?.worldVisible === true) return true;
  return false;
}

/**
 * Read rendered visibility for a token located on another native Level.
 * @param {Token|null|undefined} token
 * @returns {boolean|null} Null when Level ownership does not require this check.
 */
export function getTokenLevelVisibilityForMask(token) {
  const level = getCanvasLevel();
  const document = token?.document;
  if (!level || typeof document?.locatedInLevel !== "function") return null;
  if (fxmDocumentLocatedInLevel(document, level) !== false) return null;

  const mesh = token?.mesh;
  return (
    !!token &&
    !token.destroyed &&
    !document.hidden &&
    token.visible === true &&
    token.renderable !== false &&
    !!mesh &&
    !mesh.destroyed &&
    mesh.visible === true &&
    mesh.renderable !== false
  );
}

/**
 * Return whether a token should currently contribute a below-token silhouette.
 *
 * Tokens on other native Levels follow rendered visibility. Same-Level and legacy scopes retain their existing reveal handling.
 *
 * @param {Token|null|undefined} token
 * @returns {boolean}
 * @private
 */
function _tokenParticipatesInBelowTokenMask(token) {
  if (!token || token.destroyed || token?.document?.hidden) return false;
  if (!canvas?.level) return _isTokenCurrentlyVisible(token);

  const levelVisibility = getTokenLevelVisibilityForMask(token);
  if (levelVisibility !== null) return levelVisibility;

  const tokenElevation = token?.elevation ?? token?.document?.elevation ?? Number.NaN;
  const onCurrentLevel = isDocumentOnCurrentCanvasLevel(token?.document ?? null, tokenElevation);
  const lowerThanViewedLevel = _tokenIsBelowViewedCanvasLevel(token);
  const explicitlyRevealed = token?.controlled === true;
  const directlyHovered = lowerThanViewedLevel ? tokenIsDirectlyHovered(token) : false;

  /**
   * Legacy Level reveal handling retains direct hover or control for lower tokens.
   */
  if (!onCurrentLevel) return lowerThanViewedLevel && (explicitlyRevealed || directlyHovered);
  if (lowerThanViewedLevel && _isTokenCoveredByUpperLevelSurface(token)) return explicitlyRevealed || directlyHovered;

  if (explicitlyRevealed) return true;

  /**
   * Apply the existing same-Level scene-mask fallback after checking off-Level rendered visibility.
   */
  if (sceneMaskContainsTokenCenter(token) === true) return true;

  const revealAllowsBelowMask = tokenUpperLevelRevealAllowsBelowTokenMask(token);
  if (_isTokenCoveredByUpperLevelSurface(token) && !revealAllowsBelowMask) return false;
  if (_isTokenCurrentlyVisible(token)) return true;
  if (revealAllowsBelowMask) return true;

  return false;
}

/**
 * Return whether a token is authored below the currently viewed native Level.
 *
 * Foundry can keep lower-Level tokens in the live scene graph during hover or reveal interactions, so this uses elevation/Level ordering rather than only `isDocumentOnCurrentCanvasLevel`.
 *
 * @param {Token|null|undefined} token
 * @returns {boolean}
 * @private
 */
function _tokenIsBelowViewedCanvasLevel(token) {
  const currentLevel = getCanvasLevel();
  if (!token || !currentLevel) return false;

  const tokenElevation = Number(token?.document?.elevation ?? token?.elevation ?? Number.NaN);
  const currentBottom = fxmLevelBottom(currentLevel);
  if (Number.isFinite(tokenElevation) && Number.isFinite(currentBottom) && tokenElevation < currentBottom - 1e-4)
    return true;

  let tokenLevel = null;
  try {
    tokenLevel = inferVisibleLevelForDocument(token?.document ?? null, tokenElevation);
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  if (!tokenLevel || (tokenLevel?.id && currentLevel?.id && tokenLevel.id === currentLevel.id)) return false;
  if (fxmLevelIsAbove(currentLevel, tokenLevel)) return true;

  const tokenTop = fxmLevelTop(tokenLevel);
  return Number.isFinite(tokenTop) && Number.isFinite(currentBottom) && tokenTop <= currentBottom + 1e-4;
}

/**
 * Return whether a token is currently revealed through the hovered or explicitly revealed native Levels surface that actually covers it.
 *
 * Native Levels hover reveal does not currently expose a public state flag that changes on the underlying Level document or shared scene mask. The reveal check therefore tracks the nearest upper level surface above the token and treats that specific covering surface as revealed when either the mouse is over that surface or a controlled token is already covered by the same surface.
 *
 * @param {Token|null|undefined} token
 * @returns {boolean}
 */
export function isTokenRevealedByHoveredUpperLevel(token) {
  /**
   * If a higher surface still covers the token after excluding the currently hover-faded elevation, that remaining blocker must be revealed too.
   */
  const remainingUpperLevelSurface = _getNearestUpperLevelSurfaceCoveringToken(token);
  if (_surfaceHasMeshes(remainingUpperLevelSurface)) return _isUpperLevelSurfaceRevealed(remainingUpperLevelSurface);

  /**
   * Otherwise, re-query without the hover-fade elevation floor. The direct surface over the token may be the one Foundry has already faded/revealed globally, even when the mouse is elsewhere on that overlay.
   */
  const directUpperLevelSurface = _getNearestUpperLevelSurfaceCoveringToken(token, {
    ignoreHoverFadeElevation: true,
  });
  if (!_surfaceHasMeshes(directUpperLevelSurface)) return false;

  if (sceneMaskContainsTokenCenter(token) === true) return true;
  if (_surfaceHasActiveNativeRevealState(directUpperLevelSurface)) return true;
  return _isUpperLevelSurfaceRevealed(directUpperLevelSurface);
}

/**
 * Return whether a token center is currently covered by an upper native Levels surface.
 *
 * Native Levels hover reveal is represented by geometry rather than a public hover-state flag. Tile meshes are preferred because they represent the concrete occluding surface geometry. Cached level textures remain as a fallback for scenes that do not expose a matching upper tile mesh.
 *
 * @param {Token|null|undefined} token
 * @returns {boolean}
 * @private
 */
function _isTokenCoveredByUpperLevelSurface(token) {
  return _getNearestUpperLevelSurfaceCoveringToken(token).meshes.length > 0;
}

/**
 * Return the highest qualifying upper native Levels surfaces that cover the token center.
 *
 * Tile meshes are preferred because they give a tile-like per-surface reveal test. Cached level textures are only used as a fallback when no qualifying upper tile mesh covers the token center.
 *
 * @param {Token|null|undefined} token
 * @returns {{meshes: PIXI.DisplayObject[], tokenCenter: PIXI.Point|{x:number, y:number}|null, elevation: number|null}}
 * @private
 */
function _getNearestUpperLevelSurfaceCoveringToken(token, { ignoreHoverFadeElevation = false } = {}) {
  const tileSurface = _getNearestUpperLevelTileMeshesCoveringToken(token, { ignoreHoverFadeElevation });
  if (tileSurface.meshes.length > 0) return tileSurface;
  return _getNearestUpperLevelLevelTexturesCoveringToken(token, { ignoreHoverFadeElevation });
}

/**
 * Return the highest qualifying upper native Levels tile meshes that cover the token center.
 *
 * @param {Token|null|undefined} token
 * @returns {{meshes: PIXI.DisplayObject[], tokenCenter: PIXI.Point|{x:number, y:number}|null, elevation: number|null}}
 * @private
 */
function _getNearestUpperLevelTileMeshesCoveringToken(token, { ignoreHoverFadeElevation = false } = {}) {
  const tokenCenter = _getTokenCenterPoint(token);
  if (!canvas?.level || !canvas?.primary || !tokenCenter) return { meshes: [], tokenCenter, elevation: null };

  const tokenElevation = Number(token?.elevation ?? token?.document?.elevation ?? Number.NaN);
  if (!isDocumentOnCurrentCanvasLevel(token?.document ?? null, tokenElevation))
    return { meshes: [], tokenCenter, elevation: null };

  const hoverFadeElevation = ignoreHoverFadeElevation ? Number.NaN : getCanvasPrimaryHoverFadeElevation();
  const minimumElevation = Math.max(
    Number.isFinite(tokenElevation) ? tokenElevation : Number.NEGATIVE_INFINITY,
    Number.isFinite(hoverFadeElevation) ? hoverFadeElevation : Number.NEGATIVE_INFINITY,
  );

  let nearestElevation = Number.POSITIVE_INFINITY;
  const nearestMeshes = [];
  const tileMeshes = fxmGetPrimaryTileMeshes();

  for (const mesh of tileMeshes) {
    if (!mesh || mesh.destroyed || mesh.visible === false || mesh.renderable === false) continue;

    const tileObj = _resolveTilePlaceable(mesh);
    if (tileObj?.document?.hidden) continue;

    const meshElevation = Number(mesh?.elevation ?? tileObj?.document?.elevation ?? tileObj?.elevation ?? Number.NaN);
    if (!Number.isFinite(meshElevation) || meshElevation <= minimumElevation) continue;

    const threshold = Number(mesh?.textureAlphaThreshold ?? tileObj?.mesh?.textureAlphaThreshold ?? 0) || 0;
    try {
      if (!mesh.containsCanvasPoint?.(tokenCenter, threshold)) continue;
    } catch (err) {
      logger.debug("FXMaster:", err);
      continue;
    }

    if (meshElevation < nearestElevation) {
      nearestElevation = meshElevation;
      nearestMeshes.length = 0;
      nearestMeshes.push(mesh);
      continue;
    }

    if (_sameElevation(meshElevation, nearestElevation)) nearestMeshes.push(mesh);
  }

  return { meshes: nearestMeshes, tokenCenter, elevation: Number.isFinite(nearestElevation) ? nearestElevation : null };
}

/**
 * Return the highest qualifying upper native Levels cached textures that cover the token center.
 *
 * @param {Token|null|undefined} token
 * @returns {{meshes: PIXI.DisplayObject[], tokenCenter: PIXI.Point|{x:number, y:number}|null, elevation: number|null}}
 * @private
 */
function _getNearestUpperLevelLevelTexturesCoveringToken(token, { ignoreHoverFadeElevation = false } = {}) {
  const tokenCenter = _getTokenCenterPoint(token);
  if (!canvas?.level || !canvas?.primary || !tokenCenter) return { meshes: [], tokenCenter, elevation: null };

  const tokenElevation = Number(token?.elevation ?? token?.document?.elevation ?? Number.NaN);
  if (!isDocumentOnCurrentCanvasLevel(token?.document ?? null, tokenElevation))
    return { meshes: [], tokenCenter, elevation: null };

  const hoverFadeElevation = ignoreHoverFadeElevation ? Number.NaN : getCanvasPrimaryHoverFadeElevation();
  const minimumElevation = Math.max(
    Number.isFinite(tokenElevation) ? tokenElevation : Number.NEGATIVE_INFINITY,
    Number.isFinite(hoverFadeElevation) ? hoverFadeElevation : Number.NEGATIVE_INFINITY,
  );

  let nearestElevation = Number.POSITIVE_INFINITY;
  const nearestMeshes = [];

  for (const mesh of fxmGetPrimaryLevelTextureMeshes()) {
    if (!mesh || mesh.destroyed || mesh.visible === false || mesh.renderable === false) continue;

    const meshElevation = Number(
      mesh?.elevation ?? mesh?.object?.document?.elevation ?? mesh?.object?.elevation ?? Number.NaN,
    );
    if (!Number.isFinite(meshElevation) || meshElevation <= minimumElevation) continue;

    try {
      if (!mesh.containsCanvasPoint?.(tokenCenter)) continue;
    } catch (err) {
      logger.debug("FXMaster:", err);
      continue;
    }

    if (meshElevation < nearestElevation) {
      nearestElevation = meshElevation;
      nearestMeshes.length = 0;
      nearestMeshes.push(mesh);
      continue;
    }

    if (_sameElevation(meshElevation, nearestElevation)) nearestMeshes.push(mesh);
  }

  return { meshes: nearestMeshes, tokenCenter, elevation: Number.isFinite(nearestElevation) ? nearestElevation : null };
}

/**
 * Return whether two elevations should be treated as the same level surface.
 *
 * @param {number} a
 * @param {number} b
 * @returns {boolean}
 * @private
 */
function _sameElevation(a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  return Math.abs(a - b) <= 0.01;
}

/**
 * Return whether the mouse is meaningfully inside a surface before treating that surface as revealed.
 *
 * Edge-triggered native hover checks can report a hit a few pixels before the underlying tile or level is visibly revealed. Requiring a small cross of nearby points to stay inside the same surface delays below-token masking until the cursor is actually inside the reveal area.
 *
 * @param {PIXI.DisplayObject|null|undefined} mesh
 * @param {{ useTextureThreshold?: boolean, inset?: number, requiredHits?: number }} [options]
 * @returns {boolean}
 * @private
 */
function _surfaceContainsRevealMousePoint(mesh, { useTextureThreshold = false, inset = 2.5, requiredHits = 3 } = {}) {
  if (!mesh || mesh.destroyed || mesh.visible === false || mesh.renderable === false) return false;

  const mousePosition = canvas?.mousePosition ?? null;
  if (!mousePosition) return false;

  const baseThreshold = Number(mesh?.textureAlphaThreshold ?? 0) || 0;
  const threshold = useTextureThreshold ? Math.max(baseThreshold, 0.05) : Math.max(baseThreshold, 0.05);
  const samplePoints = [
    mousePosition,
    { x: mousePosition.x + inset, y: mousePosition.y },
    { x: mousePosition.x - inset, y: mousePosition.y },
    { x: mousePosition.x, y: mousePosition.y + inset },
    { x: mousePosition.x, y: mousePosition.y - inset },
  ];

  let hits = 0;
  for (const point of samplePoints) {
    try {
      if (!mesh.containsCanvasPoint?.(point, threshold)) continue;
      hits += 1;
    } catch (err) {
      logger.debug("FXMaster:", err);
      return false;
    }
  }

  return hits >= requiredHits;
}

/**
 * Return whether the provided upper native Levels surface is currently hovered or explicitly revealed by a controlled token.
 *
 * Native Levels reveal is modeled as revealing the nearest covering surface directly above the token. A hovered tile on that surface is treated as authoritative. Controlled tokens covered by the same surface also reveal it so every token under that same cover responds consistently.
 *
 * @param {{meshes: PIXI.DisplayObject[], tokenCenter: PIXI.Point|{x:number, y:number}|null, elevation: number|null}|null|undefined} surface
 * @returns {boolean}
 * @private
 */
function _isUpperLevelSurfaceRevealed(surface) {
  if (!_surfaceHasMeshes(surface)) return false;
  if (_isUpperLevelSurfaceExplicitlyRevealed(surface)) return true;
  return _surfaceIsHovered(surface);
}

/**
 * Return whether the provided upper native Levels surface is currently hovered.
 *
 * Tile-backed surfaces use the live tile-mesh reveal hit test directly. Cached level textures are coarser and can contain disconnected opaque regions, so the fallback path requires the mouse point to stay connected to the token center across the same cached surface.
 *
 * @param {{meshes: PIXI.DisplayObject[], tokenCenter: PIXI.Point|{x:number, y:number}|null, elevation: number|null}|null|undefined} surface
 * @returns {boolean}
 * @private
 */
function _surfaceHasActiveNativeRevealState(surface) {
  if (!_surfaceHasMeshes(surface)) return false;

  for (const mesh of surface.meshes) {
    if (!mesh || mesh.destroyed || mesh.visible === false || mesh.renderable === false) continue;

    const object = _resolveTilePlaceable(mesh) ?? fxmLinkedPlaceableFromDisplayObject(mesh);
    const document = object?.document ?? mesh?.document ?? mesh?.level?.document ?? mesh?.level ?? null;
    const level = mesh?.level ?? object?.level ?? document?.level ?? null;
    const elevation = Number(
      surface?.elevation ??
        mesh?.elevation ??
        document?.elevation?.top ??
        document?.elevation?.bottom ??
        document?.elevation ??
        Number.NaN,
    );

    const revealState = getCanvasLiveLevelSurfaceRevealState(mesh, {
      mesh,
      object,
      document,
      level,
      elevation,
    });

    if (revealState?.faded === true) return true;
    if (revealState?.explicit === true) return true;
    if (revealState?.occluded === true) return true;
    if (Number.isFinite(Number(revealState?.fadeOcclusion)) && Number(revealState.fadeOcclusion) > 0.001) return true;
  }

  return false;
}

function _surfaceIsHovered(surface) {
  if (!_surfaceHasMeshes(surface)) return false;
  if (_surfaceHasActiveNativeRevealState(surface)) return true;

  const tileMeshes = surface.meshes.filter((mesh) => !!_resolveTilePlaceable(mesh));
  if (tileMeshes.length > 0) {
    for (const mesh of tileMeshes) {
      if (!mesh || mesh.destroyed || mesh.visible === false || mesh.renderable === false) continue;

      try {
        if (_surfaceContainsRevealMousePoint(mesh, { useTextureThreshold: true })) return true;
      } catch (err) {
        logger.debug("FXMaster:", err);
      }
    }

    return false;
  }

  return _anyConnectedSurfaceContainsPoint(surface.meshes, surface.tokenCenter, canvas?.mousePosition ?? null, false);
}

/**
 * Return whether a controlled token is already covered by the same nearest upper native Levels surface.
 *
 * A controlled token behaves as an explicit reveal source for the specific covering surface directly above it. This keeps sibling tokens under that same surface in sync even while the level itself is not hovered.
 *
 * @param {{meshes: PIXI.DisplayObject[], tokenCenter: PIXI.Point|{x:number, y:number}|null, elevation: number|null}|null|undefined} surface
 * @returns {boolean}
 * @private
 */
function _isUpperLevelSurfaceExplicitlyRevealed(surface) {
  if (!_surfaceHasMeshes(surface)) return false;

  for (const token of canvas?.tokens?.controlled ?? []) {
    if (!token || token.destroyed || token?.document?.hidden) continue;

    const upperLevelSurface = _getNearestUpperLevelSurfaceCoveringToken(token);
    if (_surfacesShareExplicitRevealRegion(surface, upperLevelSurface)) return true;
  }

  return false;
}

/**
 * Return whether two upper native Levels surfaces should share explicit reveal state.
 *
 * Tile-backed surfaces share explicit reveal only when they resolve to the same backing tile. Cached level textures are broader and can contain disconnected opaque regions, so they only share explicit reveal when the controlled-token center and target-token center stay connected across the same shared mesh.
 *
 * @param {{meshes?: PIXI.DisplayObject[], tokenCenter?: PIXI.Point|{x:number, y:number}|null, elevation?: number|null}|null|undefined} a
 * @param {{meshes?: PIXI.DisplayObject[], tokenCenter?: PIXI.Point|{x:number, y:number}|null, elevation?: number|null}|null|undefined} b
 * @returns {boolean}
 * @private
 */
function _surfacesShareExplicitRevealRegion(a, b) {
  if (!_surfaceHasMeshes(a) || !_surfaceHasMeshes(b)) return false;
  if (!_sameElevation(Number(a?.elevation), Number(b?.elevation))) return false;

  const aTileKeys = new Set(a.meshes.map(_tileSurfaceIdentityKey).filter(Boolean));
  const bTileKeys = new Set(b.meshes.map(_tileSurfaceIdentityKey).filter(Boolean));
  if (aTileKeys.size > 0 || bTileKeys.size > 0) {
    if (!(aTileKeys.size > 0 && bTileKeys.size > 0)) return false;
    for (const key of aTileKeys) {
      if (bTileKeys.has(key)) return true;
    }
    return false;
  }

  const sharedMeshes = a.meshes.filter((mesh) => b.meshes.includes(mesh));
  if (sharedMeshes.length === 0) return false;
  return _anyConnectedSurfaceContainsPoint(sharedMeshes, a.tokenCenter, b.tokenCenter, false);
}

/**
 * Return whether the provided surface descriptor contains at least one live mesh.
 *
 * @param {{meshes?: PIXI.DisplayObject[]}|null|undefined} surface
 * @returns {boolean}
 * @private
 */
function _surfaceHasMeshes(surface) {
  return Array.isArray(surface?.meshes) && surface.meshes.length > 0;
}

/**
 * Return a stable tile-only identity key for a covering surface mesh when one is available.
 *
 * @param {PIXI.DisplayObject|null|undefined} mesh
 * @returns {string|null}
 * @private
 */
function _tileSurfaceIdentityKey(mesh) {
  if (!mesh) return null;

  const tileObj = _resolveTilePlaceable(mesh);
  if (tileObj?.id) return `tile:${tileObj.id}`;
  if (tileObj?.document?.id) return `tile:${tileObj.document.id}`;

  return null;
}

/**
 * Return whether any provided surface contains the mouse point and stays connected to the token center along sampled points.
 *
 * Cached level textures can represent multiple disconnected opaque regions. Sampling the segment between the token center and the mouse point prevents hovering an unrelated region on the same cached texture from revealing the token.
 *
 * @param {PIXI.DisplayObject[]} meshes
 * @param {PIXI.Point|{x:number, y:number}|null|undefined} startPoint
 * @param {PIXI.Point|{x:number, y:number}|null|undefined} endPoint
 * @param {boolean} useTextureThreshold
 * @returns {boolean}
 * @private
 */
function _anyConnectedSurfaceContainsPoint(meshes, startPoint, endPoint, useTextureThreshold) {
  if (!startPoint || !endPoint || !Array.isArray(meshes) || meshes.length === 0) return false;

  for (const mesh of meshes) {
    const threshold = useTextureThreshold
      ? Number(mesh?.textureAlphaThreshold ?? 0) || 0
      : Math.max(Number(mesh?.textureAlphaThreshold ?? 0) || 0, 0.05);
    try {
      if (!mesh?.containsCanvasPoint?.(startPoint, threshold)) continue;
      if (!mesh?.containsCanvasPoint?.(endPoint, threshold)) continue;
    } catch (err) {
      logger.debug("FXMaster:", err);
      continue;
    }

    const dx = endPoint.x - startPoint.x;
    const dy = endPoint.y - startPoint.y;
    const distance = Math.hypot(dx, dy);
    const samples = Math.max(2, Math.min(12, Math.ceil(distance / 96)));
    let connected = true;

    for (let i = 1; i < samples; i += 1) {
      const t = i / samples;
      const samplePoint = { x: startPoint.x + dx * t, y: startPoint.y + dy * t };
      try {
        if (mesh?.containsCanvasPoint?.(samplePoint, threshold)) continue;
      } catch (err) {
        logger.debug("FXMaster:", err);
      }
      connected = false;
      break;
    }

    if (connected) return true;
  }

  return false;
}

/**
 * Test a token's scene position in the scene mask's global coordinate space.
 * @param {Token|null|undefined} token
 * @returns {boolean|null}
 */
export function sceneMaskContainsTokenCenter(token) {
  const sceneMask = canvas?.masks?.scene ?? null;
  if (!sceneMask || sceneMask.destroyed) return null;

  const point = _getTokenCenterPoint(token);
  if (!point) return null;

  try {
    if (typeof sceneMask.containsCanvasPoint === "function") return !!sceneMask.containsCanvasPoint(point);

    const stageTransform = canvas?.stage?.worldTransform;
    if (typeof stageTransform?.apply !== "function") return null;
    const globalPoint = stageTransform.apply(point, new PIXI.Point());
    if (typeof sceneMask.containsPoint === "function") return !!sceneMask.containsPoint(globalPoint);

    const hitArea = sceneMask.hitArea ?? null;
    const worldTransform = sceneMask.worldTransform ?? null;
    if (typeof hitArea?.contains !== "function" || typeof worldTransform?.applyInverse !== "function") return null;

    const localPoint = worldTransform.applyInverse(globalPoint, new PIXI.Point());
    return !!hitArea.contains(localPoint.x, localPoint.y);
  } catch (err) {
    logger.debug("FXMaster:", err);
    return null;
  }
}

/**
 * Return whether upper-Level reveal should allow this token to contribute a below-token cutout.
 *
 * Completed/active native reveal states and Foundry's live scene mask are accepted directly by default. When direct-hover gating is requested for a lower-Level token, every non-controlled reveal signal must also coincide with Foundry's own token-hover state.
 *
 * @param {Token|null|undefined} token
 * @param {{ requireDirectHoverForSceneMask?: boolean }} [options]
 * @returns {boolean}
 */
export function tokenUpperLevelRevealAllowsBelowTokenMask(token, { requireDirectHoverForSceneMask = false } = {}) {
  if (!token || token.destroyed || token?.document?.hidden) return false;
  const levelVisibility = getTokenLevelVisibilityForMask(token);
  if (levelVisibility !== null) {
    return (
      levelVisibility && (!requireDirectHoverForSceneMask || token.controlled === true || tokenIsDirectlyHovered(token))
    );
  }
  if (token?.controlled === true) return true;

  const directlyHovered = tokenIsDirectlyHovered(token);
  if (requireDirectHoverForSceneMask && !directlyHovered) return false;
  if (sceneMaskContainsTokenCenter(token) === true) return true;

  const remainingUpperLevelSurface = _getNearestUpperLevelSurfaceCoveringToken(token);
  if (_surfaceHasMeshes(remainingUpperLevelSurface)) {
    if (_surfaceHasActiveNativeRevealState(remainingUpperLevelSurface)) return true;
    if (_isUpperLevelSurfaceExplicitlyRevealed(remainingUpperLevelSurface)) return true;
    return directlyHovered && _isUpperLevelSurfaceRevealed(remainingUpperLevelSurface);
  }

  const directUpperLevelSurface = _getNearestUpperLevelSurfaceCoveringToken(token, {
    ignoreHoverFadeElevation: true,
  });
  if (!_surfaceHasMeshes(directUpperLevelSurface)) return false;

  if (_surfaceHasActiveNativeRevealState(directUpperLevelSurface)) return true;
  if (_isUpperLevelSurfaceExplicitlyRevealed(directUpperLevelSurface)) return true;
  return directlyHovered && _isUpperLevelSurfaceRevealed(directUpperLevelSurface);
}

/**
 * Return whether a token should be treated as hidden by native Levels scene occlusion.
 *
 * The token must first belong to the currently viewed Level. Scene-mask based hiding is only applied when the token is not already rendered as visible on the live canvas, which prevents base-level tokens from being removed from below-token masking until they are controlled.
 *
 * @param {Token|null|undefined} token
 * @returns {boolean}
 * @private
 */
function _isTokenHiddenBySceneMask(token) {
  if (!canvas?.level) return false;
  if (_isTokenCurrentlyVisible(token)) return false;
  if (tokenUpperLevelRevealAllowsBelowTokenMask(token)) return false;

  const visibleThroughSceneMask = sceneMaskContainsTokenCenter(token);
  if (visibleThroughSceneMask === true) return false;

  return isDocumentOnCurrentCanvasLevel(
    token?.document ?? null,
    token?.elevation ?? token?.document?.elevation ?? Number.NaN,
  );
}

/**
 * Return true if a higher-elevation occludable object currently hides the token.
 *
 * Tiles that are hover-fading, already occluded, hidden, or configured with occlusion mode `NONE` are ignored so below-token masks follow the same live reveal behavior as the tile.
 *
 * @param {Token|null|undefined} token
 * @returns {boolean}
 * @private
 */
function _isTokenOccludedByOverhead(token) {
  if (!token) return false;

  const levelVisibility = getTokenLevelVisibilityForMask(token);
  if (levelVisibility !== null) return !levelVisibility;

  const onCurrentLevel = isDocumentOnCurrentCanvasLevel(
    token?.document ?? null,
    token?.elevation ?? token?.document?.elevation ?? Number.NaN,
  );
  const visibleThroughSceneMask = sceneMaskContainsTokenCenter(token);
  if (onCurrentLevel && (token.controlled || visibleThroughSceneMask === true)) return false;

  const lowerThanViewedLevel = _tokenIsBelowViewedCanvasLevel(token);
  const revealAllowsBelowMask = tokenUpperLevelRevealAllowsBelowTokenMask(token, {
    requireDirectHoverForSceneMask: lowerThanViewedLevel && !onCurrentLevel,
  });
  if (!onCurrentLevel) {
    if (_isTokenCurrentlyVisible(token) || revealAllowsBelowMask) return false;
    return true;
  }

  if (revealAllowsBelowMask) return false;
  if (_isTokenCoveredByUpperLevelSurface(token)) return true;
  if (_isTokenHiddenBySceneMask(token)) return true;

  const candidates = canvas?.primary?.quadtree?.getObjects?.(token.bounds) ?? [];

  for (const candidate of candidates) {
    if (!candidate?.isOccludable) continue;

    const tileCandidate = _resolveTilePlaceable(candidate);
    if (tileCandidate) {
      if (!_tileCurrentlyHidesToken(tileCandidate)) continue;
      if (
        !isDocumentOnCurrentCanvasLevel(
          tileCandidate.document ?? null,
          tileCandidate.document?.elevation ?? tileCandidate?.elevation ?? Number.NaN,
        )
      )
        continue;
    } else if (_occludableCandidateIsRevealed(candidate)) {
      continue;
    }

    const tElev = Number(token.elevation ?? 0);
    const candElev = Number(candidate.elevation ?? tileCandidate?.elevation ?? 0);
    if (Number.isFinite(candElev) && Number.isFinite(tElev) && candElev <= tElev) continue;

    const corners = candidate.restrictsLight && candidate.restrictsWeather;
    if (!candidate.testOcclusion?.(token, { corners })) continue;
    return true;
  }

  return false;
}

/**
 * Return whether a non-tile occludable candidate is currently in a live reveal state.
 *
 * Native Levels surface occluders can expose lower levels through hover-driven occlusion without updating placeable visibility flags. When a higher-level surface reports active occlusion or a completed hover-fade state, it is not treated as hiding tokens for below-token masking.
 *
 * @param {unknown} candidate
 * @returns {boolean}
 * @private
 */
function _occludableCandidateIsRevealed(candidate) {
  if (!candidate) return false;
  if (candidate?.occluded === true) return true;

  const hoverFadeState = getRenderedHoverFadeState(candidate, candidate?.mesh);
  if (hoverFadeState?.faded) return true;

  const occlusionAmount = Math.max(
    getRenderedOcclusionState(candidate.mesh ?? candidate)?.fade ?? 0,
    hoverFadeState?.occlusion ?? 0,
  );
  return Number.isFinite(occlusionAmount) && occlusionAmount > 0;
}

/**
 * Return whether a tile occlusion mode explicitly disables occlusion handling.
 *
 * @param {unknown} mode
 * @returns {boolean}
 * @private
 */
function _tileModeDisablesOcclusion(mode) {
  const noneMode = CONST?.TILE_OCCLUSION_MODES?.NONE;
  if (noneMode === undefined) return false;
  if (mode === noneMode) return true;
  if (Array.isArray(mode) && mode.includes(noneMode)) return true;
  if (typeof mode?.has === "function" && mode.has(noneMode)) return true;
  return false;
}

/**
 * Return whether a tile is currently in a hover-fade reveal state.
 *
 * The private hover fade state is checked first for compatibility with current canvas tile meshes, then the public hover fade object and live fade-occlusion amount are used as fallbacks so below-token masking tracks the same reveal state used by tile rendering.
 *
 * @param {Tile|null|undefined} tileObj
 * @returns {boolean}
 * @private
 */
function _tileIsHoverRevealed(tileObj) {
  const hoverFadeState = getRenderedHoverFadeState(tileObj?.mesh, tileObj);
  if (hoverFadeState?.faded) return true;

  const fadeOcclusion = getTileFadeOcclusionAmount(tileObj);
  if (!(Number.isFinite(fadeOcclusion) && fadeOcclusion > 0)) return false;
  return _surfaceContainsRevealMousePoint(tileObj?.mesh ?? null, { useTextureThreshold: true });
}

/**
 * Return whether a tile should still be treated as hiding tokens for below-token masking.
 *
 * Controlled tokens beneath the tile are treated as an explicit reveal source so sibling tokens under the same tile stay synchronized with the selected token.
 *
 * @param {Tile|null|undefined} tileObj
 * @returns {boolean}
 * @private
 */
function _tileCurrentlyHidesToken(tileObj) {
  if (!tileObj?.bounds) return false;
  if (tileObj?.document?.hidden) return false;
  if (
    !isDocumentOnCurrentCanvasLevel(
      tileObj.document ?? null,
      tileObj.document?.elevation ?? tileObj?.elevation ?? Number.NaN,
    )
  )
    return false;
  if (_tileIsHoverRevealed(tileObj)) return false;
  if (_tileIsExplicitlyRevealedByControlledToken(tileObj)) return false;

  const tileMode = getTileOcclusionModes(tileObj?.document ?? tileObj ?? null);
  if (_tileModeDisablesOcclusion(tileMode)) return false;
  if (tileObj?.occluded) return false;

  return true;
}

/**
 * Return whether a controlled token beneath the tile should reveal that tile for below-token masking.
 *
 * Controlled tokens are treated as an explicit reveal source for the covering tile so sibling tokens under the same tile remain synchronized with the selected token.
 *
 * @param {Tile|null|undefined} tileObj
 * @returns {boolean}
 * @private
 */
function _tileIsExplicitlyRevealedByControlledToken(tileObj) {
  if (!tileObj?.bounds) return false;

  for (const token of canvas?.tokens?.controlled ?? []) {
    if (!token || token.destroyed || token?.document?.hidden) continue;
    if (!isTokenUnderTile(token, tileObj)) continue;
    return true;
  }

  return false;
}

/**
 * Return whether the token center falls beneath the tile mesh.
 *
 * The token quadtree is used only to collect candidates. The center-point test requires the token to be meaningfully under the rendered tile shape before excluding its silhouette from below-token masking.
 *
 * @param {Token|null|undefined} token
 * @param {Tile|null|undefined} tileObj
 * @returns {boolean}
 * @private
 */
function isTokenUnderTile(token, tileObj) {
  const tokenBounds = token?.bounds ?? null;
  const tileMesh = tileObj?.mesh ?? null;
  if (!tokenBounds || !tileMesh || typeof tileMesh.containsCanvasPoint !== "function") return false;

  const tokenElevation = Number(token?.elevation ?? token?.document?.elevation ?? Number.NaN);
  const tileElevation = Number(tileMesh?.elevation ?? tileObj?.document?.elevation ?? tileObj?.elevation ?? Number.NaN);
  if (
    Number.isFinite(tokenElevation) &&
    Number.isFinite(tileElevation) &&
    (tileElevation <= tokenElevation || _sameElevation(tileElevation, tokenElevation))
  ) {
    return false;
  }

  const tokenCenter = tokenBounds.center ?? token?.center ?? null;
  if (!Number.isFinite(tokenCenter?.x) || !Number.isFinite(tokenCenter?.y)) return false;

  const threshold = Number(tileMesh.textureAlphaThreshold ?? 0) || 0;

  try {
    return !!tileMesh.containsCanvasPoint(tokenCenter, threshold);
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  }
}

/**
 * Return the tokens that should be treated as hidden beneath a tile for below-token masking.
 *
 * @param {Tile|null|undefined} tileObj
 * @returns {Token[]}
 * @private
 */
function tokensUnderTile(tileObj) {
  if (!_tileCurrentlyHidesToken(tileObj)) return [];

  const found = new Set(canvas?.tokens?.quadtree?.getObjects?.(tileObj.bounds) ?? []);
  for (const token of _collectDraggingTokenPreviewsForMask()) {
    _syncTokenMaskTransform(token);
    if (_cssBoundsIntersectsViewport(token?.bounds ?? null, 0) && isTokenUnderTile(token, tileObj)) found.add(token);
  }
  if (!found.size) return [];
  return Array.from(found).filter((token) => {
    if (!token?.document || !isTokenUnderTile(token, tileObj)) return false;

    const levelVisibility = getTokenLevelVisibilityForMask(token);
    if (levelVisibility !== null) return !levelVisibility;

    /**
     * If Foundry's Level mask says the token center is visible, keep the token silhouette even when the tile-local pointer fallback has not classified the covering tile as hovered.
     */
    const lowerThanViewedLevel = _tokenIsBelowViewedCanvasLevel(token);
    if (!lowerThanViewedLevel && sceneMaskContainsTokenCenter(token) === true) return false;
    if (tokenUpperLevelRevealAllowsBelowTokenMask(token, { requireDirectHoverForSceneMask: lowerThanViewedLevel }))
      return false;
    return true;
  });
}

/**
 * Collect tokens that are currently hidden beneath non-faded occluding tiles.
 *
 * @param {{ includeOffscreen?: boolean }} [opts]
 * @returns {Set<Token>}
 * @private
 */
function getTileOccludedTokens(opts = {}) {
  const includeOffscreen = opts.includeOffscreen === true;
  const frameKey = `${includeOffscreen ? "world" : "viewport"}:${_belowObjectViewportFrameKey()}`;
  if (_tileOccludedTokensFrameKey === frameKey && _tileOccludedTokensFrameValue instanceof Set) {
    return _tileOccludedTokensFrameValue;
  }

  const excluded = new Set();
  for (const tile of canvas?.tiles?.placeables ?? []) {
    if (!includeOffscreen && !_tileCandidateIntersectsViewportForMask(tile)) continue;
    for (const token of tokensUnderTile(tile)) excluded.add(token);
  }

  _tileOccludedTokensFrameKey = frameKey;
  _tileOccludedTokensFrameValue = excluded;
  return excluded;
}

/**
 * Compose a cutout mask by subtracting token silhouettes from a base mask.
 * @param {PIXI.RenderTexture} baseRT
 * @param {{outRT?: PIXI.RenderTexture}} [opts]
 * @returns {PIXI.RenderTexture}
 */
export function composeMaskMinusTokens(baseRT, { outRT } = {}) {
  const r = canvas?.app?.renderer;
  if (!r || !baseRT) return baseRT;

  if (
    (getCanvasLevel() && fxmGetPrimaryLevelTextureMeshes().length) ||
    getTileMaskCandidates({ includeOffscreen: !!getMaskRenderTextureWorldAtlas(baseRT) }).some(
      tileCandidateHasRenderableLiveMesh,
    )
  ) {
    _tmpTokenLevelCutoutRT = _ensureScratchRTLike(_tmpTokenLevelCutoutRT, baseRT);
    copyMaskRenderTextureMetadata(baseRT, _tmpTokenLevelCutoutRT);
    repaintTokensMaskInto(_tmpTokenLevelCutoutRT);
    return composeMaskMinusTokensRT(baseRT, _tmpTokenLevelCutoutRT, { outRT });
  }

  const out =
    outRT ??
    PIXI.RenderTexture.create({
      width: Math.max(1, Number(baseRT.width) || 1),
      height: Math.max(1, Number(baseRT.height) || 1),
      resolution: baseRT.resolution || 1,
    });

  copyMaskRenderTextureMetadata(baseRT, out);
  const worldAtlas = getMaskRenderTextureWorldAtlas(out);
  const excludedTokens = getTileOccludedTokens({ includeOffscreen: !!worldAtlas });

  const spr = (_tmpRTCopySprite ??= new PIXI.Sprite());
  spr.texture = baseRT;
  spr.blendMode = PIXI.BLEND_MODES.NORMAL;
  spr.alpha = 1;
  spr.position.set(0, 0);
  spr.scale.set(1, 1);
  spr.rotation = 0;
  renderTexturePass(r, spr, { renderTexture: out, clear: true });

  renderPooledTokenMask(
    r,
    out,
    {
      respectOcclusion: true,
      excludeOccludedByTiles: true,
      excludedTokens,
      includeOffscreen: !!worldAtlas,
    },
    PIXI.BLEND_MODES.DST_OUT,
    false,
  );
  subtractDynamicRingsFromRT(out, { respectOcclusion: true, excludedTokens, includeOffscreen: !!worldAtlas });

  try {
    out.baseTexture.scaleMode = PIXI.SCALE_MODES.LINEAR;
    out.baseTexture.mipmap = PIXI.MIPMAP_MODES.OFF;
  } catch (err) {
    logger.debug("FXMaster:", err);
  }
  copyMaskRenderTextureMetadata(baseRT, out);
  return out;
}

function _markTileCoverageRT(rt) {
  if (!rt) return rt;
  try {
    rt.__fxmasterCoverageKind = "tiles";
  } catch (err) {
    logger.debug("FXMaster:", err);
  }
  return rt;
}

function _withCoverageSamplingMode(rt, scaleMode, fn) {
  const baseTexture = rt?.baseTexture ?? null;
  if (!baseTexture || scaleMode == null) return fn();

  const previousScaleMode = baseTexture.scaleMode;
  try {
    baseTexture.scaleMode = scaleMode;
    return fn();
  } finally {
    try {
      baseTexture.scaleMode = previousScaleMode;
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
  }
}

/**
 * Multiply two 2D affine matrices.
 *
 * @param {PIXI.Matrix} left
 * @param {PIXI.Matrix} right
 * @returns {PIXI.Matrix}
 * @private
 */
function _multiplyMaskMatrices(left, right) {
  return new PIXI.Matrix(
    left.a * right.a + left.c * right.b,
    left.b * right.a + left.d * right.b,
    left.a * right.c + left.c * right.d,
    left.b * right.c + left.d * right.d,
    left.a * right.tx + left.c * right.ty + left.tx,
    left.b * right.tx + left.d * right.ty + left.ty,
  );
}

/**
 * Return the pixel-to-world transform for a world-atlas render texture.
 *
 * @param {PIXI.RenderTexture|null|undefined} rt
 * @returns {PIXI.Matrix|null}
 * @private
 */
function _maskRenderTexturePixelToWorldMatrix(rt) {
  const atlas = getMaskRenderTextureWorldAtlas(rt);
  if (!atlas) return null;
  const bounds = atlas.bounds;
  const ppw = Math.max(1e-6, Number(atlas.pixelsPerWorld) || 1);
  return new PIXI.Matrix(1 / ppw, 0, 0, 1 / ppw, bounds.x, bounds.y);
}

/**
 * Return a sprite transform for subtracting one mask texture from another.
 *
 * @param {PIXI.RenderTexture|null|undefined} outRT
 * @param {PIXI.RenderTexture|null|undefined} coverageRT
 * @returns {PIXI.Matrix}
 * @private
 */
function _coverageComposeSpriteMatrix(outRT, coverageRT) {
  const outAtlas = getMaskRenderTextureWorldAtlas(outRT);
  const coverageAtlas = getMaskRenderTextureWorldAtlas(coverageRT);
  if (!outAtlas && !coverageAtlas) return new PIXI.Matrix();

  const worldToOut = outAtlas ? _maskRenderTextureWorldMatrix(outRT) : snappedStageMatrix();
  const coverageToWorld = coverageAtlas
    ? _maskRenderTexturePixelToWorldMatrix(coverageRT)
    : snappedStageMatrix().invert();
  return _multiplyMaskMatrices(worldToOut ?? new PIXI.Matrix(), coverageToWorld ?? new PIXI.Matrix());
}

function _coverageScaleModeForCompose(coverageRT) {
  if (coverageRT?.__fxmasterCoverageKind !== "tiles") return null;
  return PIXI.SCALE_MODES.NEAREST;
}

/**
 * Compose a cutout mask by subtracting tile silhouettes from a base mask.
 *
 * @param {PIXI.RenderTexture} baseRT
 * @param {{outRT?: PIXI.RenderTexture, mode?: "suppression"|"visible", restrictionKind?: "particles"|"filters"|"weather"}} [opts]
 * @returns {PIXI.RenderTexture}
 */
export function composeMaskMinusTiles(baseRT, { outRT, mode = "suppression", restrictionKind = "weather" } = {}) {
  const r = canvas?.app?.renderer;
  if (!r || !baseRT) return baseRT;

  _tmpComposeTilesCoverageRT = _ensureScratchRTLike(_tmpComposeTilesCoverageRT, baseRT);
  const coverageRT = _tmpComposeTilesCoverageRT;
  if (!coverageRT) return baseRT;

  repaintTilesMaskInto(coverageRT, { mode, restrictionKind });
  _markTileCoverageRT(coverageRT);
  return composeMaskMinusCoverageRT(baseRT, coverageRT, { outRT });
}

/**
 * Compose a cutout mask by subtracting an existing tokens silhouette RT from a base mask.
 *
 * This is a cheaper alternative to {@link composeMaskMinusTokens} because it avoids re-collecting and re-rendering token sprites for each cutout. The coverage texture is projected into the base mask coordinate space before subtraction. An explicit output retains separate storage even when coverage is temporarily unavailable.
 *
 * @param {PIXI.RenderTexture} baseRT
 * @param {PIXI.RenderTexture|PIXI.RenderTexture[]} coverageRTs
 * @param {{outRT?: PIXI.RenderTexture}} [opts]
 * @returns {PIXI.RenderTexture|null}
 */
export function composeMaskMinusCoverageRT(baseRT, coverageRTs, { outRT } = {}) {
  const r = canvas?.app?.renderer;
  const list = Array.isArray(coverageRTs) ? coverageRTs.filter(Boolean) : coverageRTs ? [coverageRTs] : [];
  if (!r || !baseRT) return baseRT;
  if (!list.length && !outRT) return baseRT;
  if (!list.length && outRT.baseTexture === baseRT.baseTexture) return outRT;

  const out =
    outRT ??
    PIXI.RenderTexture.create({
      width: Math.max(1, Number(baseRT.width) || 1),
      height: Math.max(1, Number(baseRT.height) || 1),
      resolution: baseRT.resolution || 1,
    });

  copyMaskRenderTextureMetadata(baseRT, out);

  const pass = (_tmpCutoutMaskPass ??= new CutoutMaskPass());
  const atlas = [baseRT, out, ...list].some((texture) => !!getMaskRenderTextureWorldAtlas(texture));
  if (!atlas && list.length && pass.render(r, baseRT, list, out)) {
    return out;
  }

  try {
    const spr = (_tmpRTCopySprite ??= new PIXI.Sprite());
    spr.texture = baseRT;
    spr.blendMode = PIXI.BLEND_MODES.NORMAL;
    spr.alpha = 1;
    spr.position.set(0, 0);
    spr.scale.set(1, 1);
    spr.rotation = 0;
    renderTexturePass(r, spr, { renderTexture: out, clear: true });
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  if (!list.length) return out;

  const eraseSprite = (_tmpTokensEraseSprite ??= new PIXI.Sprite());
  eraseSprite.blendMode = PIXI.BLEND_MODES.ERASE;
  eraseSprite.alpha = 1;
  eraseSprite.position.set(0, 0);
  eraseSprite.scale.set(1, 1);
  eraseSprite.rotation = 0;

  for (const coverageRT of list) {
    if (!coverageRT) continue;
    try {
      eraseSprite.texture = coverageRT;
      eraseSprite.transform.setFromMatrix(_coverageComposeSpriteMatrix(out, coverageRT));
      const scaleMode = _coverageScaleModeForCompose(coverageRT);
      _withCoverageSamplingMode(coverageRT, scaleMode, () =>
        renderTexturePass(r, eraseSprite, { renderTexture: out, clear: false }),
      );
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
  }

  copyMaskRenderTextureMetadata(baseRT, out);
  eraseSprite.transform.setFromMatrix(new PIXI.Matrix());
  eraseSprite.texture = PIXI.Texture.EMPTY;
  return out;
}

/**
 * Compose a cutout mask by subtracting a tokens silhouette RT from a base mask.
 *
 * @param {PIXI.RenderTexture} baseRT
 * @param {PIXI.RenderTexture} tokensRT
 * @param {{outRT?: PIXI.RenderTexture}} [opts]
 * @returns {PIXI.RenderTexture|null}
 */
export function composeMaskMinusTokensRT(baseRT, tokensRT, { outRT } = {}) {
  return composeMaskMinusCoverageRT(baseRT, tokensRT, { outRT });
}

/**
 * Compose a cutout mask by subtracting a tiles silhouette RT from a base mask.
 *
 * @param {PIXI.RenderTexture} baseRT
 * @param {PIXI.RenderTexture} tilesRT
 * @param {{outRT?: PIXI.RenderTexture}} [opts]
 * @returns {PIXI.RenderTexture|null}
 */
export function composeMaskMinusTilesRT(baseRT, tilesRT, { outRT } = {}) {
  return composeMaskMinusCoverageRT(baseRT, _markTileCoverageRT(tilesRT), { outRT });
}

/**
 * Ensure a CSS-space sprite mask exists under a node and is projected locally.
 * @param {PIXI.Container} node
 * @param {PIXI.Texture|PIXI.RenderTexture|null} texture
 * @param {string} [name="fxmaster:css-mask"]
 * @returns {PIXI.Sprite|null}
 */
export function ensureCssSpaceMaskSprite(node, texture, name = "fxmaster:css-mask") {
  if (!node) return null;
  let spr = node.children?.find?.((c) => c?.name === name) || null;

  if (!spr || spr.destroyed) {
    spr = new PIXI.Sprite(safeMaskTexture(texture));
    spr.name = name;
    spr.renderable = true;
    spr.eventMode = "none";
    spr.interactive = false;
    spr.cursor = null;
    node.addChildAt(spr, 0);
  } else {
    spr.texture = safeMaskTexture(texture);
  }

  const { cssW, cssH } = getCssViewportMetrics();
  spr.x = 0;
  spr.y = 0;
  spr.width = cssW;
  spr.height = cssH;

  applyMaskSpriteTransform(node, spr);
  node.mask = spr;
  return spr;
}

/** Render token bodies and return every borrowed sprite to the pool, including after interrupted draws. */
function renderPooledTokenMask(renderer, target, options, blendMode, clear) {
  const container = (_tmpTokenMaskContainer ??= new PIXI.Container());
  container.removeChildren();
  container.transform.setFromMatrix(_maskRenderTextureMatrix(target));
  container.roundPixels = false;
  const sprites = collectTokenAlphaSprites(options);
  try {
    for (const sprite of sprites) {
      sprite.blendMode = blendMode;
      sprite.roundPixels = false;
      container.addChild(sprite);
    }
    if (clear || sprites.length) renderTexturePass(renderer, container, { renderTexture: target, clear });
  } finally {
    try {
      container.removeChildren();
    } finally {
      releaseTokenSprites(sprites);
    }
  }
}

/**
 * Render a tokens-only silhouette into a given RT.
 * @param {PIXI.RenderTexture} outRT
 * @param {{shouldIncludeToken?: Function|null}} [options]
 */
export function repaintTokensMaskInto(outRT, { shouldIncludeToken = null } = {}) {
  const r = canvas?.app?.renderer;
  if (!r || !outRT) return;
  if (_repaintLevelTokenMaskInto(outRT, { shouldIncludeToken })) return;
  const worldAtlas = getMaskRenderTextureWorldAtlas(outRT);
  const excludedTokens = getTileOccludedTokens({ includeOffscreen: !!worldAtlas });
  const options = { shouldIncludeToken, respectOcclusion: true, excludedTokens, includeOffscreen: !!worldAtlas };
  renderPooledTokenMask(r, outRT, { ...options, excludeOccludedByTiles: true }, PIXI.BLEND_MODES.NORMAL, true);
  paintDynamicRingsInto(outRT, options);
}

/**
 * Compare token meshes, tiles, and Level artwork in canvas draw order.
 * @param {PIXI.DisplayObject} a
 * @param {PIXI.DisplayObject} b
 * @returns {number}
 * @private
 */
function _compareTokenMaskObjects(a, b) {
  return (
    (a.elevation ?? 0) - (b.elevation ?? 0) ||
    (a.sortLayer ?? 0) - (b.sortLayer ?? 0) ||
    (a.sort ?? 0) - (b.sort ?? 0) ||
    (a.zIndex ?? 0) - (b.zIndex ?? 0) ||
    (a._lastSortedIndex ?? 0) - (b._lastSortedIndex ?? 0)
  );
}

/**
 * Paint a group of token silhouettes between consecutive covering surfaces.
 * @param {PIXI.RenderTexture} outRT
 * @param {Token[]} tokens
 * @param {object|null} [batch=null]
 * @private
 */
function _paintLevelTokenMaskGroup(outRT, tokens, batch = null) {
  const renderer = canvas.app.renderer;
  if (batch && tokens.some((token) => token.hasDynamicRing)) {
    _flushOrderedTokenMaskBatch(batch);
    batch = null;
  }
  const includeOffscreen = !!getMaskRenderTextureWorldAtlas(outRT);
  const options = {
    tokens,
    includeOffscreen,
    respectOcclusion: false,
    transform: _tileMaskStageMatrix(outRT),
    [_orderedTokenMaskEligibility]: batch?.eligibilityReusable === true,
  };
  const sprites = collectTokenAlphaSprites(options);
  if (batch) {
    batch.container.transform.setFromMatrix(options.transform);
    for (const sprite of sprites) batch.tokens.push(sprite);
    for (const sprite of sprites) {
      sprite.blendMode = PIXI.BLEND_MODES.NORMAL;
      batch.container.addChild(sprite);
    }
    return;
  }
  const container = (_tmpTokenMaskContainer ??= new PIXI.Container());
  container.removeChildren();
  container.transform.setFromMatrix(options.transform);
  container.roundPixels = false;
  try {
    for (const sprite of sprites) {
      sprite.blendMode = PIXI.BLEND_MODES.NORMAL;
      container.addChild(sprite);
    }
    if (sprites.length)
      renderTexturePass(renderer, container, { renderTexture: outRT, clear: false, skipUpdateTransform: false });
  } finally {
    container.removeChildren();
    releaseTokenSprites(sprites);
  }
  paintDynamicRingsInto(outRT, options);
}

/**
 * Return whether a target supports ordered artwork sprite batches.
 * @param {PIXI.RenderTexture} outRT
 * @returns {boolean}
 * @private
 */
function _supportsLevelCoverBatchTarget(outRT) {
  const base = outRT?.baseTexture;
  return !!(
    base?.valid &&
    !base.destroyed &&
    !outRT.destroyed &&
    outRT.resolution === 1 &&
    !outRT.multisample &&
    Number.isInteger(outRT.width) &&
    Number.isInteger(outRT.height) &&
    !outRT.frame?.x &&
    !outRT.frame?.y &&
    base.width === outRT.width &&
    base.height === outRT.height
  );
}

/**
 * Release sprites retained by an ordered token-mask batch.
 * @param {object} batch
 * @private
 */
function _releaseOrderedTokenMaskBatch(batch) {
  batch.eligibilityReusable = false;
  if (batch.container.children.length) batch.container.removeChildren();
  releaseTokenSprites(batch.tokens);
  batch.tokens.length = 0;
  for (let i = 0; i < batch.covers; i++) {
    const sprite = _tmpOrderedTokenCoverSprites[i];
    if (sprite) sprite.texture = PIXI.Texture.EMPTY;
  }
  batch.covers = 0;
}

/**
 * Submit pending token and artwork sprites before a special coverage pass.
 * @param {object} batch
 * @private
 */
function _flushOrderedTokenMaskBatch(batch) {
  /** Expire selection reuse even when an empty batch precedes a separate coverage render. */
  batch.eligibilityReusable = false;
  if (!batch.clear && !batch.container.children.length) return;
  try {
    renderTexturePass(canvas.app.renderer, batch.container, {
      renderTexture: batch.outRT,
      clear: batch.clear,
      skipUpdateTransform: false,
    });
    batch.clear = false;
  } finally {
    _releaseOrderedTokenMaskBatch(batch);
  }
}

/**
 * Return whether artwork supports the existing plain coverage proxy path.
 * @param {object} object
 * @param {PIXI.RenderTexture} outRT
 * @returns {boolean}
 * @private
 */
function _canRenderLevelCoverProxy(object, outRT) {
  const texture = object?.texture;
  return !!(
    object &&
    !object.destroyed &&
    texture?.valid &&
    !texture.destroyed &&
    !texture.baseTexture?.destroyed &&
    texture.baseTexture !== outRT?.baseTexture &&
    (object.constructor?.name === "PrimarySpriteMesh" || String(object.name ?? "").startsWith("Level.")) &&
    !fxmGetCanvasLevelTextureSurfaceOcclusion(object)
  );
}

/**
 * Queue or render plain artwork in an ordered sprite batch. Surface reveals and unsupported target layouts require individual coverage passes.
 * @param {PIXI.RenderTexture} outRT
 * @param {object[]} objects
 * @param {number} [blendMode=PIXI.BLEND_MODES.ERASE]
 * @param {boolean} [clear=false]
 * @param {object|null} [batch=null]
 * @returns {boolean} Whether the group supports direct sprite rendering.
 * @private
 */
function _renderLevelCoverProxies(outRT, objects, blendMode = PIXI.BLEND_MODES.ERASE, clear = false, batch = null) {
  const renderer = canvas?.app?.renderer;

  if (!renderer) return false;
  if (!objects.length || !_supportsLevelCoverBatchTarget(outRT)) return false;
  for (const object of objects) if (!_canRenderLevelCoverProxy(object, outRT)) return false;

  const container = batch?.container ?? (_tmpTokenLevelCoverContainer ??= new PIXI.Container());
  const pool = batch ? _tmpOrderedTokenCoverSprites : _tmpTokenLevelCoverSprites;
  try {
    container.transform.setFromMatrix(_tileMaskStageMatrix(outRT));
    container.roundPixels = false;
    for (let i = 0; i < objects.length; i++) {
      const object = objects[i];
      const index = batch ? batch.covers++ : i;
      const sprite = (pool[index] ??= new PIXI.Sprite(PIXI.Texture.EMPTY));
      sprite.texture = object.texture;
      sprite.anchor.set(object.anchor?.x ?? 0, object.anchor?.y ?? 0);
      sprite.transform.setFromMatrix(stageLocalMatrixOf(object));
      sprite.alpha = Math.max(0, Math.min(1, Number(object.worldAlpha ?? object.alpha ?? 1) || 1));
      sprite.blendMode = blendMode;
      sprite.roundPixels = false;
      sprite.filters = null;
      container.addChild(sprite);
    }
    if (!batch) renderTexturePass(renderer, container, { renderTexture: outRT, clear, skipUpdateTransform: false });

    return true;
  } finally {
    if (!batch) {
      container.removeChildren();
      for (let i = 0; i < objects.length; i++) {
        const sprite = pool[i];
        if (sprite) sprite.texture = PIXI.Texture.EMPTY;
      }
    }
  }
}

/**
 * Erase visible tile pixels from lower token silhouettes without applying tile weather restrictions.
 * @param {PIXI.RenderTexture} outRT
 * @param {Array<{tile: Tile, mesh: PIXI.DisplayObject}>} candidates
 */
function _eraseTokenTileCovers(outRT, candidates) {
  const radial = [];
  const live = [];
  for (const candidate of candidates) {
    if (tileHasRadialOcclusionMode(candidate) && !tileHasNonRadialSpatialOcclusionMode(candidate))
      radial.push(candidate);
    else live.push(candidate);
  }
  if (live.length)
    renderLiveTileMeshesIntoRT(outRT, { candidates: live, clear: false, blendMode: PIXI.BLEND_MODES.ERASE });
  if (!radial.length) return;

  _tmpTokenLevelCoverRT = _ensureScratchRTLike(_tmpTokenLevelCoverRT, outRT);
  copyMaskRenderTextureMetadata(outRT, _tmpTokenLevelCoverRT);
  if (!renderRadialVisibleTilesIntoRT(_tmpTokenLevelCoverRT, radial, { clear: true })) return;
  const sprite = (_tmpTokenLevelEraseSprite ??= new PIXI.Sprite(PIXI.Texture.EMPTY));
  sprite.texture = _tmpTokenLevelCoverRT;
  sprite.position.set(0, 0);
  sprite.width = outRT.width;
  sprite.height = outRT.height;
  sprite.alpha = 1;
  sprite.blendMode = PIXI.BLEND_MODES.ERASE;
  try {
    renderTexturePass(canvas.app.renderer, sprite, { renderTexture: outRT, clear: false, skipUpdateTransform: false });
  } finally {
    sprite.texture = PIXI.Texture.EMPTY;
  }
}

/**
 * Remove covered token pixels using visible tiles and Level artwork in draw order, retaining openings and surface reveals.
 * @param {PIXI.RenderTexture} outRT
 * @param {{shouldIncludeToken?: Function|null}} [options]
 * @returns {boolean} Whether tile or Level artwork coverage was handled.
 * @private
 */
function _repaintLevelTokenMaskInto(outRT, { shouldIncludeToken = null } = {}) {
  const includeOffscreen = !!getMaskRenderTextureWorldAtlas(outRT);
  const covers = getCanvasLevel() ? fxmGetPrimaryLevelTextureMeshes() : [];
  const tiles = getTileMaskCandidates({ includeOffscreen }).filter(tileCandidateHasRenderableLiveMesh);
  if (!covers.length && !tiles.length) return false;
  const entries = [];
  for (const token of collectBelowTokenMaskTokens()) {
    if (shouldIncludeToken && !shouldIncludeToken(token)) continue;
    if (!token?.mesh || !_tokenParticipatesInBelowTokenMask(token)) continue;
    if (!includeOffscreen && !_tokenIntersectsViewportForMask(token)) continue;
    entries.push({ object: token.mesh, token });
  }
  for (const candidate of tiles) entries.push({ object: _getTileMaskCandidateMesh(candidate), tile: candidate });
  for (const object of covers) {
    if (!_displayObjectHasVisiblePixels(object) || !object.texture?.baseTexture?.valid) continue;
    if (!includeOffscreen && !_displayObjectIntersectsViewportForMask(object)) continue;
    entries.push({ object });
  }
  entries.sort((a, b) => _compareTokenMaskObjects(a.object, b.object));
  const batch = _supportsLevelCoverBatchTarget(outRT)
    ? {
        outRT,
        container: (_tmpOrderedTokenMaskContainer ??= new PIXI.Container()),
        tokens: [],
        covers: 0,
        clear: true,
        /** Eligibility remains valid only before rendering and without custom selection callbacks. */
        eligibilityReusable: !shouldIncludeToken,
      }
    : null;
  if (batch) batch.container.roundPixels = false;
  else clearTileMaskRenderTexture(outRT);
  let painted = false;
  let group = [];
  const pendingCovers = [];
  const pendingTiles = [];
  const paintedBounds = [];
  const eraseCovers = () => {
    if (pendingTiles.length) {
      if (batch) _flushOrderedTokenMaskBatch(batch);
      _eraseTokenTileCovers(outRT, pendingTiles);
      pendingTiles.length = 0;
    }
    if (!pendingCovers.length) return;
    if (_renderLevelCoverProxies(outRT, pendingCovers, PIXI.BLEND_MODES.ERASE, false, batch)) {
      pendingCovers.length = 0;
      return;
    }
    if (batch) _flushOrderedTokenMaskBatch(batch);

    _tmpTokenLevelCoverRT = _ensureScratchRTLike(_tmpTokenLevelCoverRT, outRT);
    copyMaskRenderTextureMetadata(outRT, _tmpTokenLevelCoverRT);
    clearTileMaskRenderTexture(_tmpTokenLevelCoverRT);
    let rendered = false;
    for (const object of pendingCovers) {
      if (_renderUpperLevelSurfaceCoverageIntoRT(object, _tmpTokenLevelCoverRT)) {
        rendered = true;
      }
    }
    pendingCovers.length = 0;
    if (!rendered) return;
    const sprite = (_tmpTokenLevelEraseSprite ??= new PIXI.Sprite(PIXI.Texture.EMPTY));
    sprite.texture = _tmpTokenLevelCoverRT;
    sprite.position.set(0, 0);
    sprite.width = outRT.width;
    sprite.height = outRT.height;
    sprite.alpha = 1;
    sprite.blendMode = PIXI.BLEND_MODES.ERASE;
    try {
      renderTexturePass(canvas.app.renderer, sprite, {
        renderTexture: outRT,
        clear: false,
        skipUpdateTransform: false,
      });
    } finally {
      sprite.texture = PIXI.Texture.EMPTY;
    }
  };
  try {
    for (const { object, token, tile } of entries) {
      if (token) {
        eraseCovers();
        group.push(token);
        paintedBounds.push(object.canvasBounds ?? token.bounds);
        continue;
      }
      if (group.length) {
        _paintLevelTokenMaskGroup(outRT, group, batch);
        group = [];
        painted = true;
      }
      if (!painted) continue;
      const coverBounds = object.canvasBounds ?? tile?.tile?.bounds;
      if (coverBounds?.intersects && !paintedBounds.some((bounds) => !bounds || coverBounds.intersects(bounds)))
        continue;
      if (tile) pendingTiles.push(tile);
      else pendingCovers.push(object);
    }
    eraseCovers();
    if (group.length) _paintLevelTokenMaskGroup(outRT, group, batch);
    if (batch) _flushOrderedTokenMaskBatch(batch);
    return true;
  } finally {
    if (batch) _releaseOrderedTokenMaskBatch(batch);
  }
}

/** Release scratch resources used for Level-aware token and live tile coverage. */
export function clearTokenLevelMaskResources() {
  _tileSpriteContent?.clear();
  _tileCoverageSignatureCache = new WeakMap();
  _tokenCoverageSignatureCache = new WeakMap();
  _coverageTransformKeyCache = new WeakMap();
  _tokenTextureKeyCache = new WeakMap();
  _clearRegionMaskGeometryCache();
  _tmpCutoutMaskPass?.destroy();
  _tmpCutoutMaskPass = null;
  _tmpLiveTileMaskBatch?.destroy();
  _tmpLiveTileMaskBatch = null;
  _tmpDynamicRingMaskBatch?.destroy();
  _tmpDynamicRingMaskBatch = null;
  _tmpTileWeatherRevealPass?.destroy();
  _tmpTileWeatherRevealPass = null;
  _tmpTileWeatherRevealFilter?.destroy();
  _tmpTileWeatherRevealFilter = null;
  _tmpTileWeatherRevealSprite?.destroy();
  _tmpTileWeatherRevealSprite = null;
  _tmpTileWeatherRevealSolidRT?.destroy(true);
  _tmpTileWeatherRevealSolidRT = null;
  _tmpTileWeatherRevealVisibleRT?.destroy(true);
  _tmpTileWeatherRevealVisibleRT = null;
  _tmpTokenLevelCoverContainer?.destroy();
  _tmpTokenLevelCoverContainer = null;
  for (const sprite of _tmpTokenLevelCoverSprites) sprite.destroy();
  _tmpTokenLevelCoverSprites.length = 0;
  _tmpOrderedTokenMaskContainer?.destroy();
  _tmpOrderedTokenMaskContainer = null;
  for (const sprite of _tmpOrderedTokenCoverSprites) sprite.destroy();
  _tmpOrderedTokenCoverSprites.length = 0;
  _tmpUpperLevelCoveragePass?.destroy();
  _tmpUpperLevelCoveragePass = null;
  _tmpTokenLevelEraseSprite?.destroy();
  _tmpTokenLevelEraseSprite = null;
  _tmpTokenLevelCoverRT?.destroy(true);
  _tmpTokenLevelCoverRT = null;
  _tmpTokenLevelCutoutRT?.destroy(true);
  _tmpTokenLevelCutoutRT = null;
}

/**
 * Render a tiles-only silhouette into a given RT.
 *
 * @param {PIXI.RenderTexture} outRT
 * @param {{ mode?: "suppression"|"visible"|"solid"|"weatherReveal", eraseUpperCoverage?: boolean, restrictionKind?: "particles"|"filters"|"weather", tileIds?: Set<string>|null, tileSelection?: object|null, batchUnoccludedRadial?: boolean }} [opts] A selection must be freshly validated in the same synchronous scope without intervening source synchronization or rendering.
 */
export function repaintTilesMaskInto(
  outRT,
  {
    mode = "suppression",
    includeBackground = false,
    shouldIncludeTile = null,
    tileIds = null,
    eraseUpperCoverage = true,
    restrictionKind = "weather",
    tileSelection = null,
    batchUnoccludedRadial = false,
  } = {},
) {
  if (mode === "suppression") mode = "visible";
  const r = canvas?.app?.renderer;
  if (!r || !outRT) return;

  const resolvedRestrictionKind =
    restrictionKind === "particles" || restrictionKind === "filters" ? restrictionKind : "weather";

  _markTileCoverageRT(outRT);
  const worldAtlas = getMaskRenderTextureWorldAtlas(outRT);

  const combineTilePredicate = (...predicates) => {
    const list = predicates.filter((predicate) => typeof predicate === "function");
    if (!list.length) return null;
    return (tile) => list.every((predicate) => predicate(tile));
  };

  const renderVisibleTileCoverageIntoRT = (renderTexture, predicate, { clear = true, candidates = null } = {}) => {
    candidates ??= getTileMaskCandidates({
      includeBackground,
      shouldIncludeTile: predicate,
      includeOffscreen: !!worldAtlas,
      tileIds,
    });
    const explicitRadialCandidates = candidates.filter(
      (candidate) => tileHasRadialOcclusionMode(candidate) && !tileHasNonRadialSpatialOcclusionMode(candidate),
    );
    const explicitRadialSet = new Set(explicitRadialCandidates);
    const standardCandidates = candidates.filter((candidate) => !explicitRadialSet.has(candidate));

    const renderedLive = renderLiveTileMeshesIntoRT(renderTexture, {
      candidates: standardCandidates,
      clear,
      restrictionKind: resolvedRestrictionKind,
      mode: "visible",
    });
    const fallbackCandidates = standardCandidates.filter((candidate) => !tileCandidateHasRenderableLiveMesh(candidate));
    const renderedFallback = fallbackCandidates.length
      ? renderTileSpritesIntoRT(
          renderTexture,
          collectTileAlphaSpritesFromCandidates(fallbackCandidates, {
            mode: "visible",
            restrictionKind: resolvedRestrictionKind,
          }),
          { clear: clear && !renderedLive },
        )
      : false;
    const renderedStandard = renderedLive || renderedFallback;
    const renderedRadial = explicitRadialCandidates.length
      ? renderRadialVisibleTilesIntoRT(renderTexture, explicitRadialCandidates, {
          clear: clear && !renderedStandard,
          restrictionKind: resolvedRestrictionKind,
          batchUnoccludedRadial,
        })
      : false;

    if (!renderedStandard && !renderedRadial && clear) clearTileMaskRenderTexture(renderTexture);
    return renderedStandard || renderedRadial;
  };

  const weatherRestrictedOnly = (tile) => tileRestrictsWeatherForMask(tile, resolvedRestrictionKind);

  if (mode === "visible") {
    const candidates =
      !shouldIncludeTile &&
      !tileIds &&
      tileSelection?.includeOffscreen === !!worldAtlas &&
      Array.isArray(tileSelection.candidates)
        ? tileSelection.candidates
        : null;
    renderVisibleTileCoverageIntoRT(outRT, shouldIncludeTile, { clear: true, candidates });
    if (eraseUpperCoverage) _eraseUnrevealedUpperLevelCoverageFromMask(outRT);
    return;
  }

  if (mode === "weatherReveal") {
    const revealPredicate = combineTilePredicate(shouldIncludeTile, weatherRestrictedOnly);
    const revealCandidates = getTileMaskCandidates({
      includeBackground,
      shouldIncludeTile: revealPredicate,
      includeOffscreen: !!worldAtlas,
      tileIds,
    });
    if (!revealCandidates.length) {
      clearTileMaskRenderTexture(outRT);
      return;
    }

    _tmpTileWeatherRevealSolidRT = _ensureScratchRTLike(_tmpTileWeatherRevealSolidRT, outRT);
    _tmpTileWeatherRevealVisibleRT = _ensureScratchRTLike(_tmpTileWeatherRevealVisibleRT, outRT);
    const solidRT = copyMaskRenderTextureMetadata(outRT, _tmpTileWeatherRevealSolidRT);
    const visibleRT = copyMaskRenderTextureMetadata(outRT, _tmpTileWeatherRevealVisibleRT);
    if (!solidRT || !visibleRT) {
      clearTileMaskRenderTexture(outRT);
      return;
    }

    renderTileSpritesIntoRT(
      solidRT,
      collectTileAlphaSpritesFromCandidates(revealCandidates, {
        mode: "solid",
        restrictionKind: resolvedRestrictionKind,
      }),
      { clear: true },
    );
    renderVisibleTileCoverageIntoRT(visibleRT, null, { candidates: revealCandidates });
    renderTileWeatherRevealDifference(outRT, solidRT, visibleRT);
    return;
  }

  const candidates = getTileMaskCandidates({
    includeBackground,
    shouldIncludeTile,
    includeOffscreen: !!worldAtlas,
    tileIds,
  });
  renderTileSpritesIntoRT(
    outRT,
    collectTileAlphaSpritesFromCandidates(candidates, { mode, restrictionKind: resolvedRestrictionKind }),
    { clear: true },
  );
  if (eraseUpperCoverage) _eraseUnrevealedUpperLevelCoverageFromMask(outRT);
}

/**
 * Return a non-null texture suitable for sprite masks. Falls back to {@link PIXI.Texture.WHITE} when the input is null, destroyed, or missing required metadata (for example, a missing {@code orig} after texture destruction).
 *
 * @param {PIXI.Texture|PIXI.RenderTexture|null} tex
 * @returns {PIXI.Texture|PIXI.RenderTexture}
 */
export function safeMaskTexture(tex) {
  try {
    if (!tex) return PIXI.Texture.WHITE;
    if (tex.destroyed) return PIXI.Texture.WHITE;
    if (tex.baseTexture?.destroyed) return PIXI.Texture.WHITE;
    if (!tex.orig) return PIXI.Texture.WHITE;
    return tex;
  } catch {
    return PIXI.Texture.WHITE;
  }
}

/** Reset dependent lookups before repainting changed below-object coverage. */
export function invalidateBelowObjectCoverageCaches() {
  invalidateUpperLevelCoverageCache();
  _tileOccludedTokensFrameKey = null;
  _tileOccludedTokensFrameValue = null;
}

export function invalidateUpperLevelCoverageCache() {
  _tmpUpperLevelCoverageCacheKey = null;
  _tmpUpperLevelCoverageCacheValue = undefined;
}

/**
 * Render a hard-edged binary region mask into a render texture.
 *
 * @param {PIXI.RenderTexture} rt
 * @param {PlaceableObject} region
 * @param {PIXI.Matrix} stageMatrix
 * @param {boolean} [recordBounds=false]
 * @returns {void}
 * @private
 */
function _renderBinaryRegionMaskRT(rt, region, stageMatrix, recordBounds = false) {
  const r = canvas?.app?.renderer;
  if (!r || !rt) return;

  const { solids: solidsGfx, holes: holesGfx, hasHoles } = _getRegionMaskGeometry(region);

  solidsGfx.transform.setFromMatrix(stageMatrix);
  holesGfx.transform.setFromMatrix(stageMatrix);

  /** Restore mask blend modes after any shared-path fallback. */
  solidsGfx.blendMode = PIXI.BLEND_MODES.NORMAL;
  holesGfx.blendMode = PIXI.BLEND_MODES.ERASE;

  renderTexturePass(r, solidsGfx, { renderTexture: rt, clear: true });

  if (hasHoles) {
    renderTexturePass(r, holesGfx, { renderTexture: rt, clear: false });
  }
  if (recordBounds) {
    rt.__fxmRegionMaskBounds = solidsGfx.getBounds(true, rt.__fxmRegionMaskBounds ?? new PIXI.Rectangle());
  }
}

/**
 * Render hard scene suppression directly when the Region has no holes.
 *
 * @param {PIXI.RenderTexture} rt
 * @param {object[]} shapes
 * @param {PIXI.Matrix} stageMatrix
 * @returns {boolean}
 * @private
 */
function _renderSceneSuppressionHardRegionDirect(rt, shapes, stageMatrix) {
  const r = canvas?.app?.renderer;
  if (!r || !rt || !Array.isArray(shapes) || !shapes.length) return false;

  const { solids: solidsGfx, holes: holesGfx } = _getRegionMaskGfx();
  solidsGfx.clear();
  holesGfx.clear();
  solidsGfx.transform.setFromMatrix(stageMatrix);

  solidsGfx.beginFill(0xffffff, 1.0);
  for (const shape of shapes) {
    if (!shape?.hole) traceRegionShapePIXI(solidsGfx, shape);
  }
  solidsGfx.endFill();
  solidsGfx.blendMode = PIXI.BLEND_MODES.ERASE;

  try {
    renderTexturePass(r, solidsGfx, { renderTexture: rt, clear: false });
    return true;
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  } finally {
    solidsGfx.blendMode = PIXI.BLEND_MODES.NORMAL;
  }
}

/**
 * Compute the inward edge fade width for a region in CSS pixels.
 *
 * @param {PlaceableObject} region
 * @param {PIXI.Matrix} stageMatrix
 * @param {number} edgeFadePercent
 * @param {number} featherPx
 * @returns {number}
 * @private
 */
function _computeRegionFadeCssPx(region, stageMatrix, edgeFadePercent, featherPx) {
  const pct = Math.min(Math.max(Number(edgeFadePercent) || 0, 0), 1);
  let fadeCssPx = Math.max(0, Number(featherPx) || 0);

  if (pct > 0) {
    const inradWorld = estimateRegionInradius(region);
    if (Number.isFinite(inradWorld) && inradWorld > 0) {
      let worldPerCss = 1;
      try {
        const cssToWorld = stageMatrix.clone().invert();
        worldPerCss = 0.5 * (Math.hypot(cssToWorld.a, cssToWorld.b) + Math.hypot(cssToWorld.c, cssToWorld.d));
        if (!Number.isFinite(worldPerCss) || worldPerCss <= 1e-6) worldPerCss = 1;
      } catch {
        worldPerCss = 1;
      }
      const inradCss = inradWorld / Math.max(worldPerCss, 1e-6);
      fadeCssPx = Math.max(fadeCssPx, pct * inradCss);
    }
  }

  return fadeCssPx;
}

/**
 * Compute the CSS-space bounds needed to bake a soft suppression mask.
 *
 * The bounds are expanded by the fade width so the inward ramp still has access to transparent pixels outside the region when the region boundary reaches the viewport edge.
 *
 * @param {PlaceableObject} region
 * @param {PIXI.Matrix} stageMatrix
 * @param {number} viewportWidth
 * @param {number} viewportHeight
 * @param {number} padCss
 * @returns {{ x:number, y:number, width:number, height:number }|null}
 * @private
 */
function _computeRegionSoftMaskBounds(region, stageMatrix, viewportWidth, viewportHeight, padCss) {
  const worldBounds = regionWorldBoundsAligned(region);
  if (!worldBounds) return null;

  const pts = [
    { x: worldBounds.minX, y: worldBounds.minY },
    { x: worldBounds.maxX, y: worldBounds.minY },
    { x: worldBounds.maxX, y: worldBounds.maxY },
    { x: worldBounds.minX, y: worldBounds.maxY },
  ];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const tmp = new PIXI.Point();
  for (const pt of pts) {
    stageMatrix.apply(pt, tmp);
    minX = Math.min(minX, tmp.x);
    minY = Math.min(minY, tmp.y);
    maxX = Math.max(maxX, tmp.x);
    maxY = Math.max(maxY, tmp.y);
  }

  if (![minX, minY, maxX, maxY].every(Number.isFinite)) return null;

  const aaPad = 2;
  const grow = Math.max(aaPad, Math.ceil(padCss) + aaPad);

  const clipMinX = Math.floor(-grow);
  const clipMinY = Math.floor(-grow);
  const clipMaxX = Math.ceil(viewportWidth + grow);
  const clipMaxY = Math.ceil(viewportHeight + grow);

  const x0 = Math.max(clipMinX, Math.floor(minX - grow));
  const y0 = Math.max(clipMinY, Math.floor(minY - grow));
  const x1 = Math.min(clipMaxX, Math.ceil(maxX + grow));
  const y1 = Math.min(clipMaxY, Math.ceil(maxY + grow));

  if (!(x1 > x0 && y1 > y0)) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/**
 * Create a canvas element for temporary region-mask rasterization.
 *
 * @param {number} width
 * @param {number} height
 * @returns {HTMLCanvasElement|null}
 * @private
 */
function _createRegionMaskCanvas(width, height) {
  const doc = globalThis.document;
  if (!doc?.createElement) return null;
  const canvasEl = doc.createElement("canvas");
  canvasEl.width = Math.max(1, Math.ceil(Number(width) || 1));
  canvasEl.height = Math.max(1, Math.ceil(Number(height) || 1));
  return canvasEl;
}

/**
 * Rasterize a region into a binary local-space canvas.
 *
 * @param {PlaceableObject} region
 * @param {{ x:number, y:number, width:number, height:number }} bounds
 * @param {PIXI.Matrix} stageMatrix
 * @param {number} resolution
 * @returns {HTMLCanvasElement|null}
 * @private
 */
function _rasterizeRegionBinaryCanvas(region, bounds, stageMatrix, resolution) {
  const canvasEl = _createRegionMaskCanvas(bounds.width * resolution, bounds.height * resolution);
  if (!canvasEl) return null;

  const ctx = canvasEl.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
  ctx.setTransform(
    stageMatrix.a * resolution,
    stageMatrix.b * resolution,
    stageMatrix.c * resolution,
    stageMatrix.d * resolution,
    (stageMatrix.tx - bounds.x) * resolution,
    (stageMatrix.ty - bounds.y) * resolution,
  );
  ctx.imageSmoothingEnabled = false;

  const shapes = regionMaskTraceShapes(region);

  ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = "#ffffff";
  for (const s of shapes) {
    if (s?.hole) continue;
    ctx.beginPath();
    traceRegionShapePath2D(ctx, s);
    ctx.fill();
  }

  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = "#ffffff";
  for (const s of shapes) {
    if (!s?.hole) continue;
    ctx.beginPath();
    traceRegionShapePath2D(ctx, s);
    ctx.fill();
  }

  return canvasEl;
}

/**
 * Run an exact one-dimensional squared Euclidean distance transform.
 *
 * @param {Float32Array} f
 * @param {number} n
 * @param {Float32Array} d
 * @param {Int32Array} v
 * @param {Float32Array} z
 * @returns {void}
 * @private
 */
function _edt1dExact(f, n, d, v, z) {
  const INF = 1e20;
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;

  for (let q = 1; q < n; q++) {
    let p = v[k];
    let s = (f[q] + q * q - (f[p] + p * p)) / (2 * (q - p));

    while (k > 0 && s <= z[k]) {
      k--;
      p = v[k];
      s = (f[q] + q * q - (f[p] + p * p)) / (2 * (q - p));
    }

    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }

  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const p = v[k];
    const dx = q - p;
    d[q] = dx * dx + f[p];
  }
}

/**
 * Compute the exact squared distance from every pixel to the nearest matching feature pixel.
 *
 * @param {Uint8Array} mask
 * @param {number} width
 * @param {number} height
 * @param {number} featureValue
 * @returns {Float32Array}
 * @private
 */
function _edt2dFromBinaryMask(mask, width, height, featureValue) {
  const W = Math.max(1, width | 0);
  const H = Math.max(1, height | 0);
  const INF = 1e20;
  const n = W * H;

  const maxN = Math.max(W, H);
  const f = new Float32Array(maxN);
  const d = new Float32Array(maxN);
  const v = new Int32Array(maxN);
  const z = new Float32Array(maxN + 1);
  const tmp = new Float32Array(n);

  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) f[x] = mask[row + x] === featureValue ? 0 : INF;
    _edt1dExact(f, W, d, v, z);
    for (let x = 0; x < W; x++) tmp[row + x] = d[x];
  }

  const out = new Float32Array(n);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) f[y] = tmp[y * W + x];
    _edt1dExact(f, H, d, v, z);
    for (let y = 0; y < H; y++) out[y * W + x] = d[y];
  }

  return out;
}

/**
 * Convert a binary region canvas into an inward-faded alpha mask.
 *
 * Alpha is derived from the exact distance to the nearest transparent pixel, so solids fade inward from their outer edge and holes apply the same fade along their boundary.
 *
 * @param {HTMLCanvasElement} binaryCanvas
 * @param {number} fadePx
 * @returns {HTMLCanvasElement|null}
 * @private
 */
function _bakeInwardFadeCanvas(binaryCanvas, fadePx) {
  const W = Math.max(1, binaryCanvas?.width | 0);
  const H = Math.max(1, binaryCanvas?.height | 0);
  if (!(W > 0 && H > 0)) return null;

  const ctx = binaryCanvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  const img = ctx.getImageData(0, 0, W, H);
  const src = img.data;
  const mask = new Uint8Array(W * H);

  let hasInside = false;
  for (let i = 0, p = 0; i < src.length; i += 4, p++) {
    const inside = src[i + 3] >= 128 ? 1 : 0;
    mask[p] = inside;
    hasInside ||= inside === 1;
  }

  if (!hasInside) {
    ctx.clearRect(0, 0, W, H);
    return binaryCanvas;
  }

  const fade = Math.max(1e-6, Number(fadePx) || 0);
  const distSq = _edt2dFromBinaryMask(mask, W, H, 0);
  const out = ctx.createImageData(W, H);

  for (let p = 0, i = 0; p < mask.length; p++, i += 4) {
    if (!mask[p]) continue;
    const edgeDist = Math.max(0, Math.sqrt(distSq[p]) - 0.5);
    const alpha = Math.max(0, Math.min(1, edgeDist / fade));
    const v = Math.round(alpha * 255);
    out.data[i + 0] = v;
    out.data[i + 1] = v;
    out.data[i + 2] = v;
    out.data[i + 3] = v;
  }

  ctx.clearRect(0, 0, W, H);
  ctx.putImageData(out, 0, 0);
  return binaryCanvas;
}

/**
 * Render a soft region mask using a locally baked distance field instead of a viewport blur pass.
 *
 * @param {PIXI.RenderTexture} rt
 * @param {PlaceableObject} region
 * @param {PIXI.Matrix} stageMatrix
 * @param {{ viewportWidth:number, viewportHeight:number, resolution:number, fadeCssPx:number }} options
 * @returns {boolean}
 * @private
 */
function _renderSoftRegionMaskRT(rt, region, stageMatrix, { viewportWidth, viewportHeight, resolution, fadeCssPx }) {
  const r = canvas?.app?.renderer;
  if (!r || !rt || !(fadeCssPx > 0)) return false;

  const bounds = _computeRegionSoftMaskBounds(region, stageMatrix, viewportWidth, viewportHeight, fadeCssPx);
  if (!bounds) return _clearSceneAllowOverlayRT(rt);

  const softRes = safeMaskResolutionForCssArea(bounds.width, bounds.height, Number(resolution) || 1);
  const binaryCanvas = _rasterizeRegionBinaryCanvas(region, bounds, stageMatrix, softRes);
  if (!binaryCanvas) return false;

  const alphaCanvas = _bakeInwardFadeCanvas(binaryCanvas, fadeCssPx * softRes);
  if (!alphaCanvas) return false;

  let texture = null;
  const spr = (_tmpRegionCanvasSprite ??= new PIXI.Sprite());
  try {
    const base = PIXI.BaseTexture.from(alphaCanvas, {
      scaleMode: PIXI.SCALE_MODES.LINEAR,
      mipmap: PIXI.MIPMAP_MODES.OFF,
      alphaMode: PIXI.ALPHA_MODES.NO_PREMULTIPLIED,
    });
    texture = new PIXI.Texture(base);

    spr.texture = texture;
    spr.blendMode = PIXI.BLEND_MODES.NORMAL;
    spr.alpha = 1;
    spr.position.set(bounds.x, bounds.y);
    spr.scale.set(1, 1);
    spr.rotation = 0;
    spr.roundPixels = false;
    spr.width = bounds.width;
    spr.height = bounds.height;
    spr.filters = null;

    renderTexturePass(r, spr, { renderTexture: rt, clear: true });
    return true;
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  } finally {
    spr.texture = PIXI.Texture.EMPTY;
    try {
      texture?.destroy(true);
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
  }
}

/**
 * Estimate the average CSS-pixel scale of the current stage matrix.
 *
 * @param {PIXI.Matrix} stageMatrix
 * @returns {number}
 * @private
 */
function _averageStageCssScale(stageMatrix) {
  const sx = Math.hypot(stageMatrix?.a ?? 1, stageMatrix?.b ?? 0);
  const sy = Math.hypot(stageMatrix?.c ?? 0, stageMatrix?.d ?? 1);
  const scale = 0.5 * (sx + sy);
  return Number.isFinite(scale) && scale > 1e-6 ? scale : 1;
}

/**
 * Compute the inward fade width for a region in world units.
 *
 * @param {PlaceableObject} region
 * @param {PIXI.Matrix} stageMatrix
 * @param {number} edgeFadePercent
 * @param {number} featherPx
 * @returns {number}
 * @private
 */
function _computeRegionFadeWorld(region, stageMatrix, edgeFadePercent, featherPx = 0) {
  const pct = Math.min(Math.max(Number(edgeFadePercent) || 0, 0), 1);
  let fadeWorld = 0;

  if (pct > 0) {
    const inradWorld = estimateRegionInradius(region);
    if (Number.isFinite(inradWorld) && inradWorld > 0) fadeWorld = Math.max(fadeWorld, pct * inradWorld);
  }

  const featherCss = Math.max(0, Number(featherPx) || 0);
  if (featherCss > 0) {
    const cssPerWorld = _averageStageCssScale(stageMatrix);
    fadeWorld = Math.max(fadeWorld, featherCss / Math.max(cssPerWorld, 1e-6));
  }

  return fadeWorld;
}

/**
 * Rasterize a region into a binary world-space canvas at a chosen pixel density.
 *
 * @param {PlaceableObject} region
 * @param {{ x:number, y:number, width:number, height:number }} boundsWorld
 * @param {number} pixelsPerWorld
 * @returns {HTMLCanvasElement|null}
 * @private
 */
function _rasterizeRegionBinaryCanvasWorld(region, boundsWorld, pixelsPerWorld) {
  const canvasEl = _createRegionMaskCanvas(boundsWorld.width * pixelsPerWorld, boundsWorld.height * pixelsPerWorld);
  if (!canvasEl) return null;

  const ctx = canvasEl.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
  ctx.setTransform(
    pixelsPerWorld,
    0,
    0,
    pixelsPerWorld,
    -boundsWorld.x * pixelsPerWorld,
    -boundsWorld.y * pixelsPerWorld,
  );
  ctx.imageSmoothingEnabled = false;

  const shapes = regionMaskTraceShapes(region);

  ctx.globalCompositeOperation = "source-over";
  ctx.fillStyle = "#ffffff";
  for (const s of shapes) {
    if (s?.hole) continue;
    ctx.beginPath();
    traceRegionShapePath2D(ctx, s);
    ctx.fill();
  }

  ctx.globalCompositeOperation = "destination-out";
  for (const s of shapes) {
    if (!s?.hole) continue;
    ctx.beginPath();
    traceRegionShapePath2D(ctx, s);
    ctx.fill();
  }

  return canvasEl;
}

/**
 * Destroy a cached scene-suppression soft-mask entry.
 *
 * @param {{ texture?: PIXI.Texture|null }|null} entry
 * @returns {void}
 * @private
 */
function _destroySceneSuppressionSoftCacheEntry(entry) {
  if (!entry) return;
  try {
    entry.texture?.destroy(true);
  } catch (err) {
    logger.debug("FXMaster:", err);
  }
}

/**
 * Prune stale or excess scene-suppression soft-mask cache entries.
 *
 * @param {string|null} sceneId
 * @param {number} [maxEntries=48]
 * @returns {void}
 * @private
 */
function _trimSceneSuppressionSoftCache(sceneId, maxEntries = 48) {
  for (const [key, entry] of _sceneSuppressionSoftCache) {
    if (sceneId && entry?.sceneId === sceneId) continue;
    _destroySceneSuppressionSoftCacheEntry(entry);
    _sceneSuppressionSoftCache.delete(key);
  }

  if (_sceneSuppressionSoftCache.size <= maxEntries) return;

  const victims = [..._sceneSuppressionSoftCache.entries()]
    .sort((a, b) => (a[1]?.lastUsed ?? 0) - (b[1]?.lastUsed ?? 0))
    .slice(0, Math.max(0, _sceneSuppressionSoftCache.size - maxEntries));

  for (const [key, entry] of victims) {
    _destroySceneSuppressionSoftCacheEntry(entry);
    _sceneSuppressionSoftCache.delete(key);
  }
}

/**
 * Clear all cached scene-suppression soft masks.
 *
 * @returns {void}
 */
export function clearSceneSuppressionSoftMaskCache() {
  _preservedObjectCacheKeys = new WeakMap();
  _clearRegionMaskGeometryCache();
  _sceneObjectCaptureBatch?.destroy();
  _sceneObjectCaptureBatch = null;
  _sceneAllowClipPass?.destroy();
  _sceneAllowSurfacePass?.destroy();
  _sceneAllowClipPass = null;
  _sceneAllowSurfacePass = null;
  for (const entry of _sceneSuppressionSoftCache.values()) _destroySceneSuppressionSoftCacheEntry(entry);
  _sceneSuppressionSoftCache.clear();
  _sceneSuppressionSoftCacheTick = 0;
}

/**
 * Retrieve or build a cached world-space soft suppression mask for a region.
 *
 * The cache is camera-independent, so pan and zoom reuse the same baked mask and only re-render the sprite with the updated stage transform. Rebuilds occur when the region geometry or edge-fade setting changes.
 *
 * @param {PlaceableObject} region
 * @param {PIXI.Matrix} stageMatrix
 * @param {number} edgeFadePercent
 * @returns {{ texture: PIXI.Texture, boundsWorld: { x:number, y:number, width:number, height:number }, pixelsPerWorld: number }|null}
 * @private
 */
function _getSceneSuppressionSoftMaskEntry(region, stageMatrix, edgeFadePercent) {
  const sceneId = canvas?.scene?.id ?? null;
  const regionId = region?.document?.id ?? region?.id ?? null;
  if (!sceneId || !regionId) return null;

  /**
   * Use camera-independent world bounds for the cached soft mask. CSS-aligned bounds track the snapped viewport and would invalidate the cache on every pan or zoom, forcing a full distance-field rebake whenever the camera moves.
   */
  const worldBounds = regionWorldBounds(region);
  if (!worldBounds) return null;

  const fadeWorld = _computeRegionFadeWorld(region, stageMatrix, edgeFadePercent, 0);
  if (!(fadeWorld > 0)) return null;

  const roughWidth = worldBounds.maxX - worldBounds.minX + fadeWorld * 2;
  const roughHeight = worldBounds.maxY - worldBounds.minY + fadeWorld * 2;
  if (!(roughWidth > 0 && roughHeight > 0)) return null;

  /** Reserve two transparent border texels per side and allow for integer canvas dimensions. */
  const margin = 5;
  const maxEdge = Math.min(SCENE_SUPPRESSION_SOFT_MAX_TEXTURE_SPAN, getRendererMaxTextureSize());
  if (!Number.isFinite(roughWidth) || !Number.isFinite(roughHeight) || maxEdge <= margin) return null;
  let targetPixelsPerWorld = Math.min(
    SCENE_SUPPRESSION_SOFT_MAX_PIXELS_PER_WORLD,
    (maxEdge - margin) / Math.max(roughWidth, roughHeight),
  );

  /** Solve (width × density + margin) × (height × density + margin) against the pixel budget. */
  if (
    (roughWidth * targetPixelsPerWorld + margin) * (roughHeight * targetPixelsPerWorld + margin) >
    SCENE_SUPPRESSION_SOFT_MAX_TEXTURE_AREA
  ) {
    const border = margin * (roughWidth + roughHeight);
    const available = SCENE_SUPPRESSION_SOFT_MAX_TEXTURE_AREA - margin * margin;
    targetPixelsPerWorld =
      (2 * available) / (border + Math.sqrt(border * border + 4 * roughWidth * roughHeight * available));
  }
  if (!(targetPixelsPerWorld > 0)) return null;
  const aaPadWorld = 2 / targetPixelsPerWorld;
  const boundsWorld = {
    x: worldBounds.minX - fadeWorld - aaPadWorld,
    y: worldBounds.minY - fadeWorld - aaPadWorld,
    width: roughWidth + 2 * aaPadWorld,
    height: roughHeight + 2 * aaPadWorld,
  };

  const key = `${sceneId}:${regionId}:${Math.round(edgeFadePercent * 1000000)}`;
  const geometrySig = regionMaskGeometrySignature(region);
  const boundsSig = `${boundsWorld.x}|${boundsWorld.y}|${boundsWorld.width}|${boundsWorld.height}`;

  const cached = _sceneSuppressionSoftCache.get(key) ?? null;
  if (
    cached &&
    cached.geometrySig === geometrySig &&
    cached.boundsSig === boundsSig &&
    Math.abs((cached.fadeWorld ?? 0) - fadeWorld) <= 1e-6 &&
    Math.abs((cached.pixelsPerWorld ?? 0) - targetPixelsPerWorld) <= 1e-6
  ) {
    cached.lastUsed = ++_sceneSuppressionSoftCacheTick;
    return cached;
  }

  if (cached) {
    _destroySceneSuppressionSoftCacheEntry(cached);
    _sceneSuppressionSoftCache.delete(key);
  }

  const binaryCanvas = _rasterizeRegionBinaryCanvasWorld(region, boundsWorld, targetPixelsPerWorld);
  if (!binaryCanvas) return null;

  const alphaCanvas = _bakeInwardFadeCanvas(binaryCanvas, fadeWorld * targetPixelsPerWorld);
  if (!alphaCanvas) return null;

  let texture = null;
  try {
    const base = PIXI.BaseTexture.from(alphaCanvas, {
      scaleMode: PIXI.SCALE_MODES.LINEAR,
      mipmap: PIXI.MIPMAP_MODES.OFF,
      alphaMode: PIXI.ALPHA_MODES.NO_PREMULTIPLIED,
    });
    try {
      if (base?.resource && "autoUpdate" in base.resource) base.resource.autoUpdate = false;
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
    texture = new PIXI.Texture(base);
  } catch (err) {
    logger.debug("FXMaster:", err);
    try {
      texture?.destroy(true);
    } catch (e) {
      logger.debug("FXMaster:", e);
    }
    return null;
  }

  const entry = {
    sceneId,
    regionId,
    geometrySig,
    boundsSig,
    fadeWorld,
    boundsWorld,
    pixelsPerWorld: targetPixelsPerWorld,
    texture,
    lastUsed: ++_sceneSuppressionSoftCacheTick,
  };

  _sceneSuppressionSoftCache.set(key, entry);
  _trimSceneSuppressionSoftCache(sceneId);
  return entry;
}

/**
 * Return cached world-space Region edge-fade mask data.
 * @param {PlaceableObject} region
 * @param {number} edgeFadePercent
 * @returns {{texture: PIXI.Texture, uvFromWorld: Float32Array, boundsWorld: {x:number,y:number,width:number,height:number}, pixelsPerWorld: number}|null}
 */
export function getRegionSoftMaskData(region, edgeFadePercent) {
  const fade = Math.min(Math.max(Number(edgeFadePercent) || 0, 0), 1);
  if (!(fade > 0)) return null;

  const entry = _getSceneSuppressionSoftMaskEntry(region, snappedStageMatrix(), fade);
  const texture = entry?.texture ?? null;
  if (!texture || texture.destroyed) return null;

  const bounds = entry.boundsWorld;
  const pixelsPerWorld = entry.pixelsPerWorld;
  const width = Math.max(1, Number(texture.width) || Number(texture.baseTexture?.width) || 1);
  const height = Math.max(1, Number(texture.height) || Number(texture.baseTexture?.height) || 1);
  const uvFromWorld =
    entry.uvFromWorld instanceof Float32Array && entry.uvFromWorld.length >= 9
      ? entry.uvFromWorld
      : new Float32Array([
          pixelsPerWorld / width,
          0,
          0,
          0,
          pixelsPerWorld / height,
          0,
          (-bounds.x * pixelsPerWorld) / width,
          (-bounds.y * pixelsPerWorld) / height,
          1,
        ]);
  entry.uvFromWorld = uvFromWorld;

  return { texture, uvFromWorld, boundsWorld: bounds, pixelsPerWorld };
}

/**
 * Ensure a reusable hard-suppression region mask matches the scene allow-mask render texture.
 *
 * @param {PIXI.RenderTexture} sceneAllowRT
 * @returns {PIXI.RenderTexture|null}
 * @private
 */
function _ensureSceneSuppressionHardMaskRT(sceneAllowRT) {
  if (!sceneAllowRT) return null;

  const width = Math.max(1, Number(sceneAllowRT.width) || 1);
  const height = Math.max(1, Number(sceneAllowRT.height) || 1);
  const resolution = sceneAllowRT.resolution || 1;
  const bad = !renderTextureMatches(_tmpSceneSuppressionHardMaskRT, width, height, resolution);

  if (!bad) return _tmpSceneSuppressionHardMaskRT;

  const oldRT = _tmpSceneSuppressionHardMaskRT ?? null;
  _tmpSceneSuppressionHardMaskRT = PIXI.RenderTexture.create({ width, height, resolution, multisample: 0 });
  try {
    _tmpSceneSuppressionHardMaskRT.baseTexture.scaleMode = PIXI.SCALE_MODES.LINEAR;
    _tmpSceneSuppressionHardMaskRT.baseTexture.mipmap = PIXI.MIPMAP_MODES.OFF;
  } catch (err) {
    logger.debug("FXMaster:", err);
  }
  _destroyTextureDeferred(oldRT);
  return _tmpSceneSuppressionHardMaskRT;
}

/**
 * Render a cached world-space soft suppression mask directly into a scene allow-mask RT.
 *
 * @param {PIXI.RenderTexture} rt
 * @param {PlaceableObject} region
 * @param {PIXI.Matrix} stageMatrix
 * @param {number} edgeFadePercent
 * @returns {boolean}
 * @private
 */
function _renderSceneSuppressionSoftMask(rt, region, stageMatrix, edgeFadePercent) {
  return _renderSceneSuppressionSoftMaskSprite(rt, region, stageMatrix, edgeFadePercent, {
    blendMode: PIXI.BLEND_MODES.ERASE,
    clear: false,
  });
}

/**
 * Render a cached world-space soft suppression mask sprite into a render texture.
 *
 * The scene allow-mask uses this with ERASE blending. Overlay-object correction uses the same cached soft mask with NORMAL blending as a clip texture, which keeps non-contiguous upper-Level suppression edges visually identical to the base Region suppression edge.
 *
 * @param {PIXI.RenderTexture} rt
 * @param {PlaceableObject} region
 * @param {PIXI.Matrix} stageMatrix
 * @param {number} edgeFadePercent
 * @param {{ blendMode?: number, clear?: boolean }} [options]
 * @returns {boolean}
 * @private
 */
function _renderSceneSuppressionSoftMaskSprite(
  rt,
  region,
  stageMatrix,
  edgeFadePercent,
  { blendMode = PIXI.BLEND_MODES.NORMAL, clear = false } = {},
) {
  const r = canvas?.app?.renderer;
  if (!r || !rt) return false;

  const entry = _getSceneSuppressionSoftMaskEntry(region, stageMatrix, edgeFadePercent);
  if (!entry?.texture) return false;

  const bounds = entry.boundsWorld;
  const ppw = entry.pixelsPerWorld;
  const matrix = new PIXI.Matrix(
    stageMatrix.a / ppw,
    stageMatrix.b / ppw,
    stageMatrix.c / ppw,
    stageMatrix.d / ppw,
    stageMatrix.a * bounds.x + stageMatrix.c * bounds.y + stageMatrix.tx,
    stageMatrix.b * bounds.x + stageMatrix.d * bounds.y + stageMatrix.ty,
  );

  const spr = (_tmpSceneSuppressionSprite ??= new PIXI.Sprite());
  spr.texture = entry.texture;
  spr.blendMode = blendMode;
  spr.alpha = 1;
  spr.roundPixels = false;
  spr.filters = null;
  spr.transform.setFromMatrix(matrix);

  try {
    renderTexturePass(r, spr, { renderTexture: rt, clear });
    return true;
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  } finally {
    spr.blendMode = PIXI.BLEND_MODES.NORMAL;
    spr.texture = PIXI.Texture.EMPTY;
  }
}

/**
 * Render a hard or soft Region clip into a reusable scene-allow overlay RT.
 *
 * @param {PIXI.RenderTexture} rt
 * @param {PlaceableObject} region
 * @param {PIXI.Matrix} stageMatrix
 * @param {number} [edgeFadePercent=0]
 * @returns {boolean}
 * @private
 */
function _renderSceneSuppressionClipMaskRT(rt, region, stageMatrix, edgeFadePercent = 0) {
  if (!rt || !region) return false;

  const fade = Math.min(Math.max(Number(edgeFadePercent) || 0, 0), 1);
  if (fade > 0) {
    if (!_clearSceneAllowOverlayRT(rt)) return false;
    if (
      _renderSceneSuppressionSoftMaskSprite(rt, region, stageMatrix, fade, {
        blendMode: PIXI.BLEND_MODES.NORMAL,
        clear: false,
      })
    )
      return true;
  }

  _renderBinaryRegionMaskRT(rt, region, stageMatrix);
  return true;
}

/**
 * Render a hard-edged suppression region into a scene allow-mask render texture.
 *
 * The region is first composed into an isolated binary mask, then erased from the scene allow mask. Shape holes remain transparent in the local mask instead of restoring pixels suppressed by another region.
 *
 * @param {PIXI.RenderTexture} rt
 * @param {PlaceableObject} region
 * @param {PIXI.Matrix} stageMatrix
 * @returns {void}
 * @private
 */
function _renderSceneSuppressionHardRegion(rt, region, stageMatrix) {
  const r = canvas?.app?.renderer;
  if (!r || !rt || !region) return;

  const shapes = regionMaskTraceShapes(region);
  const hasHoles = shapes.some((shape) => !!shape?.hole);
  const hasSolids = shapes.some((shape) => !shape?.hole);

  if (hasSolids && !hasHoles && _renderSceneSuppressionHardRegionDirect(rt, shapes, stageMatrix)) return;

  const maskRT = _ensureSceneSuppressionHardMaskRT(rt);
  if (!maskRT) return;

  _renderBinaryRegionMaskRT(maskRT, region, stageMatrix);

  const spr = (_tmpSceneSuppressionSprite ??= new PIXI.Sprite(PIXI.Texture.EMPTY));
  spr.texture = maskRT;
  spr.blendMode = PIXI.BLEND_MODES.ERASE;
  spr.alpha = 1;
  spr.roundPixels = false;
  spr.filters = null;
  spr.transform.setFromMatrix(new PIXI.Matrix());
  spr.position.set(0, 0);
  spr.scale.set(1, 1);
  spr.width = Math.max(1, Number(rt.width) || 1);
  spr.height = Math.max(1, Number(rt.height) || 1);

  try {
    renderTexturePass(r, spr, { renderTexture: rt, clear: false });
  } catch (err) {
    logger.debug("FXMaster:", err);
  } finally {
    spr.texture = PIXI.Texture.EMPTY;
  }
}

/**
 * Build a CSS-space alpha mask RenderTexture for a region. White = inside (allowed), transparent = outside (suppressed).
 * - Camera-aligned via `snappedStageMatrix()` to avoid seams.
 * - Renders solids first, then ERASEs holes.
 * - Uses the provided {@link RTPool} when available.
 *
 * @param {PlaceableObject} region
 * @param {object} [opts]
 * @param {RTPool} [opts.rtPool]
 * @param {PIXI.RenderTexture|null} [opts.reuseRT] - Existing render texture to repaint in-place when dimensions match.
 * @param {number} [opts.resolution]
 * @param {number} [opts.edgeFadePercent=0] - Inward edge fade percentage in [0..1].
 * @param {number} [opts.featherPx=0] - Inward edge feather width in CSS pixels.
 * @returns {PIXI.RenderTexture|null}
 */
export function buildRegionMaskRT(
  region,
  { rtPool, resolution, edgeFadePercent = 0, featherPx = 0, reuseRT = null } = {},
) {
  const r = canvas?.app?.renderer;
  if (!r) return null;

  const { cssW, cssH } = getCssViewportMetrics();
  const VW = Math.max(1, Number(cssW) || 1);
  const VH = Math.max(1, Number(cssH) || 1);

  const res = resolution ?? safeMaskResolutionForCssArea(VW, VH, 1);
  const canReuse = renderTextureMatches(reuseRT, VW, VH, res);

  const rt = canReuse
    ? reuseRT
    : rtPool
    ? rtPool.acquire(VW, VH, res)
    : PIXI.RenderTexture.create({ width: VW, height: VH, resolution: res });

  try {
    rt.baseTexture.scaleMode = PIXI.SCALE_MODES.LINEAR;
    rt.baseTexture.mipmap = PIXI.MIPMAP_MODES.OFF;
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  const stageMatrix = snappedStageMatrix();
  const fadeCssPx = _computeRegionFadeCssPx(region, stageMatrix, edgeFadePercent, featherPx);

  if (fadeCssPx > 0) {
    rt.__fxmRegionMaskBounds = null;
    try {
      if (
        _renderSoftRegionMaskRT(rt, region, stageMatrix, {
          viewportWidth: VW,
          viewportHeight: VH,
          resolution: res,
          fadeCssPx,
        })
      ) {
        return rt;
      }
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
  }

  _renderBinaryRegionMaskRT(rt, region, stageMatrix, true);
  return rt;
}

/**
 * Project a mask sprite into a container's local space.
 *
 * @param {PIXI.Container} container
 * @param {PIXI.Sprite} spr
 */
export function applyMaskSpriteTransform(container, spr) {
  const r = canvas?.app?.renderer;
  const res = r?.resolution || window.devicePixelRatio || 1;
  const worldAtlas = getMaskRenderTextureWorldAtlas(spr?.texture);
  const localToStage = stageLocalMatrixOf(container);

  if (worldAtlas) {
    const stageToLocal = localToStage.invert();
    const bounds = worldAtlas.bounds;
    const ppw = Math.max(1e-6, Number(worldAtlas.pixelsPerWorld) || 1);
    const worldToLocal = new PIXI.Matrix(
      stageToLocal.a / ppw,
      stageToLocal.b / ppw,
      stageToLocal.c / ppw,
      stageToLocal.d / ppw,
      stageToLocal.a * bounds.x + stageToLocal.c * bounds.y + stageToLocal.tx,
      stageToLocal.b * bounds.x + stageToLocal.d * bounds.y + stageToLocal.ty,
    );
    spr.transform.setFromMatrix(worldToLocal);
    spr.roundPixels = false;
    container.roundPixels = false;
    return;
  }

  const stageMatrix = snappedStageMatrix();
  const localToCss = new PIXI.Matrix(
    stageMatrix.a * localToStage.a + stageMatrix.c * localToStage.b,
    stageMatrix.b * localToStage.a + stageMatrix.d * localToStage.b,
    stageMatrix.a * localToStage.c + stageMatrix.c * localToStage.d,
    stageMatrix.b * localToStage.c + stageMatrix.d * localToStage.d,
    stageMatrix.a * localToStage.tx + stageMatrix.c * localToStage.ty + stageMatrix.tx,
    stageMatrix.b * localToStage.tx + stageMatrix.d * localToStage.ty + stageMatrix.ty,
  );

  const cssToLocal = localToCss.invert();
  cssToLocal.tx = Math.round(cssToLocal.tx * res) / res;
  cssToLocal.ty = Math.round(cssToLocal.ty * res) / res;
  spr.transform.setFromMatrix(cssToLocal);
  spr.roundPixels = false;
  container.roundPixels = false;
}

/**
 * Compute whether a region should be "passed through" by elevation + viewer-gating.
 *
 * @param {PlaceableObject} placeable
 * @param {{behaviorType:string, behaviorId?:string|null, behavior?:object|null}} options
 * @returns {boolean}
 */
export function computeRegionGatePass(placeable, { behaviorType, behaviorId = null, behavior = null } = {}) {
  const doc = placeable?.document;
  if (!doc) return true;

  const behaviors = Array.from(doc.behaviors ?? []).filter((b) => b.type === behaviorType && !b.disabled);
  if (!behavior && !behaviorId) {
    return (
      !behaviors.length ||
      behaviors.some((candidate) => computeRegionGatePass(placeable, { behaviorType, behavior: candidate }))
    );
  }
  const fxBeh = behavior ?? behaviors.find((candidate) => candidate.id === behaviorId);
  if (!fxBeh || fxBeh.disabled || fxBeh.type !== behaviorType) return false;

  const runtime = fxmReadRegionBehaviorRuntimeState(fxBeh, packageId, { snapshot: false });
  if (runtime.gmAlwaysVisible && game.user?.isGM) return true;

  const eventGate = runtime.eventGate ?? getEventGate(placeable, behaviorType);
  const { mode, latched } = eventGate;
  if ((mode === "enterExit" || mode === "enter") && !latched) return false;

  const gateMode = runtime.gateMode;
  if (gateMode !== "pov" && gateMode !== "targets") return true;
  const win = getRegionElevationWindow(doc);

  const tokenElevation = (t) => {
    const d = Number(t?.document?.elevation);
    if (Number.isFinite(d)) return d;
    const e = Number(t?.elevation);
    return Number.isFinite(e) ? e : NaN;
  };

  if (gateMode === "pov") {
    const selected = canvas.tokens?.controlled ?? [];
    if (!selected?.length) return false;
    if (!win) return true;
    for (const t of selected) {
      const elev = tokenElevation(t);
      if (Number.isFinite(elev) && inRangeElev(elev, win)) return true;
    }
    return false;
  }

  if (gateMode === "targets") {
    const ids = runtime.tokenTargets ?? [];
    if (!ids.length) return false;

    const selected = canvas.tokens?.controlled ?? [];
    if (!selected.length) return false;

    const inList = (t) => {
      const id = t?.document?.id;
      const uuid = t?.document?.uuid;
      return ids.includes(id) || ids.includes(uuid);
    };
    const pool = selected.filter(inList);
    if (!pool.length) return false;

    if (!win) return true;
    for (const t of pool) {
      const elev = tokenElevation(t);
      if (Number.isFinite(elev) && inRangeElev(elev, win)) return true;
    }
    return false;
  }

  return true;
}

/**
 * Return a stable numeric string for cache signatures.
 *
 * @param {number} value
 * @param {number} [digits=3]
 * @returns {string}
 * @private
 */
function _numberCacheKey(value, digits = 3) {
  const number = Number(value);
  return Number.isFinite(number) ? number.toFixed(digits) : "NaN";
}

/**
 * Return a stable matrix key for scene allow-mask caching.
 *
 * @param {PIXI.Matrix|null|undefined} matrix
 * @returns {string}
 * @private
 */
function _matrixCacheKey(matrix) {
  return matrixCacheKey(matrix);
}

/**
 * Return a compact signature for a preserved overlay DisplayObject.
 *
 * @param {PIXI.DisplayObject|null|undefined} object
 * @param {number} index
 * @returns {string}
 * @private
 */
function _preserveObjectCacheKey(object, index) {
  if (!object) return `missing:${index}`;
  const cacheable = typeof object === "object" || typeof object === "function";
  let cached = cacheable ? _preservedObjectCacheKeys.get(object) : null;
  if (!cached && cacheable) {
    cached = { numbers: [], numberKeys: [], parts: null, key: null };
    _preservedObjectCacheKeys.set(object, cached);
  }
  const linked = fxmLinkedPlaceableFromDisplayObject(object);
  const document = linked?.document ?? object?.document ?? object?.level?.document ?? object?.level ?? null;
  const texture = object?.texture ?? object?.mesh?.texture ?? linked?.mesh?.texture ?? linked?.texture ?? null;
  const textureKey = textureContentKey(texture);

  let boundsKey = "bounds";
  try {
    const bounds = object.getBounds?.(false) ?? object.bounds ?? null;
    if (bounds) {
      const x = _preservedObjectNumberKey(cached, 0, bounds.x, 2);
      const y = _preservedObjectNumberKey(cached, 1, bounds.y, 2);
      const width = _preservedObjectNumberKey(cached, 2, bounds.width, 2);
      const height = _preservedObjectNumberKey(cached, 3, bounds.height, 2);
      boundsKey = `${x},${y},${width},${height}`;
    }
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  let transformId;
  let nativeTransform = false;
  let a, b, c, d, tx, ty;
  let nativeObject = false;
  try {
    const prototype = Object.getPrototypeOf(object);
    nativeObject = !!cached?.nativePrototype && cached.nativePrototype === prototype;
    if (!nativeObject) {
      const NativeMesh = globalThis.foundry?.canvas?.primary?.PrimarySpriteMesh;
      nativeObject = typeof NativeMesh === "function" && prototype === NativeMesh.prototype;
      if (nativeObject && cached) cached.nativePrototype = prototype;
    }
    nativeObject = nativeObject && object.children?.length === 0 && !object.mask && !object.filters?.length;
  } catch {
    nativeObject = false;
  }
  if (nativeObject) {
    const matrix = object?.worldTransform ?? object?.transform?.worldTransform ?? null;
    a = matrix?.a;
    b = matrix?.b;
    c = matrix?.c;
    d = matrix?.d;
    tx = matrix?.tx;
    ty = matrix?.ty;
    nativeTransform =
      Number.isFinite(a) &&
      Number.isFinite(b) &&
      Number.isFinite(c) &&
      Number.isFinite(d) &&
      Number.isFinite(tx) &&
      Number.isFinite(ty);
    if (!nativeTransform) transformId = matrix ? matrixCacheKey({ a, b, c, d, tx, ty }) : "";
  } else transformId = fxmDisplayObjectTransformSignature(object);
  const alpha = Number(object?.worldAlpha ?? object?.alpha ?? 1);
  const id = document?.id ?? linked?.id ?? index;
  const uuid = document?.uuid ?? "";
  const levelId = object?.level?.id ?? linked?.level?.id ?? document?.level?.id ?? "";
  const visible = object?.visible === false ? 0 : 1;
  const renderable = object?.renderable === false ? 0 : 1;
  const alphaKey = _preservedObjectNumberKey(cached, 4, alpha, 3);
  if (
    nativeTransform &&
    cached &&
    boundsKey !== "bounds" &&
    !boundsKey.includes("NaN") &&
    typeof textureKey === "string" &&
    typeof id === "string" &&
    typeof uuid === "string" &&
    typeof levelId === "string"
  ) {
    const key = _nativePreservedObjectCacheKey(
      cached,
      id,
      uuid,
      levelId,
      textureKey,
      boundsKey,
      alphaKey,
      visible,
      renderable,
      a,
      b,
      c,
      d,
      tx,
      ty,
    );
    if (key !== null) return key;
  }
  if (nativeTransform) transformId = matrixCacheKey({ a, b, c, d, tx, ty });
  const previous = cached?.parts;
  if (
    previous &&
    previous[0] === id &&
    previous[1] === uuid &&
    previous[2] === levelId &&
    previous[3] === textureKey &&
    previous[4] === transformId &&
    previous[5] === visible &&
    previous[6] === renderable &&
    previous[7] === alphaKey &&
    previous[8] === boundsKey
  )
    return cached.key;
  const parts = [id, uuid, levelId, textureKey, transformId, visible, renderable, alphaKey, boundsKey];
  const key = parts.join("~");
  if (
    cached &&
    _preservedObjectIdentityCanCache(id) &&
    _preservedObjectIdentityCanCache(uuid) &&
    _preservedObjectIdentityCanCache(levelId)
  ) {
    cached.parts = parts;
    cached.key = key;
  }
  return key;
}

/**
 * Encode freshly validated native object inputs as a compact monotonic revision.
 *
 * @returns {string|null}
 * @private
 */
function _nativePreservedObjectCacheKey(
  cached,
  id,
  uuid,
  levelId,
  textureKey,
  boundsKey,
  alphaKey,
  visible,
  renderable,
  a,
  b,
  c,
  d,
  tx,
  ty,
) {
  let state = cached.native;
  if (!state) {
    if (_nativePreservedObjectSerial >= Number.MAX_SAFE_INTEGER) return null;
    cached.native = state = { serial: ++_nativePreservedObjectSerial, revision: 0 };
  }
  if (
    state.key &&
    state.id === id &&
    state.uuid === uuid &&
    state.levelId === levelId &&
    state.textureKey === textureKey &&
    state.boundsKey === boundsKey &&
    state.alphaKey === alphaKey &&
    state.visible === visible &&
    state.renderable === renderable &&
    state.a === a &&
    state.b === b &&
    state.c === c &&
    state.d === d &&
    state.tx === tx &&
    state.ty === ty
  )
    return state.key;
  if (state.revision >= Number.MAX_SAFE_INTEGER) return null;
  state.id = id;
  state.uuid = uuid;
  state.levelId = levelId;
  state.textureKey = textureKey;
  state.boundsKey = boundsKey;
  state.alphaKey = alphaKey;
  state.visible = visible;
  state.renderable = renderable;
  state.a = a;
  state.b = b;
  state.c = c;
  state.d = d;
  state.tx = tx;
  state.ty = ty;
  state.key = `native-object:${state.serial}:${++state.revision}`;
  return state.key;
}

/**
 * Restrict reusable identity fragments to primitive values without custom coercion.
 *
 * @param {*} value
 * @returns {boolean}
 * @private
 */
function _preservedObjectIdentityCanCache(value) {
  const type = typeof value;
  return value === null || (type !== "object" && type !== "function" && type !== "symbol");
}

/**
 * Reuse numeric signature text while sampling the current value on every call.
 *
 * @param {object|null} cached
 * @param {number} index
 * @param {*} value
 * @param {number} digits
 * @returns {string}
 * @private
 */
function _preservedObjectNumberKey(cached, index, value, digits) {
  if (!cached || typeof value !== "number") return _numberCacheKey(value, digits);
  if (cached.numbers[index] === value && cached.numberKeys[index] !== undefined) return cached.numberKeys[index];
  const key = _numberCacheKey(value, digits);
  cached.numbers[index] = value;
  cached.numberKeys[index] = key;
  return key;
}

/**
 * Return a compact signature for a preserved world-space shape.
 *
 * @param {object|null|undefined} shape
 * @param {number} index
 * @returns {string}
 * @private
 */
function _preserveShapeCacheKey(shape, index) {
  if (!shape) return `missing:${index}`;
  return [
    shape.type ?? "shape",
    shape.source ?? "",
    shape.tokenId ?? index,
    _numberCacheKey(shape.x ?? 0, 2),
    _numberCacheKey(shape.y ?? 0, 2),
    _numberCacheKey(shape.radius ?? 0, 2),
    _numberCacheKey(shape.width ?? 0, 2),
    _numberCacheKey(shape.height ?? 0, 2),
  ].join(",");
}

/**
 * Return a compact signature for a footprint-clipped Level preservation group.
 *
 * @param {{ levelId?: string, objects?: PIXI.DisplayObject[], regions?: object[] }|null|undefined} group
 * @param {number} index
 * @returns {string}
 * @private
 */
function _preserveSurfaceGroupCacheKey(group, index) {
  if (!group) return `missing-group:${index}`;

  const objects = Array.isArray(group?.objects) ? group.objects : [];
  const regions = Array.isArray(group?.regions) ? group.regions : [];
  const regionKey = regions
    .map((region, regionIndex) => {
      const document = region?.document ?? region ?? null;
      return [
        document?.id ?? region?.id ?? regionIndex,
        document?.uuid ?? "",
        regionMaskGeometrySignature(region),
      ].join("~");
    })
    .join(";");

  return [
    group?.levelId ?? index,
    objects.map((object, objectIndex) => _preserveObjectCacheKey(object, objectIndex)).join(";"),
    regionKey,
  ].join("^");
}

/**
 * Return a compact signature for an ordered Level-surface operation.
 *
 * @param {{ levelId?: string, preserveObjects?: PIXI.DisplayObject[], preserveSurfaceGroups?: Array<object>, suppressObjects?: PIXI.DisplayObject[] }|null|undefined} operation
 * @param {number} index
 * @returns {string}
 * @private
 */
function _surfaceOperationCacheKey(operation, index) {
  if (!operation) return `missing-operation:${index}`;
  const preserveObjects = Array.isArray(operation?.preserveObjects) ? operation.preserveObjects : [];
  const preserveSurfaceGroups = Array.isArray(operation?.preserveSurfaceGroups) ? operation.preserveSurfaceGroups : [];
  const suppressObjects = Array.isArray(operation?.suppressObjects) ? operation.suppressObjects : [];
  return [
    operation?.levelId ?? index,
    preserveObjects.map((object, objectIndex) => _preserveObjectCacheKey(object, objectIndex)).join(";"),
    preserveSurfaceGroups.map((group, groupIndex) => _preserveSurfaceGroupCacheKey(group, groupIndex)).join(";"),
    suppressObjects.map((object, objectIndex) => _preserveObjectCacheKey(object, objectIndex)).join(";"),
  ].join("^");
}

/**
 * Return a compact signature for a scene-suppression input entry.
 *
 * @param {{ region?: PlaceableObject, edgeFadePercent?: number, preserveObjects?: PIXI.DisplayObject[], preserveSurfaceGroups?: Array<{ levelId?: string, objects?: PIXI.DisplayObject[], regions?: object[] }>, preserveShapes?: object[], suppressObjects?: PIXI.DisplayObject[], surfaceOperations?: Array<object>, suppressOnlyObjects?: boolean }|PlaceableObject} entry
 * @returns {string}
 * @private
 */
function _sceneSuppressionEntryCacheKey(entry) {
  const region = entry?.region ?? entry;
  if (!region) return "missing-region";

  let boundsKey = "bounds-unavailable";
  try {
    const bounds = regionWorldBounds(region) ?? regionWorldBoundsAligned(region);
    if (bounds) {
      boundsKey = [
        _numberCacheKey(bounds.minX ?? bounds.x, 2),
        _numberCacheKey(bounds.minY ?? bounds.y, 2),
        _numberCacheKey(bounds.maxX ?? (bounds.x ?? 0) + (bounds.width ?? 0), 2),
        _numberCacheKey(bounds.maxY ?? (bounds.y ?? 0) + (bounds.height ?? 0), 2),
      ].join(",");
    }
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  const geometrySig = regionMaskGeometrySignature(region);
  const preserveObjects = Array.isArray(entry?.preserveObjects) ? entry.preserveObjects : [];
  const preserveSurfaceGroups = Array.isArray(entry?.preserveSurfaceGroups) ? entry.preserveSurfaceGroups : [];
  const preserveShapes = Array.isArray(entry?.preserveShapes) ? entry.preserveShapes : [];
  const suppressObjects = Array.isArray(entry?.suppressObjects) ? entry.suppressObjects : [];
  const surfaceOperations = Array.isArray(entry?.surfaceOperations) ? entry.surfaceOperations : [];
  return [
    region?.document?.id ?? region?.id ?? "",
    region?.document?.uuid ?? "",
    boundsKey,
    geometrySig,
    _numberCacheKey(entry?.edgeFadePercent ?? 0, 4),
    entry?.suppressOnlyObjects ? 1 : 0,
    preserveObjects.map((object, index) => _preserveObjectCacheKey(object, index)).join(";"),
    preserveSurfaceGroups.map((group, index) => _preserveSurfaceGroupCacheKey(group, index)).join(";"),
    preserveShapes.map((shape, index) => _preserveShapeCacheKey(shape, index)).join(";"),
    suppressObjects.map((object, index) => _preserveObjectCacheKey(object, index)).join(";"),
    surfaceOperations.map((operation, index) => _surfaceOperationCacheKey(operation, index)).join(";"),
  ].join("|");
}

/**
 * Return the render resolution for scene allow masks.
 *
 * Native Level overlay preservation needs the same device-density backing as the active renderer so preserved upper-Level pixels and filtered row output share one sampling grid. Plain alpha masks remain capped at one for performance.
 *
 * @param {number} cssW
 * @param {number} cssH
 * @param {Array<object>} suppressionEntries
 * @returns {number}
 * @private
 */
function _sceneAllowMaskResolution(cssW, cssH, suppressionEntries) {
  const hasPreservedSurfaces = (suppressionEntries ?? []).some((entry) => {
    return (
      (Array.isArray(entry?.preserveObjects) && entry.preserveObjects.length) ||
      (Array.isArray(entry?.preserveSurfaceGroups) && entry.preserveSurfaceGroups.length) ||
      (Array.isArray(entry?.preserveShapes) && entry.preserveShapes.length) ||
      (Array.isArray(entry?.suppressObjects) && entry.suppressObjects.length) ||
      (Array.isArray(entry?.surfaceOperations) && entry.surfaceOperations.length)
    );
  });

  if (canvas?.level && hasPreservedSurfaces) return safeResolutionForCssArea(cssW, cssH);
  return safeMaskResolutionForCssArea(cssW, cssH);
}

/**
 * Build a dirty-state cache key for the final scene allow mask.
 *
 * @param {{ cssW:number, cssH:number, res:number, stageMatrix:PIXI.Matrix, suppressionEntries:Array<object> }} options
 * @returns {string}
 * @private
 */
function _sceneAllowMaskCacheKey({ cssW, cssH, res, stageMatrix, suppressionEntries }) {
  const d = canvas?.dimensions;
  const sceneRect = d?.sceneRect ?? null;
  const hasPreservedObjects = suppressionEntries.some(
    (entry) =>
      (Array.isArray(entry?.preserveObjects) && entry.preserveObjects.length) ||
      (Array.isArray(entry?.preserveSurfaceGroups) && entry.preserveSurfaceGroups.length) ||
      (Array.isArray(entry?.preserveShapes) && entry.preserveShapes.length) ||
      (Array.isArray(entry?.suppressObjects) && entry.suppressObjects.length) ||
      (Array.isArray(entry?.surfaceOperations) && entry.surfaceOperations.length),
  );

  let surfaceKey = "";
  if (canvas?.level && hasPreservedObjects) {
    try {
      const surfaceState = getCanvasLiveLevelSurfaceState(canvas?.scene ?? null, {
        presynced: true,
        includeTransientFades: false,
        cameraInvalidates: true,
      });
      surfaceKey = surfaceState?.__fxmasterSignatureKey ?? surfaceState?.key ?? "";
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
  }

  return [
    canvas?.scene?.id ?? "scene",
    _numberCacheKey(cssW, 3),
    _numberCacheKey(cssH, 3),
    _numberCacheKey(res, 3),
    _matrixCacheKey(stageMatrix),
    sceneRect
      ? [
          _numberCacheKey(sceneRect.x, 2),
          _numberCacheKey(sceneRect.y, 2),
          _numberCacheKey(sceneRect.width, 2),
          _numberCacheKey(sceneRect.height, 2),
        ].join(",")
      : "scene-rect-unavailable",
    surfaceKey,
    suppressionEntries.map((entry) => _sceneSuppressionEntryCacheKey(entry)).join("#"),
  ].join("::");
}

/**
 * Remove FXMaster world-mask atlas metadata from a render texture.
 *
 * @param {PIXI.RenderTexture|null|undefined} rt
 * @returns {PIXI.RenderTexture|null|undefined}
 */
export function clearMaskRenderTextureMetadata(rt) {
  if (!rt) return rt;
  try {
    delete rt.__fxmasterMaskSpace;
    delete rt.__fxmasterMaskWorldBounds;
    delete rt.__fxmasterMaskPixelsPerWorld;
    delete rt.__fxmasterMaskUvFromWorld;
    delete rt.__fxmasterMaskTexelUV;
  } catch (err) {
    logger.debug("FXMaster:", err);
  }
  return rt;
}

/**
 * Copy FXMaster world-mask atlas metadata between render textures.
 *
 * @param {PIXI.RenderTexture|null|undefined} source
 * @param {PIXI.RenderTexture|null|undefined} target
 * @returns {PIXI.RenderTexture|null|undefined}
 */
export function copyMaskRenderTextureMetadata(source, target) {
  if (!target) return target;
  clearMaskRenderTextureMetadata(target);
  if (source?.__fxmasterMaskSpace !== "world") return target;

  try {
    target.__fxmasterMaskSpace = "world";
    target.__fxmasterMaskWorldBounds = { ...(source.__fxmasterMaskWorldBounds ?? {}) };
    target.__fxmasterMaskPixelsPerWorld = source.__fxmasterMaskPixelsPerWorld;
    target.__fxmasterMaskUvFromWorld =
      source.__fxmasterMaskUvFromWorld instanceof Float32Array
        ? new Float32Array(source.__fxmasterMaskUvFromWorld)
        : source.__fxmasterMaskUvFromWorld;
    target.__fxmasterMaskTexelUV =
      source.__fxmasterMaskTexelUV instanceof Float32Array
        ? new Float32Array(source.__fxmasterMaskTexelUV)
        : source.__fxmasterMaskTexelUV;
  } catch (err) {
    logger.debug("FXMaster:", err);
  }
  return target;
}

/**
 * Return world-mask atlas metadata stored on a render texture.
 *
 * @param {PIXI.RenderTexture|null|undefined} rt
 * @returns {{ bounds: {x:number, y:number, width:number, height:number}, pixelsPerWorld: number, uvFromWorld: Float32Array, texelUV: Float32Array }|null}
 */
export function getMaskRenderTextureWorldAtlas(rt) {
  if (rt?.__fxmasterMaskSpace !== "world") return null;
  const bounds = rt.__fxmasterMaskWorldBounds ?? null;
  const ppw = Number(rt.__fxmasterMaskPixelsPerWorld);
  if (
    !bounds ||
    !Number.isFinite(bounds.x) ||
    !Number.isFinite(bounds.y) ||
    !(Number(bounds.width) > 0) ||
    !(Number(bounds.height) > 0) ||
    !(ppw > 0)
  )
    return null;

  const width = Math.max(1, Number(rt.width) || 1);
  const height = Math.max(1, Number(rt.height) || 1);
  const uvFromWorld =
    rt.__fxmasterMaskUvFromWorld instanceof Float32Array && rt.__fxmasterMaskUvFromWorld.length >= 9
      ? rt.__fxmasterMaskUvFromWorld
      : new Float32Array([
          ppw / width,
          0,
          0,
          0,
          ppw / height,
          0,
          (-bounds.x * ppw) / width,
          (-bounds.y * ppw) / height,
          1,
        ]);
  const texelUV =
    rt.__fxmasterMaskTexelUV instanceof Float32Array && rt.__fxmasterMaskTexelUV.length >= 2
      ? rt.__fxmasterMaskTexelUV
      : new Float32Array([1 / width, 1 / height]);

  return { bounds, pixelsPerWorld: ppw, uvFromWorld, texelUV };
}

/**
 * Return whether a render texture carries world-mask atlas metadata.
 *
 * @param {PIXI.RenderTexture|null|undefined} rt
 * @returns {boolean}
 */
export function isMaskRenderTextureWorldAtlas(rt) {
  return !!getMaskRenderTextureWorldAtlas(rt);
}

/**
 * Attach world-mask atlas metadata to a render texture.
 *
 * @param {PIXI.RenderTexture} rt
 * @param {{ bounds: {x:number, y:number, width:number, height:number}, pixelsPerWorld: number }} spec
 * @returns {PIXI.RenderTexture}
 * @private
 */
function _markSceneMaskWorldAtlasRT(rt, spec) {
  if (!rt || !spec) return rt;
  const bounds = spec.bounds;
  const ppw = Math.max(1e-6, Number(spec.pixelsPerWorld) || 1);
  const width = Math.max(1, Number(rt.width) || 1);
  const height = Math.max(1, Number(rt.height) || 1);

  try {
    rt.__fxmasterMaskSpace = "world";
    rt.__fxmasterMaskWorldBounds = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
    rt.__fxmasterMaskPixelsPerWorld = ppw;
    rt.__fxmasterMaskUvFromWorld = new Float32Array([
      ppw / width,
      0,
      0,
      0,
      ppw / height,
      0,
      (-bounds.x * ppw) / width,
      (-bounds.y * ppw) / height,
      1,
    ]);
    rt.__fxmasterMaskTexelUV = new Float32Array([1 / width, 1 / height]);
  } catch (err) {
    logger.debug("FXMaster:", err);
  }
  return rt;
}

/**
 * Return the transform that renders world-space geometry into a world-mask atlas.
 *
 * @param {PIXI.RenderTexture|null|undefined} rt
 * @returns {PIXI.Matrix|null}
 * @private
 */
function _maskRenderTextureWorldMatrix(rt) {
  const spec = getMaskRenderTextureWorldAtlas(rt);
  if (!spec) return null;
  const bounds = spec.bounds;
  const ppw = Math.max(1e-6, Number(spec.pixelsPerWorld) || 1);
  return new PIXI.Matrix(ppw, 0, 0, ppw, -bounds.x * ppw, -bounds.y * ppw);
}

/**
 * Return the render transform for a mask texture, using world-atlas metadata when available.
 *
 * @param {PIXI.RenderTexture|null|undefined} rt
 * @param {PIXI.Matrix} [fallbackMatrix]
 * @returns {PIXI.Matrix}
 * @private
 */
function _maskRenderTextureMatrix(rt, fallbackMatrix = null) {
  return _maskRenderTextureWorldMatrix(rt) ?? fallbackMatrix ?? snappedStageMatrix();
}

/**
 * Return whether a scene suppression descriptor requires screen-space overlay correction.
 *
 * @param {object|null|undefined} entry
 * @returns {boolean}
 * @private
 */
function _sceneSuppressionEntryRequiresScreenMask(entry) {
  return (
    entry?.suppressOnlyObjects === true ||
    (Array.isArray(entry?.preserveObjects) && entry.preserveObjects.length > 0) ||
    (Array.isArray(entry?.preserveSurfaceGroups) && entry.preserveSurfaceGroups.length > 0) ||
    (Array.isArray(entry?.preserveShapes) && entry.preserveShapes.length > 0) ||
    (Array.isArray(entry?.suppressObjects) && entry.suppressObjects.length > 0) ||
    (Array.isArray(entry?.surfaceOperations) && entry.surfaceOperations.length > 0)
  );
}

/**
 * Return whether scene allow-mask generation can use a camera-independent world atlas.
 *
 * @param {Array<object>} suppressionEntries
 * @returns {boolean}
 * @private
 */
function _canUseSceneMaskWorldAtlas(suppressionEntries) {
  if (!canvas?.dimensions?.sceneRect) return false;
  return !(suppressionEntries ?? []).some((entry) => _sceneSuppressionEntryRequiresScreenMask(entry));
}

/**
 * Build a world-atlas specification for a scene allow mask.
 *
 * @returns {{ bounds: {x:number, y:number, width:number, height:number}, pixelsPerWorld:number, width:number, height:number, resolution:number }|null}
 * @private
 */
function _sceneMaskWorldAtlasSpec() {
  const d = canvas?.dimensions;
  const rect = d?.sceneRect ?? null;
  if (!rect) return null;

  const bounds = {
    x: Number(rect.x) || 0,
    y: Number(rect.y) || 0,
    width: Math.max(1, Number(rect.width) || 1),
    height: Math.max(1, Number(rect.height) || 1),
  };
  const maxTexture = Math.max(1024, Math.min(getRendererMaxTextureSize(canvas?.app?.renderer) || 8192, 8192));
  const maxSpan = Math.max(1, maxTexture - 2);
  const spanCap = maxSpan / Math.max(bounds.width, bounds.height, 1);
  const areaCap = Math.sqrt(SCENE_MASK_WORLD_ATLAS_MAX_TEXTURE_AREA / Math.max(bounds.width * bounds.height, 1));
  const ppwLimit = Math.min(SCENE_MASK_WORLD_ATLAS_MAX_PIXELS_PER_WORLD, spanCap, areaCap);
  if (!(ppwLimit > 0)) return null;

  const ppw =
    ppwLimit < SCENE_MASK_WORLD_ATLAS_MIN_PIXELS_PER_WORLD
      ? ppwLimit
      : Math.max(
          SCENE_MASK_WORLD_ATLAS_MIN_PIXELS_PER_WORLD,
          Math.min(SCENE_MASK_WORLD_ATLAS_MAX_PIXELS_PER_WORLD, ppwLimit),
        );
  const width = Math.max(1, Math.min(maxSpan, Math.ceil(bounds.width * ppw)));
  const height = Math.max(1, Math.min(maxSpan, Math.ceil(bounds.height * ppw)));
  return { bounds, pixelsPerWorld: ppw, width, height, resolution: 1 };
}

/**
 * Build a dirty-state cache key for a world-atlas scene allow mask.
 *
 * @param {{ spec: object, suppressionEntries: Array<object> }} options
 * @returns {string}
 * @private
 */
function _sceneAllowWorldAtlasCacheKey({ spec, suppressionEntries }) {
  const bounds = spec?.bounds ?? {};
  return [
    "world-atlas",
    canvas?.scene?.id ?? "scene",
    _numberCacheKey(bounds.x, 2),
    _numberCacheKey(bounds.y, 2),
    _numberCacheKey(bounds.width, 2),
    _numberCacheKey(bounds.height, 2),
    _numberCacheKey(spec?.pixelsPerWorld ?? 1, 6),
    Math.max(1, Number(spec?.width) || 1),
    Math.max(1, Number(spec?.height) || 1),
    suppressionEntries.map((entry) => _sceneSuppressionEntryCacheKey(entry)).join("#"),
  ].join("::");
}

/**
 * Create or repaint a camera-independent world-space scene allow mask.
 *
 * @param {{ suppressionEntries: Array<object>, reuseRT?: PIXI.RenderTexture|null }} options
 * @returns {PIXI.RenderTexture|null}
 * @private
 */
function _buildSceneAllowWorldAtlasRT({ suppressionEntries = [], reuseRT = null } = {}) {
  const r = canvas?.app?.renderer;
  const spec = _sceneMaskWorldAtlasSpec();
  if (!r || !spec) return null;

  const cacheKey = _sceneAllowWorldAtlasCacheKey({ spec, suppressionEntries });
  let rt = reuseRT ?? null;
  const needsNew =
    !rt ||
    rt.destroyed ||
    rt.baseTexture?.destroyed ||
    rt.__fxmasterMaskSpace !== "world" ||
    !renderTextureMatches(rt, spec.width, spec.height, spec.resolution);

  if (!needsNew && rt?.__fxmasterSceneAllowMaskCacheKey === cacheKey) return rt;

  if (needsNew) {
    const oldRT = reuseRT ?? null;
    rt = PIXI.RenderTexture.create({
      width: spec.width,
      height: spec.height,
      resolution: spec.resolution,
      multisample: 0,
    });
    try {
      rt.baseTexture.scaleMode = PIXI.SCALE_MODES.LINEAR;
      rt.baseTexture.mipmap = PIXI.MIPMAP_MODES.OFF;
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
    _destroyTextureDeferred(oldRT);
  }

  _markSceneMaskWorldAtlasRT(rt, spec);

  const gfx = _getSceneAllowMaskGfx().scene;
  const bounds = spec.bounds;
  const matrix = _maskRenderTextureWorldMatrix(rt) ?? new PIXI.Matrix();
  try {
    gfx.clear();
    gfx.transform.setFromMatrix(matrix);
    gfx.beginFill(0xffffff, 1.0);
    gfx.drawRect(bounds.x, bounds.y, bounds.width, bounds.height);
    gfx.endFill();
    renderTexturePass(r, gfx, { renderTexture: rt, clear: true });
  } catch (err) {
    logger.debug("FXMaster:", err);
    try {
      gfx.clear();
      renderTexturePass(r, gfx, { renderTexture: rt, clear: true });
    } catch (e) {
      logger.debug("FXMaster:", e);
    }
  }

  if (suppressionEntries.length) {
    _trimSceneSuppressionSoftCache(canvas?.scene?.id ?? null);
    for (const entry of suppressionEntries) {
      const region = entry?.region ?? entry;
      if (!region) continue;
      const edgeFadePercent = Math.min(Math.max(Number(entry?.edgeFadePercent) || 0, 0), 1);
      let renderedSoft = false;
      if (edgeFadePercent > 0) renderedSoft = _renderSceneSuppressionSoftMask(rt, region, matrix, edgeFadePercent);
      if (!renderedSoft) _renderSceneSuppressionHardRegion(rt, region, matrix);
    }
  }

  try {
    rt.__fxmasterSceneAllowMaskCacheKey = cacheKey;
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  return rt;
}

/**
 * Copy an identical screen mask without recapturing its preserved surfaces.
 * @param {PIXI.RenderTexture} target
 * @param {string} cacheKey
 * @param {PIXI.RenderTexture[]} sources
 * @returns {boolean}
 * @private
 */
function _copyMatchingSceneAllowMask(target, cacheKey, sources) {
  const source = sources.find(
    (candidate) =>
      candidate &&
      candidate !== target &&
      candidate.baseTexture !== target.baseTexture &&
      !candidate.destroyed &&
      !candidate.baseTexture?.destroyed &&
      candidate.__fxmasterSceneAllowMaskCacheKey === cacheKey &&
      renderTextureMatches(candidate, target.width, target.height, target.resolution || 1),
  );
  if (!source) return false;
  if (!copyMaskRenderTexture(source, target)) return false;
  target.__fxmasterSceneAllowMaskCacheKey = cacheKey;

  return true;
}

/**
 * Copy equal-sized mask pixels without repeating coverage rendering.
 * @param {PIXI.RenderTexture} source
 * @param {PIXI.RenderTexture} target
 * @returns {boolean}
 */
export function copyMaskRenderTexture(source, target) {
  if (
    !source ||
    !target ||
    source === target ||
    source.baseTexture === target.baseTexture ||
    source.destroyed ||
    source.baseTexture?.destroyed ||
    !source.baseTexture?.valid ||
    !target.baseTexture?.valid ||
    target.destroyed ||
    target.baseTexture.destroyed ||
    !renderTextureMatches(source, target.width, target.height, target.resolution || 1)
  )
    return false;
  const sprite = (_tmpRTCopySprite ??= new PIXI.Sprite(PIXI.Texture.EMPTY));
  sprite.texture = source;
  sprite.position.set(0, 0);
  sprite.scale.set(1, 1);
  sprite.rotation = 0;
  sprite.alpha = 1;
  sprite.blendMode = PIXI.BLEND_MODES.NORMAL;
  sprite.filters = null;
  try {
    renderTexturePass(canvas.app.renderer, sprite, { renderTexture: target, clear: true });

    return true;
  } catch (err) {
    logger.debug("FXMaster:", err);
    return false;
  } finally {
    sprite.texture = PIXI.Texture.EMPTY;
  }
}

/**
 * Build a scene-wide allow-mask render texture.
 *
 * Supports two per-region suppression inputs:
 * - `weatherRegions`: hard-edged suppression without customization.
 * - `suppressionRegions`: suppression with optional inward edge fade.
 *
 * The legacy `regions` option is retained as an alias for `weatherRegions`.
 *
 * @param {{ regions?: Region[]|null, weatherRegions?: Array<Region|{ region: Region, preserveObjects?: PIXI.DisplayObject[], preserveSurfaceGroups?: Array<{ levelId?: string, objects?: PIXI.DisplayObject[], regions?: object[] }>, preserveShapes?: object[], suppressObjects?: PIXI.DisplayObject[], surfaceOperations?: Array<object>, suppressOnlyObjects?: boolean }>|null, suppressionRegions?: Array<{ region: Region, edgeFadePercent?: number, preserveObjects?: PIXI.DisplayObject[], preserveSurfaceGroups?: Array<{ levelId?: string, objects?: PIXI.DisplayObject[], regions?: object[] }>, preserveShapes?: object[], suppressObjects?: PIXI.DisplayObject[], surfaceOperations?: Array<object>, suppressOnlyObjects?: boolean }>, reuseRT?: PIXI.RenderTexture|null, copySources?: PIXI.RenderTexture[] }} [opts]
 * @returns {PIXI.RenderTexture|null}
 */
export function buildSceneAllowMaskRT({
  regions = null,
  weatherRegions = null,
  suppressionRegions = [],
  reuseRT = null,
  copySources = [],
} = {}) {
  const r = canvas?.app?.renderer;
  if (!r) return null;

  const { cssW, cssH } = getCssViewportMetrics();
  const hardRegionEntries = (Array.isArray(weatherRegions) ? weatherRegions : Array.isArray(regions) ? regions : [])
    .map((entry) => (entry?.region ? entry : { region: entry }))
    .filter((entry) => !!entry?.region)
    .map((entry) => ({ ...entry, edgeFadePercent: 0 }));
  const suppressionEntries = [...hardRegionEntries, ...(Array.isArray(suppressionRegions) ? suppressionRegions : [])];

  if (_canUseSceneMaskWorldAtlas(suppressionEntries)) {
    const atlasRT = _buildSceneAllowWorldAtlasRT({ suppressionEntries, reuseRT });
    if (atlasRT) return atlasRT;
  }

  clearMaskRenderTextureMetadata(reuseRT);
  const res = _sceneAllowMaskResolution(cssW, cssH, suppressionEntries);
  const M = snappedStageMatrix();
  const cacheKey = _sceneAllowMaskCacheKey({ cssW, cssH, res, stageMatrix: M, suppressionEntries });

  let rt = reuseRT ?? null;
  const needsNew = !rt || !renderTextureMatches(rt, cssW, cssH, res);

  if (!needsNew && rt?.__fxmasterSceneAllowMaskCacheKey === cacheKey) return rt;

  if (needsNew) {
    const oldRT = reuseRT ?? null;
    rt = PIXI.RenderTexture.create({
      width: cssW,
      height: cssH,
      resolution: res,
      multisample: 0,
    });
    try {
      rt.baseTexture.scaleMode = PIXI.SCALE_MODES.LINEAR;
      rt.baseTexture.mipmap = PIXI.MIPMAP_MODES.OFF;
    } catch (err) {
      logger.debug("FXMaster:", err);
    }

    _destroyTextureDeferred(oldRT);
  }

  if (_copyMatchingSceneAllowMask(rt, cacheKey, copySources)) return rt;

  const d = canvas.dimensions;
  if (d) {
    const { scene } = _getSceneAllowMaskGfx();
    scene.clear();

    scene.transform.setFromMatrix(new PIXI.Matrix());

    const quad = projectRectToQuad(M, d.sceneRect, new Float32Array(8));
    const bounds = projectedQuadBounds(quad);
    const intersectsViewport = bounds.right > 0 && bounds.bottom > 0 && bounds.left < cssW && bounds.top < cssH;

    if (intersectsViewport && bounds.width > 0 && bounds.height > 0) {
      scene.beginFill(0xffffff, 1.0);
      if (matrixPreservesAxisAlignment(M)) {
        const left = Math.floor(bounds.left);
        const top = Math.floor(bounds.top);
        const right = Math.ceil(bounds.right);
        const bottom = Math.ceil(bounds.bottom);
        const x = Math.max(0, Math.min(cssW, left));
        const y = Math.max(0, Math.min(cssH, top));
        const width = Math.max(0, Math.min(cssW, right) - x);
        const height = Math.max(0, Math.min(cssH, bottom) - y);
        if (width > 0 && height > 0) scene.drawRect(x, y, width, height);
      } else {
        scene.lineStyle(2, 0xffffff, 1);
        scene.drawPolygon(...quad);
      }
      scene.endFill();
    }

    renderTexturePass(r, scene, { renderTexture: rt, clear: true });
  } else {
    const { scene } = _getSceneAllowMaskGfx();
    scene.clear();
    renderTexturePass(r, scene, { renderTexture: rt, clear: true });
  }

  /** Apply each suppression region as an isolated mask so holes remain local to that region. */
  if (suppressionEntries.length) {
    _trimSceneSuppressionSoftCache(canvas?.scene?.id ?? null);

    for (const entry of suppressionEntries) {
      const region = entry?.region ?? entry;
      if (!region) continue;

      const edgeFadePercent = Math.min(Math.max(Number(entry?.edgeFadePercent) || 0, 0), 1);
      const suppressOnlyObjects = entry?.suppressOnlyObjects === true;

      if (!suppressOnlyObjects) {
        let renderedSoft = false;
        if (edgeFadePercent > 0) renderedSoft = _renderSceneSuppressionSoftMask(rt, region, M, edgeFadePercent);
        if (!renderedSoft) _renderSceneSuppressionHardRegion(rt, region, M);
      }

      const spec = { width: cssW, height: cssH, resolution: res, edgeFadePercent };

      const preserveObjects = Array.isArray(entry?.preserveObjects) ? entry.preserveObjects.filter(Boolean) : [];
      if (!suppressOnlyObjects && preserveObjects.length)
        _restorePreservedOverlayObjectsIntoSceneAllowMask(rt, region, M, preserveObjects, spec);

      const preserveSurfaceGroups = Array.isArray(entry?.preserveSurfaceGroups)
        ? entry.preserveSurfaceGroups.filter(Boolean)
        : [];
      if (!suppressOnlyObjects && preserveSurfaceGroups.length)
        _restorePreservedSurfaceGroupsIntoSceneAllowMask(rt, region, M, preserveSurfaceGroups, spec);

      const preserveShapes = Array.isArray(entry?.preserveShapes) ? entry.preserveShapes.filter(Boolean) : [];
      if (!suppressOnlyObjects && preserveShapes.length)
        _restorePreservedShapesIntoSceneAllowMask(rt, region, M, preserveShapes, spec);

      const surfaceOperations = Array.isArray(entry?.surfaceOperations) ? entry.surfaceOperations.filter(Boolean) : [];
      if (!suppressOnlyObjects && surfaceOperations.length) {
        for (const operation of surfaceOperations) {
          const operationPreserveObjects = Array.isArray(operation?.preserveObjects)
            ? operation.preserveObjects.filter(Boolean)
            : [];
          if (operationPreserveObjects.length)
            _restorePreservedOverlayObjectsIntoSceneAllowMask(rt, region, M, operationPreserveObjects, spec);

          const operationPreserveSurfaceGroups = Array.isArray(operation?.preserveSurfaceGroups)
            ? operation.preserveSurfaceGroups.filter(Boolean)
            : [];
          if (operationPreserveSurfaceGroups.length)
            _restorePreservedSurfaceGroupsIntoSceneAllowMask(rt, region, M, operationPreserveSurfaceGroups, spec);

          const operationSuppressObjects = Array.isArray(operation?.suppressObjects)
            ? operation.suppressObjects.filter(Boolean)
            : [];
          if (operationSuppressObjects.length)
            _eraseSuppressedOverlayObjectsFromSceneAllowMask(rt, region, M, operationSuppressObjects, spec);
        }
      }

      const suppressObjects = Array.isArray(entry?.suppressObjects) ? entry.suppressObjects.filter(Boolean) : [];
      if (suppressObjects.length)
        _eraseSuppressedOverlayObjectsFromSceneAllowMask(rt, region, M, suppressObjects, spec);

      /**
       * Object-only suppression starts from the already-allowed scene mask and erases the assigned lower-Level surface silhouettes. Restore higher overlay surfaces afterward so the lower-Level erase does not punch through the single screen-space allow mask and suppress an upper selected Level occupying the same pixels.
       */
      if (suppressOnlyObjects && preserveObjects.length)
        _restorePreservedOverlayObjectsIntoSceneAllowMask(rt, region, M, preserveObjects, spec);
      if (suppressOnlyObjects && preserveSurfaceGroups.length)
        _restorePreservedSurfaceGroupsIntoSceneAllowMask(rt, region, M, preserveSurfaceGroups, spec);
    }
  }

  try {
    rt.__fxmasterSceneAllowMaskCacheKey = cacheKey;
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  return rt;
}

/**
 * Ensure (or rebuild) the below-tokens artifacts for a given base allow-mask RT:
 * - a "cutout" RT = base minus token silhouettes
 * - a tokens-only RT (alpha mask)
 *
 * Returns updated RTs (existing ones are destroyed/replaced if dimension/res changed).
 *
 * @param {PIXI.RenderTexture} baseRT
 * @param {{ cutoutRT?: PIXI.RenderTexture|null, tokensMaskRT?: PIXI.RenderTexture|null }} [state]
 * @returns {{ cutoutRT: PIXI.RenderTexture, tokensMaskRT: PIXI.RenderTexture }}
 */
export function ensureBelowTokensArtifacts(baseRT, state = {}) {
  const r = canvas?.app?.renderer;
  if (!r || !baseRT) return { cutoutRT: null, tokensMaskRT: null };

  const W = Math.max(1, Number(baseRT.width) || 1);
  const H = Math.max(1, Number(baseRT.height) || 1);
  const res = baseRT.resolution || 1;

  let cutoutRT = state.cutoutRT;
  const cutoutBad = !renderTextureMatches(cutoutRT, W, H, res);
  if (cutoutBad) {
    try {
      cutoutRT?.destroy(true);
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
    cutoutRT = PIXI.RenderTexture.create({ width: W, height: H, resolution: res, multisample: 0 });
  }
  composeMaskMinusTokens(baseRT, { outRT: cutoutRT });
  try {
    cutoutRT.baseTexture.scaleMode = PIXI.SCALE_MODES.LINEAR;
    cutoutRT.baseTexture.mipmap = PIXI.MIPMAP_MODES.OFF;
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  let tokensMaskRT = state.tokensMaskRT;
  const tokensBad = !renderTextureMatches(tokensMaskRT, W, H, res);
  if (tokensBad) {
    try {
      tokensMaskRT?.destroy(true);
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
    tokensMaskRT = PIXI.RenderTexture.create({ width: W, height: H, resolution: res, multisample: 0 });
  }
  repaintTokensMaskInto(tokensMaskRT);
  try {
    tokensMaskRT.baseTexture.scaleMode = PIXI.SCALE_MODES.LINEAR;
    tokensMaskRT.baseTexture.mipmap = PIXI.MIPMAP_MODES.OFF;
  } catch (err) {
    logger.debug("FXMaster:", err);
  }

  return { cutoutRT, tokensMaskRT };
}

/**
 * Apply scene-mask uniforms to a list of FXMaster filters. Honors per-filter "belowTokens" option by swapping the sampler and providing token silhouettes.
 * @param {PIXI.Filter[]} filters
 * @param {{ baseMaskRT: PIXI.RenderTexture, cutoutTokensRT?: PIXI.RenderTexture|null, cutoutTilesRT?: PIXI.RenderTexture|null, cutoutCombinedRT?: PIXI.RenderTexture|null, tokensMaskRT?: PIXI.RenderTexture|null, cssW: number, cssH: number, deviceToCss: number, maskSoft?: boolean }} cfg
 */
export function applyMaskUniformsToFilters(
  filters,
  {
    baseMaskRT,
    cutoutTokensRT = null,
    cutoutTilesRT = null,
    cutoutCombinedRT = null,
    tokensMaskRT = null,
    cssW,
    cssH,
    deviceToCss,
    maskSoft = false,
  },
) {
  const viewCssW = Math.max(1, Number(cssW) || 1);
  const viewCssH = Math.max(1, Number(cssH) || 1);

  for (const f of filters) {
    if (!f) continue;
    const u = f.uniforms || {};
    const wantBelowTokens = _belowTokensEnabled(f?.__fxmBelowTokens ?? f?.options?.belowTokens);
    const wantBelowTiles = _belowTilesEnabled(f?.__fxmBelowTiles ?? f?.options?.belowTiles);

    let rt = baseMaskRT;
    if (wantBelowTokens && wantBelowTiles) rt = cutoutCombinedRT || cutoutTokensRT || cutoutTilesRT || baseMaskRT;
    else if (wantBelowTokens) rt = cutoutTokensRT || cutoutCombinedRT || baseMaskRT;
    else if (wantBelowTiles) rt = cutoutTilesRT || cutoutCombinedRT || baseMaskRT;

    f.__fxmMaskVariants = {
      baseMaskRT: baseMaskRT ?? null,
      cutoutTokensRT: cutoutTokensRT ?? null,
      cutoutTilesRT: cutoutTilesRT ?? null,
      cutoutCombinedRT: cutoutCombinedRT ?? null,
      tokensMaskRT: tokensMaskRT ?? null,
      cssW: viewCssW,
      cssH: viewCssH,
      deviceToCss,
      maskSoft: !!maskSoft,
    };

    const atlas = getMaskRenderTextureWorldAtlas(rt);
    const maskTexW = rt ? Math.max(1, Number(rt.width) || 1) : viewCssW;
    const maskTexH = rt ? Math.max(1, Number(rt.height) || 1) : viewCssH;

    if ("maskSampler" in u) u.maskSampler = rt;
    if ("hasMask" in u) u.hasMask = rt ? 1.0 : 0.0;
    if ("maskReady" in u) u.maskReady = rt ? 1.0 : 0.0;
    if ("maskSoft" in u) u.maskSoft = maskSoft ? 1.0 : 0.0;
    if ("maskWorldReady" in u) u.maskWorldReady = atlas ? 1.0 : 0.0;
    if ("uMaskUvFromWorld" in u) {
      u.uMaskUvFromWorld =
        atlas?.uvFromWorld instanceof Float32Array ? atlas.uvFromWorld : new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    }
    if ("maskTexelUV" in u) {
      u.maskTexelUV =
        atlas?.texelUV instanceof Float32Array ? atlas.texelUV : new Float32Array([1 / maskTexW, 1 / maskTexH]);
    }

    if ("viewSize" in u) {
      const arr = u.viewSize instanceof Float32Array && u.viewSize.length >= 2 ? u.viewSize : new Float32Array(2);
      arr[0] = viewCssW;
      arr[1] = viewCssH;
      u.viewSize = arr;
    }

    if ("deviceToCss" in u) u.deviceToCss = deviceToCss;

    if (wantBelowTokens && tokensMaskRT) {
      if ("tokenSampler" in u) u.tokenSampler = tokensMaskRT;
      if ("hasTokenMask" in u) u.hasTokenMask = 1.0;
    } else {
      if ("tokenSampler" in u) u.tokenSampler = PIXI.Texture.EMPTY;
      if ("hasTokenMask" in u) u.hasTokenMask = 0.0;
    }
  }
}

/**
 * Subtract dynamic token rings from a render texture via DST_OUT. Safe: temporarily flips mesh.blendMode and restores it.
 * @param {PIXI.RenderTexture} outRT
 * @param {{ tokens?: Token[], respectOcclusion?: boolean, excludedTokens?: Set<Token>|null, excludeOccludedByTiles?: boolean }} [opts]
 */
export function subtractDynamicRingsFromRT(outRT, opts = {}) {
  const r = canvas?.app?.renderer;
  if (!r || !outRT) return;
  const respectOcclusion = !!opts.respectOcclusion;
  const includeOffscreen = opts.includeOffscreen === true || !!getMaskRenderTextureWorldAtlas(outRT);
  const excludedTokens =
    opts.excludedTokens instanceof Set
      ? opts.excludedTokens
      : opts.excludeOccludedByTiles
      ? getTileOccludedTokens({ includeOffscreen })
      : null;
  const M = _maskRenderTextureMatrix(outRT);
  for (const t of opts.tokens ?? collectBelowTokenMaskTokens()) {
    if (!includeOffscreen && !_tokenIntersectsViewportForMask(t)) continue;
    if (!_tokenParticipatesInBelowTokenMask(t)) continue;
    if (!t?.mesh || !t?.hasDynamicRing) continue;
    if (respectOcclusion && _isTokenOccludedByOverhead(t)) continue;
    if (excludedTokens?.has(t)) continue;
    const oldBM = t.mesh.blendMode;
    const oldAlph = t.mesh.worldAlpha;
    try {
      t.mesh.blendMode = PIXI.BLEND_MODES.DST_OUT;
      t.mesh.worldAlpha = 1;
      renderTexturePass(r, t.mesh, { renderTexture: outRT, clear: false, transform: M, skipUpdateTransform: false });
    } finally {
      t.mesh.blendMode = oldBM;
      t.mesh.worldAlpha = oldAlph;
    }
  }
}

/**
 * Paint dynamic token rings (normal blend) into a tokens-only RT.
 * @param {PIXI.RenderTexture} outRT
 * @param {{ tokens?: Token[], transform?: PIXI.Matrix, respectOcclusion?: boolean, excludedTokens?: Set<Token>|null, excludeOccludedByTiles?: boolean }} [opts]
 */
export function paintDynamicRingsInto(outRT, opts = {}) {
  const r = canvas?.app?.renderer;
  if (!r || !outRT) return;
  const respectOcclusion = !!opts.respectOcclusion;
  const includeOffscreen = opts.includeOffscreen === true || !!getMaskRenderTextureWorldAtlas(outRT);
  const excludedTokens =
    opts.excludedTokens instanceof Set
      ? opts.excludedTokens
      : opts.excludeOccludedByTiles
      ? getTileOccludedTokens({ includeOffscreen })
      : null;
  const M = opts.transform ?? _maskRenderTextureMatrix(outRT);
  const tokens = opts.tokens ?? collectBelowTokenMaskTokens();
  const batch =
    Number(game.release.generation) === 14 &&
    PIXI.VERSION === "7.4.3" &&
    !getMaskRenderTextureWorldAtlas(outRT) &&
    _supportsLevelCoverBatchTarget(outRT) &&
    outRT.width === r.screen.width &&
    outRT.height === r.screen.height &&
    !opts.shouldIncludeToken &&
    Array.isArray(tokens)
      ? (_tmpDynamicRingMaskBatch ??= new DynamicRingMaskBatch())
      : null;
  const counts = batch ? new Map() : null;
  if (batch)
    for (const token of tokens) {
      if (token?.hasDynamicRing && token.mesh) counts.set(token.mesh, (counts.get(token.mesh) ?? 0) + 1);
    }
  const individual = (mesh) => {
    const oldBM = mesh.blendMode;
    const oldAlph = mesh.worldAlpha;
    try {
      mesh.blendMode = PIXI.BLEND_MODES.NORMAL;
      mesh.worldAlpha = 1;
      renderTexturePass(r, mesh, { renderTexture: outRT, clear: false, transform: M, skipUpdateTransform: false });
    } finally {
      mesh.blendMode = oldBM;
      mesh.worldAlpha = oldAlph;
    }
  };
  let group = [];
  const flush = () => {
    if (!group.length) return;
    if (!batch.render(r, outRT, group, M)) for (const mesh of group) individual(mesh);
    group = [];
  };
  for (const t of tokens) {
    if (!includeOffscreen && !_tokenIntersectsViewportForMask(t)) continue;
    if (!_tokenParticipatesInBelowTokenMask(t)) continue;
    if (!t?.mesh || !t?.hasDynamicRing) continue;
    if (opts.shouldIncludeToken && !opts.shouldIncludeToken(t)) continue;
    if (respectOcclusion && _isTokenOccludedByOverhead(t)) continue;
    if (excludedTokens?.has(t)) continue;
    if (batch && counts.get(t.mesh) === 1 && batch.canRenderMesh(r, t.mesh, outRT)) group.push(t.mesh);
    else {
      flush();
      individual(t.mesh);
    }
  }
  flush();
}

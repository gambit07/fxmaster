/** Audited rendered-state access for the supported canvas mesh implementations. */
function supportedMeshClass() {
  const generation = Number(globalThis.game?.release?.generation);
  return generation === 13 || generation === 14 ? globalThis.foundry?.canvas?.primary?.PrimarySpriteMesh : null;
}

/** Return whether a mesh belongs to a supported rendered-state family. */
export function isSupportedNativeMesh(object) {
  const Mesh = supportedMeshClass();
  return typeof Mesh === "function" && object instanceof Mesh && !object.destroyed;
}

/** Read the rendered fade channels; unsupported objects return null. */
export function getRenderedOcclusionState(object) {
  return isSupportedNativeMesh(object) ? object._occlusionState ?? null : null;
}

/** Read the current hover animation; unsupported objects return null. */
export function getRenderedHoverFadeState(...candidates) {
  const Mesh = supportedMeshClass();
  if (typeof Mesh !== "function") return null;
  for (const candidate of candidates) {
    const mesh = candidate instanceof Mesh ? candidate : candidate?.mesh;
    if (!(mesh instanceof Mesh) || mesh.destroyed) continue;
    const state = mesh._hoverFadeState;
    if (state && typeof state === "object") return state;
  }

  return null;
}

/** Read the mapped occlusion elevation, including the foreground boundary rule. */
export function getRenderedOcclusionElevation(object) {
  if (Number(globalThis.game?.release?.generation) !== 14 || !isSupportedNativeMesh(object)) return null;
  const elevation = object._occlusionElevation;
  return typeof elevation === "number" && Number.isFinite(elevation) ? elevation : null;
}

/** Reject customized mesh renderers before grouped capture. */
export function hasStandardNativeMeshMethods(object, requireTransform = false, requireGeometry = false) {
  const Mesh = supportedMeshClass();
  if (!Mesh || object?.constructor !== Mesh) return false;
  const proto = Mesh.prototype;
  if (
    object.render !== PIXI.Container.prototype.render ||
    object._render !== proto._render ||
    object._updateBatchData !== proto._updateBatchData
  )
    return false;
  if (requireTransform && object.updateTransform !== proto.updateTransform) return false;
  return (
    !requireGeometry ||
    (object._renderWithCulling === proto._renderWithCulling &&
      object.getBounds === proto.getBounds &&
      object.calculateBounds === proto.calculateBounds &&
      object.calculateVertices === proto.calculateVertices &&
      object.calculateTrimmedVertices === proto.calculateTrimmedVertices &&
      object.updateUvs === proto.updateUvs)
  );
}

/** Reject customized primary batch plugins before mask reuse. */
export function hasStandardNativeBatchPlugin(plugin, Shader) {
  return (
    !!supportedMeshClass() &&
    !!plugin &&
    plugin.render === PIXI.BatchRenderer.prototype.render &&
    plugin._preRenderBatch === Shader._preRenderBatch &&
    plugin._packInterleavedGeometry === Shader._packInterleavedGeometry
  );
}

/** Append mesh-specific render inputs after conservative reuse eligibility checks. */
export function appendNativeMeshRenderState(state, object) {
  const occluded = getRenderedOcclusionState(object);
  if (!occluded) return false;
  state.push(
    object._paddingX,
    object._paddingY,
    object.unoccludedAlpha,
    object.occludedAlpha,
    getRenderedOcclusionElevation(object),
    occluded.fade,
    occluded.radial,
    occluded.vision,
    occluded.surface,
  );
  return true;
}

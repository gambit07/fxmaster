const matrixKeys = new WeakMap();
const localTransformChainKeys = new WeakMap();
const rectangleKeys = new WeakMap();
const textureKeys = new WeakMap();

/**
 * Encode freshly read affine components without discarding precision. Numeric matrices avoid temporary arrays and redundant coercion.
 * @param {PIXI.Matrix|object|null|undefined} matrix
 * @returns {string}
 */
export function matrixCacheKey(matrix) {
  if (!matrix) return "";
  const a = matrix.a;
  const b = matrix.b;
  const c = matrix.c;
  const d = matrix.d;
  const tx = matrix.tx;
  const ty = matrix.ty;
  if (
    typeof a === "number" &&
    typeof b === "number" &&
    typeof c === "number" &&
    typeof d === "number" &&
    typeof tx === "number" &&
    typeof ty === "number"
  ) {
    const cacheable = typeof matrix === "object" || typeof matrix === "function";
    const cached = cacheable ? matrixKeys.get(matrix) : null;
    if (
      cached &&
      cached.a === a &&
      cached.b === b &&
      cached.c === c &&
      cached.d === d &&
      cached.tx === tx &&
      cached.ty === ty
    )
      return cached.key;
    const key = `${Number.isFinite(a) ? a : "NaN"},${Number.isFinite(b) ? b : "NaN"},${
      Number.isFinite(c) ? c : "NaN"
    },${Number.isFinite(d) ? d : "NaN"},${Number.isFinite(tx) ? tx : "NaN"},${Number.isFinite(ty) ? ty : "NaN"}`;
    if (cacheable) matrixKeys.set(matrix, { a, b, c, d, tx, ty, key });
    return key;
  }
  return [a, b, c, d, tx, ty]
    .map((value) => (Number.isFinite(Number(value)) ? String(Number(value)) : "NaN"))
    .join(",");
}

/**
 * Encode a texture rectangle after validating current coordinates.
 *
 * @param {PIXI.Rectangle|null|undefined} rectangle
 * @returns {string}
 * @private
 */
function textureRectangleKey(rectangle) {
  if (!rectangle) return "";
  const { x, y, width, height } = rectangle;
  if (
    (typeof rectangle !== "object" && typeof rectangle !== "function") ||
    typeof x !== "number" ||
    typeof y !== "number" ||
    typeof width !== "number" ||
    typeof height !== "number"
  )
    return `${x},${y},${width},${height}`;
  const cached = rectangleKeys.get(rectangle);
  if (cached && cached.x === x && cached.y === y && cached.width === width && cached.height === height)
    return cached.key;
  const key = `${x},${y},${width},${height}`;
  rectangleKeys.set(rectangle, { x, y, width, height, key });
  return key;
}

/**
 * Encode local transforms beneath a root without including camera movement.
 *
 * Read every local transform before reusing a formatted chain signature.
 *
 * @param {PIXI.DisplayObject|null|undefined} object
 * @param {PIXI.DisplayObject|null|undefined} root
 * @returns {string}
 */
export function localTransformChainKey(object, root) {
  const cacheable = object && (typeof object === "object" || typeof object === "function");
  const previous = cacheable ? localTransformChainKeys.get(object) : null;
  const reusable = previous && previous.root === root;
  let nodes = null;
  let index = 0;
  for (let current = object; current && current !== root; current = current.parent) {
    const transform = current.transform;
    transform?.updateLocalTransform?.();
    const key = matrixCacheKey(transform?.localTransform ?? current.localTransform);
    const prior = reusable ? previous.nodes[index] : null;
    if (!nodes && (!prior || prior.object !== current || prior.key !== key)) {
      nodes = reusable ? previous.nodes.slice(0, index) : [];
    }
    if (nodes) nodes.push({ object: current, key });
    index++;
  }
  if (!nodes && reusable && index === previous.nodes.length) return previous.key;
  nodes ??= reusable ? previous.nodes.slice(0, index) : [];
  const key = nodes.map((node) => node.key).join("/");
  if (cacheable) localTransformChainKeys.set(object, { root, nodes, key });
  return key;
}

/**
 * Encode texture pixels and atlas placement used by a cached alpha mask.
 * @param {PIXI.Texture|null|undefined} texture
 * @returns {string}
 */
export function textureContentKey(texture) {
  if (!texture) return "";
  const base = texture.baseTexture;
  const id = base?.uid ?? base?.cacheId ?? base?.resource?.url ?? "";
  const dirty = base?.dirtyId ?? 0;
  const baseValid = base?.valid === false ? 0 : 1;
  const valid = texture.valid === false ? 0 : 1;
  const rotate = texture.rotate ?? 0;
  const frame = textureRectangleKey(texture.frame);
  const orig = textureRectangleKey(texture.orig);
  const trim = textureRectangleKey(texture.trim);
  const cacheable =
    (typeof texture === "object" || typeof texture === "function") &&
    (typeof id === "number" || typeof id === "string") &&
    typeof dirty === "number" &&
    typeof rotate === "number";
  const cached = cacheable ? textureKeys.get(texture) : null;
  if (
    cached &&
    cached.id === id &&
    cached.dirty === dirty &&
    cached.baseValid === baseValid &&
    cached.valid === valid &&
    cached.rotate === rotate &&
    cached.frame === frame &&
    cached.orig === orig &&
    cached.trim === trim
  )
    return cached.key;
  const key = [id, dirty, baseValid, valid, rotate, frame, orig, trim].join(":");
  if (cacheable) textureKeys.set(texture, { id, dirty, baseValid, valid, rotate, frame, orig, trim, key });
  return key;
}

/** Validate a complete render texture with normalized UV coordinates. */
export function isFullRenderTexture(texture) {
  const base = texture?.baseTexture;
  const frame = texture?.frame;
  const orig = texture?.orig;
  return (
    !!texture &&
    !texture.destroyed &&
    texture.valid === true &&
    !!base?.framebuffer &&
    !base.destroyed &&
    base.valid === true &&
    !texture.trim &&
    !texture.rotate &&
    frame?.x === 0 &&
    frame?.y === 0 &&
    frame.width === base.width &&
    frame.height === base.height &&
    orig?.width === frame.width &&
    orig?.height === frame.height
  );
}

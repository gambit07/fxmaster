const inradiusCache = new WeakMap();

/** Measure squared distance to the nearest polygon edge. */
function distanceToEdgesSquared(rings, x, y) {
  let distance = Infinity;
  for (const points of rings) {
    for (let i = 0, j = points.length - 2; i < points.length; j = i, i += 2) {
      const ax = points[j],
        ay = points[j + 1];
      const dx = points[i] - ax,
        dy = points[i + 1] - ay;
      const length = dx * dx + dy * dy;
      const t = length ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / length)) : 0;
      distance = Math.min(distance, (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2);
    }
  }
  return distance;
}

/** Estimate a conservative interior radius for each filled polygon component. */
export function estimateConstrainedRegionInradius(tree) {
  if (!tree) return 1e-6;
  const Tree = globalThis.foundry?.data?.PolygonTree;
  const cacheable = typeof Tree === "function" && tree.constructor === Tree;
  if (cacheable && inradiusCache.has(tree)) return inradiusCache.get(tree);

  let minimum = Infinity;
  for (const node of tree) {
    if (node.isHole) continue;
    const outer = node.points;
    const holes = node.children;
    const rings = [outer, ...holes.map((hole) => hole.points)];
    const points = rings.flat();
    const offsets = [];
    let offset = outer.length / 2;
    for (const hole of holes) {
      offsets.push(offset);
      offset += hole.points.length / 2;
    }
    const triangles = PIXI.utils.earcut(points, offsets, 2);
    let best = 0;
    const sample = (x, y) => {
      if (!node.polygon.contains(x, y) || holes.some((hole) => hole.polygon.contains(x, y))) return;
      best = Math.max(best, distanceToEdgesSquared(rings, x, y));
    };
    const bounds = node.bounds;
    sample(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    const stride = 3 * Math.max(1, Math.ceil(triangles.length / (3 * 512)));
    for (let i = 0; i < triangles.length; i += stride) {
      const a = triangles[i] * 2,
        b = triangles[i + 1] * 2,
        c = triangles[i + 2] * 2;
      const wa = Math.hypot(points[b] - points[c], points[b + 1] - points[c + 1]);
      const wb = Math.hypot(points[a] - points[c], points[a + 1] - points[c + 1]);
      const wc = Math.hypot(points[a] - points[b], points[a + 1] - points[b + 1]);
      const perimeter = wa + wb + wc;
      if (!perimeter) continue;
      sample(
        (wa * points[a] + wb * points[b] + wc * points[c]) / perimeter,
        (wa * points[a + 1] + wb * points[b + 1] + wc * points[c + 1]) / perimeter,
      );
    }
    if (triangles.length) minimum = Math.min(minimum, Math.sqrt(best));
  }
  const radius = minimum === Infinity ? 1e-6 : Math.max(1e-6, minimum);
  if (cacheable) inradiusCache.set(tree, radius);
  return radius;
}

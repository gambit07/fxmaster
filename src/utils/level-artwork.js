/** Reconstruct Level artwork placement from its shared texture configuration. */
export function getLevelArtworkWorldPlacement(level, texture, sceneRect) {
  const config = level?.textures;
  if (!config || !texture || !sceneRect) return null;
  const {
    anchorX = 0.5,
    anchorY = 0.5,
    offsetX = 0,
    offsetY = 0,
    fit = "fill",
    scaleX = 1,
    scaleY = 1,
    rotation = 0,
  } = config;
  const { x, y, width, height } = sceneRect;
  const tw = texture.width;
  const th = texture.height;
  if (
    ![x, y, width, height, tw, th, anchorX, anchorY, offsetX, offsetY, scaleX, scaleY, rotation].every(
      Number.isFinite,
    ) ||
    width <= 0 ||
    height <= 0 ||
    tw <= 0 ||
    th <= 0
  )
    return null;

  let sx = width / tw;
  let sy = height / th;
  switch (fit) {
    case "fill":
      break;
    case "cover":
      sx = sy = Math.max(sx, sy);
      break;
    case "contain":
      sx = sy = Math.min(sx, sy);
      break;
    case "width":
      sy = sx;
      break;
    case "height":
      sx = sy;
      break;
    default:
      return null;
  }
  sx *= scaleX;
  sy *= scaleY;
  const radians = (rotation * Math.PI) / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  const a = cos * sx;
  const b = sin * sx;
  const c = -sin * sy;
  const d = cos * sy;
  const tx = x + width / 2 + offsetX - a * anchorX * tw - c * anchorY * th;
  const ty = y + height / 2 + offsetY - b * anchorX * tw - d * anchorY * th;
  return { matrix: new PIXI.Matrix(a, b, c, d, tx, ty), width: tw, height: th };
}

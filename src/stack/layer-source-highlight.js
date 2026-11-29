/** Resolve the authored document and current placeable for a stack row. */
export function resolveLayerRowSource(row, scene = canvas?.scene) {
  if (!row || !scene) return null;
  if (row.scope === "region") {
    const document = scene.regions?.get?.(row.ownerId);
    return document ? { document, object: canvas?.regions?.get?.(row.ownerId) ?? document.object ?? null } : null;
  }
  if (row.scope === "tile") {
    const document = scene.tiles?.get?.(row.ownerId);
    return document ? { document, object: canvas?.tiles?.get?.(row.ownerId) ?? document.object ?? null } : null;
  }
  return row.scope === "scene" ? { document: scene, object: null } : null;
}

/** Transient outlines identify layer sources without triggering native tile hover fade. */
export class LayerSourceHighlight {
  constructor() {
    this._tick = this._draw.bind(this);
    this._tearDown = Hooks.on("canvasTearDown", () => this.hide());
    this.row = null;
    this.graphics = null;
    this._ticker = null;
    this._state = null;
  }

  show(row) {
    this.row = row;
    this._state = null;
    this._draw();
    if (!this._ticker && canvas?.app?.ticker) {
      this._ticker = canvas.app.ticker;
      this._ticker.add(this._tick, this, PIXI.UPDATE_PRIORITY?.LOW ?? -25);
    }
  }

  hide() {
    this.row = null;
    this._state = null;
    this._ticker?.remove(this._tick, this);
    this._ticker = null;
    this.graphics?.destroy?.();
    this.graphics = null;
  }

  destroy() {
    this.hide();
    Hooks.off("canvasTearDown", this._tearDown);
  }

  _draw() {
    const row = this.row;
    const scene = canvas?.scene;
    const source = resolveLayerRowSource(row, scene);
    const parent = canvas?.interface;
    if (!source || !parent || !canvas?.ready) {
      this.hide();
      return;
    }
    const doc = source.document;
    const tree = row.scope === "region" ? source.object?.animationState?.polygonTree ?? doc.polygonTree : null;
    const shape = row.scope === "tile" ? doc.shape ?? doc : null;
    const rect = row.scope === "scene" ? canvas?.dimensions?.sceneRect : null;
    const zoom = Math.max(0.01, Math.abs(Number(canvas.stage?.scale?.x) || 1));
    const state = [
      scene,
      parent,
      tree,
      shape,
      shape?.x,
      shape?.y,
      shape?.width,
      shape?.height,
      shape?.rotation,
      shape?.anchorX,
      shape?.anchorY,
      rect?.x,
      rect?.y,
      rect?.width,
      rect?.height,
      zoom,
    ];
    if (this._state?.length === state.length && state.every((value, index) => Object.is(value, this._state[index])))
      return;
    this._state = state;
    if (!this.graphics || this.graphics.destroyed || this.graphics.parent !== parent) {
      this.graphics?.destroy?.();
      this.graphics = parent.addChild(new PIXI.Graphics());
      this.graphics.name = "fxmasterLayerSourceHighlight";
      this.graphics.eventMode = "none";
      this.graphics.interactiveChildren = false;
      this.graphics.zIndex = Number.MAX_SAFE_INTEGER;
    }
    const graphics = this.graphics;
    graphics.clear();
    const draw = () => {
      if (tree?.drawShape) tree.drawShape(graphics);
      else if (shape) {
        const width = Math.max(0, Number(shape.width) || 0);
        const height = Math.max(0, Number(shape.height) || 0);
        const anchorX = Number(shape.anchorX ?? 0.5);
        const anchorY = Number(shape.anchorY ?? 0.5);
        const angle = ((Number(shape.rotation) || 0) * Math.PI) / 180;
        const x = (Number(shape.x) || 0) + (shape === doc ? width * 0.5 : 0);
        const y = (Number(shape.y) || 0) + (shape === doc ? height * 0.5 : 0);
        const c = Math.cos(angle),
          s = Math.sin(angle);
        const points = [];
        for (const [u, v] of [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 1],
        ]) {
          const px = (u - anchorX) * width,
            py = (v - anchorY) * height;
          points.push(x + px * c - py * s, y + px * s + py * c);
        }
        graphics.drawPolygon(points);
      } else if (rect) graphics.drawRect(rect.x, rect.y, rect.width, rect.height);
    };
    graphics.lineStyle(5 / zoom, 0x000000, 0.8);
    draw();
    graphics.lineStyle(3 / zoom, 0xffcf58, 1);
    draw();
  }
}

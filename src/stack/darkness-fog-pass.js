/** Select the point at which Foundry should light the scene and apply visibility. Rows run from bottom to top. */
export function darknessFogPlacement(rows) {
  const index = rows.findIndex((row) => row.kind === "fog");
  if (index <= 0) return "native";
  let above = false;
  for (let i = 0; i < rows.length; i++) {
    const kind = rows[i].kind;
    if (kind !== "particle" && kind !== "filter" && kind !== "grid") continue;
    if (i > index) return above ? "between" : "native";
    above = true;
  }
  return above ? "before" : "native";
}

/** Supply the lower stack to Foundry's primary group during an offscreen lighting and visibility pass. */
export class DarknessFogInput extends PIXI.Container {
  constructor() {
    super();
    this.name = "fxmasterDarknessFogInput";
    this.eventMode = "none";
    this.elevation = this.sortLayer = this.sort = this.zIndex = Infinity;
    this.visible = false;
    this.drawn = false;
    /** The input already uses screen coordinates. Keep the sprite outside the transformed scene graph. */
    this.sprite = new PIXI.Sprite(PIXI.Texture.EMPTY);
    this.sprite.blendMode = PIXI.BLEND_MODES.NONE;
  }

  /** Keep a stable final child between captures to avoid sorting the primary group on every frame. */
  begin(primary, texture) {
    if (this.parent !== primary) primary.addChild(this);
    const last = primary.children.length - 1;
    if (primary.children[last] !== this) primary.setChildIndex(this, last);
    this.sprite.texture = texture;
    this.drawn = false;
    this.visible = true;
    primary.renderDirty = true;
  }

  /** Submit the screen-aligned input before native ambience, light sources and vision are resolved. */
  render(renderer) {
    if (!this.visible) return;
    this.sprite.render(renderer);
    this.drawn = true;
  }

  /** Release the borrowed texture and invalidate the native buffer before the main canvas draw. */
  end() {
    this.visible = false;
    this.sprite.texture = PIXI.Texture.EMPTY;
    if (this.parent) this.parent.renderDirty = true;
  }

  /** Release only the display objects owned by the compositor. */
  destroy() {
    this.end();
    this.sprite.destroy();
    super.destroy();
  }
}

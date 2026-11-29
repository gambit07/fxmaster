/** Retain tile mask sprite content while live visibility and occlusion remain caller-owned. */
export class TileSpriteContent {
  constructor(limit = 2048) {
    this.limit = limit;
    this.scope = null;
    this.entries = new Map();
    this.sprites = new WeakMap();
  }

  /** Release owned sprites without destroying borrowed source textures. */
  _destroy(entry) {
    this.sprites.delete(entry.sprite);
    if (!entry.sprite.destroyed) entry.sprite.destroy({ children: false, texture: false, baseTexture: false });
  }

  /** Retire leased entries until their render submission releases them. */
  clear() {
    for (const entry of this.entries.values()) {
      entry.retired = true;
      if (!entry.leased) this._destroy(entry);
    }
    this.entries.clear();
    this.scope = null;
  }

  /** Acquire a dedicated sprite, retaining the original pool for overlapping leases and capacity overflow. */
  acquire(icon, texture, scene, primary) {
    if (!scene || !primary || !icon || typeof icon !== "object") return null;
    if (this.scope?.scene !== scene || this.scope.primary !== primary) {
      this.clear();
      this.scope = { scene, primary };
    }
    let entry = this.entries.get(icon);
    if (entry?.leased) return null;
    if (entry?.sprite.destroyed) {
      this.entries.delete(icon);
      this.sprites.delete(entry.sprite);
      entry = null;
    }
    if (!entry) {
      if (this.entries.size >= this.limit) {
        for (const [key, old] of this.entries) {
          if (old.leased) continue;
          this.entries.delete(key);
          this._destroy(old);
          break;
        }
      }
      if (this.entries.size >= this.limit) return null;
      entry = { sprite: new PIXI.Sprite(texture), leased: false, retired: false, matrix: null, pose: null };
      this.entries.set(icon, entry);
      this.sprites.set(entry.sprite, entry);
    }
    if (entry.sprite.texture !== texture) entry.sprite.texture = texture;
    entry.leased = true;
    return entry.sprite;
  }

  /** Compare fresh source matrices and current sprite properties before reusing transform setup. */
  applyTransform(sprite, matrix) {
    const entry = this.sprites.get(sprite);
    if (!entry || entry.retired || !entry.leased) return false;
    const values = [matrix.a, matrix.b, matrix.c, matrix.d, matrix.tx, matrix.ty];
    const pose = () => [
      sprite.position.x,
      sprite.position.y,
      sprite.scale.x,
      sprite.scale.y,
      sprite.rotation,
      sprite.skew.x,
      sprite.skew.y,
      sprite.pivot.x,
      sprite.pivot.y,
    ];
    if (
      entry.matrix &&
      values.every((value, index) => Object.is(value, entry.matrix[index])) &&
      pose().every((value, index) => Object.is(value, entry.pose[index]))
    ) {
      return true;
    }
    sprite.transform.setFromMatrix(matrix);
    entry.matrix = values;
    entry.pose = pose();
    return true;
  }

  /** Return owned sprites separately from the shared transient sprite pool. */
  release(sprite) {
    const entry = this.sprites.get(sprite);
    if (!entry) return false;
    if (sprite.parent) sprite.parent.removeChild(sprite);
    entry.leased = false;
    if (entry.retired) this._destroy(entry);
    return true;
  }
}

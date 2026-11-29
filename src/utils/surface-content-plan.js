/** Retain audited Tile ownership independently of camera, visibility and occlusion. */
export class SurfaceContentPlan {
  constructor() {
    this.header = null;
    this.records = new WeakMap();
    this.methods = new WeakMap();
  }

  /** Release borrowed scene objects without owning render resources. */
  clear() {
    this.header = null;
    this.records = new WeakMap();
  }

  /** Recognize the audited public ownership implementations once per function identity. */
  _methodMatches(method, expected) {
    if (typeof method !== "function") return false;
    let key = this.methods.get(method);
    if (!key) {
      let hash = 2166136261;
      for (const character of Function.prototype.toString.call(method).replaceAll("\r\n", "\n")) {
        hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
      }
      key = (hash >>> 0).toString(16).padStart(8, "0");
      this.methods.set(method, key);
    }
    return key === expected;
  }

  /** Compare current structural inputs without serializing camera-dependent state. */
  _equal(values, prior) {
    return !!prior && values.length === prior.length && values.every((value, index) => Object.is(value, prior[index]));
  }

  /** Validate ordered native assignments, retaining in-place membership changes. */
  _assignments(value, levelIds, fields) {
    if (
      !(value instanceof Set) ||
      Object.getPrototypeOf(value) !== Set.prototype ||
      Reflect.ownKeys(value).length ||
      value.has !== Set.prototype.has ||
      value[Symbol.iterator] !== Set.prototype[Symbol.iterator] ||
      !value.size ||
      value.size > 128
    )
      return false;
    for (const id of value) {
      if (typeof id !== "string" || !id || !levelIds.has(id)) return false;
      fields.push(id);
    }
    return true;
  }

  /** Read only inputs used by the audited native ownership path. */
  _surface(mesh, specification, levelIds, fields) {
    const { scene, primary, Mesh, Tile, Document, included } = specification;
    const object = mesh?.object;
    const document = object?.document;
    if (
      !mesh ||
      mesh.destroyed ||
      mesh.constructor !== Mesh ||
      Object.getPrototypeOf(mesh) !== Mesh.prototype ||
      mesh.parent !== primary ||
      object?.constructor !== Tile ||
      Object.getPrototypeOf(object) !== Tile.prototype ||
      document?.constructor !== Document ||
      Object.getPrototypeOf(document) !== Document.prototype ||
      document.parent !== scene ||
      document.document != null ||
      (mesh.document != null && mesh.document !== document) ||
      mesh.level != null ||
      object.level != null ||
      document.level != null ||
      document.includedInLevel !== included ||
      Object.hasOwn(document, "includedInLevel") ||
      document.schema !== Document.schema ||
      document.schema?.has?.("levels") !== true
    )
      return undefined;
    const raw = document.levels;
    if ((mesh.levels != null && mesh.levels !== raw) || (object.levels != null && object.levels !== raw))
      return undefined;
    const elevation = Number(mesh.elevation ?? document.elevation ?? object.elevation ?? Number.NaN);
    if (!Number.isFinite(elevation)) return undefined;
    fields.push(
      mesh,
      object,
      document,
      document.schema,
      raw,
      mesh.document,
      mesh.levels,
      object.levels,
      mesh.elevation,
      document.elevation,
      object.elevation,
      elevation,
    );
    return this._assignments(raw, levelIds, fields) ? elevation : undefined;
  }

  /**
   * Validate common ownership inputs once, then classify only the meshes the caller visits.
   * @param {object} specification Native classes, Level registry and artwork for this scan.
   * @param {Function} resolve Strict ownership resolver for new or changed meshes.
   * @returns {((mesh:object) => object|null)|null} A validated record, or null to use the live path.
   */
  createLookup(specification, resolve) {
    const { board, scene, primary, level, levels, meshes, texturePlan, Mesh, Tile, Document, Canvas } = specification;
    const included = Document?.prototype?.includedInLevel;
    const infer = Canvas?.prototype?.inferLevelFromElevation;
    if (
      Number(globalThis.game?.release?.generation) !== 14 ||
      !board ||
      !scene ||
      !primary ||
      !level ||
      !Mesh ||
      !Tile ||
      !Document ||
      !Canvas ||
      board.inferLevelFromElevation !== infer ||
      Object.hasOwn(board, "inferLevelFromElevation") ||
      !this._methodMatches(included, "f7c3020e") ||
      !this._methodMatches(infer, "48b5b042") ||
      !Array.isArray(meshes) ||
      meshes.length > 4096 ||
      !Array.isArray(levels) ||
      !levels.length ||
      levels.length > 128 ||
      !texturePlan?.byNormalizedSrc ||
      typeof scene.levels?.keys !== "function" ||
      typeof scene.levels?.get !== "function"
    ) {
      this.clear();
      return null;
    }
    const header = [
      board,
      scene,
      primary,
      level,
      Mesh,
      Tile,
      Document,
      Canvas,
      included,
      infer,
      texturePlan,
      scene.levels,
    ];
    const ids = new Set();
    for (const entry of levels) {
      if (
        ids.size >= 128 ||
        !entry?.id ||
        typeof entry.id !== "string" ||
        entry.parent !== scene ||
        ids.has(entry.id)
      ) {
        this.clear();
        return null;
      }
      ids.add(entry.id);
      header.push(entry, entry.id, entry.elevation?.bottom, entry.elevation?.top, entry.isVisible, entry.isView);
    }
    header.push(null);
    let count = 0;
    for (const id of scene.levels.keys()) {
      if (++count > 128 || !ids.has(id)) {
        this.clear();
        return null;
      }
      header.push(id, scene.levels.get(id));
    }
    if (count !== ids.size) {
      this.clear();
      return null;
    }
    if (!this._equal(header, this.header)) {
      this.records = new WeakMap();
      this.header = header;
    }
    const surfaceSpecification = { scene, primary, Mesh, Tile, Document, included };
    const fields = [];
    return (mesh) => {
      fields.length = 0;
      let elevation;
      try {
        elevation = this._surface(mesh, surfaceSpecification, ids, fields);
      } catch {
        return null;
      }
      if (elevation === undefined) return null;
      const previous = this.records.get(mesh);
      if (previous && this._equal(fields, previous.fields)) {
        return previous;
      }
      const surface = { mesh, object: mesh.object, document: mesh.object.document, level: null, elevation };
      let result;
      try {
        result = resolve(surface);
      } catch {
        this.records.delete(mesh);
        return null;
      }
      const owner = typeof result === "string" ? result : result?.size === 1 ? result.values().next().value : null;
      const record = { mesh, surface, fields: fields.slice(), levelId: ids.has(owner) ? owner : null };
      this.records.set(mesh, record);
      return record;
    };
  }

  /**
   * Collect ordered surface ownership records for suppression planning.
   * @param {object} specification
   * @param {Function} resolve
   * @returns {object[]|null}
   */
  prepare(specification, resolve) {
    if (specification.texturePlan?.byNormalizedSrc?.size !== 0) {
      this.clear();
      return null;
    }
    const lookup = this.createLookup(specification, resolve);
    if (!lookup) return null;
    const { meshes } = specification;
    const records = [];
    for (const mesh of meshes) {
      const record = lookup(mesh);
      records.push(record ?? { mesh, levelId: null });
    }
    return records;
  }
}

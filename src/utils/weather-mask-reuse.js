import { resolveTilePlaceable } from "./canvas-helpers.js";
import {
  hasStandardNativeMeshMethods,
  hasStandardNativeBatchPlugin,
  appendNativeMeshRenderState,
} from "./native-render-state.js";
import { getRenderTexturePassFailureRevision } from "./render-texture-pass.js";

/** Reuse the last completed scene Color weather mask while supported rendered inputs remain unchanged. */
export class WeatherMaskReuse {
  constructor(owner) {
    this.owner = owner;
    this.prior = null;
    this.spare = [];
    this.target = null;
    this.targetRevision = null;
    this.camera = [];
    this.frame = -1;
    this.pending = false;
    this.native = null;
    this.seen = new Set();
  }

  /** Release borrowed state without destroying canvas-owned textures. */
  clear() {
    this.#forget();
    this.camera.length = 0;
    this.frame = -1;
    this.native = null;
  }

  /** Drop a stale completed result. */
  #forget() {
    if (this.prior) this.prior.length = 0;
    this.spare.length = 0;
    this.prior = null;
    this.target = null;
    this.targetRevision = null;
    this.pending = false;
    this.seen.clear();
    return null;
  }

  /** Recognize the supplied native render family without changing its methods. */
  #nativeTypes() {
    if (this.native === false) return null;
    const types = globalThis.foundry?.canvas;
    const Mesh = types?.primary?.PrimarySpriteMesh;
    const Shader = types?.rendering?.shaders?.PrimaryBaseSamplerShader;
    const Mask = types?.layers?.CanvasOcclusionMask;
    const Cached = types?.containers?.CachedContainer;
    const Group = types?.groups?.PrimaryCanvasGroup;
    const Tile = types?.placeables?.Tile;
    if (
      Number(globalThis.game?.release?.generation) !== 14 ||
      PIXI.VERSION !== "7.4.3" ||
      !Mesh ||
      !Shader ||
      !Mask ||
      !Cached ||
      !Group ||
      !Tile
    )
      return null;
    const methods = [
      Cached.prototype.render,
      Mesh.prototype._render,
      Shader._preRenderBatch,
      Shader._packInterleavedGeometry,
      Mask.prototype._updateOcclusionMask,
      Mask.prototype.mapElevation,
    ];
    if (!this.native) {
      const expected = ["23bce4b0", "7a4449e3", "be24db1b", "5000f2a9", "ca6fb291", "9b66310e"];
      for (let index = 0; index < methods.length; index++) {
        if (typeof methods[index] !== "function") return null;
        let value = 2166136261;
        for (const character of Function.prototype.toString.call(methods[index]))
          value = Math.imul(value ^ character.charCodeAt(0), 16777619);
        if ((value >>> 0).toString(16).padStart(8, "0") !== expected[index]) {
          this.native = false;
          return null;
        }
      }
      this.native = { Mesh, Shader, Mask, Cached, Group, Tile, methods };
    }
    const native = this.native;
    return native.Mesh === Mesh &&
      native.Shader === Shader &&
      native.Mask === Mask &&
      native.Cached === Cached &&
      native.Group === Group &&
      native.Tile === Tile &&
      methods.every((method, index) => method === native.methods[index])
      ? native
      : null;
  }

  /** Append a matrix without requesting transform or bounds generation. */
  #matrix(state, matrix) {
    if (!matrix || ![matrix.a, matrix.b, matrix.c, matrix.d, matrix.tx, matrix.ty].every(Number.isFinite)) return false;
    state.push(matrix.a, matrix.b, matrix.c, matrix.d, matrix.tx, matrix.ty);
    return true;
  }

  /** Track ancestor transforms without applying parent effects to an isolated mask capture. */
  #transformChain(state, object) {
    let depth = 0;
    for (let current = object; current; current = current.parent) {
      if (++depth > 16 || current.destroyed) return false;
      state.push(
        current,
        current.parent,
        current.visible,
        current.renderable,
        current.alpha,
        current.worldAlpha,
        current.position?.x,
        current.position?.y,
        current.scale?.x,
        current.scale?.y,
        current.skew?.x,
        current.skew?.y,
        current.pivot?.x,
        current.pivot?.y,
        current.rotation,
      );
      if (!this.#matrix(state, current.worldTransform)) return false;
    }
    state.push(null);
    return true;
  }

  /** Read revisioned occlusion geometry so redraws cannot hide behind an unchanged texture revision. */
  #occlusion(state, mask, native) {
    const texture = mask?.renderTexture,
      base = texture?.baseTexture;
    if (
      mask?.constructor !== native.Mask ||
      mask.render !== native.Cached.prototype.render ||
      mask.destroyed ||
      mask._updateOcclusionMask !== native.Mask.prototype._updateOcclusionMask ||
      mask.mapElevation !== native.Mask.prototype.mapElevation
    )
      return false;
    if (mask.renderDirty || mask.autoRender || mask.renderable !== true) return false;
    if (mask.sprite || mask.displayed || mask.filters?.length || mask.mask) return false;
    if (!texture?.valid || texture.destroyed || !base?.valid || base.destroyed) return false;
    if (mask.children?.length !== 2 || mask.children[0] !== mask.tokens || mask.children[1] !== mask.surfaces)
      return false;
    if (!this.#transformChain(state, mask)) return false;
    state.push(
      mask,
      texture,
      base,
      base.dirtyId,
      base.dirtyStyleId,
      base.alphaMode,
      base.scaleMode,
      texture.width,
      texture.height,
      texture.resolution,
      mask.vision,
      mask.mapElevation,
      mask.clearColor?.[0],
      mask.clearColor?.[1],
      mask.clearColor?.[2],
      mask.clearColor?.[3],
    );
    for (const graphic of [mask.tokens, mask.surfaces]) {
      const geometry = graphic?.geometry,
        colorMask = graphic?.mask;
      if (graphic?.constructor !== PIXI.LegacyGraphics || graphic.parent !== mask || graphic.destroyed) return false;
      if (
        graphic.render !== PIXI.Container.prototype.render ||
        graphic._render !== PIXI.LegacyGraphics.prototype._render
      )
        return false;
      if (graphic.shader || graphic.filters?.length || graphic.children?.length || graphic.pluginName !== "batch")
        return false;
      if (
        geometry?.constructor !== PIXI.GraphicsGeometry ||
        geometry.clear !== PIXI.GraphicsGeometry.prototype.clear ||
        geometry.drawShape !== PIXI.GraphicsGeometry.prototype.drawShape ||
        geometry.invalidate !== PIXI.GraphicsGeometry.prototype.invalidate
      )
        return false;
      if (
        !Number.isSafeInteger(geometry.dirty) ||
        geometry.dirty < 0 ||
        !Number.isSafeInteger(geometry.clearDirty) ||
        !Array.isArray(geometry.graphicsData) ||
        geometry.graphicsData.length > 8192
      )
        return false;
      if (colorMask && (colorMask.constructor !== PIXI.MaskData || colorMask.maskObject)) return false;
      state.push(
        graphic,
        geometry,
        geometry.dirty,
        geometry.clearDirty,
        geometry.graphicsData,
        geometry.graphicsData.length,
        graphic.visible,
        graphic.renderable,
        graphic.alpha,
        graphic.worldAlpha,
        graphic.tint,
        graphic.blendMode,
        graphic.position?.x,
        graphic.position?.y,
        graphic.scale?.x,
        graphic.scale?.y,
        graphic.skew?.x,
        graphic.skew?.y,
        graphic.pivot?.x,
        graphic.pivot?.y,
        graphic.rotation,
        colorMask,
        colorMask?.type,
        colorMask?.enabled,
        colorMask?.colorMask,
      );
      if (!this.#matrix(state, graphic.worldTransform)) return false;
    }
    return true;
  }

  /** Read static source revisions and the native compressed mip layout. */
  #resource(state, resource) {
    const Type = resource?.constructor;
    if (
      !Type ||
      resource.destroyed ||
      ![PIXI.ImageResource, PIXI.ImageBitmapResource, PIXI.CompressedTextureResource].includes(Type) ||
      resource.upload !== Type.prototype.upload
    )
      return false;
    state.push(
      resource,
      resource.source,
      resource.width,
      resource.height,
      resource.loaded,
      resource.source?.src,
      resource.source?.currentSrc,
      resource.source?.complete,
      resource.source?.naturalWidth,
      resource.source?.naturalHeight,
    );
    if (Type !== PIXI.CompressedTextureResource) return true;
    const levels = resource._levelBuffers;
    if (
      !Number.isFinite(resource.format) ||
      !Number.isInteger(resource.levels) ||
      resource.levels < 1 ||
      resource.levels > 16 ||
      !Array.isArray(levels) ||
      levels.length !== resource.levels
    )
      return false;
    state.push(resource.format, resource.levels, resource.isPremultiplied, levels);
    for (let index = 0; index < levels.length; index++) {
      const level = levels[index],
        buffer = level?.levelBuffer;
      if (
        level?.levelID !== index ||
        !Number.isInteger(level.levelWidth) ||
        level.levelWidth < 1 ||
        !Number.isInteger(level.levelHeight) ||
        level.levelHeight < 1 ||
        !ArrayBuffer.isView(buffer) ||
        buffer.byteLength < 1
      )
        return false;
      state.push(
        level,
        level.levelID,
        level.levelWidth,
        level.levelHeight,
        buffer,
        buffer.buffer,
        buffer.byteOffset,
        buffer.byteLength,
      );
    }
    return true;
  }

  /** Capture all selected native Tile inputs, including offscreen entries and both authored and rendered state. */
  #state(row, target, subset, native) {
    const board = globalThis.canvas,
      renderer = board?.app?.renderer,
      primary = board?.primary;
    const registry = Object.getOwnPropertyDescriptor(primary ?? {}, "objects")?.value;
    const base = target?.baseTexture,
      frame = target?.frame,
      orig = target?.orig;
    if (!board?.ready || board.loading) return null;
    if (primary?.constructor !== native.Group || primary.destroyed) return null;
    if (!Array.isArray(registry)) return null;
    if (Object.getPrototypeOf(registry) !== Array.prototype || Object.hasOwn(registry, Symbol.iterator)) return null;
    if (registry.length > 4096) return null;
    if (!target?.valid || target.destroyed || !base?.valid || base.destroyed || !base.framebuffer) return null;
    if (target.trim || target.rotate || target.multisample || target.resolution !== 1) return null;
    if (target.__fxmasterMaskSpace === "world" || target.__fxmasterCoverageKind !== "tiles") return null;
    if (
      frame?.x !== 0 ||
      frame?.y !== 0 ||
      frame.width !== base.width ||
      frame.height !== base.height ||
      orig?.width !== frame.width ||
      orig?.height !== frame.height
    )
      return null;
    if (
      renderer?.resolution !== 1 ||
      renderer.context?.isLost ||
      target.width !== renderer.screen.width ||
      target.height !== renderer.screen.height
    )
      return null;
    if (renderer.mask?.maskStack?.length) return null;
    if (renderer.filter?.defaultFilterStack?.length > 1) return null;
    const state = this.spare;
    state.length = 0;
    state.push(
      board,
      board.scene,
      board.level,
      primary,
      renderer,
      renderer.CONTEXT_UID,
      renderer.screen.width,
      renderer.screen.height,
      renderer.resolution,
      board.screenDimensions?.[0],
      board.screenDimensions?.[1],
      row.uid,
      subset.key,
      target,
      base,
      base.dirtyStyleId,
      base.alphaMode,
      base.scaleMode,
      base.mipmap,
      base.wrapMode,
      getRenderTexturePassFailureRevision(renderer),
    );
    if (!this.#transformChain(state, primary) || !this.#occlusion(state, board.masks?.occlusion, native)) return null;
    const plugin = renderer.plugins?.[native.Shader.classPluginName],
      shader = plugin?._shader,
      tint = shader?.uniforms?.tint;
    if (!hasStandardNativeBatchPlugin(plugin, native.Shader)) return null;
    state.push(
      plugin,
      shader,
      shader?.program,
      shader?.program?.vertexSrc,
      shader?.program?.fragmentSrc,
      tint?.[0],
      tint?.[1],
      tint?.[2],
      tint?.[3],
      subset.ids.size,
    );
    for (const id of subset.ids) state.push(id);
    let meshes = 0;
    this.seen.clear();
    for (const mesh of registry) {
      if (!mesh || mesh.destroyed || mesh.inPrimary !== true || this.seen.has(mesh)) continue;
      const tile = resolveTilePlaceable(mesh),
        document = tile?.document;
      if (document?.documentName !== "Tile" || !subset.ids.has(document.id)) continue;
      this.seen.add(mesh);
      if (++meshes > 512) return null;
      if (
        tile.constructor !== native.Tile ||
        mesh.constructor !== native.Mesh ||
        mesh.parent !== primary ||
        !hasStandardNativeMeshMethods(mesh, true, true)
      )
        return null;
      if (mesh.children?.length || mesh.mask || mesh.filters?.length || mesh.cullArea) return null;
      if (
        mesh.blendMode !== PIXI.BLEND_MODES.NORMAL ||
        mesh.shader?.constructor !== native.Shader ||
        !mesh.shader.enabled ||
        mesh.pluginName !== native.Shader.classPluginName ||
        mesh.pluginName !== mesh.shader.pluginName
      )
        return null;
      const modes = document.occlusion?.modes,
        hovered = mesh._hoverFadeState,
        texture = mesh.texture,
        source = texture?.baseTexture;
      if (!(modes instanceof Set) || modes.has(CONST.OCCLUSION_MODES.RADIAL) || modes.has(CONST.OCCLUSION_MODES.VISION))
        return null;
      if (!(document.levels instanceof Set)) return null;
      if (!hovered || hovered.fading) return null;
      if (!texture?.valid || texture.destroyed || !source?.valid || source.destroyed || source === base) return null;
      if (!this.#resource(state, source.resource)) return null;
      const shape = document.shape;
      state.push(
        mesh,
        tile,
        document,
        document.id,
        mesh.textureAlphaThreshold,
        mesh._textureAlphaData,
        mesh._textureAlphaData?.data,
        mesh._textureAlphaData?.width,
        mesh._textureAlphaData?.height,
        mesh._textureAlphaData?.minX,
        mesh._textureAlphaData?.minY,
        mesh._textureAlphaData?.maxX,
        mesh._textureAlphaData?.maxY,
        mesh.shader,
        mesh.shader.program,
        mesh.shader.program?.vertexSrc,
        mesh.shader.program?.fragmentSrc,
        mesh.roundPixels,
        mesh.cullable,
        mesh.alpha,
        mesh.worldAlpha,
        mesh.visible,
        mesh.renderable,
        mesh.tint,
        mesh.alphaMode,
        mesh.anchor?.x,
        mesh.anchor?.y,
        mesh.elevation,
        mesh.sortLayer,
        mesh.sort,
        mesh.zIndex,
        mesh._lastSortedIndex,
        mesh.position?.x,
        mesh.position?.y,
        mesh.scale?.x,
        mesh.scale?.y,
        mesh.skew?.x,
        mesh.skew?.y,
        mesh.pivot?.x,
        mesh.pivot?.y,
        mesh.rotation,
        hovered.hovered,
        hovered.faded,
        hovered.fading,
        hovered.occlusion,
        tile.visible,
        tile.isVisible,
        tile.renderable,
        tile.occluded,
        tile.alpha,
        document.hidden,
        document.alpha,
        document.elevation,
        document.x,
        document.y,
        document.width,
        document.height,
        document.rotation,
        document.sort,
        document.restrictions?.weather,
        document.flags?.fxmaster?.restrictsFilters,
        document.flags?.fxmaster?.restrictsParticles,
        document.texture?.src,
        document.texture?.anchorX,
        document.texture?.anchorY,
        document.texture?.scaleX,
        document.texture?.scaleY,
        shape,
        shape?.x,
        shape?.y,
        shape?.width,
        shape?.height,
        shape?.rotation,
        shape?.anchorX,
        shape?.anchorY,
        texture,
        texture._updateID,
        texture.rotate,
        texture.defaultAnchor?.x,
        texture.defaultAnchor?.y,
        source,
        source.dirtyId,
        source.dirtyStyleId,
        source.alphaMode,
        source.scaleMode,
        source.width,
        source.height,
        source.resolution,
        source.mipmap,
        source.wrapMode,
        source.format,
        source.type,
        modes.size,
        ...modes,
        document.levels.size,
      );
      for (const id of document.levels) state.push(id);
      if (!this.#matrix(state, mesh.worldTransform)) return null;
      if (!appendNativeMeshRenderState(state, mesh)) return null;
      for (const rectangle of [texture.frame, texture.orig, texture.trim])
        state.push(rectangle?.x, rectangle?.y, rectangle?.width, rectangle?.height);
      for (const values of [mesh.vertexData, mesh.uvs, mesh.indices]) {
        if (!values || !Number.isSafeInteger(values.length) || values.length > 16) return null;
        state.push(values, values.length);
        for (const value of values) {
          if (!Number.isFinite(value)) return null;
          state.push(value);
        }
      }
    }
    this.seen.clear();
    return meshes ? state : null;
  }

  /** Borrow the existing output only for consecutive stationary scene Color frames. */
  find(row, target, subset, mode) {
    this.pending = false;
    if (
      typeof row?.uid !== "string" ||
      !row.uid ||
      row.kind !== "filter" ||
      row.scope !== "scene" ||
      row.effectType !== "color" ||
      mode !== "weatherReveal" ||
      this.owner._rowFlagsFrameCache?.get(`belowTiles:${row.kind}:${row.uid}`) !== false ||
      !(subset?.ids instanceof Set) ||
      !subset.ids.size ||
      subset.ids.size > 512
    )
      return this.#forget();
    try {
      const native = this.#nativeTypes(),
        board = globalThis.canvas,
        matrix = board?.stage?.worldTransform;
      if (!native || !matrix) return this.#forget();
      const camera = this.camera,
        serial = this.owner._renderFrameSerial;
      const moved =
        camera.length !== 6 ||
        camera[0] !== matrix.a ||
        camera[1] !== matrix.b ||
        camera[2] !== matrix.c ||
        camera[3] !== matrix.d ||
        camera[4] !== matrix.tx ||
        camera[5] !== matrix.ty ||
        this.frame + 1 !== serial;
      camera[0] = matrix.a;
      camera[1] = matrix.b;
      camera[2] = matrix.c;
      camera[3] = matrix.d;
      camera[4] = matrix.tx;
      camera[5] = matrix.ty;
      this.frame = serial;
      if (moved) return this.#forget();
      this.pending = true;
      this.paintRevision = getRenderTexturePassFailureRevision(board.app.renderer);
      if (this.prior && this.target === target && this.targetRevision === target?.baseTexture?.dirtyId) {
        const state = this.#state(row, target, subset, native);
        if (!state) return this.#forget();
        if (state.length === this.prior.length && state.every((value, index) => Object.is(value, this.prior[index]))) {
          this.spare = this.prior;
          this.prior = state;
          return target;
        }
      }
      return null;
    } catch (_error) {
      return this.#forget();
    }
  }

  /** Remember a completed render only when every supported input remains available and no owned pass failed. */
  remember(row, target, subset) {
    if (!this.pending) return;
    this.pending = false;
    try {
      const native = this.#nativeTypes(),
        renderer = globalThis.canvas?.app?.renderer;
      if (!native || this.paintRevision !== getRenderTexturePassFailureRevision(renderer)) {
        this.#forget();
        return;
      }
      const state = this.#state(row, target, subset, native);
      if (!state) {
        this.#forget();
        return;
      }
      this.spare = this.prior ?? [];
      this.prior = state;
      this.target = target;
      this.targetRevision = target.baseTexture.dirtyId;
    } catch (_error) {
      this.#forget();
    }
  }
}

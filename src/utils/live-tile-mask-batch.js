import { hasStandardNativeMeshMethods } from "./native-render-state.js";
import { renderTexturePass, markRenderTexturePassFailure } from "./render-texture-pass.js";
import { logger } from "../logger.js";

/** Submit compatible live tile meshes together with their current canvas transforms and occlusion coordinates. */
export class LiveTileMaskBatch {
  constructor() {
    this.container = new PIXI.Container();
    this.container._render = this._renderMeshes.bind(this);
    this.meshes = null;
    this.blendMode = PIXI.BLEND_MODES.NORMAL;
    this.rendered = false;
  }

  /**
   * Check native mesh eligibility without excluding adjacent compatible meshes.
   * @param {PIXI.DisplayObject} mesh
   * @param {PIXI.RenderTexture} target
   * @returns {boolean}
   */
  canRenderMesh(mesh, target) {
    const Mesh = foundry?.canvas?.primary?.PrimarySpriteMesh;
    const Shader = foundry?.canvas?.rendering?.shaders?.PrimaryBaseSamplerShader;
    return !!(
      Mesh &&
      Shader &&
      mesh?.constructor === Mesh &&
      !mesh.destroyed &&
      mesh.texture?.valid &&
      mesh.shader?.constructor === Shader &&
      mesh.pluginName === mesh.shader.pluginName &&
      !mesh.children.length &&
      !mesh.mask &&
      !mesh.filters?.length &&
      hasStandardNativeMeshMethods(mesh, true) &&
      mesh.texture.baseTexture !== target?.baseTexture
    );
  }

  /**
   * Render an ordered group, returning null when individual submissions are required.
   * @param {PIXI.Renderer} renderer
   * @param {PIXI.RenderTexture} target
   * @param {PIXI.DisplayObject[]} meshes
   * @param {{ transform: PIXI.Matrix|null, clear: boolean, blendMode: number }} options
   * @returns {boolean|null}
   */
  render(renderer, target, meshes, { transform, clear, blendMode }) {
    if (this.meshes) return null;
    if (!renderer?.render || !renderer.batch?.flush || !renderer.renderTexture?.bind) return null;
    if (!target?.baseTexture?.valid || target.destroyed || target.baseTexture.destroyed) return null;
    if (meshes.length < 2) return null;

    const seen = new Set();
    for (const mesh of meshes) {
      if (seen.has(mesh) || !this.canRenderMesh(mesh, target)) return null;
      seen.add(mesh);
    }

    this.meshes = meshes;
    this.blendMode = blendMode;
    this.rendered = false;

    try {
      renderTexturePass(renderer, this.container, {
        renderTexture: target,
        clear,
        transform,
        skipUpdateTransform: true,
      });
      return this.rendered;
    } finally {
      this.meshes = null;
    }
  }

  /**
   * Render each live mesh without changing the canvas coordinates used by its occlusion shader.
   * @param {PIXI.Renderer} renderer
   * @returns {void}
   * @private
   */
  _renderMeshes(renderer) {
    for (const mesh of this.meshes) {
      const previousBlendMode = mesh.blendMode;
      try {
        mesh.blendMode = this.blendMode;
        mesh.render(renderer);
        this.rendered = true;
      } catch (error) {
        markRenderTexturePassFailure(renderer);
        logger.debug("FXMaster:", error);
        renderer.batch.flush();
      } finally {
        mesh.blendMode = previousBlendMode;
      }
    }
  }

  /** Release the submission container without destroying borrowed meshes or textures. */
  destroy() {
    this.meshes = null;
    this.container.destroy();
  }
}

import { hasStandardNativeMeshMethods, hasStandardNativeBatchPlugin } from "./native-render-state.js";
import { renderTexturePass, markRenderTexturePassFailure } from "./render-texture-pass.js";

/** Submit adjacent native token rings without changing their canvas parents or draw order. */
export class DynamicRingMaskBatch {
  constructor() {
    this.container = new PIXI.Container();
    this.container._render = this._renderMeshes.bind(this);
    this.meshes = null;
  }

  /** Return whether the current ring can share a native batch submission. */
  canRenderMesh(renderer, mesh, target) {
    const Mesh = foundry.canvas.primary.PrimarySpriteMesh;
    const Shader = foundry.canvas.rendering.shaders.TokenRingSamplerShader;
    return !!(
      mesh?.constructor === Mesh &&
      mesh.shader?.constructor === Shader &&
      CONFIG.Token.ring.shaderClass === Shader &&
      !mesh.destroyed &&
      mesh.texture?.valid &&
      mesh.texture.baseTexture !== target.baseTexture &&
      !mesh.children.length &&
      !mesh.mask &&
      !mesh.filters?.length &&
      hasStandardNativeMeshMethods(mesh, true) &&
      mesh.enableTempParent === PIXI.DisplayObject.prototype.enableTempParent &&
      mesh.disableTempParent === PIXI.DisplayObject.prototype.disableTempParent &&
      mesh.pluginName === mesh.shader.pluginName &&
      hasStandardNativeBatchPlugin(renderer.plugins[mesh.pluginName], Shader)
    );
  }

  /** Render a compatible run, returning false only before any draw or borrowed-state change. */
  render(renderer, target, meshes, transform) {
    if (
      this.meshes ||
      meshes.length < 2 ||
      !target?.baseTexture?.valid ||
      target.destroyed ||
      target.baseTexture.destroyed ||
      renderer.context?.isLost
    )
      return false;
    const seen = new Set();
    for (const mesh of meshes) {
      if (seen.has(mesh) || !this.canRenderMesh(renderer, mesh, target)) return false;
      seen.add(mesh);
    }
    const states = meshes.map((mesh) => ({ mesh, blendMode: mesh.blendMode, worldAlpha: mesh.worldAlpha }));
    this.meshes = meshes;
    let submitted = false;
    try {
      renderer.batch.flush();
      for (const mesh of meshes) {
        mesh.blendMode = PIXI.BLEND_MODES.NORMAL;
        mesh.worldAlpha = 1;
        const parent = mesh.enableTempParent();
        try {
          mesh.updateTransform();
        } finally {
          mesh.disableTempParent(parent);
        }
      }
      submitted = true;
      renderTexturePass(renderer, this.container, {
        renderTexture: target,
        clear: false,
        transform,
        skipUpdateTransform: true,
      });
      return true;
    } catch (error) {
      if (!submitted) markRenderTexturePassFailure(renderer);
      renderer.batch.flush();
      throw error;
    } finally {
      for (const state of states) {
        state.mesh.blendMode = state.blendMode;
        state.mesh.worldAlpha = state.worldAlpha;
      }
      this.meshes = null;
    }
  }

  /** Keep borrowed alpha and blend state available until the renderer packs the complete run. */
  _renderMeshes(renderer) {
    for (const mesh of this.meshes) mesh.render(renderer);
  }

  /** Release the submission container without destroying borrowed meshes or textures. */
  destroy() {
    this.meshes = null;
    this.container.destroy();
  }
}

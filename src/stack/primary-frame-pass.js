import { logger } from "../logger.js";
import { beginRenderTexturePasses, endRenderTexturePasses } from "../utils/render-texture-pass.js";

/** Run a final primary pass using the current framebuffer. */
export class PrimaryFramePass extends PIXI.Container {
  constructor(renderFrame) {
    super();
    this.name = "fxmasterPrimaryFramePass";
    this.eventMode = "none";
    this.interactiveChildren = false;
    this.sortableChildren = false;
    this.elevation = Infinity;
    this.sortLayer = Infinity;
    this.sort = Infinity;
    this.zIndex = Infinity;
    this.enabled = false;
    this.busy = false;
    this.failed = false;
    this.renderFrame = renderFrame;
    this._filterStack = [{}];
    this._sourceFrame = new PIXI.Rectangle();
    this._destinationFrame = new PIXI.Rectangle();
    this._viewportFrame = new PIXI.Rectangle();
    this._copyFrame = new PIXI.Rectangle();
    this._target = null;
  }

  /** Attach after the primary source objects. */
  attach(primary) {
    if (this.parent !== primary) {
      this.parent?.removeChild(this);
      primary.addChild(this);
    }
    const index = primary.children.length - 1;
    if (primary.getChildIndex(this) !== index) primary.setChildIndex(this, index);
    this.enabled = true;
    this.visible = true;
    this.renderable = true;
    primary.renderDirty = true;
  }

  /** Remove the pass without releasing any canvas-owned texture. */
  detach() {
    this.enabled = false;
    const parent = this.parent;
    parent?.removeChild(this);
    if (parent && "renderDirty" in parent) parent.renderDirty = true;
  }

  /** Detach when the owning canvas is cleared. */
  destroy(options) {
    this.detach();
    super.destroy(options);
  }

  /** Copy the active source into an owned texture using physical viewport bounds. */
  copyTo(texture) {
    if (!this.busy || !texture?.valid) throw new Error("The primary frame is unavailable for copying.");
    const renderer = canvas.app.renderer;
    const system = renderer.renderTexture;
    const source = this._target;
    renderer.batch.flush();
    try {
      system.bind(texture);
      this._copyFrame.copyFrom(system.viewportFrame);
      if (
        this._copyFrame.width !== this._viewportFrame.width ||
        this._copyFrame.height !== this._viewportFrame.height
      ) {
        throw new Error("The primary frame copy dimensions do not match.");
      }
      system.bind(source, this._sourceFrame, this._destinationFrame);
      renderer.framebuffer.blit(texture.framebuffer, this._viewportFrame, this._copyFrame);
      texture.baseTexture.update();
    } finally {
      system.bind(source, this._sourceFrame, this._destinationFrame);
    }
  }

  /** Restore temporary filter states left behind by an interrupted effect. */
  _releaseFilterStates(filter, previousStack, outerActiveState) {
    const interrupted = filter.activeState;
    if (
      interrupted?.filters &&
      interrupted !== outerActiveState &&
      !previousStack.includes(interrupted) &&
      !this._filterStack.includes(interrupted)
    ) {
      if (interrupted.renderTexture) filter.returnFilterTexture?.(interrupted.renderTexture);
      interrupted.clear?.();
      filter.statePool?.push(interrupted);
    }
    while (this._filterStack.length > 1) {
      const state = this._filterStack.pop();
      if (state.renderTexture) filter.returnFilterTexture?.(state.renderTexture);
      state.clear?.();
      filter.statePool?.push(state);
    }
    this._filterStack[0].renderTexture = null;
  }

  /** Composite before the containing group's filters and presentation. */
  render(renderer) {
    if (!this.enabled || this.busy || this.failed || this.parent !== canvas?.primary) return;
    const system = renderer?.renderTexture;
    const target = system?.current;
    const screen = renderer?.screen;
    const source = system?.sourceFrame;
    const destination = system?.destinationFrame;
    if (
      renderer !== canvas?.app?.renderer ||
      !target?.valid ||
      target.multisample > 1 ||
      !screen ||
      !source ||
      !destination ||
      Math.abs(source.x) > 1e-4 ||
      Math.abs(source.y) > 1e-4 ||
      Math.abs(destination.x) > 1e-4 ||
      Math.abs(destination.y) > 1e-4 ||
      Math.abs(source.width - screen.width) > 1.01 ||
      Math.abs(source.height - screen.height) > 1.01 ||
      Math.abs(destination.width - source.width) > 1e-4 ||
      Math.abs(destination.height - source.height) > 1e-4
    ) {
      this.failed = true;
      return;
    }

    const filter = renderer.filter;
    const previousStack = filter.defaultFilterStack;
    const previousActiveState = filter.activeState;
    const outerActiveState = previousActiveState?.filters ? previousActiveState : null;
    const previousProjection = renderer.projection.transform;
    const objectRenderer = renderer.objectRenderer;
    const previousScreen = objectRenderer?.renderingToScreen;
    const previousObject = objectRenderer?.lastObjectRendered;
    const maskStack = target.baseTexture.maskStack;
    const maskDepth = maskStack?.length ?? 0;
    this._sourceFrame.copyFrom(source);
    this._destinationFrame.copyFrom(destination);
    this._viewportFrame.copyFrom(system.viewportFrame);
    this._target = target;
    this.busy = true;
    beginRenderTexturePasses(renderer);
    try {
      renderer.batch.flush();
      filter.defaultFilterStack = this._filterStack;
      const resolution = target.resolution;
      const metrics = {
        width: this._viewportFrame.width / resolution,
        height: this._viewportFrame.height / resolution,
        resolution,
      };
      const frame = { renderer, target, metrics, presented: false, copied: false, skipped: false };
      if (!this.renderFrame(frame)) throw frame.error ?? new Error("The primary frame pass did not complete.");
    } catch (error) {
      this.failed = true;
      logger.debug("FXMaster:", error);
    } finally {
      try {
        renderer.batch.flush();
      } catch (error) {
        logger.debug("FXMaster:", error);
      }
      try {
        this._releaseFilterStates(filter, previousStack, outerActiveState);
      } catch (error) {
        logger.debug("FXMaster:", error);
      }
      filter.defaultFilterStack = previousStack;
      filter.activeState = previousActiveState;
      renderer.projection.transform = previousProjection;
      if (objectRenderer) {
        objectRenderer.renderingToScreen = previousScreen;
        objectRenderer.lastObjectRendered = previousObject;
      }
      if (maskStack && maskStack.length > maskDepth) maskStack.length = maskDepth;
      try {
        system.bind(target, this._sourceFrame, this._destinationFrame);
      } catch (error) {
        logger.debug("FXMaster:", error);
      }
      this._target = null;
      endRenderTexturePasses(renderer);
      this.busy = false;
    }
  }
}

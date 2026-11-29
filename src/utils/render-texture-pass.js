const activePasses = new WeakMap();

/** Enter an owned texture-pass scope during an active canvas draw. */
export function beginRenderTexturePasses(renderer) {
  const scope = activePasses.get(renderer) ?? { depth: 0, failures: 0 };
  scope.depth++;
  activePasses.set(renderer, scope);
}

/** Close an owned scope without changing the canvas renderer. */
export function endRenderTexturePasses(renderer) {
  const scope = activePasses.get(renderer);
  if (!scope) return;
  scope.depth = Math.max(0, scope.depth - 1);
}

/** Return failed owned submissions without inspecting renderer or GPU state. */
export function getRenderTexturePassFailureRevision(renderer) {
  return activePasses.get(renderer)?.failures ?? 0;
}

/** Record a failed owned draw, including failures caught inside a batch. */
export function markRenderTexturePassFailure(renderer) {
  if (!renderer || (typeof renderer !== "object" && typeof renderer !== "function")) return;
  let scope = activePasses.get(renderer);
  if (!scope) {
    scope = { depth: 0, failures: 0 };
    activePasses.set(renderer, scope);
  }
  scope.failures++;
}

/** Submit an owned texture pass without restarting frame callbacks inside an active draw. */
export function renderTexturePass(renderer, object, options = {}) {
  try {
    const scope = activePasses.get(renderer);
    const texture = options.renderTexture;
    if (
      !scope?.depth ||
      !texture ||
      !renderer.renderTexture?.bind ||
      !renderer.batch?.currentRenderer ||
      !renderer.projection ||
      !renderer.objectRenderer ||
      renderer.context?.isLost
    ) {
      return renderer.render(object, options);
    }

    renderer.batch.flush();
    renderer.objectRenderer.renderingToScreen = false;
    renderer.projection.transform = options.transform;
    try {
      if (!options.skipUpdateTransform) {
        const parent = object.enableTempParent();
        try {
          object.updateTransform();
        } finally {
          object.disableTempParent(parent);
        }
      }
      renderer.renderTexture.bind(texture);
      renderer.batch.currentRenderer.start();
      if (options.clear ?? renderer.background.clearBeforeRender) renderer.renderTexture.clear();
      object.render(renderer);
      renderer.batch.currentRenderer.flush();
      if (options.blit) renderer.framebuffer.blit();
      texture.baseTexture.update();
    } finally {
      renderer.projection.transform = null;
    }
  } catch (error) {
    markRenderTexturePassFailure(renderer);
    throw error;
  }
}

function sameRenderFrame(a, b) {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** Preserve the caller's render target and projection across nested particle mask draws. */
export function withParticleMaskRenderState(renderer, source, dest, callback) {
  const system = renderer.renderTexture,
    target = system.current,
    projection = renderer.projection.transform;
  const objects = renderer.objectRenderer,
    screen = objects.renderingToScreen,
    last = objects.lastObjectRendered;
  source.copyFrom(system.sourceFrame);
  dest.copyFrom(system.destinationFrame);

  let result;
  let drawError;
  let drawCompleted = false;
  try {
    result = callback();
    drawCompleted = true;
  } catch (error) {
    drawError = error;
  }

  try {
    const rebind =
      system.current !== target ||
      renderer.projection.transform !== projection ||
      !sameRenderFrame(source, system.sourceFrame) ||
      !sameRenderFrame(dest, system.destinationFrame);
    try {
      if (rebind) renderer.batch.flush();
    } finally {
      try {
        renderer.projection.transform = projection;
        if (rebind) system.bind(target, source, dest);
      } finally {
        objects.renderingToScreen = screen;
        objects.lastObjectRendered = last;
      }
    }
    if (
      system.current !== target ||
      !sameRenderFrame(source, system.sourceFrame) ||
      !sameRenderFrame(dest, system.destinationFrame)
    ) {
      throw new Error("The particle mask render target or viewport did not restore.");
    }
  } catch (restoreError) {
    if (drawCompleted) throw restoreError;
    throw new AggregateError([drawError, restoreError], "Particle mask drawing and renderer restoration both failed.", {
      cause: drawError,
    });
  }

  if (!drawCompleted) throw drawError;
  return result;
}

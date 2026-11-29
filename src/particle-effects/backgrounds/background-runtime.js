import {
  PARTICLE_BACKGROUND_STATE_PROFILE,
  normalizeParticleBackgroundTimestamp,
  particleBackgroundMonotonicNow,
  particleBackgroundNow,
} from "./background-state.js";
import { rawStageMatrix } from "../../utils/viewport.js";
import { logger } from "../../logger.js";

/** Clamp a finite background value. */
export function clamp(value, min, max, fallback = min) {
  const n = Number(value);
  return Math.max(min, Math.min(max, Number.isFinite(n) ? n : fallback));
}

/** Resolve persistent background bounds and grid size. */
export function resolveDimensions(source, { includeSource = false } = {}) {
  const dimensions = source?.dimensions ?? source ?? canvas?.dimensions ?? {};
  const rect = dimensions.sceneRect ?? dimensions.rect ?? {};
  const x = Number(rect.x ?? dimensions.sceneX ?? 0) || 0;
  const y = Number(rect.y ?? dimensions.sceneY ?? 0) || 0;
  const width = Math.max(1, Number(rect.width ?? rect.w ?? dimensions.sceneWidth ?? dimensions.width ?? 1) || 1);
  const height = Math.max(1, Number(rect.height ?? rect.h ?? dimensions.sceneHeight ?? dimensions.height ?? 1) || 1);
  const gridSize = Math.max(1, Number(dimensions.size ?? canvas?.dimensions?.size ?? 100) || 100);
  return includeSource ? { x, y, width, height, gridSize, source: dimensions } : { x, y, width, height, gridSize };
}

/** Return a finite numeric value or its fallback. */
export function finiteOr(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

/** Resolve the current camera scale. */
export function stageScale(matrix = null) {
  try {
    const m = matrix ?? rawStageMatrix(globalThis.canvas?.stage);
    return Math.max(0.0001, Math.hypot(finiteOr(m?.a, 1), finiteOr(m?.b, 0)));
  } catch (err) {
    logger.debug("FXMaster:", err);
    return 1;
  }
}

/** Convert CSS coordinates through the current stage matrix. */
export function cssPointToWorld(x, y, matrix = null) {
  try {
    const source = matrix ?? rawStageMatrix(globalThis.canvas?.stage);
    const inverse = source?.clone
      ? source.clone()
      : new PIXI.Matrix(
          source?.a ?? 1,
          source?.b ?? 0,
          source?.c ?? 0,
          source?.d ?? 1,
          source?.tx ?? 0,
          source?.ty ?? 0,
        );
    inverse.invert();
    return {
      x: inverse.a * x + inverse.c * y + inverse.tx,
      y: inverse.b * x + inverse.d * y + inverse.ty,
    };
  } catch (err) {
    logger.debug("FXMaster:", err);
    return { x, y };
  }
}

/** Copy finite camera matrix components. */
export function copyMatrixSnapshot(matrix) {
  return {
    a: finiteOr(matrix?.a, 1),
    b: finiteOr(matrix?.b, 0),
    c: finiteOr(matrix?.c, 0),
    d: finiteOr(matrix?.d, 1),
    tx: finiteOr(matrix?.tx, 0),
    ty: finiteOr(matrix?.ty, 0),
  };
}

/** Measure camera pan and zoom between snapshots. */
export function cameraChangeDetails(current, previous, cssW, cssH) {
  if (!current || !previous) return { pan: 0, zoom: 0, zoomPixels: 0, total: 0 };
  const pan = Math.hypot(current.tx - previous.tx, current.ty - previous.ty);
  const zoom = Math.max(
    Math.abs(current.a - previous.a),
    Math.abs(current.b - previous.b),
    Math.abs(current.c - previous.c),
    Math.abs(current.d - previous.d),
  );
  const zoomPixels = zoom * Math.max(cssW, cssH) * 0.35;
  return { pan, zoom, zoomPixels, total: pan + zoomPixels };
}

/** Resolve the current persistent background reset signature. */
export function backgroundResetSignature() {
  const background = this.state?.background ?? {};
  const movement = this.state?.backgroundMovement ?? {};
  return [
    this.uid,
    this.mode,
    background.profile ?? 0,
    background.revision ?? 0,
    background.startedAt ?? "",
    background.patternSeed ?? "",
    movement.profile ?? 0,
    movement.revision ?? 0,
    movement.startedAt ?? "",
  ].join(":");
}

/** Share persistent background progress clocks. */
export class BackgroundProgressClock {
  _resolveStartedAt(now) {
    const profile = Number(this.state?.background?.profile);
    const storedStartedAt =
      profile === PARTICLE_BACKGROUND_STATE_PROFILE
        ? normalizeParticleBackgroundTimestamp(this.state?.background?.startedAt, now)
        : null;

    if (storedStartedAt !== null) {
      this._localStartedAtEpoch = null;
      return storedStartedAt;
    }

    this._localStartedAtEpoch ??= now;
    return this._localStartedAtEpoch;
  }

  _syncProgressClock(now, tick) {
    const nowMs = normalizeParticleBackgroundTimestamp(now, Date.now()) ?? particleBackgroundNow();
    const monotonicTick = Number.isFinite(Number(tick)) ? Number(tick) : particleBackgroundMonotonicNow();

    if (this.mode !== "accumulate") {
      this._progressClockSignature = "full";
      this._progressBase = 1;
      this._progressBaseTick = monotonicTick;
      return;
    }

    const startedAt = this._resolveStartedAt(nowMs);
    const revision = Number(this.state?.background?.revision) || 0;
    const profile = Number(this.state?.background?.profile) || 0;
    const signature = `${startedAt}:${this.durationSeconds}:${revision}:${profile}`;
    if (signature === this._progressClockSignature) return;

    this._progressClockSignature = signature;
    this._progressBase = clamp((nowMs - startedAt) / (this.durationSeconds * 1000), 0, 1, 0);
    this._progressBaseTick = monotonicTick;
  }

  progressAt(now = particleBackgroundNow(), tick = particleBackgroundMonotonicNow()) {
    if (this.mode !== "accumulate") return 1;

    this._syncProgressClock(now, tick);
    const elapsed = Math.max(0, Number(tick) - this._progressBaseTick);
    return clamp(this._progressBase + elapsed / (this.durationSeconds * 1000), 0, 1, 0);
  }
}

/** Share procedural surface camera hooks and stop behavior. */
export class ProceduralSurfaceRuntime {
  _registerCanvasPanHook() {
    if (this._hasScopedContext() || this._canvasPanHookId !== undefined || !globalThis.Hooks?.on) return;
    this._canvasPanHookId = Hooks.on("canvasPan", () => {
      this._cameraChangePending = true;
    });
  }

  _unregisterCanvasPanHook() {
    if (this._canvasPanHookId !== undefined) {
      try {
        Hooks.off("canvasPan", this._canvasPanHookId);
      } catch (err) {
        logger.debug("FXMaster:", err);
      }
    }
    this._canvasPanHookId = undefined;
    this._cameraChangePending = false;
  }

  stop() {
    if (this.destroyed) return;
    if (this.running) {
      try {
        this.ticker?.remove?.(this._tick);
      } catch (err) {
        logger.debug("FXMaster:", err);
      }
    }
    this.running = false;
    this._unregisterCanvasPanHook();
    if (this.displayObject) this.displayObject.renderable = false;
  }

  /** Queue a stable top-down field recenter. */
  _queueTopDownRecenter(target, now, settleMs) {
    this._topDownPendingFocusGrid = copyPoint(target.anchorGrid, this._topDownPendingFocusGrid);
    this._topDownRecenterAfter = Math.max(
      Number(this._topDownRecenterAfter) || 0,
      now + Math.max(0, Number(settleMs) || 0),
    );
  }

  /** Release procedural weather resources after stopping their ticker. */
  destroy() {
    if (this.destroyed) return;
    this.stop();
    this.destroyed = true;
    try {
      this.displayObject?.parent?.removeChild?.(this.displayObject);
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
    try {
      this.displayObject?.destroy?.({ children: true });
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
    this.shader = null;
    this._uniforms = null;
    this.displayObject = null;
    this.owner = null;
    this.ticker = null;
  }
}

/** Resolve procedural weather bounds and retain the dimension source. */
export function resolveProceduralDimensions(source) {
  return resolveDimensions(source, { includeSource: true });
}

/** Copy a finite point while retaining an explicit fallback. */
export function copyPoint(point, fallback = { x: 0, y: 0 }) {
  return {
    x: finiteOr(point?.x, finiteOr(fallback?.x, 0)),
    y: finiteOr(point?.y, finiteOr(fallback?.y, 0)),
  };
}

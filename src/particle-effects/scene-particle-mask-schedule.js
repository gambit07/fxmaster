import { AutumnLeavesParticleEffect } from "./effects/leaves.js";
import { SceneMaskManager } from "../common/base-effects-scene-manager.js";
import { FilterEffectsSceneManager } from "../filter-effects/filter-effects-scene-manager.js";
import { ColorFilter } from "../filter-effects/effects/color.js";
import { cameraMatrixChanged, getCssViewportMetrics, rawStageMatrix } from "../utils/viewport.js";
import { withParticleMaskRenderState } from "../utils/render-texture-pass.js";

/** Share the current camera's coverage between one hidden scene emitter and its compositor draw. */
export class SceneParticleMaskSchedule {
  constructor(layer) {
    this.layer = layer;
    this.sourceFrame = new PIXI.Rectangle();
    this.destinationFrame = new PIXI.Rectangle();
    this.pending = null;
  }

  eligibleEntry() {
    const layer = this.layer;
    if (
      layer.particleEffects.size !== 1 ||
      layer.stackEntries.size !== 1 ||
      layer.regionEffects.size ||
      layer._dyingSceneEffects.size
    )
      return null;
    const entry = layer.stackEntries.values().next().value;
    const fx = entry.fx;
    if (
      entry.scope !== "scene" ||
      entry.regionId ||
      entry.belowForeground ||
      !fx ||
      fx.constructor !== AutumnLeavesParticleEffect ||
      fx.destroyed ||
      fx.enabled === false ||
      fx.__fxmBelowForeground ||
      layer.particleEffects.get(entry.effectId) !== fx
    )
      return null;
    const tiles = !!entry.belowTiles,
      tokens = !!entry.belowTokens;
    if (tiles !== !!fx.__fxmBelowTiles || tokens !== !!fx.__fxmBelowTokens) return null;
    if (tiles && tokens) return null;
    const { slot, root } = entry;
    const bucket = layer._getSceneParticleBucket(entry.layerLevel, entry.belowTokens);
    const slots = layer._stackRoots.get(root);
    if (
      !slot ||
      slot.destroyed ||
      !root ||
      root.destroyed ||
      !bucket ||
      bucket.destroyed ||
      slot !== entry.container ||
      fx.parent !== slot ||
      slot.parent !== bucket ||
      bucket.parent !== root ||
      slots?.size !== 1 ||
      !slots.has(slot) ||
      slot.__fxmCompositorSourceSuppressed !== true ||
      slot.renderable !== false ||
      !slot.visible
    )
      return null;
    return entry;
  }

  canvasReady(board) {
    return (
      board === globalThis.canvas &&
      board?.ready &&
      !board.loading &&
      board.particleeffects === this.layer &&
      !this.layer._tearingDown &&
      !!board.app?.renderer &&
      !board.app.renderer.context?.isLost
    );
  }

  primaryReady(board, compositor, manager) {
    const pass = compositor?._primaryFramePass;
    return (
      !!board.scene &&
      !!board.level?.id &&
      !!pass?.enabled &&
      !pass.failed &&
      !pass.destroyed &&
      pass.parent === board.primary &&
      pass.sceneKey === board.scene.id + ":" + board.level.id &&
      !manager.usesWorldAtlasCoverage() &&
      !manager.usesWorldAtlas("particles")
    );
  }

  /** Resolve the single native Color filter and its live placement. */
  mixedColorEntry() {
    const filters = FilterEffectsSceneManager.instance;
    if (filters.stackEntries.size !== 1 || filters._dyingFilters.size) return null;
    const entry = filters.stackEntries.values().next().value;
    const filter = entry.filter;
    return filter?.constructor === ColorFilter &&
      !filter.destroyed &&
      filter.enabled !== false &&
      filter.__fxmBelowTiles === true &&
      filter.__fxmBelowTokens === false &&
      filter.__fxmBelowForeground === false
      ? entry
      : null;
  }

  /** Check for translation at the previous zoom, rotation, Level and viewport. */
  sameViewPan(board, camera) {
    const previous = this.layer._lastSceneMaskMatrix;
    if (!previous || !camera) return false;
    const determinant = camera.a * camera.d - camera.b * camera.c;
    return (
      Number.isFinite(camera.tx) &&
      Number.isFinite(camera.ty) &&
      Number.isFinite(previous.tx) &&
      Number.isFinite(previous.ty) &&
      cameraMatrixChanged(camera, previous) &&
      camera.a === previous.a &&
      camera.b === previous.b &&
      camera.c === previous.c &&
      camera.d === previous.d &&
      Number.isFinite(determinant) &&
      determinant !== 0 &&
      this.layer._lastSceneMaskViewKey === board.scene.id + "|" + board.level.id + "|" + getCssViewportMetrics().key
    );
  }

  /** Check the particle and filter order within the scene stack. */
  matchesMixedRows(rows, entry, filterEntry) {
    let color = 0,
      leaves = 0;
    for (const row of rows) {
      if (row.kind === "filter") {
        if (leaves !== 1 || row.scope !== "scene" || row.effectType !== "color" || row.uid !== filterEntry.uid)
          return false;
        color++;
      } else if (row.kind === "particle") {
        if (row.scope !== "scene" || row.effectType !== "autumnleaves" || row.uid !== entry.uid) return false;
        leaves++;
      } else if (row.kind !== "suppression" && row.kind !== "weather" && row.kind !== "grid") return false;
    }
    return color === 1 && leaves === 1;
  }

  /** Check the current view and live sources again before sharing a refresh. */
  matchesMixedFrame(pending, rows, frameInfo) {
    const camera = rawStageMatrix();
    return (
      camera.tx === pending.tx &&
      camera.ty === pending.ty &&
      pending.color.filter === pending.filter &&
      this.mixedColorEntry() === pending.color &&
      this.sameViewPan(pending.board, camera) &&
      !pending.manager.usesWorldAtlas("filters") &&
      frameInfo.needsDynamicTileCoverage &&
      !frameInfo.needsDynamicTokenCoverage &&
      this.matchesMixedRows(rows, pending.entry, pending.color)
    );
  }

  queue() {
    if (this.pending) {
      /** The next eager refresh also fulfills the pending request. */
      this.pending = null;
      return false;
    }
    try {
      const entry = this.eligibleEntry();
      if (!entry) return false;
      const board = globalThis.canvas;
      if (game.release.generation !== 14 || !this.canvasReady(board) || document.hidden) return false;
      let color = null,
        camera;
      if (!entry.belowTiles && !entry.belowTokens) {
        color = this.mixedColorEntry();
        if (!color) return false;
        camera = rawStageMatrix();
        if (!this.sameViewPan(board, camera)) return false;
      }
      const compositor = CONFIG.fxmaster.getGlobalEffectsCompositor();
      const ticker = board.app.ticker;
      /** canvasInit can replace the singleton while this layer survives. */
      const manager = SceneMaskManager.instance;
      if (!Number.isFinite(ticker?.lastTime) || !this.primaryReady(board, compositor, manager)) return false;
      if (color && manager.usesWorldAtlas("filters")) return false;
      if (color && !this.matchesMixedRows(compositor._stackRowsFrame, entry, color)) return false;
      this.pending = {
        entry,
        board,
        renderer: board.app.renderer,
        scene: board.scene,
        level: board.level,
        compositor,
        manager,
        ticker,
        tick: ticker.lastTime,
        belowTiles: !!entry.belowTiles,
        belowTokens: !!entry.belowTokens,
        color,
        filter: color?.filter,
        tx: camera?.tx,
        ty: camera?.ty,
      };
      return true;
    } catch {
      return false;
    }
  }

  sameCanvas(pending) {
    const board = pending.board;
    return (
      this.canvasReady(board) &&
      board.scene === pending.scene &&
      board.level === pending.level &&
      board.app.renderer === pending.renderer
    );
  }

  refresh(renderer) {
    withParticleMaskRenderState(renderer, this.sourceFrame, this.destinationFrame, () =>
      this.layer._refreshParticleCameraMasks(),
    );
  }

  flush(pending = this.pending) {
    if (!pending) return;
    if (this.pending === pending) this.pending = null;
    if (!this.sameCanvas(pending)) return;
    SceneMaskManager.instance.withCoverageRefresh(() => this.refresh(pending.renderer));
  }

  discard() {
    this.pending = null;
  }

  canConsume(pending, compositor, rows, presyncedCoreState, frameInfo) {
    const { board, entry, ticker } = pending;
    try {
      return (
        !!presyncedCoreState &&
        !!compositor._primaryFrame &&
        compositor === pending.compositor &&
        !document.hidden &&
        board.app.ticker === ticker &&
        ticker.lastTime === pending.tick &&
        this.primaryReady(board, compositor, pending.manager) &&
        this.eligibleEntry() === entry &&
        pending.belowTiles === !!entry.belowTiles &&
        pending.belowTokens === !!entry.belowTokens &&
        this.layer.stackEntries.get(entry.uid) === entry &&
        (pending.color
          ? this.matchesMixedFrame(pending, rows, frameInfo)
          : rows.some((row) => row.kind === "particle" && row.uid === entry.uid))
      );
    } catch {
      return false;
    }
  }

  consume(compositor, rows, frameInfo, presyncedCoreState) {
    const pending = this.pending;
    if (!pending) return false;
    const manager = pending.manager;
    if (!this.sameCanvas(pending)) {
      this.discard();
      return false;
    }
    if (manager !== SceneMaskManager.instance) {
      this.flush();
      return false;
    }
    if (!this.canConsume(pending, compositor, rows, presyncedCoreState, frameInfo)) {
      this.flush();
      return false;
    }
    if (!compositor._syncLiveLevelSurfaceState({ presyncedCoreState })) {
      this.flush();
      return false;
    }
    if (manager !== SceneMaskManager.instance) {
      this.flush();
      return false;
    }
    this.pending = null;
    const shared = manager.withCoverageRefresh(
      () => {
        this.refresh(pending.renderer);
        if (manager !== SceneMaskManager.instance) return false;
        compositor._syncDynamicSceneState(rows, frameInfo, { presyncedCoreState });
        return manager === SceneMaskManager.instance;
      },
      { presyncedCoreState },
    );
    if (!shared) {
      this.flush(pending);
      return false;
    }
    return true;
  }
}

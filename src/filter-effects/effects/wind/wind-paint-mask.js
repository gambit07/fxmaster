import { RegionBrushHistory } from "../../region-brush-history.js";
import { packageId } from "../../../constants.js";
import { addDeletionKey, clampRange } from "../../../utils.js";

/** Accept both stored values and wrapped form controls. */
export function windPaintingEnabled(option) {
  const value = option?.value ?? option;
  return value === true || value === 1 || value === "true" || value === "1" || value === "on";
}

const LEGACY_SCOPE = "fxmaster-plus";

const FLAG_KEY = "windMovementPaint";
const FLAG_VERSION = 2;
const regionPaint = new RegionBrushHistory(
  "windMovementStrokes",
  (stroke) =>
    stroke?.clear === true ||
    (Number.isFinite(stroke?.radius) &&
      stroke.radius > 0 &&
      Array.isArray(stroke.points) &&
      stroke.points.length >= 2 &&
      stroke.points.length % 2 === 0 &&
      stroke.points.every(Number.isFinite)),
  { legacyScope: LEGACY_SCOPE },
);
const SCENE_SCOPE_KEY = "scene";
const MANUAL_PLACEMENT_TOOL_KEY = "__fxmasterPlusManualPlacementTool";
const TOOL_ID = "wind-movement-paint";
const MAX_MASK_DIMENSION = 1024;
const MIN_MASK_DIMENSION = 64;
const OVERLAY_TINT = 0x35b9ff;
const OVERLAY_ALPHA = 0.36;
const BRUSH_MIN = 0.1;
const BRUSH_MAX = 8;
const BRUSH_DEFAULT = 1.25;

/**
 * Persistent, world-space paint masks used by Wind filters.
 *
 * Scene and Region masks have independent canvases. Region brush strokes apply over any previously saved Scene bitmap.
 */
export class WindPaintMask {
  static _instances = new Set();
  static _runtimes = new Map();
  static _sceneId = null;
  static _sceneRevision = null;
  static _storedScopes = {};
  static _recordsLoaded = false;
  static _pendingOwnRevisions = new Set();
  static _loadGeneration = 0;
  static _saveQueue = Promise.resolve();

  static _overlay = null;
  static _overlaySprite = null;
  static _brushGraphics = null;

  static _toolMode = null;
  static _activeScope = null;
  static _optionsProvider = null;
  static _activeBrushSize = BRUSH_DEFAULT;
  static _listener = null;
  static _activeRegionDraft = null;
  static _regionStroke = null;
  static _toolRequest = 0;
  static _pointerId = null;
  static _lastPaintPoint = null;
  static _hoverPoint = null;
  static _strokeDirty = false;
  static _previousCursor = null;
  static _previousBodyCursor = null;

  /** @returns {boolean} */
  static get active() {
    return this._toolMode === "paint" || this._toolMode === "erase";
  }

  /** @returns {"paint"|"erase"|null} */
  static get mode() {
    return this.active ? this._toolMode : null;
  }

  /** @returns {object|null} */
  static get activeScope() {
    return this._activeScope ? { ...this._activeScope } : null;
  }

  /**
   * Register a live Wind filter runtime.
   * @param {object} filter
   */
  static register(filter) {
    if (!filter) return;
    this._instances.add(filter);
    this.rebind(filter);
  }

  /**
   * Rebind a runtime after FXMaster supplies its Scene/Region context.
   * @param {object} filter
   */
  static rebind(filter) {
    if (!filter) return;
    this._ensureSceneState();
    const scope = this._scopeForFilter(filter);
    const runtime = this._runtimeForFilter(filter, scope);
    this.syncFilter(filter);
    if (runtime) {
      if (this._recordsLoaded) void this._loadRuntimeRecord(runtime, this._storedScopes[runtime.key] ?? null);
      else if (canvas?.scene) void this._loadFromScene(canvas.scene);
    }
    this.refreshControls();
  }

  /**
   * Remove a destroyed Wind runtime. The paint tool deliberately remains active through routine filter rebuilds; the user toggles it off explicitly.
   * @param {object} filter
   */
  static unregister(filter) {
    if (filter) this._instances.delete(filter);
    this.refreshControls();
  }

  /**
   * Apply the correct scoped mask uniforms to one Wind filter.
   * @param {object} filter
   */
  static syncFilter(filter) {
    const uniforms = filter?.uniforms;
    if (!uniforms) return;

    const scope = this._scopeForFilter(filter);
    const runtime = this._runtimeForFilter(filter, scope);
    filter.__fxmWindPaintScopeKey = runtime?.key ?? this._scopeKey(scope);

    uniforms.movementMaskSampler = runtime?.texture ?? PIXI.Texture.EMPTY;
    uniforms.movementMaskEnabled = windPaintingEnabled(filter?.manualPlacement) ? 1.0 : 0.0;
    uniforms.movementMaskReady = runtime?.texture && runtime?.canvas ? 1.0 : 0.0;

    const rect = runtime?.worldRect ?? this._getScopeRect(scope);
    const values = rect ? [rect.x, rect.y, Math.max(1, rect.width), Math.max(1, rect.height)] : [0, 0, 1, 1];
    const target =
      uniforms.movementMaskWorldRect instanceof Float32Array && uniforms.movementMaskWorldRect.length >= 4
        ? uniforms.movementMaskWorldRect
        : new Float32Array(4);
    for (let i = 0; i < 4; i++) target[i] = values[i];
    uniforms.movementMaskWorldRect = target;
  }

  /** Update every live runtime after texture or bounds changes. */
  static syncAllFilters(scopeKey = null) {
    for (const filter of Array.from(this._instances)) {
      if (!filter || filter.destroyed) {
        this._instances.delete(filter);
        continue;
      }
      if (scopeKey && this._scopeKey(this._scopeForFilter(filter)) !== scopeKey) continue;
      this.syncFilter(filter);
    }
  }

  /** Load all live scoped masks when the canvas becomes ready. */
  static async onCanvasReady() {
    const scene = canvas?.scene ?? null;
    if (!scene) return;
    this._ensureSceneState({ force: this._sceneId !== scene.id });
    await this._loadFromScene(scene, { forceRuntime: false });
    this.refreshControls();
  }

  /** Clear listeners and GPU/UI resources during canvas teardown. */
  static resetRuntime() {
    this.deactivate();
    this._loadGeneration++;
    this._sceneId = null;
    this._sceneRevision = null;
    this._storedScopes = {};
    this._recordsLoaded = false;
    this._pendingOwnRevisions = new Set();
    this._saveQueue = Promise.resolve();
    this._instances = new Set();
    this._destroyOverlay();
    this._destroyAllRuntimes();
  }

  /**
   * Reload masks after another user paints or Scene dimensions change.
   * @param {Scene} scene
   * @param {object} changed
   */
  static handleSceneUpdated(scene, changed = {}) {
    if (!scene || scene.id !== canvas?.scene?.id) return;

    let maskChanged = false;
    try {
      const flat = foundry.utils.flattenObject(changed ?? {});
      maskChanged = Object.keys(flat).some(
        (key) => key === `flags.${packageId}.${FLAG_KEY}` || key.startsWith(`flags.${packageId}.${FLAG_KEY}.`),
      );
    } catch {
      const moduleFlags = changed?.flags?.[packageId];
      maskChanged = moduleFlags && Object.prototype.hasOwnProperty.call(moduleFlags, FLAG_KEY);
    }

    const dimensionsChanged = ["width", "height", "padding", "background"].some((key) =>
      Object.prototype.hasOwnProperty.call(changed ?? {}, key),
    );
    if (!maskChanged && !dimensionsChanged) return;

    if (maskChanged) {
      const root = this._readRoot(scene);
      if (root.revision && this._pendingOwnRevisions.has(root.revision) && !dimensionsChanged) return;
      if (root.revision && root.revision === this._sceneRevision && !dimensionsChanged) return;
    }

    void this._loadFromScene(scene, { forceRuntime: dimensionsChanged });
  }

  /**
   * Rebuild affected mask bounds when a Region is edited.
   * @param {Region|object} region
   */
  static handleRegionUpdated(region, changed = {}) {
    const document = region?.document ?? region;
    const regionId = String(document?.id ?? document?._id ?? "");
    if (!regionId || document?.parent?.id !== canvas?.scene?.id) return;

    let geometryChanged = !changed || !Object.keys(changed).length;
    try {
      const flat = foundry.utils.flattenObject(changed ?? {});
      geometryChanged ||= Object.keys(flat).some(
        (key) => key === "shapes" || key.startsWith("shapes.") || ["x", "y", "width", "height"].includes(key),
      );
    } catch {
      geometryChanged ||= ["shapes", "x", "y", "width", "height"].some((key) =>
        Object.prototype.hasOwnProperty.call(changed ?? {}, key),
      );
    }
    if (!geometryChanged) return;

    const affected = Array.from(this._runtimes.values()).filter(
      (runtime) => runtime.scope?.type === "region" && String(runtime.scope.regionId) === regionId,
    );
    for (const oldRuntime of affected) {
      const scope = { ...oldRuntime.scope };
      const runtime = this._ensureRuntime(scope, { force: true });
      if (runtime) void this._loadRuntimeRecord(runtime, this._storedScopes[runtime.key] ?? null, { force: true });
    }
    if (this._activeScope?.type === "region" && String(this._activeScope.regionId) === regionId) {
      this._syncOverlayTexture();
    }
  }

  /** @param {Region|object} region */
  static handleRegionDeleted(region) {
    const document = region?.document ?? region;
    const regionId = String(document?.id ?? document?._id ?? "");
    if (!regionId) return;
    this._dropRegionScopes((scope) => scope.type === "region" && String(scope.regionId) === regionId);
  }

  /** @param {RegionBehavior|object} behavior */
  static handleRegionBehaviorDeleted(behavior) {
    const document = behavior?.document ?? behavior;
    const behaviorId = String(document?.id ?? document?._id ?? "");
    const region = document?.parent ?? null;
    const regionId = String(region?.id ?? region?._id ?? "");
    if (!regionId || !behaviorId) return;
    this._dropRegionScopes(
      (scope) =>
        scope.type === "region" && String(scope.regionId) === regionId && String(scope.behaviorId ?? "") === behaviorId,
    );
  }

  /**
   * Keep the scene brush size when the effects management window closes.
   * @param {object} context
   */
  static releaseOptionsProvider(context = {}) {
    const scope = this._scopeFromContext(context);
    if (!this.active || !this._scopeMatches(scope, this._activeScope)) return;
    this._activeBrushSize = this._readBrushSize();
    this._optionsProvider = null;
  }

  /** Stage a region brush history on the originating behavior sheet. */
  static _openRegionDraft(context) {
    const draft = regionPaint.open(
      context.app,
      () => {
        if (this._activeRegionDraft === draft) this.deactivate();
      },
      () => this._reloadRegionBrush(context.behavior),
    );
    return draft;
  }

  static _reloadRegionBrush(behavior) {
    if (behavior?.parent?.parent !== canvas?.scene) return;
    const key = this._scopeKey(this._scopeFromContext({ behavior }));
    const runtime = this._runtimes.get(key);
    if (runtime) void this._loadRuntimeRecord(runtime, this._storedScopes[key]);
  }

  static handleRegionPaintUpdate(behavior, changed) {
    const flags = changed.flags?.[packageId];
    if (!flags || !(Object.hasOwn(flags, regionPaint.flag) || Object.hasOwn(flags, "-=" + regionPaint.flag))) return;
    regionPaint.invalidate(behavior);
    this._reloadRegionBrush(behavior);
  }

  /**
   * Management/Region action handler.
   * @param {string} action
   * @param {object} context
   */
  static async handleAction(action, context = {}) {
    if (action === "paint-wind-movement") return this.toggleTool("paint", context);
    if (action === "erase-wind-movement") return this.toggleTool("erase", context);
    if (action === "clear-wind-movement") return this.clear({ notify: true, context });
  }

  /**
   * Toggle Paint or Erase mode for a Scene or Region behavior.
   * @param {"paint"|"erase"} mode
   * @param {object} context
   * @returns {Promise<boolean>}
   */
  static async toggleTool(mode, context = {}) {
    if (!game.user?.isGM) return false;
    const nextMode = mode === "erase" ? "erase" : "paint";
    const scope = this._scopeFromContext(context);
    const options = typeof context.getOptions === "function" ? context.getOptions() : context.options;
    if (!windPaintingEnabled(options?.manualPlacement) && !this._hasUsableWind(scope)) {
      ui.notifications?.warn?.(game.i18n.localize("FXMASTER.Filters.WindPaintRequiresManualPlacement"));
      return false;
    }

    if (!canvas?.ready || !canvas?.scene) return false;
    const draft = scope.type === "region" ? this._openRegionDraft(context) : null;
    if (scope.type === "region" && !draft) return false;
    if (this.mode === nextMode && this._scopeMatches(this._activeScope, scope) && this._activeRegionDraft === draft) {
      this.deactivate();
      return false;
    }
    this._ensureSceneState();
    this.deactivate();
    globalThis[MANUAL_PLACEMENT_TOOL_KEY]?.deactivate?.();
    globalThis[MANUAL_PLACEMENT_TOOL_KEY] = { id: TOOL_ID, deactivate: () => this.deactivate() };
    const request = ++this._toolRequest;
    this._activeRegionDraft = draft;
    if (!this._recordsLoaded) await this._loadFromScene(canvas.scene);
    if (request !== this._toolRequest) return false;
    const runtime = this._ensureRuntime(scope);
    if (!runtime) {
      this.deactivate();
      return false;
    }
    await this._loadRuntimeRecord(runtime, this._storedScopes[runtime.key] ?? null);
    if (request !== this._toolRequest) return false;

    this._toolMode = nextMode;
    this._activeScope = scope;
    this._optionsProvider = typeof context.getOptions === "function" ? context.getOptions : null;
    this._activeBrushSize = clampRange(
      options?.manualPaintBrushSize?.value ?? options?.manualPaintBrushSize,
      BRUSH_MIN,
      BRUSH_MAX,
      BRUSH_DEFAULT,
    );
    this._installListeners();
    this._showOverlay(true);
    this._setCursor(true);
    this._syncOverlayTexture();
    this.refreshControls();
    return true;
  }

  /** Stop Paint/Erase mode without modifying saved masks. */
  static deactivate() {
    this._toolRequest++;
    const view = this._listener?.view;
    if (this._pointerId != null && view?.hasPointerCapture?.(this._pointerId))
      view.releasePointerCapture(this._pointerId);
    this._discardRegionStroke();
    this._activeRegionDraft = null;
    this._toolMode = null;
    this._activeScope = null;
    this._optionsProvider = null;
    this._pointerId = null;
    this._lastPaintPoint = null;
    this._hoverPoint = null;
    this._strokeDirty = false;
    if (globalThis[MANUAL_PLACEMENT_TOOL_KEY]?.id === TOOL_ID) globalThis[MANUAL_PLACEMENT_TOOL_KEY] = null;
    this._uninstallListeners();
    this._showOverlay(false);
    this._setCursor(false);
    this.refreshControls();
  }

  /**
   * Clear a scene mask or preview removal of a Region mask.
   * @param {{notify?:boolean, context?:object}} options
   */
  static async clear({ notify = false, context = {} } = {}) {
    if (!game.user?.isGM || !canvas?.scene) return;
    this._ensureSceneState();
    const scope =
      context && Object.keys(context).length
        ? this._scopeFromContext(context)
        : this._activeScope ?? this._sceneScope();
    if (scope.type === "region") {
      const draft = context.app ? this._openRegionDraft(context) : this._activeRegionDraft;
      if (!draft) return;
      if (draft === this._activeRegionDraft || this._scopeMatches(this._activeScope, scope)) this.deactivate();
      const legacyScopes = this._recordsLoaded ? this._storedScopes : this._readRoot(canvas.scene).scopes;
      const legacyStrokes = context.app?.document?.flags?.[LEGACY_SCOPE]?.[regionPaint.flag];
      draft.clear(legacyStrokes || legacyScopes[this._scopeKey(scope)]?.data ? { clear: true } : null);
      this._reloadRegionBrush(context.behavior);
      return;
    }
    if (!this._recordsLoaded) await this._loadFromScene(canvas.scene);
    const runtime = this._ensureRuntime(scope);
    if (!runtime?.context || !runtime?.canvas) return;

    runtime.context.save();
    runtime.context.setTransform(1, 0, 0, 1, 0, 0);
    runtime.context.globalCompositeOperation = "source-over";
    runtime.context.clearRect(0, 0, runtime.canvas.width, runtime.canvas.height);
    runtime.context.restore();
    runtime.loadedSignature = "blank";
    this._updateTexture(runtime);
    if (this.active && runtime.key === this._scopeKey(this._activeScope) && this._overlaySprite) {
      this._overlaySprite.texture = PIXI.Texture.EMPTY;
      this._redrawBrush();
    }
    await this._persist(runtime, { clear: true });

    if (notify) {
      ui.notifications?.info?.(game.i18n.localize("FXMASTER.Filters.WindPaintCleared") || "Paint cleared.");
    }
  }

  /** Refresh Wind painting control visibility and state. */
  static refreshControls() {
    const activeMode = this.mode;
    const activeKey = this._scopeKey(this._activeScope);
    let activeScopeFound = false;
    let activeScopeUsable = false;

    try {
      const selector =
        '[data-effect-action="paint-wind-movement"], [data-effect-action="erase-wind-movement"], [data-effect-action="clear-wind-movement"]';
      for (const button of document.querySelectorAll?.(selector) ?? []) {
        const state = this._controlState(button);
        if (!state) continue;

        const { enabled, manualPlacement, scope, wrapper } = state;
        const usable = enabled && manualPlacement;
        if (wrapper) {
          wrapper.hidden = !manualPlacement;
          wrapper.style.display = manualPlacement ? "" : "none";
        }

        button.disabled = !usable;
        button.setAttribute?.("aria-disabled", usable ? "false" : "true");

        const action = button.dataset.effectAction;
        const mode = action === "erase-wind-movement" ? "erase" : action === "paint-wind-movement" ? "paint" : null;
        const scopeKey = this._scopeKey(scope);
        const isActive = usable && mode != null && activeMode === mode && activeKey === scopeKey;
        button.classList?.toggle?.("fxm-active", isActive);
        button.setAttribute?.("aria-pressed", isActive ? "true" : "false");

        if (this.active && activeKey === scopeKey) {
          activeScopeFound = true;
          activeScopeUsable ||= usable;
        }
      }
    } catch {}

    if (this.active && activeScopeFound && !activeScopeUsable) this.deactivate();
  }

  /** @param {HTMLInputElement|null|undefined} control @param {boolean} fallback @returns {boolean} */
  static _readControlBoolean(control, fallback = false) {
    if (!control) return fallback;
    if (String(control.type ?? "").toLowerCase() === "checkbox") return control.checked === true;
    const value = String(control.value ?? "")
      .trim()
      .toLowerCase();
    if (["true", "1", "yes", "on"].includes(value)) return true;
    if (["false", "0", "no", "off", ""].includes(value)) return false;
    return fallback;
  }

  /** @param {HTMLElement} button @returns {{enabled:boolean,manualPlacement:boolean,scope:object,wrapper:HTMLElement|null}|null} */
  static _controlState(button) {
    const expand = button?.closest?.(".fxmaster-filter-expand") ?? null;
    if (expand) {
      const row = expand.previousElementSibling;
      if (row?.dataset?.type !== "wind") return null;
      const enabled = row.querySelector?.(".fxmaster-filter-toggle")?.classList?.contains?.("enabled") === true;
      const manualPlacement = this._readControlBoolean(expand.querySelector?.('[name$="_manualPlacement"]'));
      return {
        enabled,
        manualPlacement,
        scope: this._sceneScope(),
        wrapper: button.closest?.(".fxmaster-filter-actions") ?? null,
      };
    }

    const wrapper = button?.closest?.(".fxmaster-filter-actions[data-region-id]") ?? null;
    if (!wrapper || wrapper.dataset?.effectType !== "wind") return null;
    const form = button.closest?.("form") ?? null;
    const enabled = this._readControlBoolean(form?.querySelector?.('[name="system.wind_enabled"]'));
    const manualPlacement = this._readControlBoolean(form?.querySelector?.('[name="system.wind_manualPlacement"]'));
    return { enabled, manualPlacement, scope: this._scopeFromControl(button), wrapper };
  }

  /** @returns {object} */
  static _sceneScope() {
    return { type: "scene", sceneId: String(canvas?.scene?.id ?? "") };
  }

  /** @param {object} context @returns {object} */
  static _scopeFromContext(context = {}) {
    const region = context?.region?.document ?? context?.region ?? context?.behavior?.parent ?? null;
    const regionId = String(region?.id ?? region?._id ?? context?.regionId ?? "");
    if (regionId) {
      const scene = context?.scene ?? region?.parent ?? canvas?.scene ?? null;
      const behaviorId = String(context?.behavior?.id ?? context?.behavior?._id ?? context?.behaviorId ?? "");
      return { type: "region", sceneId: String(scene?.id ?? ""), regionId, behaviorId };
    }
    return { type: "scene", sceneId: String(context?.scene?.id ?? canvas?.scene?.id ?? "") };
  }

  /** @param {object} filter @returns {object} */
  static _scopeForFilter(filter) {
    const runtime = filter?.__fxmRuntimeContext ?? filter?.__fxmFilterContext ?? null;
    const regionId = String(runtime?.regionId ?? "");
    if (runtime?.scope === "region" || regionId) {
      return {
        type: "region",
        sceneId: String(runtime?.sceneId ?? canvas?.scene?.id ?? ""),
        regionId,
        behaviorId: String(runtime?.behaviorId ?? ""),
      };
    }
    return { type: "scene", sceneId: String(runtime?.sceneId ?? canvas?.scene?.id ?? "") };
  }

  /** @param {HTMLElement} control @returns {object} */
  static _scopeFromControl(control) {
    const host = control?.closest?.("[data-region-id]") ?? control;
    const regionId = String(control?.dataset?.regionId ?? host?.dataset?.regionId ?? "");
    if (!regionId) return this._sceneScope();
    return {
      type: "region",
      sceneId: String(canvas?.scene?.id ?? ""),
      regionId,
      behaviorId: String(control?.dataset?.behaviorId ?? host?.dataset?.behaviorId ?? ""),
    };
  }

  /** @param {object|null} scope @returns {string} */
  static _scopeKey(scope) {
    if (!scope) return "";
    if (scope.type !== "region") return SCENE_SCOPE_KEY;
    return `region:${String(scope.regionId ?? "")}:${String(scope.behaviorId ?? "")}`;
  }

  /** @param {object|null} a @param {object|null} b @returns {boolean} */
  static _scopeMatches(a, b) {
    return this._scopeKey(a) === this._scopeKey(b);
  }

  /** @param {object} scope @returns {boolean} */
  static _hasUsableWind(scope) {
    const key = this._scopeKey(scope);
    for (const filter of this._instances) {
      if (!filter || filter.destroyed || filter.enabled === false) continue;
      if (this._scopeKey(this._scopeForFilter(filter)) !== key) continue;
      if (windPaintingEnabled(filter.manualPlacement)) return true;
    }
    return false;
  }

  /** Ensure Scene-local caches match the current canvas. */
  static _ensureSceneState({ force = false } = {}) {
    const sceneId = canvas?.scene?.id ?? null;
    if (!sceneId) return;
    if (!force && this._sceneId === sceneId) return;

    if (this._sceneId && this._sceneId !== sceneId) this.deactivate();
    this._sceneId = sceneId;
    this._sceneRevision = null;
    this._storedScopes = {};
    this._recordsLoaded = false;
    this._pendingOwnRevisions = new Set();
    this._loadGeneration++;
    this._destroyAllRuntimes();
  }

  /** @returns {{x:number,y:number,width:number,height:number}|null} */
  static _getSceneRect() {
    const rect = canvas?.dimensions?.sceneRect;
    if (rect && Number(rect.width) > 0 && Number(rect.height) > 0) {
      return {
        x: Number(rect.x) || 0,
        y: Number(rect.y) || 0,
        width: Math.max(1, Number(rect.width) || 1),
        height: Math.max(1, Number(rect.height) || 1),
      };
    }

    const dimensions = canvas?.scene?.dimensions ?? canvas?.scene ?? null;
    if (!dimensions) return null;
    const width = Number(dimensions.sceneWidth ?? dimensions.width);
    const height = Number(dimensions.sceneHeight ?? dimensions.height);
    if (!(width > 0 && height > 0)) return null;
    return {
      x: Number(dimensions.sceneX) || 0,
      y: Number(dimensions.sceneY) || 0,
      width,
      height,
    };
  }

  /** @param {object} scope @returns {object|null} */
  static _scopeRegionDocument(scope) {
    if (scope?.type !== "region" || !scope.regionId) return null;
    const scene = canvas?.scene ?? null;
    try {
      const direct = canvas?.regions?.get?.(scope.regionId)?.document ?? scene?.regions?.get?.(scope.regionId) ?? null;
      if (direct) return direct?.document ?? direct;
    } catch {}
    for (const entry of scene?.regions ?? []) {
      const document = entry?.document ?? entry;
      if (String(document?.id ?? document?._id ?? "") === String(scope.regionId)) return document;
    }
    return null;
  }

  /** @param {object} value @returns {object|null} */
  static _normalizeRect(value) {
    if (!value) return null;
    const x = Number(value.x ?? value.left ?? value.minX);
    const y = Number(value.y ?? value.top ?? value.minY);
    const right = Number(value.right ?? value.maxX);
    const bottom = Number(value.bottom ?? value.maxY);
    const width = Number(value.width ?? right - x);
    const height = Number(value.height ?? bottom - y);
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
    return { x, y, width, height };
  }

  /** @param {object} scope @returns {object|null} */
  static _getScopeRect(scope) {
    const sceneRect = this._getSceneRect();
    if (scope?.type !== "region") return sceneRect;
    const region = this._scopeRegionDocument(scope);
    if (!region) return null;

    let bounds = null;
    try {
      bounds = CONFIG.fxmaster?.regionWorldBounds?.(region) ?? null;
    } catch {}
    bounds = this._normalizeRect(bounds ?? region?.object?.bounds ?? region?.bounds);
    if (!bounds) return null;
    if (!sceneRect) return bounds;

    const x = Math.max(sceneRect.x, bounds.x);
    const y = Math.max(sceneRect.y, bounds.y);
    const right = Math.min(sceneRect.x + sceneRect.width, bounds.x + bounds.width);
    const bottom = Math.min(sceneRect.y + sceneRect.height, bounds.y + bounds.height);
    if (right <= x || bottom <= y) return null;
    return { x, y, width: right - x, height: bottom - y };
  }

  /** @param {object} a @param {object} b @returns {boolean} */
  static _sameRect(a, b) {
    return !!(
      a &&
      b &&
      Math.abs(a.x - b.x) < 0.01 &&
      Math.abs(a.y - b.y) < 0.01 &&
      Math.abs(a.width - b.width) < 0.01 &&
      Math.abs(a.height - b.height) < 0.01
    );
  }

  /**
   * Return a filter's runtime, allocating only when painting is enabled, saved coverage exists, or the scope is currently being edited.
   * @param {object} filter
   * @param {object} [scope]
   * @returns {object|null}
   */
  static _runtimeForFilter(filter, scope = this._scopeForFilter(filter)) {
    const key = this._scopeKey(scope);
    const existing = this._runtimes.get(key) ?? null;
    const needed =
      windPaintingEnabled(filter?.manualPlacement) ||
      !!existing ||
      !!this._storedScopes[key] ||
      (this.active && key === this._scopeKey(this._activeScope));
    return needed ? this._ensureRuntime(scope) : null;
  }

  /**
   * Allocate or return the mask runtime for a scope.
   * @param {object} scope
   * @param {{force?:boolean}} options
   */
  static _ensureRuntime(scope, { force = false } = {}) {
    this._ensureSceneState();
    const normalizedScope = scope?.type === "region" ? { ...scope } : this._sceneScope();
    if (!normalizedScope.sceneId) normalizedScope.sceneId = String(canvas?.scene?.id ?? "");
    if (normalizedScope.sceneId && normalizedScope.sceneId !== String(canvas?.scene?.id ?? "")) return null;

    const key = this._scopeKey(normalizedScope);
    const rect = this._getScopeRect(normalizedScope);
    if (!key || !rect) return null;
    const existing = this._runtimes.get(key);
    if (!force && existing?.canvas && existing?.texture && this._sameRect(existing.worldRect, rect)) return existing;

    if (existing) this._destroyRuntime(existing);
    const scale = Math.min(1, MAX_MASK_DIMENSION / Math.max(rect.width, rect.height));
    const width = Math.max(MIN_MASK_DIMENSION, Math.round(rect.width * scale));
    const height = Math.max(MIN_MASK_DIMENSION, Math.round(rect.height * scale));

    const maskCanvas = document.createElement("canvas");
    maskCanvas.width = width;
    maskCanvas.height = height;
    const context = maskCanvas.getContext("2d", { alpha: true, willReadFrequently: false });
    context?.clearRect?.(0, 0, width, height);

    const texture = PIXI.Texture.from(maskCanvas);
    try {
      const base = texture.baseTexture;
      base.scaleMode = PIXI.SCALE_MODES.LINEAR;
      if (PIXI.MIPMAP_MODES) base.mipmap = PIXI.MIPMAP_MODES.OFF;
      base.update?.();
    } catch {}

    const runtime = {
      key,
      scope: normalizedScope,
      worldRect: rect,
      canvas: maskCanvas,
      context,
      texture,
      revision: null,
      loadedSignature: null,
      loadGeneration: 0,
    };
    this._runtimes.set(key, runtime);
    this.syncAllFilters(key);
    if (this.active && this._scopeKey(this._activeScope) === key) this._syncOverlayTexture();
    return runtime;
  }

  /** @param {object} runtime */
  static _destroyRuntime(runtime) {
    if (!runtime) return;
    if (this._overlaySprite?.texture === runtime.texture) this._overlaySprite.texture = PIXI.Texture.EMPTY;
    try {
      runtime.texture?.destroy?.(true);
    } catch {}
    runtime.texture = null;
    runtime.canvas = null;
    runtime.context = null;
    this._runtimes.delete(runtime.key);
  }

  /** Destroy all live scoped mask textures. */
  static _destroyAllRuntimes() {
    for (const runtime of Array.from(this._runtimes.values())) this._destroyRuntime(runtime);
    this._runtimes = new Map();
  }

  /**
   * Read the scene's stored Wind strokes.
   * @param {Scene} scene
   * @returns {{version:number, revision:string|null, scopes:object}}
   */
  static _readRoot(scene) {
    const raw = scene.getFlag(packageId, FLAG_KEY) ?? scene.flags?.[LEGACY_SCOPE]?.[FLAG_KEY];
    if (raw?.version >= FLAG_VERSION && raw?.scopes && typeof raw.scopes === "object") {
      return { version: FLAG_VERSION, revision: raw.revision ?? null, scopes: { ...raw.scopes } };
    }
    if (raw?.data && typeof raw.data === "string") {
      return { version: FLAG_VERSION, revision: raw.revision ?? null, scopes: { [SCENE_SCOPE_KEY]: raw } };
    }
    return { version: FLAG_VERSION, revision: raw?.revision ?? null, scopes: {} };
  }

  /**
   * Load all currently instantiated scopes from the Scene flag.
   * @param {Scene} scene
   * @param {{forceRuntime?:boolean}} options
   */
  static async _loadFromScene(scene, { forceRuntime = false } = {}) {
    if (!scene || scene.id !== canvas?.scene?.id) return;
    this._ensureSceneState();
    const generation = ++this._loadGeneration;
    const root = this._readRoot(scene);
    this._sceneRevision = root.revision;
    this._storedScopes = root.scopes;
    this._recordsLoaded = true;

    const tasks = [];
    for (const oldRuntime of Array.from(this._runtimes.values())) {
      const runtime = forceRuntime ? this._ensureRuntime(oldRuntime.scope, { force: true }) : oldRuntime;
      if (runtime)
        tasks.push(this._loadRuntimeRecord(runtime, root.scopes[runtime.key] ?? null, { force: forceRuntime }));
    }
    await Promise.all(tasks);
    if (generation !== this._loadGeneration) return;
    this._syncOverlayTexture();
    this.syncAllFilters();
  }

  static _regionBrushState(runtime) {
    const scope = runtime.scope;
    return scope.type === "region"
      ? regionPaint.read(this._scopeRegionDocument(scope)?.behaviors?.get(scope.behaviorId))
      : null;
  }

  static _maskSignature(runtime, record, state) {
    const rect = runtime.worldRect;
    return [
      record?.revision ?? (record?.data ? "legacy" : "blank"),
      rect.x,
      rect.y,
      rect.width,
      rect.height,
      state?.revision ?? 0,
    ].join(":");
  }

  static _replayRegionStroke(runtime, stroke) {
    if (!stroke?.points) return;
    for (let i = 0; i < stroke.points.length; i += 2) {
      this._drawStamp(runtime, stroke.points[i], stroke.points[i + 1], stroke.radius, stroke.erase);
    }
  }

  static _discardRegionStroke() {
    if (!this._regionStroke) return;
    this._regionStroke = null;
    const runtime = this._activeRuntime();
    if (runtime) void this._loadRuntimeRecord(runtime, this._storedScopes[runtime.key], { force: true });
  }

  /**
   * Load and remap one persisted scope record.
   * @param {object} runtime
   * @param {object|null} record
   * @param {{force?:boolean}} options
   */
  static async _loadRuntimeRecord(runtime, record, { force = false } = {}) {
    if (!runtime?.context || !runtime?.canvas || !runtime?.worldRect) return;
    const state = this._regionBrushState(runtime);
    const signature = this._maskSignature(runtime, record, state);
    if (!force && runtime.loadedSignature === signature) return;

    const generation = ++runtime.loadGeneration;
    runtime.loadedSignature = null;
    let image = null;
    if (typeof record?.data === "string" && record.data && !state?.strokes.some((stroke) => stroke.clear)) {
      try {
        image = await this._loadImage(record.data);
      } catch (err) {
        console.warn("FXMaster | Could not restore a Wind paint mask.", err);
        return;
      }
    }
    if (generation !== runtime.loadGeneration || !runtime.context || !runtime.canvas) return;

    const context = runtime.context;
    context.save();
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalCompositeOperation = "source-over";
    context.clearRect(0, 0, runtime.canvas.width, runtime.canvas.height);

    if (image) {
      const oldRect = this._normalizeRect(record.rect) ?? runtime.worldRect;
      const current = runtime.worldRect;
      const sx = runtime.canvas.width / current.width;
      const sy = runtime.canvas.height / current.height;
      context.drawImage(
        image,
        (oldRect.x - current.x) * sx,
        (oldRect.y - current.y) * sy,
        oldRect.width * sx,
        oldRect.height * sy,
      );
    }
    context.restore();

    if (generation !== runtime.loadGeneration) return;
    for (const stroke of state?.strokes ?? []) this._replayRegionStroke(runtime, stroke);
    if (this._regionStroke && runtime === this._activeRuntime()) this._replayRegionStroke(runtime, this._regionStroke);
    runtime.revision = record?.revision ?? null;
    runtime.loadedSignature = signature;
    this._updateTexture(runtime);
  }

  /** @param {string} source @returns {Promise<HTMLImageElement>} */
  static _loadImage(source) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("Wind paint image failed to load."));
      image.src = source;
    });
  }

  /** @param {object} runtime */
  static _updateTexture(runtime) {
    try {
      runtime?.texture?.source?.update?.();
      runtime?.texture?.baseTexture?.update?.();
    } catch {}
    if (this.active && runtime?.key === this._scopeKey(this._activeScope)) this._syncOverlayTexture();
    this.syncAllFilters(runtime?.key ?? null);
  }

  /** @returns {string} */
  static _newRevision() {
    return `${Date.now()}-${foundry.utils.randomID?.(8) ?? Math.random().toString(36).slice(2, 10)}`;
  }

  /** Copy legacy scopes on the first edit. Subsequent edits only update the affected keys. */
  static _scopePatch(scene, revision, scopes, removed, key) {
    const current = scene.getFlag(packageId, FLAG_KEY);
    const patch = current ? {} : { ...scopes };
    if (key && scopes[key]) patch[key] = scopes[key];
    for (const id of removed) {
      if (current?.scopes?.[id]) addDeletionKey(patch, id);
    }
    return { version: FLAG_VERSION, revision, scopes: patch };
  }

  /**
   * Persist one scope while merging the latest Scene record in the save queue.
   * @param {object} runtime
   * @param {{clear?:boolean}} options
   */
  static _persist(runtime, { clear = false } = {}) {
    if (!game.user?.isGM || !canvas?.scene || !runtime?.canvas || !runtime?.worldRect) return Promise.resolve(false);
    const scene = canvas.scene;
    const sceneId = scene.id;
    const key = runtime.key;
    const scope = { ...runtime.scope };
    let data = null;
    if (!clear) {
      try {
        data = runtime.canvas.toDataURL("image/png");
      } catch (err) {
        console.error("FXMaster | Failed to encode a Wind paint mask.", err);
        return Promise.resolve(false);
      }
    }

    const scopeRevision = this._newRevision();
    const scopeRecord = clear
      ? null
      : {
          version: 1,
          revision: scopeRevision,
          scope,
          width: runtime.canvas.width,
          height: runtime.canvas.height,
          rect: { ...runtime.worldRect },
          data,
        };
    runtime.revision = clear ? null : scopeRevision;

    this._saveQueue = this._saveQueue
      .catch(() => {})
      .then(async () => {
        if (canvas?.scene?.id !== sceneId) return false;
        const root = this._readRoot(scene);
        const scopes = { ...root.scopes };
        if (clear) delete scopes[key];
        else scopes[key] = scopeRecord;

        const revision = this._newRevision();
        const next = this._scopePatch(scene, revision, scopes, clear ? [key] : [], key);
        this._pendingOwnRevisions.add(revision);
        while (this._pendingOwnRevisions.size > 24) {
          const oldest = this._pendingOwnRevisions.values().next().value;
          this._pendingOwnRevisions.delete(oldest);
        }

        await scene.setFlag(packageId, FLAG_KEY, next);
        this._sceneRevision = revision;
        this._storedScopes = scopes;
        this._recordsLoaded = true;
        return true;
      })
      .catch((err) => {
        console.error("FXMaster | Failed to save a Wind paint mask.", err);
        ui.notifications?.error?.(
          game.i18n.localize("FXMASTER.Filters.WindPaintSaveFailed") || "The paint mask could not be saved.",
        );
        return false;
      });
    return this._saveQueue;
  }

  /**
   * Drop deleted Region/behavior scopes locally and from persistent storage.
   * @param {(scope:object)=>boolean} predicate
   */
  static _dropRegionScopes(predicate) {
    const removedKeys = [];
    for (const runtime of Array.from(this._runtimes.values())) {
      if (!predicate(runtime.scope)) continue;
      removedKeys.push(runtime.key);
      if (this._scopeKey(this._activeScope) === runtime.key) this.deactivate();
      this._destroyRuntime(runtime);
    }
    for (const [key, record] of Object.entries(this._storedScopes)) {
      const scope = record?.scope ?? this._scopeFromStoredKey(key);
      if (predicate(scope) && !removedKeys.includes(key)) removedKeys.push(key);
    }
    if (!removedKeys.length || !game.user?.isGM || !canvas?.scene) return;

    const scene = canvas.scene;
    const sceneId = scene.id;
    this._saveQueue = this._saveQueue
      .catch(() => {})
      .then(async () => {
        if (canvas?.scene?.id !== sceneId) return false;
        const root = this._readRoot(scene);
        const scopes = { ...root.scopes };
        if (!removedKeys.some((key) => Object.hasOwn(scopes, key))) return false;
        for (const key of removedKeys) delete scopes[key];
        const revision = this._newRevision();
        this._pendingOwnRevisions.add(revision);
        await scene.setFlag(packageId, FLAG_KEY, this._scopePatch(scene, revision, scopes, removedKeys));
        this._sceneRevision = revision;
        this._storedScopes = scopes;
        return true;
      })
      .catch((err) => console.warn("FXMaster | Failed to remove obsolete Wind paint masks.", err));
  }

  /** @param {string} key @returns {object} */
  static _scopeFromStoredKey(key) {
    if (key === SCENE_SCOPE_KEY) return this._sceneScope();
    const [, regionId = "", behaviorId = ""] = String(key).split(":");
    return { type: "region", sceneId: String(canvas?.scene?.id ?? ""), regionId, behaviorId };
  }

  /** @returns {HTMLCanvasElement|null} */
  static _canvasViewElement() {
    return canvas?.app?.view ?? null;
  }

  /** @param {PointerEvent} event @returns {PIXI.Point|null} */
  static _eventToWorldPoint(event) {
    const view = this._canvasViewElement();
    const renderer = canvas?.app?.renderer;
    const stage = canvas?.stage;
    if (!view || !stage) return null;

    const global = new PIXI.Point(Number.NaN, Number.NaN);
    try {
      if (renderer?.plugins?.interaction?.mapPositionToPoint) {
        renderer.plugins.interaction.mapPositionToPoint(global, event.clientX, event.clientY);
      } else {
        renderer?.events?.mapPositionToPoint?.(global, event.clientX, event.clientY);
      }
    } catch {}

    if (!Number.isFinite(global.x) || !Number.isFinite(global.y)) {
      const rect = view.getBoundingClientRect?.();
      if (!rect) return null;
      const screen = renderer?.screen;
      global.x = (event.clientX - rect.left) * ((Number(screen?.width) || rect.width) / Math.max(0.0001, rect.width));
      global.y = (event.clientY - rect.top) * ((Number(screen?.height) || rect.height) / Math.max(0.0001, rect.height));
    }

    try {
      return stage.toLocal(global);
    } catch {
      return global;
    }
  }

  /** @param {{x:number,y:number}|null} point @param {object} scope @returns {boolean} */
  static _pointInScope(point, scope = this._activeScope) {
    if (!point || !scope) return false;
    const sceneRect = this._getSceneRect();
    if (!this._pointInRect(point, sceneRect)) return false;
    if (scope.type !== "region") return true;

    const region = this._scopeRegionDocument(scope);
    if (!region) return false;
    try {
      if (typeof CONFIG.fxmaster?.regionContainsPoint === "function") {
        return !!CONFIG.fxmaster.regionContainsPoint(region, point);
      }
    } catch {}
    try {
      const bounds = CONFIG.fxmaster?.regionWorldBounds?.(region);
      return this._pointInRect(point, this._normalizeRect(bounds));
    } catch {}
    return this._pointInRect(point, this._getScopeRect(scope));
  }

  /** @param {{x:number,y:number}|null} point @param {object|null} rect @returns {boolean} */
  static _pointInRect(point, rect) {
    if (!point || !rect) return false;
    return point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height;
  }

  /** @returns {number} */
  static _readBrushSize() {
    let value = null;
    if (typeof this._optionsProvider === "function") {
      try {
        value = this._optionsProvider()?.manualPaintBrushSize;
      } catch {}
    }
    if (value == null) value = this._activeBrushSize;
    if (value == null) {
      const activeKey = this._scopeKey(this._activeScope);
      for (const filter of this._instances) {
        if (this._scopeKey(this._scopeForFilter(filter)) !== activeKey) continue;
        value = filter?.manualPaintBrushSize ?? filter?.options?.manualPaintBrushSize;
        if (value != null) break;
      }
    }
    return clampRange(value?.value ?? value, BRUSH_MIN, BRUSH_MAX, BRUSH_DEFAULT);
  }

  /** @returns {number} Brush radius in world pixels. */
  static _brushRadiusWorld() {
    const gridSpaces = this._readBrushSize();
    const gridSize = Math.max(1, Number(canvas?.dimensions?.size) || 100);
    return gridSpaces * gridSize;
  }

  /** @returns {object|null} */
  static _activeRuntime() {
    return this._runtimes.get(this._scopeKey(this._activeScope)) ?? null;
  }

  /** @param {{x:number,y:number}} point */
  static _stamp(point) {
    const runtime = this._activeRuntime();
    const context = runtime?.context;
    if (!context || !runtime?.canvas || !this._pointInScope(point)) return;
    const stroke = this._regionStroke;
    if (stroke) stroke.points.push(point.x, point.y);
    this._drawStamp(runtime, point.x, point.y, stroke?.radius ?? this._brushRadiusWorld(), this._toolMode === "erase");
    this._strokeDirty = true;
  }

  /** Transform the circular world brush independently on each axis for narrow region masks. */
  static _drawStamp(runtime, x, y, radius, erase) {
    const { context, canvas: mask, worldRect } = runtime;
    const sx = mask.width / worldRect.width;
    const sy = mask.height / worldRect.height;
    context.save();
    context.translate((x - worldRect.x) * sx, (y - worldRect.y) * sy);
    context.scale(Math.max(1, radius * sx), Math.max(1, radius * sy));
    context.globalCompositeOperation = erase ? "destination-out" : "source-over";
    const gradient = context.createRadialGradient(0, 0, 0, 0, 0, 1);
    gradient.addColorStop(0, "rgba(255,255,255,1)");
    gradient.addColorStop(0.68, "rgba(255,255,255,1)");
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    context.fillStyle = gradient;
    context.beginPath();
    context.arc(0, 0, 1, 0, Math.PI * 2);
    context.fill();
    context.restore();
  }

  /** @param {{x:number,y:number}} from @param {{x:number,y:number}} to */
  static _stampSegment(from, to) {
    if (!from || !to) return;
    const distance = Math.hypot(to.x - from.x, to.y - from.y);
    const spacing = Math.max(2, this._brushRadiusWorld() * 0.22);
    const count = Math.max(1, Math.ceil(distance / spacing));
    for (let i = 1; i <= count; i++) {
      const t = i / count;
      this._stamp({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t });
    }
  }

  /** Install capture-phase pointer listeners over Foundry's renderer canvas. */
  static _installListeners() {
    if (this._listener) return;
    const view = this._canvasViewElement();
    if (!view?.addEventListener) return;

    const consume = (event) => {
      event.preventDefault?.();
      event.stopPropagation?.();
      event.stopImmediatePropagation?.();
    };

    const pointerdown = (event) => {
      if (!this.active || !game.user?.isGM || event.button !== 0 || this._pointerId != null) return;
      const point = this._eventToWorldPoint(event);
      if (!this._pointInScope(point)) return;
      this._pointerId = event.pointerId;
      if (this._activeRegionDraft) {
        this._regionStroke = { points: [], radius: this._brushRadiusWorld(), erase: this._toolMode === "erase" };
      }
      this._lastPaintPoint = point;
      this._hoverPoint = point;
      this._strokeDirty = false;
      try {
        view.setPointerCapture?.(event.pointerId);
      } catch {}
      this._stamp(point);
      this._updateTexture(this._activeRuntime());
      this._redrawBrush();
      consume(event);
    };

    const pointermove = (event) => {
      if (!this.active) return;
      const point = this._eventToWorldPoint(event);
      this._hoverPoint = this._pointInScope(point) ? point : null;
      this._redrawBrush();

      if (this._pointerId == null || event.pointerId !== this._pointerId) return;
      if (!point) return consume(event);
      this._stampSegment(this._lastPaintPoint, point);
      this._lastPaintPoint = point;
      this._updateTexture(this._activeRuntime());
      consume(event);
    };

    const finish = (event) => {
      if (this._pointerId == null || event.pointerId !== this._pointerId) return;
      const point = this._eventToWorldPoint(event);
      if (event.type === "pointerup" && point && this._lastPaintPoint) this._stampSegment(this._lastPaintPoint, point);
      this._pointerId = null;
      this._lastPaintPoint = null;
      try {
        view.releasePointerCapture?.(event.pointerId);
      } catch {}
      if (this._strokeDirty) {
        this._strokeDirty = false;
        const runtime = this._activeRuntime();
        this._updateTexture(runtime);
        if (this._activeRegionDraft) {
          if (event.type === "pointerup") {
            const record = this._storedScopes[runtime.key];
            const alreadyDrawn =
              runtime.loadedSignature === this._maskSignature(runtime, record, this._regionBrushState(runtime));
            this._activeRegionDraft.append(this._regionStroke);
            this._regionStroke = null;
            if (alreadyDrawn)
              runtime.loadedSignature = this._maskSignature(runtime, record, this._regionBrushState(runtime));
            else void this._loadRuntimeRecord(runtime, record);
          } else this._discardRegionStroke();
        } else void this._persist(runtime);
      }
      consume(event);
    };

    const pointerleave = () => {
      if (this._pointerId == null) {
        this._hoverPoint = null;
        this._redrawBrush();
      }
    };
    const contextmenu = (event) => {
      if (this.active) consume(event);
    };

    this._listener = {
      view,
      pointerdown,
      pointermove,
      pointerup: finish,
      pointercancel: finish,
      lostpointercapture: finish,
      pointerleave,
      contextmenu,
    };
    view.addEventListener("pointerdown", pointerdown, { capture: true });
    view.addEventListener("pointermove", pointermove, { capture: true });
    view.addEventListener("pointerup", finish, { capture: true });
    view.addEventListener("pointercancel", finish, { capture: true });
    view.addEventListener("lostpointercapture", finish, { capture: true });
    view.addEventListener("pointerleave", pointerleave, { capture: true });
    view.addEventListener("contextmenu", contextmenu, { capture: true });
  }

  /** Remove manual-paint pointer listeners. */
  static _uninstallListeners() {
    const listener = this._listener;
    if (!listener) return;
    const { view } = listener;
    for (const name of [
      "pointerdown",
      "pointermove",
      "pointerup",
      "pointercancel",
      "lostpointercapture",
      "pointerleave",
      "contextmenu",
    ]) {
      try {
        view.removeEventListener(name, listener[name], { capture: true });
      } catch {}
    }
    this._listener = null;
  }

  /** Set or restore the crosshair cursor. */
  static _setCursor(active) {
    const view = this._canvasViewElement();
    const body = document?.body ?? null;
    if (active) {
      if (view?.style) {
        if (this._previousCursor === null) this._previousCursor = view.style.cursor ?? "";
        view.style.cursor = "crosshair";
      }
      if (body?.style) {
        if (this._previousBodyCursor === null) this._previousBodyCursor = body.style.cursor ?? "";
        body.style.cursor = "crosshair";
      }
      return;
    }
    if (view?.style && this._previousCursor !== null) {
      view.style.cursor = this._previousCursor;
      this._previousCursor = null;
    }
    if (body?.style && this._previousBodyCursor !== null) {
      body.style.cursor = this._previousBodyCursor;
      this._previousBodyCursor = null;
    }
  }

  /** Ensure the PIXI coverage overlay exists above the rendered scene. */
  static _ensureOverlay() {
    if (this._overlay && !this._overlay.destroyed) return;
    const parent = canvas?.interface ?? canvas?.controls ?? canvas?.stage;
    if (!parent?.addChild) return;

    const container = new PIXI.Container();
    container.name = "fxmasterWindPaintOverlay";
    container.eventMode = "none";
    container.interactive = false;
    container.interactiveChildren = false;
    container.sortableChildren = true;
    container.visible = false;

    const sprite = new PIXI.Sprite(PIXI.Texture.EMPTY);
    sprite.name = "fxmasterWindPaintCoverage";
    sprite.eventMode = "none";
    sprite.interactive = false;
    sprite.tint = OVERLAY_TINT;
    sprite.alpha = OVERLAY_ALPHA;
    sprite.zIndex = 0;

    const brush = new PIXI.Graphics();
    brush.name = "fxmasterWindPaintBrush";
    brush.eventMode = "none";
    brush.interactive = false;
    brush.zIndex = 1;

    container.addChild(sprite, brush);
    try {
      parent.addChildAt(container, 0);
    } catch {
      parent.addChild(container);
    }
    this._overlay = container;
    this._overlaySprite = sprite;
    this._brushGraphics = brush;
  }

  /** Destroy the temporary paint overlay. */
  static _destroyOverlay() {
    try {
      this._overlay?.parent?.removeChild?.(this._overlay);
      this._overlay?.destroy?.({ children: true });
    } catch {}
    this._overlay = null;
    this._overlaySprite = null;
    this._brushGraphics = null;
  }

  /** Update overlay texture and geometry for the active scope. */
  static _syncOverlayTexture() {
    if (!this.active && !this._overlay) return;
    this._ensureOverlay();
    const sprite = this._overlaySprite;
    const runtime = this._activeRuntime();
    const rect = runtime?.worldRect;
    if (!sprite || !rect) return;
    sprite.texture = runtime.texture ?? PIXI.Texture.EMPTY;
    sprite.position.set(rect.x, rect.y);
    sprite.width = rect.width;
    sprite.height = rect.height;
    this._redrawBrush();
  }

  /** Toggle coverage overlay visibility. */
  static _showOverlay(visible) {
    if (visible) this._ensureOverlay();
    if (this._overlay) this._overlay.visible = !!visible;
  }

  /** Draw the live brush footprint over the Scene/Region. */
  static _redrawBrush() {
    const graphics = this._brushGraphics;
    if (!graphics) return;
    graphics.clear();
    if (!this.active || !this._hoverPoint) return;

    const radius = this._brushRadiusWorld();
    const color = this._toolMode === "erase" ? 0xff795f : OVERLAY_TINT;
    graphics.lineStyle(2, color, 0.95);
    graphics.beginFill(color, 0.08);
    graphics.drawCircle(this._hoverPoint.x, this._hoverPoint.y, radius);
    graphics.endFill();
  }
}

/** Bind world paint and management controls independently of optional modules. */
export function registerWindHooks() {
  Hooks.on("canvasTearDown", () => WindPaintMask.resetRuntime());
  Hooks.on("canvasReady", () => WindPaintMask.onCanvasReady());
  Hooks.on("updateScene", (scene, changed) => WindPaintMask.handleSceneUpdated(scene, changed));
  Hooks.on("updateRegion", (region, changed) => WindPaintMask.handleRegionUpdated(region, changed));
  Hooks.on("updateRegionBehavior", (behavior, changed) => WindPaintMask.handleRegionPaintUpdate(behavior, changed));
  Hooks.on("deleteRegion", (region) => WindPaintMask.handleRegionDeleted(region));
  Hooks.on("deleteRegionBehavior", (behavior) => WindPaintMask.handleRegionBehaviorDeleted(behavior));
  Hooks.on("renderFilterEffectsManagement", () => WindPaintMask.refreshControls());
  Hooks.on("closeFilterEffectsManagement", () => WindPaintMask.releaseOptionsProvider());
}

import { getSceneLevelLabel } from "../utils/compat.js";
import { LayerSourceHighlight, resolveLayerRowSource } from "./layer-source-highlight.js";
import { FXMasterBaseFormV2 } from "../base-form.js";
import { packageId } from "../constants.js";
import {
  clearStoredEffectStack,
  getOrderedEnabledEffectRows,
  getNormalizedEffectStackOrder,
  setStoredEffectStack,
} from "../common/effect-stack.js";
import { getDocumentLevelsSet, getSceneLevels, getSelectedSceneLevelIds } from "../utils.js";
import { logger } from "../logger.js";

/**
 * Return whether the active Foundry generation supports native scene Levels.
 *
 * @returns {boolean}
 */
function isV14Plus() {
  return (game?.release?.generation ?? 0) >= 14;
}

/**
 * Normalize a row-specific Level selection into a filtered array of scene Level ids.
 *
 * Scene-scoped rows use the saved scene-effect level selector. Region-scoped rows use the owning Region document's assigned levels.
 *
 * @param {object} row
 * @param {Scene|null|undefined} scene
 * @param {Set<string>} sceneLevelIds
 * @returns {string[]|null}
 */
function getRowLevelIds(row, scene, sceneLevelIds) {
  if (!(sceneLevelIds instanceof Set) || !sceneLevelIds.size) return null;

  let levelIds = null;

  if (row?.scope === "scene") {
    const selected = getSelectedSceneLevelIds(row?.options?.levels, scene);
    levelIds = selected?.size ? Array.from(selected) : null;
  } else if (row?.scope === "tile") {
    const selected = getDocumentLevelsSet(scene?.tiles?.get?.(row.ownerId));
    levelIds = selected?.size ? Array.from(selected) : null;
  } else if (row?.scope === "region") {
    const regionDocument = scene?.regions?.get?.(row?.ownerId) ?? null;
    const selected = getDocumentLevelsSet(regionDocument);
    levelIds = selected?.size ? Array.from(selected) : null;
  }

  if (!levelIds?.length) return null;

  const filtered = levelIds
    .map((levelId) => String(levelId ?? "").trim())
    .filter((levelId) => levelId && sceneLevelIds.has(levelId));

  return filtered.length ? Array.from(new Set(filtered)) : null;
}

/**
 * Build the display metadata for a row's associated Level selection.
 *
 * @param {object} row
 * @param {Scene|null|undefined} scene
 * @param {Map<string, string>} levelLabelMap
 * @param {Set<string>} sceneLevelIds
 * @returns {{summary: string, title: string, primary: string, hasAdditional: boolean, additionalTitle: string}}
 */
function describeRowLevels(row, scene, levelLabelMap, sceneLevelIds) {
  const allLevelsLabel = game.i18n.localize("FXMASTER.Params.AllLevels");

  if (!(sceneLevelIds instanceof Set) || !sceneLevelIds.size) {
    return {
      summary: allLevelsLabel,
      title: allLevelsLabel,
      primary: allLevelsLabel,
      hasAdditional: false,
      additionalTitle: "",
    };
  }

  const selectedIds = getRowLevelIds(row, scene, sceneLevelIds);
  if (!selectedIds?.length || selectedIds.length >= sceneLevelIds.size) {
    return {
      summary: allLevelsLabel,
      title: allLevelsLabel,
      primary: allLevelsLabel,
      hasAdditional: false,
      additionalTitle: "",
    };
  }

  const labels = selectedIds.map((levelId) => levelLabelMap.get(levelId) ?? levelId);
  if (labels.length <= 1) {
    const label = labels[0] ?? allLevelsLabel;
    return {
      summary: label,
      title: label,
      primary: label,
      hasAdditional: false,
      additionalTitle: "",
    };
  }

  return {
    summary: labels.join(", "),
    title: labels.join(", "),
    primary: labels.join(", "),
    hasAdditional: true,
    additionalTitle: labels.slice(1).join(", "),
  };
}

/**
 * Management window for the global FXMaster compositor stack.
 */
export class FxLayersManagement extends FXMasterBaseFormV2 {
  static FXMASTER_DETACHED_WINDOW_FIT = true;
  static FXMASTER_POSITION_FLAG = "dialog-position-effectlayers";
  /** @type {FxLayersManagement|undefined} */
  static #instance;
  static #orderWrites = new foundry.utils.Semaphore(1);

  /**
   * Return the active layers window instance.
   *
   * @returns {FxLayersManagement|undefined}
   */
  static get instance() {
    return this.#instance;
  }

  constructor(options = {}) {
    super(options);
    FxLayersManagement.#instance = this;
  }

  static DEFAULT_OPTIONS = {
    id: "fxmaster-layers-config",
    tag: "section",
    classes: ["fxmaster", "form-v2", "fx-layers", "ui-control"],
    actions: {
      moveLayerUp: FxLayersManagement.moveLayerUp,
      moveLayerDown: FxLayersManagement.moveLayerDown,
      resetLayerOrder: FxLayersManagement.resetLayerOrder,
      selectLayerSource: FxLayersManagement.selectLayerSource,
    },
    window: {
      title: "FXMASTER.Layers.Title",
      resizable: true,
      minimizable: true,
      controls: [
        {
          icon: "fas fa-arrow-rotate-left",
          label: "FXMASTER.Layers.ResetOrder",
          action: "resetLayerOrder",
          visible: () => true,
        },
      ],
    },
    position: {
      width: 920,
      height: "auto",
    },
  };

  static PARTS = [
    {
      template: "modules/fxmaster/templates/fx-layers-management.hbs",
      scrollable: [".fxmaster-management-rows"],
    },
  ];

  /**
   * Prepare the window context.
   *
   * @returns {Promise<object>}
   */
  async _prepareContext() {
    const scene = canvas.scene;
    const sceneLevels = getSceneLevels(scene);
    const showLevelsColumn = isV14Plus() && sceneLevels.length > 1;
    const sceneLevelIds = new Set(sceneLevels.map((level) => String(level?.id ?? "").trim()).filter(Boolean));
    const levelLabelMap = new Map(
      sceneLevels
        .map((level) => [String(level?.id ?? "").trim(), getSceneLevelLabel(level)])
        .filter(([levelId]) => levelId.length),
    );

    const sourceRows = getOrderedEnabledEffectRows(scene);
    this._sourceRows = new Map(sourceRows.map((row) => [row.uid, row]));
    const rows = sourceRows.map((row, index, list) => {
      const levelInfo = showLevelsColumn
        ? describeRowLevels(row, scene, levelLabelMap, sceneLevelIds)
        : {
            summary: "",
            title: "",
            primary: "",
            hasAdditional: false,
            additionalTitle: "",
          };

      return {
        ...row,
        isOperator: row.kind === "weather" || row.kind === "suppression",
        index,
        position: index + 1,
        canMoveUp: index > 0,
        canMoveDown: index < list.length - 1,
        scopeLabel: row.scope === "region" ? game.i18n.localize("FXMASTER.Layers.ScopeRegion") : row.sourceLabel,
        levelSummary: levelInfo.summary,
        levelTitle: levelInfo.title,
        levelPrimary: levelInfo.primary,
        levelHasAdditional: levelInfo.hasAdditional,
        levelAdditionalTitle: levelInfo.additionalTitle,
      };
    });

    return {
      sceneId: scene?.id,
      rows,
      hasRows: rows.length > 0,
      showLevelsColumn,
    };
  }

  /** Carry an active order edit across a redraw of the same scene. */
  _preSyncPartState(partId, newElement, priorElement, state) {
    super._preSyncPartState(partId, newElement, priorElement, state);
    const input = priorElement.querySelector(".fxmaster-layers-order:focus");
    if (!input || input.value === input.defaultValue) return;
    if (newElement.dataset.sceneId === priorElement.dataset.sceneId) {
      const replacement = newElement.querySelector(state.focus);
      if (replacement) replacement.value = input.value;
    }
    input.value = input.defaultValue;
  }

  /**
   * Bind row interactions and restore the last saved dialog position.
   *
   * @param {...any} args
   * @returns {Promise<void>}
   */
  async _onRender(...args) {
    await super._onRender(...args);
    this._rowEvents?.abort();
    this._rowEvents = new AbortController();
    this._sourceHighlight ??= new LayerSourceHighlight();
    this._sourceHighlight.hide();
    const events = { signal: this._rowEvents.signal };
    const list = this.element?.querySelector(".fxmaster-management-rows");
    if (!list) return;
    list.addEventListener(
      "focusout",
      (event) => {
        const input = event.target;
        if (!input.matches(".fxmaster-layers-order") || input.value === input.defaultValue) return;
        const position = input.valueAsNumber;
        input.value = input.defaultValue;
        if (Number.isSafeInteger(position)) {
          void this.#moveLayer(input.closest(".fxmaster-layers-row").dataset.uid, { position });
        }
      },
      events,
    );
    list.addEventListener(
      "keydown",
      (event) => {
        const target = event.target;
        if (target.matches(".fxmaster-layers-row") && ["Enter", " "].includes(event.key)) {
          return FxLayersManagement.selectLayerSource.call(this, event, target);
        }
        if (!target.matches(".fxmaster-layers-order") || !["Enter", "Escape"].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") target.value = target.defaultValue;
        target.closest(".fxmaster-layers-row").focus({ preventScroll: true });
      },
      events,
    );
    for (const rowElement of list.querySelectorAll(".fxmaster-layers-row")) {
      rowElement.addEventListener(
        "pointerenter",
        () => {
          const row = this._sourceRows?.get(rowElement.dataset.uid);
          if (row) this._sourceHighlight.show(row);
        },
        events,
      );
      rowElement.addEventListener("pointerleave", () => this._sourceHighlight.hide(), events);
    }

    const pos = this._fxmIsDetachedHost() ? null : game.user.getFlag(packageId, "dialog-position-effectlayers");
    if (!pos) return;

    await new Promise((resolve) => requestAnimationFrame(resolve));

    const next = { top: pos.top, left: pos.left };
    if (Number.isFinite(pos.width)) next.width = pos.width;

    try {
      this.setPosition(next);
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
  }

  _storeCurrentPosition() {
    this._persistPositionFlag(this.position, { immediate: true });
  }

  /**
   * Persist the dialog position when the window closes.
   *
   * @param {...any} args
   * @returns {void}
   */
  async _onClose(...args) {
    this._rowEvents?.abort();
    this._sourceHighlight?.destroy();
    this._sourceHighlight = null;
    await super._onClose(...args);
    this._storeCurrentPosition();
    try {
      if (FxLayersManagement.instance === this) FxLayersManagement.#instance = undefined;
    } catch (err) {
      logger.debug("FXMaster:", err);
    }
  }

  /**
   * Select the authored canvas source for a stack row.
   *
   * @param {PointerEvent} event
   * @param {HTMLElement} element
   * @returns {Promise<void>}
   */
  static async selectLayerSource(event, element) {
    if (event.target.closest(".fxmaster-layers-order")) return;
    event?.preventDefault?.();
    const rowElement = element?.closest?.(".fxmaster-layers-row") ?? element;
    const row = this._sourceRows?.get(rowElement?.dataset?.uid);
    if (!row) return;
    const source = resolveLayerRowSource(row);
    const object = source?.object;
    if (object && !object.destroyed) {
      await object.layer?.activate?.();
      object.control?.({ releaseOthers: true });
    }
    this._sourceHighlight?.show(row);
  }

  /**
   * Serialize order edits against the scene displayed in the window.
   * @param {(scene: Scene) => Promise<void>|undefined} update
   * @returns {Promise<void>|undefined}
   */
  #updateOrder(update) {
    const scene = canvas.scene;
    if (!scene || scene.id !== this.element?.querySelector(".fxmaster-layers-container")?.dataset.sceneId) return;
    return FxLayersManagement.#orderWrites.add(async () => {
      if (canvas.scene !== scene) return;
      try {
        const write = update(scene);
        if (!write) return;
        await write;
        if (this.rendered && canvas.scene === scene) await this.render(false);
      } catch (err) {
        ui.notifications.error(err.message);
      }
    });
  }

  /**
   * Move a row to a one-based position or shift it by a relative offset.
   * @param {string} uid
   * @param {{position?: number, delta?: number}} move
   * @returns {Promise<void>|undefined}
   */
  #moveLayer(uid, { position, delta }) {
    return this.#updateOrder((scene) => {
      const order = getNormalizedEffectStackOrder(scene);
      const index = order.indexOf(uid);
      if (index < 0) return;
      const target = position === undefined ? index + delta : position - 1;
      const nextIndex = Math.max(0, Math.min(order.length - 1, target));
      if (nextIndex === index) return;
      order.splice(index, 1);
      order.splice(nextIndex, 0, uid);
      return setStoredEffectStack(order, scene);
    });
  }

  /** Move the selected row one position earlier in the stored stack. */
  static async moveLayerUp(event, button) {
    event?.preventDefault?.();
    event?.stopPropagation?.();
    await this.#moveLayer(button.dataset.uid, { delta: -1 });
  }

  /**
   * Move the selected row one position later in the stored stack.
   *
   * @param {PointerEvent} event
   * @param {HTMLElement} button
   * @returns {Promise<void>}
   */
  static async moveLayerDown(event, button) {
    event?.preventDefault?.();
    event?.stopPropagation?.();
    await this.#moveLayer(button.dataset.uid, { delta: 1 });
  }

  /**
   * Reset the stored scene stack order.
   *
   * @returns {Promise<void>}
   */
  static async resetLayerOrder() {
    await this.#updateOrder(clearStoredEffectStack);
  }
}

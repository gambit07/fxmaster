import {
  createRegionVisibilitySchema,
  getRegionEventMode,
  getUneditableRegionEffects,
  handleRegionEventGate,
} from "../common/region-behavior.js";
import {
  getRegionPlaceableOrDocumentAdapter,
  resetFlag,
  normalizeDarknessActivationRange,
  prepareFilterOptionsForSceneStorage,
} from "../utils.js";
import { packageId } from "../constants.js";
import { createRegionEffectParameterSchema } from "../utils/region-schema.js";
import { buildRegionEffectUid, promoteEffectStackUids } from "../common/effect-stack.js";

/**
 * Region-only parameters applied to filter options.
 */
const REGION_ONLY = {
  fadePercent: {
    label: "FXMASTER.Params.FadePercent",
    type: "range",
    max: 1.0,
    min: 0.0,
    step: 0.01,
    value: 0.0,
    skipInitialAnimation: true,
  },
};

export class FilterRegionBehaviorType extends foundry.data.regionBehaviors.RegionBehaviorType {
  /**
   * Build the editable schema for this region behavior, including:
   * - Region event gating controls
   * - Elevation visibility controls
   * - Per-filter parameters plus region-only options (e.g., fadePercent)
   * @returns {object} Schema definition object for Foundry VTT forms.
   */
  static defineSchema() {
    const schema = createRegionVisibilitySchema(this);

    for (const [type, cls] of Object.entries(CONFIG.fxmaster.filterEffects).sort(([, a], [, b]) => {
      const labelA = game.i18n.localize(a.label);
      const labelB = game.i18n.localize(b.label);
      return labelA.localeCompare(labelB);
    })) {
      schema[`${type}_enabled`] = new foundry.data.fields.BooleanField({
        required: true,
        initial: false,
        label: `${game.i18n.localize("FXMASTER.Common.Enable")} ${game.i18n.localize(cls.label)}`,
      });

      Object.assign(schema, createRegionEffectParameterSchema(type, cls.parameters, "filter"));

      for (const [pName, cfg] of Object.entries(REGION_ONLY)) {
        schema[`${type}_${pName}`] = new foundry.data.fields.NumberField({
          required: false,
          nullable: true,
          initial: cfg.value,
          min: cfg.min,
          max: cfg.max,
          step: cfg.step,
          label: cfg.label,
          localize: true,
        });
      }
    }

    return schema;
  }

  /**
   * Handle updates to the behavior, re-applying filters and syncing gate state.
   * @param {object} changed - Changed data.
   * @param {object} options - Update options.
   * @param {string} userId - The user performing the update.
   */
  async _onUpdate(changed, options, userId) {
    if (this.__fxmUpdating) return;
    this.__fxmUpdating = true;
    try {
      await super._onUpdate(changed, options, userId);
      if (options?.fxmasterRegionPaint && Object.keys(changed).every((key) => key === "_id" || key === "flags")) return;

      await this._applyFilters();

      const mode = this._getEventModeFromSelection();
      const prevEG = this.parent.getFlag(packageId, "eventGate") || {};
      let latched = false;

      if (!this.disabled && (mode === "enter" || mode === "enterExit")) {
        if (prevEG?.mode === mode) latched = !!prevEG.latched;
      }
      if ((prevEG.mode !== mode || !!prevEG.latched !== !!latched) && game.user.isGM) {
        await this.parent.setFlag(packageId, "eventGate", { mode, latched });
      }
    } finally {
      this.__fxmUpdating = false;
    }
  }

  /**
   * Handle deletion of the behavior and refresh the region's filter visuals.
   * @param {object} options - Deletion options.
   * @param {string} userId - The user performing the deletion.
   */
  async _onDelete(options, userId) {
    const regionDoc = options?.parent ?? this.parent?.parent ?? null;
    await super._onDelete(options, userId);
    const placeable = getRegionPlaceableOrDocumentAdapter(regionDoc);
    const behaviorDocs = Array.from(regionDoc?.behaviors ?? []).filter((behavior) => behavior?.id !== this.id);
    if (placeable) {
      canvas.filtereffects?.drawRegionFilterEffects(placeable, {
        soft: false,
        behaviorDocs,
      });
    }
  }

  /**
   * Collect enabled filters for this region, merge base filter parameters with region-only options, persist flags, and request redraw.
   */
  async _applyFilters() {
    const system = this.toObject();

    const prevFilters = this.parent.getFlag(packageId, "filters") ?? {};

    const registry = CONFIG.fxmaster.filterEffects;
    const nextFilters = Object.entries(registry)
      .filter(([type]) => system[`${type}_enabled`])
      .reduce((map, [type, cls]) => {
        const opts = {};
        const paramEntries = [
          ...Object.entries(cls.parameters).filter(([, cfg]) => !cfg?.sceneOnly && cfg?.type !== "filter-actions"),
          ...Object.entries(REGION_ONLY),
        ];
        for (const [param, cfg] of paramEntries) {
          if (cfg?.type === "color") {
            opts[param] = {
              apply: system[`${type}_${param}_apply`],
              value: system[`${type}_${param}`],
            };
          } else if (cfg?.type === "multi-select") {
            const val = system[`${type}_${param}`];
            opts[param] = val ? Array.from(val) : [];
          } else if (cfg?.type === "range-dual") {
            opts[param] = normalizeDarknessActivationRange({
              min: system[`${type}_${param}_min`],
              max: system[`${type}_${param}_max`],
            });
          } else {
            opts[param] = system[`${type}_${param}`];
          }
        }
        for (const [k, v] of Object.entries(opts)) {
          if (v === undefined || v === null) delete opts[k];
        }
        const previousOptions =
          prevFilters[type]?.options && typeof prevFilters[type].options === "object"
            ? prevFilters[type].options
            : null;
        const durationChanged = previousOptions && Number(previousOptions.duration) !== Number(opts.duration);
        const options = prepareFilterOptionsForSceneStorage(type, opts, {
          previousOptions,
          changedParam: durationChanged ? "duration" : null,
          forceRestart: !(type in prevFilters),
        });
        map[type] = { type, options };
        return map;
      }, getUneditableRegionEffects(prevFilters, registry, system));

    let changedAny = false;
    const diff1 = foundry.utils.diffObject(prevFilters, nextFilters);
    const diff2 = foundry.utils.diffObject(nextFilters, prevFilters);
    if ((!foundry.utils.isEmpty(diff1) || !foundry.utils.isEmpty(diff2)) && game.user.isGM) {
      if (Object.keys(nextFilters).length) await resetFlag(this.parent, "filters", { ...nextFilters });
      else await this.parent.unsetFlag(packageId, "filters");

      const regionId = this.parent?.parent?.id ?? this.parent?.region?.id ?? null;
      const behaviorId = this.parent?.id ?? null;
      if (regionId && behaviorId) {
        const addedTypes = Object.keys(nextFilters).filter((type) => !(type in prevFilters));
        const addedUids = addedTypes.map((type) => buildRegionEffectUid("filter", regionId, behaviorId, type));
        await promoteEffectStackUids(addedUids, canvas.scene);
      }

      changedAny = true;
    }

    const gmAlwaysVisible = !!system._elev_gmAlwaysVisible;
    const prevGM = !!this.parent.getFlag(packageId, "gmAlwaysVisible");
    if (gmAlwaysVisible !== prevGM && game.user.isGM) {
      if (gmAlwaysVisible) await this.parent.setFlag(packageId, "gmAlwaysVisible", true);
      else await this.parent.unsetFlag(packageId, "gmAlwaysVisible");
      changedAny = true;
    }

    const gateMode = system._elev_gateMode ?? "none";
    const prevGate = this.parent.getFlag(packageId, "gateMode") ?? "none";
    if (gateMode !== prevGate && game.user.isGM) {
      if (gateMode && gateMode !== "none") await this.parent.setFlag(packageId, "gateMode", gateMode);
      else await this.parent.unsetFlag(packageId, "gateMode");
      changedAny = true;
    }

    if (gateMode === "targets") {
      const targetsSet = system._elev_tokenTargets ?? new Set();
      const nextTargets = Array.from(targetsSet ?? []);
      const prevTargets = this.parent.getFlag(packageId, "tokenTargets");
      const prevArr = Array.isArray(prevTargets) ? prevTargets : prevTargets ? [prevTargets] : [];
      const eq = prevArr.length === nextTargets.length && nextTargets.every((t) => prevArr.includes(t));
      if (!eq && game.user.isGM) {
        await resetFlag(this.parent, "tokenTargets", nextTargets);
        changedAny = true;
      }
    } else if (game.user.isGM) {
      if (this.parent.getFlag(packageId, "tokenTargets") != null) {
        await this.parent.unsetFlag(packageId, "tokenTargets");
        changedAny = true;
      }
    }

    return changedAny;
  }

  /**
   * Derive the current event gate mode from the selected events.
   * @returns {"enterExit"|"enter"|"exitOnly"|"none"} The gate mode.
   */
  _getEventModeFromSelection() {
    return getRegionEventMode.call(this);
  }

  /**
   * Persist event gate mode and latched state on the region document.
   * @param {"enterExit"|"enter"|"exitOnly"|"none"} mode - Gate mode.
   * @param {boolean} latched - Whether visibility is currently latched on.
   */
  async _writeEventGate(mode, latched) {
    if (!game.user.isGM) return;
    await this.parent.setFlag(packageId, "eventGate", { mode, latched: !!latched });
  }

  /**
   * Handle region token enter/exit events and update visibility gating.
   * @param {object} event - Foundry region event payload.
   */
  async _handleRegionEvent(event) {
    return handleRegionEventGate.call(this, event);
  }
}

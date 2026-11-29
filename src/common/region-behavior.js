import { fxmReadRegionBehaviorRuntimeState, isLegacyOperatorKey, resetFlag } from "../utils.js";
import { packageId } from "../constants.js";

/** Keep saved effects whose enable control was unavailable when the behavior was edited. */
export function getUneditableRegionEffects(previous, registry, system) {
  return Object.fromEntries(
    Object.entries(previous).filter(
      ([type]) =>
        !isLegacyOperatorKey(type) && (!Object.hasOwn(registry, type) || !Object.hasOwn(system, `${type}_enabled`)),
    ),
  );
}

/** Create fresh event and elevation fields for a Region behavior. */
export function createRegionVisibilitySchema(Behavior, { explicitGMNullable = true } = {}) {
  const schema = {};

  schema.events = Behavior._createEventsField({
    events: [CONST.REGION_EVENTS.TOKEN_ENTER, CONST.REGION_EVENTS.TOKEN_EXIT],
  });

  schema._elev_gateMode = new foundry.data.fields.StringField({
    required: false,
    nullable: true,
    initial: "none",
    choices: {
      none: "FXMASTER.Regions.ElevationVisibility.None",
      pov: "FXMASTER.Regions.ElevationVisibility.POV",
      targets: "FXMASTER.Regions.ElevationVisibility.Targets",
    },
    label: "FXMASTER.Regions.ElevationVisibility.Label",
    localize: true,
  });

  const tokenIdField = new foundry.data.fields.StringField({
    required: false,
    nullable: true,
  });
  schema._elev_tokenTargets = new foundry.data.fields.SetField(tokenIdField, {
    required: false,
    nullable: true,
    label: "FXMASTER.Regions.ElevationVisibility.TokenTargets",
    localize: true,
  });

  schema._elev_gmAlwaysVisible = new foundry.data.fields.BooleanField({
    required: false,
    ...(explicitGMNullable ? { nullable: false } : {}),
    initial: false,
    label: "FXMASTER.Regions.ElevationVisibility.AlwaysVisibleForGM",
    localize: true,
  });
  return schema;
}

/** Resolve the event gate selected by a Region behavior. */
export function getRegionEventMode() {
  const evs = this.events instanceof Set ? this.events : new Set();
  const hasEnter = evs.has(CONST.REGION_EVENTS.TOKEN_ENTER);
  const hasExit = evs.has(CONST.REGION_EVENTS.TOKEN_EXIT);
  if (hasEnter && hasExit) return "enterExit";
  if (hasEnter) return "enter";
  if (hasExit) return "exitOnly";
  return "none";
}

/** Synchronize the event gate for a filter or suppression behavior. */
export async function handleRegionEventGate(event) {
  if (!this.events?.size) return;
  const evt = event.name;
  const mode = this._getEventModeFromSelection();
  if (mode === "none" || mode === "exitOnly") return;

  const runtimeGate = fxmReadRegionBehaviorRuntimeState(this.parent, packageId, { snapshot: false });
  const prev = runtimeGate.eventGate || { mode, latched: false };
  let latched = !!prev.latched;

  const fxGateMode = runtimeGate.gateMode;
  const targetIds = new Set(runtimeGate.tokenTargets ?? []);
  const tokensInRegion = Array.from(event.region?.tokens ?? []);
  const isTargetToken = (token) => {
    const document = token?.document ?? token;
    return targetIds.has(document?.id) || targetIds.has(document?.uuid);
  };

  const countTargets = () => {
    if (fxGateMode !== "targets" || targetIds.size === 0) return null;
    let n = 0;
    for (const t of tokensInRegion) if (isTargetToken(t)) n++;
    return n;
  };

  if (mode === "enterExit") {
    latched =
      fxGateMode === "targets" && targetIds.size > 0 ? (countTargets() ?? 0) > 0 : (tokensInRegion.length ?? 0) > 0;
  } else if (mode === "enter") {
    if (evt !== CONST.REGION_EVENTS.TOKEN_ENTER) return;
    latched =
      fxGateMode === "targets" && targetIds.size > 0 ? (countTargets() ?? 0) > 0 : (tokensInRegion.length ?? 0) > 0;
  }

  if (prev.mode !== mode || !!prev.latched !== !!latched) {
    if (!game.user.isGM) return;
    await this.parent.setFlag(packageId, "eventGate", { mode, latched });
  }
}

/** Share event gating and flag synchronization for suppression behaviors. */
export class SuppressionRegionBehavior extends foundry.data.regionBehaviors.RegionBehaviorType {
  /** Create suppression visibility and edge-fade fields. */
  static defineSchema() {
    const schema = createRegionVisibilitySchema(this);
    schema._edgeFadePercent = new foundry.data.fields.NumberField({
      required: false,
      nullable: false,
      initial: 0,
      min: 0,
      max: 1,
      step: 0.01,
      label: "FXMASTER.Params.FadePercent",
      hint: "FXMASTER.ParamTooltips.FadePercent",
      localize: true,
    });

    return schema;
  }

  /** Synchronize current suppression behavior flags. */
  async _onUpdate(changed, options, userId) {
    if (this.__fxmUpdating) return;
    this.__fxmUpdating = true;
    try {
      await super._onUpdate(changed, options, userId);

      const system = this.toObject();
      let changedAny = false;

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

      const nextFade = Math.min(Math.max(Number(system._edgeFadePercent) || 0, 0), 1);
      const prevFade = Math.min(Math.max(Number(this.parent.getFlag(packageId, "edgeFadePercent")) || 0, 0), 1);
      if (nextFade !== prevFade && game.user.isGM) {
        if (nextFade > 0) await resetFlag(this.parent, "edgeFadePercent", nextFade);
        else await this.parent.unsetFlag(packageId, "edgeFadePercent");
        changedAny = true;
      }

      const mode = this._getEventModeFromSelection();
      const prevEG = this.parent.getFlag(packageId, "eventGate") || {};
      let latched = false;

      if (!this.disabled && (mode === "enter" || mode === "enterExit")) {
        if (prevEG?.mode === mode) latched = !!prevEG.latched;
      }

      if (prevEG.mode !== mode || !!prevEG.latched !== !!latched) {
        if (game.user.isGM) {
          await this.parent.setFlag(packageId, "eventGate", { mode, latched });
          changedAny = true;
        }
      }

      return changedAny;
    } finally {
      this.__fxmUpdating = false;
    }
  }

  _getEventModeFromSelection() {
    return getRegionEventMode.call(this);
  }

  async _handleRegionEvent(event) {
    return handleRegionEventGate.call(this, event);
  }
}

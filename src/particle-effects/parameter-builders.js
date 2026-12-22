/**
 * Create independent orbit controls for an effect.
 * @param {object} [hideWhen] Condition that hides the entire group.
 */
export function createOrbitParameters(hideWhen) {
  const visibility = hideWhen ? { hideWhen } : {};
  return {
    orbit: { label: "FXMASTER.Params.Orbit", type: "checkbox", value: false, ...visibility },
    orbitDirection: {
      label: "FXMASTER.Params.OrbitDirection",
      type: "select",
      options: {
        clockwise: "FXMASTER.Params.Clockwise",
        counterclockwise: "FXMASTER.Params.Counterclockwise",
        mixed: "FXMASTER.Params.Mixed",
      },
      value: "clockwise",
      showWhen: { orbit: true },
      ...visibility,
    },
    orbitDistance: {
      label: "FXMASTER.Params.OrbitDistance",
      type: "range",
      min: 0,
      value: 0.5,
      max: 1,
      step: 0.01,
      decimals: 2,
      showWhen: { orbit: true },
      ...visibility,
    },
  };
}

/** Construct a fresh direction synchronization control for each effect schema. */
export function synchronizedDirectionParameter(value = false) {
  return {
    label: "FXMASTER.Params.SynchronizedDirection",
    type: "checkbox",
    value,
    tooltip: "FXMASTER.ParamTooltips.SynchronizedDirection",
  };
}

/** Create fresh directional movement parameter definitions. */
export function createDirectionalMovementParameters(p, { synchronizedDirection = false, spread = 0 } = {}) {
  return {
    directionalMovement: {
      label: "FXMASTER.Params.DirectionalMovement",
      type: "checkbox",
      value: false,
      hideWhen: { orbit: true },
    },
    direction: { ...p.direction, showWhen: { directionalMovement: true }, hideWhen: { orbit: true } },
    synchronizedDirection: {
      ...synchronizedDirectionParameter(synchronizedDirection),
      showWhen: { directionalMovement: true },
      hideWhen: { orbit: true },
    },
    spread: {
      label: "FXMASTER.Params.Spread",
      type: "range",
      min: 0,
      value: spread,
      max: 20,
      step: 1,
      decimals: 0,
      showWhen: { directionalMovement: true },
      hideWhen: { orbit: true },
    },
    lateralMovement: {
      label: "FXMASTER.Params.LateralMovement",
      type: "range",
      min: 0,
      value: 0,
      max: 1,
      step: 0.05,
      decimals: 2,
      hideWhen: { orbit: true },
    },
  };
}

/** Create fresh token avoidance parameter definitions. */
export function createTokenAvoidanceParameters() {
  return {
    tokenAvoidance: {
      label: "FXMASTER.Params.TokenAvoidance",
      type: "checkbox",
      value: false,
    },
    tokenAvoidanceAtRest: {
      label: "FXMASTER.Params.TokenAvoidanceAtRest",
      type: "checkbox",
      value: false,
      showWhen: { tokenAvoidance: true },
    },
    tokenAvoidanceRadius: {
      label: "FXMASTER.Params.TokenAvoidanceRadius",
      type: "range",
      min: 0,
      value: 1,
      max: 3,
      step: 0.05,
      decimals: 2,
      showWhen: { tokenAvoidance: true },
    },
    tokenAvoidanceStrength: {
      label: "FXMASTER.Params.TokenAvoidanceStrength",
      type: "range",
      min: 0,
      value: 0.65,
      max: 1,
      step: 0.05,
      decimals: 2,
      showWhen: { tokenAvoidance: true },
    },
  };
}

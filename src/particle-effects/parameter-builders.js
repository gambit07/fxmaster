/** Create fresh orbit parameter definitions. */
export function createOrbitParameters() {
  return {
    orbit: { label: "FXMASTER.Params.Orbit", type: "checkbox", value: false },
    orbitDistance: {
      label: "FXMASTER.Params.OrbitDistance",
      type: "range",
      min: 0,
      value: 0.5,
      max: 1,
      step: 0.01,
      decimals: 2,
      showWhen: { orbit: true },
    },
  };
}

/** Create fresh directional movement parameter definitions. */
export function createDirectionalMovementParameters(p) {
  return {
    directionalMovement: {
      label: "FXMASTER.Params.DirectionalMovement",
      type: "checkbox",
      value: false,
      hideWhen: { orbit: true },
    },
    direction: { ...p.direction, showWhen: { directionalMovement: true }, hideWhen: { orbit: true } },
    spread: {
      label: "FXMASTER.Params.Spread",
      type: "range",
      min: 0,
      value: 0,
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

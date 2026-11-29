import { packageId } from "../constants.js";

const DIRECTIONS = new Set(["UP", "DOWN", "LEFT", "RIGHT"]);

/** Leave placement to Foundry unless the client has selected a side. */
export function getFxmasterTooltipDirection() {
  const direction = game.settings.get(packageId, "tooltipDirection");
  return DIRECTIONS.has(direction) ? direction : null;
}

/** Apply a fixed direction or restore Foundry's automatic placement. */
export function setTooltipDirection(element, direction = getFxmasterTooltipDirection()) {
  if (direction) element.dataset.tooltipDirection = direction;
  else delete element.dataset.tooltipDirection;
}

/** Resolve an effect parameter's explicit or conventionally named description. */
export function getParameterTooltipText(parameter) {
  const explicit = typeof parameter?.tooltip === "string" ? parameter.tooltip.trim() : "";
  if (explicit && game.i18n.has(explicit)) return game.i18n.localize(explicit);
  if (typeof parameter?.label !== "string") return "";
  const suffix = parameter.label.replace(/^FXMASTER\.Params\./, "");
  const key = `FXMASTER.ParamTooltips.${suffix}`;
  return suffix && game.i18n.has(key) ? game.i18n.localize(key) : "";
}

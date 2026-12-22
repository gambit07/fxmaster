import { packageId } from "../constants.js";
import { SynchronizedDirectionRuntime } from "./synchronized-direction.js";
import { setTooltipDirection } from "./tooltips.js";

const manualControls = new WeakMap();
const directionKeys = ["direction", "flowDirection", "waveDirection", "windDirection"];

/** Keep the manual heading in form data while a live direction source owns the control. */
function lockDirection(control, locked, tooltip) {
  const original = manualControls.get(control);
  if (!locked && !original) return;
  const host = control.closest(".fxmaster-input-range, .form-fields") ?? control.parentElement;
  if (locked) {
    if (!original) {
      manualControls.set(control, {
        inert: control.inert,
        disabled: control.getAttribute("aria-disabled"),
        tooltip: host.dataset.tooltip,
        direction: host.dataset.tooltipDirection,
      });
      control.inert = true;
      control.setAttribute("aria-disabled", "true");
      control.classList.add("fxmaster-synced-direction");
    }
    if (tooltip) {
      host.dataset.tooltip = tooltip;
      setTooltipDirection(host);
    }
    return;
  }

  control.inert = original.inert;
  control.classList.remove("fxmaster-synced-direction");
  if (original.disabled == null) control.removeAttribute("aria-disabled");
  else control.setAttribute("aria-disabled", original.disabled);
  if (original.tooltip == null) delete host.dataset.tooltip;
  else host.dataset.tooltip = original.tooltip;
  setTooltipDirection(host, original.direction ?? null);
  manualControls.delete(control);
}

/** Use the same source selection for scene controls, region controls and live effects. */
export function refreshDirectionControls(root, context = null) {
  const suffix = "_synchronizedDirection";
  const toggles = root.querySelectorAll('input[type="checkbox"][name$="_synchronizedDirection"]');
  if (!toggles.length) return;
  const source = SynchronizedDirectionRuntime.getSourceLabel("", context);
  const tooltip =
    source && game.settings.get(packageId, "enableTooltips")
      ? game.i18n.format("FXMASTER.ParamTooltips.SynchronizedDirectionControlledBy", { source })
      : "";
  for (const toggle of toggles) {
    const prefix = toggle.name.slice(0, -suffix.length);
    const locked =
      toggle.checked &&
      !!source &&
      root.querySelector(`input[type="checkbox"][name="${CSS.escape(prefix + "_directionalMovement")}"]`)?.checked !==
        false;
    for (const key of directionKeys) {
      const control = root.querySelector(`[name="${CSS.escape(prefix + "_" + key)}"]:not([type="hidden"])`);
      if (control) lockDirection(control, locked, tooltip);
    }
  }
}

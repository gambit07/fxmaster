import { packageId } from "../constants.js";
import { isPlacementParameter, renderPlacementToggleTrack } from "./placement-toggle.js";
import { getFxmasterTooltipDirection, getParameterTooltipText, setTooltipDirection } from "./tooltips.js";

const BEHAVIOR_HELP = {
  [`${packageId}.filterEffectsRegion`]: "FilterEffects",
  [`${packageId}.particleEffectsRegion`]: "ParticleEffects",
  [`${packageId}.suppressSceneFilters`]: "SuppressSceneFilters",
  [`${packageId}.suppressSceneParticles`]: "SuppressSceneParticles",
  "fxmaster-plus.suppressSceneSounds": "SuppressSceneSoundsRegionBehaviorHint",
};

const VISIBILITY_HELP = {
  "system._elev_gateMode": "ElevationMode",
  "system._elev_tokenTargets": "ElevationTokens",
  "system._elev_gmAlwaysVisible": "ElevationGM",
};

/** Show behavior help on the row while retaining the native edit, toggle and delete tooltips. */
export function addRegionBehaviorRowTooltips(sheet, root) {
  if (!game.settings.get(packageId, "enableTooltips")) return;
  const direction = getFxmasterTooltipDirection();
  for (const row of root.querySelectorAll("fieldset.region-behavior[data-behavior-id]")) {
    const behavior = sheet.document.behaviors.get(row.dataset.behaviorId);
    const hint = BEHAVIOR_HELP[behavior?.type];
    if (!hint) continue;
    const text = game.i18n.localize(`FXMASTER.Regions.BehaviorHints.${hint}`);
    row.dataset.tooltipText = text;
    setTooltipDirection(row, direction);
    const name = row.querySelector(".region-element-name");
    if (name) name.dataset.tooltipText = text;
    const icon = row.querySelector(".region-element-name [data-tooltip-text]");
    if (icon) icon.dataset.tooltipText = text;
  }
}

/** Use native field help for FXMaster region controls outside the effect panels. */
export function addRegionBehaviorFieldTooltips(sheet, root) {
  if (!Object.hasOwn(BEHAVIOR_HELP, sheet.document.type) || !game.settings.get(packageId, "enableTooltips")) return;
  const direction = getFxmasterTooltipDirection();
  for (const row of root.querySelectorAll(".form-group")) {
    if (row.hasAttribute("data-tooltip-text")) continue;
    const field = row.querySelector('[name^="system."]');
    if (!field) continue;
    const key = VISIBILITY_HELP[field.name];
    const hint = row.querySelector(":scope > .hint");
    const text = key ? game.i18n.localize(`FXMASTER.Regions.BehaviorHints.${key}`) : hint?.textContent.trim();
    if (!text) continue;
    row.dataset.tooltipText = text;
    setTooltipDirection(row, direction);
  }
}

/** Build a disclosure and power switch around the schema's original enable input. */
function createEffectGroup(row, input, effect, kind, type, sheetId, expanded, tooltips) {
  const doc = row.ownerDocument;
  const wrapper = doc.createElement("div");
  wrapper.className = "fxmaster-region-effect";
  wrapper.hidden = row.hidden;
  wrapper.dataset.type = type;
  wrapper.dataset.kind = kind;
  row.before(wrapper);

  const header = doc.createElement("div");
  header.className = kind === "particle" ? "fxmaster-particles-row" : "fxmaster-filters-row";
  const disclosure = doc.createElement("button");
  disclosure.type = "button";
  disclosure.className = `fxmaster-region-disclosure fxmaster-${kind}-name`;
  const name = game.i18n.localize(effect.label);
  if (effect.icon) {
    const icon = doc.createElement(kind === "particle" ? "img" : "i");
    if (kind === "particle") {
      icon.className = "fxmaster-particle-icon";
      icon.src = effect.icon;
      icon.alt = "";
    } else {
      icon.className = `fxmaster-filter-icon ${effect.icon}`;
    }
    icon.setAttribute("aria-hidden", "true");
    disclosure.append(icon);
  }
  const title = doc.createElement("span");
  title.className = `fxmaster-${kind}-label`;
  title.textContent = name;
  const arrow = doc.createElement("span");
  arrow.className = "fxmaster-collapse-arrow";
  arrow.setAttribute("aria-hidden", "true");
  const chevron = doc.createElement("i");
  chevron.className = "fa-solid fa-chevron-down";
  arrow.append(chevron);
  disclosure.append(title, arrow);

  const power = doc.createElement("label");
  power.className = `fxmaster-${kind}-toggle fxmaster-region-power`;
  const enableLabel = row.querySelector("label").textContent.trim();
  input.setAttribute("aria-label", enableLabel);
  input.setAttribute("role", "switch");
  const symbol = doc.createElement("span");
  symbol.className = "fa-solid fa-power-off";
  symbol.setAttribute("aria-hidden", "true");
  power.append(input, symbol);
  if (tooltips) {
    disclosure.dataset.tooltipText = game.i18n.format("FXMASTER.Regions.BehaviorHints.EffectParameters", {
      effect: name,
    });
    power.dataset.tooltipText = enableLabel;
  }

  const panel = doc.createElement("div");
  panel.id = `${sheetId}-fxmaster-${type}`;
  panel.className = `fxmaster-region-panel fxmaster-${kind}-params`;
  disclosure.setAttribute("aria-controls", panel.id);
  const show = (open) => {
    panel.hidden = !open;
    disclosure.setAttribute("aria-expanded", String(open));
    header.classList.toggle("open", open);
  };
  show(expanded.get(type) ?? input.checked);
  disclosure.addEventListener("click", () => {
    const open = panel.hidden;
    expanded.set(type, open);
    show(open);
  });
  input.addEventListener("change", () => {
    expanded.set(type, input.checked);
    show(input.checked);
  });
  header.append(disclosure, power);
  wrapper.append(header, panel);
  row.remove();
  return panel;
}

/** Skin a BooleanField without replacing the native checkbox or its change events. */
function decorateSwitch(row, input, label, sheetId, placementKey) {
  const doc = row.ownerDocument;
  input.id ||= `${sheetId}-${input.name}`;
  input.setAttribute("role", "switch");
  label.htmlFor = input.id;
  if (placementKey) {
    const title = label.textContent.trim();
    input.setAttribute("aria-label", title);
    input.before(label);
    label.classList.add("fxmaster-placement-toggle");
    label.replaceChildren(input);
    label.insertAdjacentHTML("beforeend", renderPlacementToggleTrack(placementKey, title));
    row.classList.add("fxmaster-param-field--placement-toggle");
    return;
  }
  const toggle = doc.createElement("label");
  toggle.className = "fxm-switch";
  const track = doc.createElement("span");
  track.className = "fxm-slider";
  track.setAttribute("aria-hidden", "true");
  input.before(toggle);
  toggle.append(input, track);
  row.classList.add("fxmaster-region-switch-field");
}

/** Present registered filter or particle fields in manager-style panels inside the native sheet. */
export function styleRegionEffectFields(form, sheet, expanded) {
  const kind =
    sheet.document.type === `${packageId}.filterEffectsRegion`
      ? "filter"
      : sheet.document.type === `${packageId}.particleEffectsRegion`
      ? "particle"
      : null;
  if (!kind) return;
  const fieldset = form.querySelector('input[name^="system."][name$="_enabled"]')?.closest("fieldset");
  if (!fieldset) return;

  const effects = kind === "particle" ? CONFIG.fxmaster.particleEffects : CONFIG.fxmaster.filterEffects;
  const legacy = kind === "particle" ? CONFIG.fxmaster.legacyParticleEffects : null;
  const tooltips = game.settings.get(packageId, "enableTooltips");
  const direction = getFxmasterTooltipDirection();
  fieldset.classList.add("fxmaster-region-effects");
  let panel, parameters, prefix, placementRow;
  for (const row of fieldset.querySelectorAll(":scope > .form-group")) {
    const control = row.querySelector('[name^="system."]');
    if (!control) continue;
    const name = control.getAttribute("name");
    if (control.type === "checkbox" && name.endsWith("_enabled")) {
      const type = name.slice("system.".length, -"_enabled".length);
      const effect = effects[type] ?? legacy?.[type];
      panel = null;
      if (!effect) continue;
      panel = createEffectGroup(row, control, effect, kind, type, sheet.id, expanded, tooltips);
      if (legacy && Object.hasOwn(legacy, type)) panel.parentElement.hidden = true;
      if (tooltips) setTooltipDirection(panel.parentElement, direction);
      placementRow = null;
      parameters = effect.parameters ?? {};
      prefix = `system.${type}_`;
      continue;
    }
    if (!panel || !name.startsWith(prefix)) continue;

    const key = name.slice(prefix.length);
    const placementKey = isPlacementParameter(key) ? key : null;
    row.dataset.param = key;
    if (placementKey) {
      if (!placementRow) {
        placementRow = form.ownerDocument.createElement("div");
        placementRow.className = "fxmaster-placement-row fxmaster-region-placement-row";
        panel.append(placementRow);
      }
      placementRow.append(row);
    } else if (key === "fadePercent") {
      const footer = panel.querySelector(
        ':scope > :is([data-param="tokenTrailsEnabled"], [data-param="burnTokens"], [data-param="backgroundEnabled"], [data-param="darknessActivationEnabled"])',
      );
      panel.insertBefore(row, footer);
    } else panel.append(row);
    row.classList.add("fxmaster-param-field");
    const label = row.querySelector(":scope > label");
    if (!placementKey) label?.classList.add("fxmaster-param-title");
    if (control.type === "checkbox" && label) decorateSwitch(row, control, label, sheet.id, placementKey);
    if (!tooltips) continue;

    let parameter = parameters[key];
    if (!parameter && key.endsWith("_apply")) parameter = { label: "FXMASTER.Params.Tint" };
    if (!parameter && key === "fadePercent") parameter = { label: "FXMASTER.Params.FadePercent" };
    if (!parameter) parameter = parameters[key.replace(/_(min|max)$/, "")];
    const text = getParameterTooltipText(parameter);
    if (text) {
      row.dataset.tooltipText = text;
      if (label) label.dataset.tooltipText = text;
    }
  }
}

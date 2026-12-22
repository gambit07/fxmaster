const MINUTE_LABEL_PARAMETER_PATTERN = /(?:^|[._-])(?:backgroundDuration|backgroundTrailRefillDuration)$/i;

/**
 * Format a duration expressed in seconds as a compact minute label.
 *
 * @param {number|string|null|undefined} value
 * @returns {string}
 */
export function formatSecondsAsMinuteLabel(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds)) return "";
  const minutes = Math.max(0, seconds) / 60;
  const rounded = Math.round(minutes * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1).replace(/\.0$/, "");
  return `${text}m`;
}

/** Resolve compact units for effect controls and prefixed region field names. */
export function parameterLabelOutput(parameterName, parameterConfig = null) {
  if (parameterConfig?.displayDegreeMax) return "degrees";
  const name = String(parameterName ?? "")
    .trim()
    .replace(/\[\]$/, "");
  if (parameterConfig?.labelOutput === "minutes" || MINUTE_LABEL_PARAMETER_PATTERN.test(name)) return "minutes";
  return "";
}

function findParameterLabel(input, root) {
  const managementField = input.closest?.(".fxmaster-param-field");
  const managementTitle = managementField?.querySelector?.(".fxmaster-param-title");
  if (managementTitle) return managementTitle;

  const labels = Array.from(input?.labels ?? []);
  if (labels.length) return labels[0];

  const formGroup = input.closest?.(".form-group");
  if (formGroup) {
    const directLabel = Array.from(formGroup.children ?? []).find((child) => child?.tagName === "LABEL");
    if (directLabel) return directLabel;
    const groupLabel = formGroup.querySelector?.("label");
    if (groupLabel) return groupLabel;
  }

  const id = String(input?.id ?? "");
  if (id && root?.querySelector) {
    const escapedId = globalThis.CSS?.escape ? globalThis.CSS.escape(id) : id.replace(/["\\]/g, "\\$&");
    return root.querySelector(`label[for="${escapedId}"]`);
  }

  return null;
}

/**
 * Format a rendered range value according to the control metadata.
 *
 * @param {string} format
 * @param {number|string|null|undefined} value
 * @returns {string}
 */
export function formatRangeOutputValue(format, value) {
  return format === "degrees" ? `${value}°` : String(value ?? "");
}

/**
 * Update the compact label output for one duration or angle control.
 *
 * @param {Element|null|undefined} input
 * @param {ParentNode|null|undefined} [root]
 * @param {string} [sliderValue] Live slider value before the enclosing range picker commits a change.
 * @returns {string}
 */
export function updateParameterLabelOutput(
  input,
  root = input?.closest?.("form") ?? input?.ownerDocument ?? null,
  sliderValue,
) {
  if (!input?.matches?.('input[type="range"], input[type="number"], range-picker')) return "";
  const format = input.dataset.fxmLabelOutput || parameterLabelOutput(input.getAttribute("name"));
  if (!format) return "";
  const value = sliderValue ?? input.value ?? input.getAttribute("value");
  if (format === "degrees") {
    const text = formatRangeOutputValue(format, value);
    input.setAttribute("aria-valuetext", text);
    return text;
  }
  const label = findParameterLabel(input, root);
  if (!label) return "";

  const text = formatSecondsAsMinuteLabel(value);
  if (!text) return "";

  let suffix = label.querySelector?.(":scope > .fxmaster-param-label-output");
  if (!suffix) {
    suffix = input.ownerDocument?.createElement?.("span") ?? globalThis.document?.createElement?.("span") ?? null;
    if (!suffix) return text;
    suffix.className = "fxmaster-param-label-output";
    suffix.setAttribute("aria-hidden", "true");
    label.appendChild(suffix);
  }
  suffix.textContent = text;
  return text;
}

/**
 * Initialize compact parameter labels beneath a root node.
 *
 * @param {ParentNode|null|undefined} root
 * @returns {void}
 */
export function initializeParameterLabelOutputs(root) {
  if (!root?.querySelectorAll) return;
  for (const input of root.querySelectorAll('input[type="range"], input[type="number"], range-picker')) {
    updateParameterLabelOutput(input, root);
  }
}

/**
 * Keep duration and angle labels in sync with control values.
 *
 * @param {HTMLElement|null|undefined} root
 * @param {{signal?: AbortSignal}} [options]
 * @returns {void}
 */
export function wireParameterLabelOutputs(root, { signal } = {}) {
  if (!root?.addEventListener) return;
  initializeParameterLabelOutputs(root);

  const update = (event) => {
    const target = event.target?.closest?.("range-picker[name]") ?? event.target;
    const sliderValue = event.target?.matches?.('input[type="range"]') ? event.target.value : undefined;
    updateParameterLabelOutput(target, root, sliderValue);
  };

  root.addEventListener("input", update, { capture: true, signal });
  root.addEventListener("change", update, { capture: true, signal });
}

import { rangeInputConfig } from "../common/effect-parameter-normalization.js";
import { isPlainObject } from "./object.js";

/**
 * Keep previously stored numbers valid when a Region control uses different display bounds or increments.
 *
 * @param {object} options
 * @param {object|null|undefined} parameterConfig
 * @returns {object}
 */
export function applyLegacyRangeTolerance(options, parameterConfig) {
  if (!isPlainObject(options)) return options;
  if (Number.isFinite(parameterConfig?.legacyMax)) options.max = Math.max(options.max, parameterConfig.legacyMax);
  /** A one-degree edit can produce a stored fraction between hundredths. */
  if (parameterConfig?.displayDegreeMax) delete options.step;
  if (!parameterConfig?.__fxmInternalRange) return options;

  const internal = parameterConfig.__fxmInternalRange;
  const internalMin = Number(internal.min);
  const internalMax = Number(internal.max);
  const internalStep = Number(internal.step);
  const internalDecimals = Number(internal.decimals);
  const optionMin = Number(options.min);
  const optionMax = Number(options.max);
  const optionStep = Number(options.step);
  const optionDecimals = Number(options.decimals);

  if (Number.isFinite(internalMin)) {
    options.min = Number.isFinite(optionMin) ? Math.min(optionMin, internalMin) : internalMin;
  }
  if (parameterConfig.__fxmAcceptLegacyZero === true) options.min = Math.min(Number(options.min) || 0, 0);
  if (Number.isFinite(internalMax)) {
    options.max = Number.isFinite(optionMax) ? Math.max(optionMax, internalMax) : internalMax;
  }
  if (Number.isFinite(internalStep) && internalStep > 0) {
    options.step = Number.isFinite(optionStep) && optionStep > 0 ? Math.min(optionStep, internalStep) : internalStep;
  }
  if (Number.isFinite(internalDecimals) && internalDecimals >= 0) {
    options.decimals = Number.isFinite(optionDecimals) ? Math.max(optionDecimals, internalDecimals) : internalDecimals;
  }
  /** The picker enforces grid-space steps. Rounding stored fractions here loses physical precision. */
  if (parameterConfig.displayInGridSpaces) delete options.step;

  return options;
}

/**
 * Return the value displayed by a Region range control for an authored option.
 *
 * @param {object|null|undefined} parameterConfig
 * @param {unknown} value
 * @returns {unknown}
 */
export function normalizeRegionRangeInputValue(parameterConfig, value) {
  return parameterConfig ? rangeInputConfig(parameterConfig, value).value : value;
}

/**
 * Supply display bounds when Foundry constructs a range-picker while validating the underlying stored number.
 */
export class NormalizedRegionNumberField extends foundry.data.fields.NumberField {
  /**
   * @param {object} [options]
   * @param {object} [context]
   * @param {object|null} [parameterConfig]
   */
  constructor(options = {}, context = {}, parameterConfig = null) {
    super(options, context);
    this.fxmParameterConfig = parameterConfig;
  }

  /** @override */
  _toInput(config = {}) {
    const parameter = this.fxmParameterConfig;
    if (!parameter) return super._toInput(config);
    const stored = config.value === undefined ? this.getInitialValue({}) : config.value;
    const range = rangeInputConfig(parameter, stored);
    return super._toInput({ ...config, ...range, dataset: { ...config.dataset, ...range.dataset } });
  }
}

/**
 * Create a Region behavior NumberField. Normalized effect parameters receive a specialized input renderer while the field's validation constraints remain legacy tolerant.
 *
 * @param {object} options
 * @param {object|null|undefined} parameterConfig
 * @returns {foundry.data.fields.NumberField}
 */
export function createRegionNumberField(options, parameterConfig = null) {
  if (
    !parameterConfig?.__fxmInternalRange &&
    !parameterConfig?.displayDegreeMax &&
    parameterConfig?.legacyMax === undefined
  ) {
    return new foundry.data.fields.NumberField(options);
  }
  return new NormalizedRegionNumberField(options, {}, parameterConfig);
}

/**
 * Apply normalized public range attributes to Region behavior form inputs.
 *
 * This remains as a compatibility fallback for Foundry versions which render native inputs. On V14 the authoritative range is supplied by NormalizedRegionNumberField before the range-picker custom element is constructed.
 *
 * @param {HTMLFormElement|HTMLElement|null} form
 * @param {object|null|undefined} effectDatabase
 * @returns {void}
 */
export function configureNormalizedRegionRangeInputs(form, effectDatabase) {
  if (!form || !effectDatabase) return;

  for (const [type, effectClass] of Object.entries(effectDatabase)) {
    const parameters = effectClass?.parameters ?? {};
    for (const [parameter, config] of Object.entries(parameters)) {
      if (!config?.__fxmInternalRange) continue;

      const input =
        form.elements?.namedItem?.(`system.${type}_${parameter}`) ??
        form.querySelector?.(`[name="system.${type}_${parameter}"]`);
      if (!input) continue;

      const bounds = config.displayInGridSpaces ? config.__fxmInternalRange : config;
      const targets = [input, ...(input.querySelectorAll?.("input") ?? [])];
      for (const target of targets) {
        if (typeof target?.setAttribute !== "function") continue;
        if (bounds.min !== undefined) target.setAttribute("min", String(bounds.min));
        if (bounds.max !== undefined) target.setAttribute("max", String(bounds.max));
        if (bounds.step !== undefined) target.setAttribute("step", String(bounds.step));
      }
    }
  }
}

/** Render current sound choices while preserving valid stored identifiers across scenes. */
export class RegionSoundSelectionField extends foundry.data.fields.SetField {
  constructor(kind, effectType, options = {}) {
    super(new foundry.data.fields.StringField({ required: false }), options);
    this.fxmKind = kind;
    this.fxmEffectType = effectType;
  }

  /** @override */
  _toInput(config = {}) {
    const current = Array.from(config.value ?? []);
    const provider = CONFIG?.fxmaster?.collectSoundFxManualSoundChoices;
    const scope = config.model?.parent;
    const choices = scope && provider ? provider(this.fxmKind, this.fxmEffectType, current, scope) : [];
    const options = Array.from(choices ?? [], (choice) => ({ ...choice }));
    const known = new Set(options.map((choice) => choice.value));
    for (const value of current) {
      if (!known.has(value)) options.push({ value, label: String(value), selected: true });
    }
    const input = super._toInput({ ...config, options });
    if (!scope && provider) input.dataset.fxmRegionSoundScope = "";
    return input;
  }
}

/** V13 omits the model in its form template. A rule edit can also refresh just these controls on either build. */
export function configureRegionSoundScope(form, behavior, refresh = false) {
  const selector = refresh
    ? 'multi-select[name^="system."][name$="_soundFxManualSoundIds"]'
    : "[data-fxm-region-sound-scope]";
  for (const input of form.querySelectorAll(selector)) {
    const key = input.name.slice("system.".length);
    const field = behavior.system.schema.fields[key];
    const value = refresh ? input.value : behavior.system[key];
    const scoped = field.toInput({
      model: behavior,
      name: input.name,
      value,
      localize: true,
      disabled: input.disabled,
    });
    if (input.id) scoped.id = input.id;
    input.replaceWith(scoped);
  }
}

/** Create fresh Region fields for one effect parameter definition. */
export function createRegionEffectParameterSchema(type, parameters, pipeline) {
  const schema = {};
  for (const [param, cfg] of Object.entries(parameters)) {
    if (cfg?.sceneOnly) continue;
    let FieldClass = foundry.data.fields.StringField;
    const opts = {
      required: false,
      nullable: true,
      initial: cfg.value,
      label: cfg.label,
    };

    if (cfg.type === "range" || cfg.type === "number") {
      FieldClass = foundry.data.fields.NumberField;
      if (cfg.min !== undefined) opts.min = cfg.min;
      if (cfg.max !== undefined) opts.max = cfg.max;
      if (cfg.step !== undefined) opts.step = cfg.step;
      applyLegacyRangeTolerance(opts, cfg);
    } else if (cfg.type === "range-dual") {
      schema[`${type}_${param}_min`] = new foundry.data.fields.StringField({
        required: false,
        nullable: true,
        initial: String(cfg.value?.min ?? cfg.min ?? 0),
        label: cfg.minLabel ?? cfg.label,
        localize: true,
      });
      schema[`${type}_${param}_max`] = new foundry.data.fields.StringField({
        required: false,
        nullable: true,
        initial: String(cfg.value?.max ?? cfg.max ?? 1),
        label: cfg.maxLabel ?? cfg.label,
        localize: true,
      });
      continue;
    } else if (cfg.type === "color") {
      schema[`${type}_${param}_apply`] = new foundry.data.fields.BooleanField({
        required: false,
        initial: Boolean(cfg.value?.apply),
        label: "FXMASTER.Params.Tint",
        localize: true,
      });

      schema[`${type}_${param}`] = new foundry.data.fields.ColorField({
        required: false,
        nullable: true,
        initial: cfg.value?.value ?? "#ffffff",
        label: cfg.label,
      });
      continue;
    } else if (cfg.type === "boolean" || cfg.type === "checkbox") {
      FieldClass = foundry.data.fields.BooleanField;
      opts.nullable = false;
      opts.initial = !!cfg.value;
    } else if (cfg.type === "multi-select") {
      if (param === "soundFxManualSoundIds") {
        schema[`${type}_${param}`] = new RegionSoundSelectionField(pipeline, type, {
          required: false,
          nullable: true,
          initial: cfg.value,
          label: cfg.label,
          localize: true,
        });
        continue;
      }
      const elementField = new foundry.data.fields.StringField({
        required: false,
        choices: cfg.options ?? {},
        label: cfg.label,
        localize: true,
      });
      schema[`${type}_${param}`] = new foundry.data.fields.SetField(elementField, {
        required: false,
        nullable: true,
        initial: cfg.value,
        label: cfg.label,
        localize: true,
      });
      continue;
    } else if (cfg.type === "select") {
      schema[`${type}_${param}`] = new foundry.data.fields.StringField({
        required: false,
        nullable: true,
        initial: cfg.value,
        choices: cfg.options ?? {},
        label: cfg.label,
        localize: true,
      });
      continue;
    } else if (cfg.type === "number-infinity") {
      schema[`${type}_${param}`] = new foundry.data.fields.StringField({
        required: false,
        nullable: true,
        initial: String(cfg.value ?? ""),
        label: cfg.label,
        localize: true,
      });
      continue;
    }

    schema[`${type}_${param}`] =
      FieldClass === foundry.data.fields.NumberField ? createRegionNumberField(opts, cfg) : new FieldClass(opts);
  }
  return schema;
}

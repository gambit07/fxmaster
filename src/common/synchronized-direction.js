import { normalizeDirectionDegrees } from "../utils.js";

const DIRECTION_SOURCE_PRIORITY = Object.freeze({
  wind: 30,
  duststorm: 20,
});

const sources = new Map();

function optionValue(value, fallback = undefined) {
  if (value && typeof value === "object" && Object.prototype.hasOwnProperty.call(value, "value")) return value.value;
  return value === undefined ? fallback : value;
}

function finiteNumber(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function sourcePriority(type, fallback = 0) {
  return DIRECTION_SOURCE_PRIORITY[String(type ?? "")] ?? fallback;
}

function sourceLabel(entry) {
  const label = String(entry?.label ?? entry?.type ?? "");
  if (!label) return "";
  try {
    return String(game?.i18n?.localize?.(label) ?? label);
  } catch (_err) {
    return label;
  }
}

function activeSceneContext() {
  const sceneId = globalThis.canvas?.scene?.id ?? null;
  return sceneId ? { scope: "scene", sceneId } : null;
}

function entryContext(entry) {
  const instance = entry.instance;
  return instance.__fxmRuntimeContext ?? entry.context ?? instance.__fxmParticleContext ?? activeSceneContext();
}

function optionsContext(options = null) {
  if (options && typeof options === "object") {
    const runtime = options.__fxmRuntimeContext ?? options.__fxmParticleContext ?? null;
    if (runtime && typeof runtime === "object") return runtime;
  }
  return activeSceneContext();
}

/** Scene sources reach every region. Local sources and isolated previews never escape their scope. */
function sourceScope(source, requested) {
  if (source?.viewer || requested?.viewer) {
    if (!source?.viewer || !requested?.viewer) return 0;
    const renderer = source.filterContext?.renderer ?? source.renderer;
    return renderer && renderer === (requested.filterContext?.renderer ?? requested.renderer) ? 1 : 0;
  }
  const sceneId = globalThis.canvas?.scene?.id;
  if ((source?.sceneId ?? sceneId) !== (requested?.sceneId ?? sceneId)) return 0;
  if (source?.scope === "region" || source?.regionId) {
    return source.regionId && source.regionId === requested?.regionId ? 2 : 0;
  }
  return 1;
}

function readSourceDirection(entry) {
  if (!entry) return null;
  const instance = entry.instance;
  if (!instance || instance.destroyed || instance.enabled === false || instance.__fxmRegionGatePass === false)
    return null;
  if (instance.__fxmFilterContext && !entryContext(entry)?.viewer) return null;

  let value = null;
  try {
    if (typeof entry.getDirection === "function") value = entry.getDirection(instance);
    else if (finiteNumber(instance.effectiveDirection) !== null) value = instance.effectiveDirection;
    else value = instance.direction;
  } catch (_err) {
    value = null;
  }

  const numeric = finiteNumber(value);
  return numeric === null ? null : normalizeDirectionDegrees(numeric, 0);
}

/** Retained for integrations that check the core capability. */
export function synchronizedDirectionAvailable() {
  return true;
}

export function synchronizedDirectionOptionEnabled(options = {}) {
  const raw = optionValue(options?.synchronizedDirection, false);
  if (typeof raw === "string") {
    const normalized = raw.trim().toLowerCase();
    if (!normalized || ["false", "0", "off", "no"].includes(normalized)) return false;
    if (["true", "1", "on", "yes"].includes(normalized)) return true;
  }
  if (typeof raw === "number") return raw > 0;
  return raw === true;
}

export function shortestDirectionDeltaDegrees(from, to) {
  const a = normalizeDirectionDegrees(from, 0);
  const b = normalizeDirectionDegrees(to, 0);
  let delta = (b - a) % 360;
  if (delta > 180) delta -= 360;
  if (delta < -180) delta += 360;
  return delta;
}

export function lerpDirectionDegrees(from, to, t) {
  const amount = Math.max(0, Math.min(1, Number(t) || 0));
  return normalizeDirectionDegrees(
    normalizeDirectionDegrees(from, 0) + shortestDirectionDeltaDegrees(from, to) * amount,
    0,
  );
}

export function smoothDirectionBlend(t) {
  const x = Math.max(0, Math.min(1, Number(t) || 0));
  return x * x * (3 - 2 * x);
}

export class SynchronizedDirectionRuntime {
  static registerSource(instance, data = {}) {
    if (!instance) return null;
    const type = String(data.type ?? instance.constructor?.label ?? "direction");
    const entry = {
      instance,
      type,
      label: data.label ?? type,
      priority: Number.isFinite(Number(data.priority)) ? Number(data.priority) : sourcePriority(type, 0),
      getDirection: typeof data.getDirection === "function" ? data.getDirection : null,
      context: data.context && typeof data.context === "object" ? { ...data.context } : null,
      registeredAt: globalThis.performance?.now?.() ?? Date.now(),
    };
    sources.set(instance, entry);
    this.refreshSource(instance);
    return entry;
  }

  /** Refresh open forms when elevation changes a registered source's availability. */
  static refreshSource(instance) {
    if (sources.has(instance))
      globalThis.Hooks?.callAll?.("fxmasterSynchronizedDirectionSourceChanged", this.activeSource);
  }

  static unregisterSource(instance) {
    if (!instance) return;
    const deleted = sources.delete(instance);
    if (deleted) globalThis.Hooks?.callAll?.("fxmasterSynchronizedDirectionSourceChanged", this.activeSource);
  }

  static get activeSource() {
    return this.getActiveSource();
  }

  static getActiveSource(context = null) {
    if (!sources.size) return null;
    const requested = context ?? activeSceneContext();
    let best = null;
    let bestScope = 0;
    let bestDirection;
    let bestContext;
    for (const entry of sources.values()) {
      const current = entryContext(entry);
      const scope = sourceScope(current, requested);
      if (!scope || scope < bestScope) continue;
      if (
        scope === bestScope &&
        best &&
        (entry.priority < best.priority || (entry.priority === best.priority && entry.registeredAt < best.registeredAt))
      )
        continue;
      const direction = readSourceDirection(entry);
      if (direction === null) continue;
      best = entry;
      bestScope = scope;
      bestDirection = direction;
      bestContext = current;
    }
    return best ? { ...best, context: bestContext, direction: bestDirection } : null;
  }

  static getDirection(fallback = 0, context = null) {
    const source = this.getActiveSource(context);
    if (!source) return normalizeDirectionDegrees(fallback, 0);
    return source.direction;
  }

  static resolveDirection(options = {}, fallback = 0, context = null) {
    if (!synchronizedDirectionOptionEnabled(options)) return normalizeDirectionDegrees(fallback, 0);
    const requestedContext = context && typeof context === "object" ? context : optionsContext(options);
    return this.getDirection(fallback, requestedContext);
  }

  static hasSource(context = null) {
    return !!this.getActiveSource(context);
  }

  static getSourceLabel(fallback = "", context = null) {
    const source = this.getActiveSource(context);
    return source ? sourceLabel(source) : fallback;
  }
}

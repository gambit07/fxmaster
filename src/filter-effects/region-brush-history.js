import { packageId } from "../constants.js";

let lastStrokeTime = 0;

/** Stroke IDs preserve draw order and allow independent additions from different editors. */
export function brushStrokeId() {
  lastStrokeTime = Math.max(lastStrokeTime + 1, Math.floor(game.time.serverTime));
  return String(lastStrokeTime).padStart(16, "0") + foundry.utils.randomID();
}

/** Ordered RegionBehavior strokes with a sheet-local preview and per-stroke submit changes. */
export class RegionBrushHistory {
  constructor(flag, valid, { scope = packageId, legacyScope = null } = {}) {
    this.scope = scope;
    this.legacyScope = legacyScope;
    this.flag = flag;
    this.valid = valid;
    this.states = new WeakMap();
    this.previews = new WeakMap();
    this.revision = 0;
  }

  /** Read older paint until the first saved edit in the current namespace. */
  _stored(behavior) {
    const current = behavior.getFlag(this.scope, this.flag);
    return current ?? (this.legacyScope ? behavior.flags?.[this.legacyScope]?.[this.flag] : undefined);
  }

  invalidate(behavior) {
    this.states.delete(behavior);
  }

  read(behavior, draft = this.previews.get(behavior)?.at(-1)) {
    if (!behavior) return null;
    if (!draft?.dirty) draft = undefined;
    const raw = this._stored(behavior);
    if (!raw && !draft?.added.size) return null;
    const cached = this.states.get(behavior);
    if (cached && cached.raw === raw && cached.draft === draft) return cached.state;
    const entries = new Map(Object.entries(raw ?? {}));
    if (draft) {
      for (const id of draft.removed) entries.delete(id);
      for (const [id, stroke] of draft.added) entries.set(id, stroke);
    }
    const strokes = [...entries.keys()]
      .sort()
      .map((id) => entries.get(id))
      .filter(this.valid);
    const state = strokes.length ? { raw, revision: ++this.revision, strokes } : null;
    this.states.set(behavior, { raw, draft, state });
    return state;
  }

  open(app, stop, refresh) {
    if (typeof app?.getRegionPaintDraft !== "function") return null;
    const scope = this.scope;
    const behavior = app.document;
    const selected = app.getRegionPaintDraft(this.flag, () => {
      const draft = {
        added: new Map(),
        removed: new Set(),
        closed: false,
        get dirty() {
          return this.added.size > 0 || this.removed.size > 0;
        },
        append: (stroke) => {
          if (draft.closed) return;
          draft.added.set(brushStrokeId(), stroke);
          this.invalidate(behavior);
        },
        clear: (marker = null) => {
          if (draft.closed) return;
          for (const id of Object.keys(this._stored(behavior) ?? {})) draft.removed.add(id);
          draft.added.clear();
          if (marker) draft.added.set(brushStrokeId(), marker);
          this.invalidate(behavior);
        },
        prepareSubmit: (data, addDeletionKey) => {
          stop();
          if (!draft.dirty) return;
          const flags = ((data.flags ??= {})[scope] ??= {});
          const patch = (flags[this.flag] ??= {});
          if (this.legacyScope && behavior.getFlag(scope, this.flag) == null) {
            for (const [id, stroke] of Object.entries(this._stored(behavior) ?? {})) {
              if (!draft.removed.has(id)) patch[id] = stroke;
            }
          }
          const stored = behavior.getFlag(scope, this.flag);
          if (stored) for (const id of draft.removed) addDeletionKey(patch, id);
          for (const [id, stroke] of draft.added) patch[id] = stroke;
        },
        isSaved: (doc) => {
          const raw = doc.getFlag(scope, this.flag) ?? {};
          for (const id of draft.removed) if (Object.hasOwn(raw, id)) return false;
          for (const id of draft.added.keys()) if (!Object.hasOwn(raw, id)) return false;
          return true;
        },
        dispose: () => {
          draft.closed = true;
          stop();
          const active = this.previews.get(behavior);
          if (!active?.includes(draft)) return;
          const previews = active.filter((other) => other !== draft);
          if (previews.length) this.previews.set(behavior, previews);
          else this.previews.delete(behavior);
          if (this.states.get(behavior)?.draft === draft) this.invalidate(behavior);
          if (active.at(-1) === draft && (draft.dirty || previews.at(-1)?.dirty)) refresh?.();
        },
      };
      return draft;
    });
    if (selected) {
      const active = this.previews.get(behavior) ?? [];
      if (active.at(-1) !== selected)
        this.previews.set(behavior, [...active.filter((other) => other !== selected), selected]);
    }
    return selected;
  }
}

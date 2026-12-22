/** Compare a form value with the typed value in a parameter condition. */
function matchesValue(actual, expected) {
  if (typeof expected === "boolean") {
    if (typeof actual === "string") return (actual === "true") === expected;
    return !!actual === expected;
  }
  if (typeof expected === "number") {
    const n = Number(actual);
    return Number.isFinite(n) && n === expected;
  }
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && expected.length === actual.length && expected.every((v) => actual.includes(v));
  }
  return actual === expected;
}

/** Track enabled switches and positive sliders read by the matching visibility condition. */
function matchesCondition(condition, get, controllers) {
  if (!condition) return true;
  if (Array.isArray(condition)) {
    return condition.some((entry) => {
      if (controllers) controllers.length = 0;
      return matchesCondition(entry, get, controllers);
    });
  }
  if (typeof condition === "function") {
    try {
      return !!condition({ get });
    } catch {
      if (controllers) controllers.length = 0;
      return true;
    }
  }
  if (typeof condition !== "object") return true;
  return Object.entries(condition).every(([key, expected]) => matchesValue(get(key), expected));
}

/** Join consecutive visible fields to the nearest active control without moving native form controls. */
function styleParameterSections(fields) {
  let previous = null;
  for (const field of fields) {
    field.parent = null;
    field.depth = 0;
    field.section = "";
    if (field.row.hidden || field.row.style.display === "none") continue;

    let parent = previous;
    while (parent && !field.controllers?.includes(parent.key)) parent = parent.parent;
    if (parent) {
      field.parent = parent;
      field.depth = parent.depth + 1;
      if (!parent.parent) parent.section = "start";
      if (previous.section === "end") previous.section = "body";
      field.section = "end";
    }
    previous = field;
  }

  for (const { row, section, depth } of fields) {
    if ((row.dataset.fxmSection ?? "") !== section) {
      if (section) row.dataset.fxmSection = section;
      else delete row.dataset.fxmSection;
    }
    const inset = depth > 1 ? String(Math.min(2, depth - 1)) : "";
    if ((row.dataset.fxmInset ?? "") !== inset) {
      if (inset) row.dataset.fxmInset = inset;
      else delete row.dataset.fxmInset;
    }
  }
}

/** Apply the same conditional visibility and visual grouping to scene managers and region behavior sheets. */
export function createParameterVisibility(root, rules, read, available) {
  const dependencies = new Map();
  let dirty = true;
  const checks = rules.map((rule) => {
    const controllers = [];
    const active = [];
    for (const row of rule.groups) dependencies.set(row, controllers);
    const get = (key) => read(rule, key);
    const track = (key) => {
      const value = get(key);
      if (value === true || ((typeof value === "number" || typeof value === "string") && Number(value) > 0)) {
        active.push(key);
      }
      return value;
    };
    return () => {
      active.length = 0;
      const show = matchesCondition(rule.showWhen, track, active);
      const hide = rule.hideWhen && matchesCondition(rule.hideWhen, get);
      const display = show && !hide && available(rule) ? "" : "none";
      for (const row of rule.groups) {
        if (row.style.display === display) continue;
        row.style.display = display;
        dirty = true;
      }
      if (display === "none") return;
      if (active.length === controllers.length && active.every((key, i) => key === controllers[i])) return;
      controllers.length = 0;
      controllers.push(...active);
      dirty = true;
    };
  });

  const containers = root.querySelectorAll(".fxmaster-filter-params, .fxmaster-particle-params");
  const panels = Array.from(containers, (panel) =>
    Array.from(panel.querySelectorAll(":scope > .fxmaster-param-field[data-param]"), (row) => ({
      row,
      key: row.dataset.param + (row.querySelector('color-picker, input[type="color"]') ? "_apply" : ""),
      controllers: dependencies.get(row),
    })),
  );

  return () => {
    for (const check of checks) check();
    if (!dirty) return;
    for (const fields of panels) styleParameterSections(fields);
    dirty = false;
  };
}

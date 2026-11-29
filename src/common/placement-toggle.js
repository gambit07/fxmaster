const PLACEMENT = {
  belowTokens: { icon: "fa-user", short: "DOCUMENT.Tokens" },
  belowTiles: { icon: "fa-table-cells-large", short: "DOCUMENT.Tiles" },
  belowForeground: { icon: "fa-image", short: "FXMASTER.Layers.Foreground" },
};

/** Identify the render-order checkboxes shared by scene and region effects. */
export function isPlacementParameter(key) {
  return Object.hasOwn(PLACEMENT, key);
}

/** Render the labeled track beside an existing placement checkbox. */
export function renderPlacementToggleTrack(key, label, tooltipAttrs = "") {
  const { icon, short } = PLACEMENT[key];
  return `<span class="fxmaster-placement-toggle-slider" aria-hidden="true"${tooltipAttrs}>
    <span class="fxmaster-placement-toggle-content">
      <span class="fxmaster-placement-toggle-label fxmaster-placement-toggle-label--full">${Handlebars.escapeExpression(
        label,
      )}</span>
      <span class="fxmaster-placement-toggle-label fxmaster-placement-toggle-label--short">
        <span class="fxmaster-placement-toggle-arrow">↓</span>
        <span class="fxmaster-placement-toggle-short-text">${Handlebars.escapeExpression(
          game.i18n.localize(short),
        )}</span>
      </span>
      <span class="fxmaster-placement-toggle-compact">
        <span class="fxmaster-placement-toggle-arrow fxmaster-placement-toggle-arrow--compact">↓</span>
        <i class="fa-solid ${icon} fxmaster-placement-toggle-icon fxmaster-placement-toggle-icon--compact"></i>
      </span>
    </span>
  </span>`;
}

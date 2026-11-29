/** Return whether a Token contributes to visible token effects. */
export function tokenIsVisible(token) {
  if (!token || token.destroyed) return false;
  if (token.document?.hidden) return false;
  if (token.visible === false) return false;
  if (token.alpha === 0) return false;
  return true;
}

/** Return the Token footprint used by token trails. */
export function getTokenFootprint(token) {
  const grid = Number(globalThis.canvas?.dimensions?.size) || 100;
  const docWidth = Number(token?.document?.width);
  const docHeight = Number(token?.document?.height);
  const w = Number(token?.w ?? token?.width ?? (Number.isFinite(docWidth) && docWidth > 0 ? docWidth * grid : grid));
  const h = Number(
    token?.h ?? token?.height ?? (Number.isFinite(docHeight) && docHeight > 0 ? docHeight * grid : grid),
  );
  return Math.max(grid * 0.35, Number.isFinite(w) && w > 0 ? w : grid, Number.isFinite(h) && h > 0 ? h : grid);
}

/** Return whether a user can update the Token document. */
export function userCanUpdateToken(user, tokenDocument) {
  if (!user || !tokenDocument) return false;
  try {
    const result = tokenDocument.canUserModify?.(user, "update");
    if (typeof result === "boolean") return result;
  } catch (_err) {}
  try {
    const owner = globalThis.CONST?.DOCUMENT_OWNERSHIP_LEVELS?.OWNER ?? 3;
    return !!tokenDocument.testUserPermission?.(user, owner);
  } catch (_err) {
    return !!user.isGM;
  }
}

/** Return whether a Token is directly hovered. */
export function tokenIsDirectlyHovered(token) {
  if (!token || token.destroyed) return false;
  if (token.hover === true || token.hovered === true) return true;

  const hovered = [canvas?.tokens?.hover, token?.layer?.hover, canvas?.activeLayer?.hover].filter(Boolean);
  const tokenId = token?.document?.id ?? token?.id ?? null;
  const tokenUuid = token?.document?.uuid ?? null;
  for (const candidate of hovered) {
    if (candidate === token) return true;
    const candidateId = candidate?.document?.id ?? candidate?.id ?? null;
    if (candidateId && tokenId && String(candidateId) === String(tokenId)) return true;
    const candidateUuid = candidate?.document?.uuid ?? null;
    if (candidateUuid && tokenUuid && candidateUuid === tokenUuid) return true;
  }

  return false;
}

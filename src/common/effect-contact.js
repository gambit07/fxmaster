import {
  buildSceneEffectUid,
  getOrderedEnabledEffectRenderRows,
  suppressionKindAffectsPipeline,
} from "./effect-stack.js";
import { getContactRestrictionMeshes } from "../utils/masks.js";

/** Token contact follows stack order independently of the pixels preserved above an opaque roof. */
export function createEffectContactResolver(scene = canvas.scene) {
  const rows = getOrderedEnabledEffectRenderRows(scene, { clone: false });
  const tileIds = new Set();
  for (const row of rows) if (row.kind === "weather") tileIds.add(row.ownerId);
  const surfaces = getContactRestrictionMeshes(tileIds);

  return (effect, kind) => {
    const uid =
      kind === "particle"
        ? effect.__fxmBackgroundUid
        : effect.__fxmStackUid ?? buildSceneEffectUid("filter", effect.__fxmRuntimeContext.effectId);
    const index = rows.findIndex((row) => row.uid === uid);
    if (index < 0) return null;
    const sceneEffect = rows[index].scope === "scene";
    const pipeline = kind === "particle" ? "particles" : "filters";
    const restrictions = new Set();
    const regions = new Set();
    for (let i = 0; i < index; i++) {
      const row = rows[i];
      if (row.kind === "weather" && row[pipeline]) restrictions.add(row.ownerId);
      if (sceneEffect && row.kind === "suppression" && suppressionKindAffectsPipeline(row.suppressionKind, pipeline)) {
        regions.add(row.ownerId);
      }
    }
    const roofs = surfaces.filter((surface) => restrictions.has(surface.id));
    return {
      uid,
      regions,
      covered(point, elevation) {
        for (const { mesh, threshold, elevation: roof } of roofs) {
          if (roof >= elevation && mesh.containsCanvasPoint(point, threshold)) return true;
        }
        return false;
      },
    };
  };
}

import { getMaterial } from "../routes/materials.js";
import {
  MATERIAL_REPLACEMENT_TARGET_MISSING,
  MATERIAL_REPLACEMENT_UNSUPPORTED_OWNER,
  MATERIAL_REPLACEMENT_UNIT_MISMATCH,
  materialIdentityPatch,
  unitsAreCompatible,
} from "../../../shared/materialReplacement.js";
import { isFrameBomLine } from "../../../shared/frameBomProjectItems.js";
import { assertMaterialAvailableForProject } from "./materialAvailability.js";

export class MaterialReplacementError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "MaterialReplacementError";
    this.code = code;
    this.status = 409;
    Object.assign(this, details);
  }
}

/**
 * Decide what an explicit material replacement should write.
 *
 * Everything is derived from authoritative DB state: the caller supplies only
 * the target material id. The project market, the target's catalogue scope and
 * its unit are read here, never trusted from the request body.
 *
 * @param {object} args
 * @param {object} args.project authoritative project row
 * @param {object} args.item authoritative existing project item
 * @param {string} args.materialId target material id
 * @param {boolean} args.allowUnitMismatch explicit admin confirmation
 * @returns {{ noop: boolean, patch?: object }}
 */
export function planMaterialReplacement({
  project,
  item,
  materialId,
  allowUnitMismatch = false,
} = {}) {
  const targetId = String(materialId || "").trim();
  if (!targetId) {
    throw new MaterialReplacementError(
      MATERIAL_REPLACEMENT_TARGET_MISSING,
      "Material id is required.",
    );
  }

  // Same material: a safe no-op. No field is rewritten, no price history is
  // produced and an existing override is neither set nor cleared.
  if (String(item.materialId || "") === targetId) {
    return { noop: true };
  }

  // Frame BOM refresh owns and regenerates its catalogue identity. M5 must not
  // promise durability it cannot provide or alter Frame formulas implicitly.
  if (isFrameBomLine(item)) {
    throw new MaterialReplacementError(
      MATERIAL_REPLACEMENT_UNSUPPORTED_OWNER,
      "Frame-owned material must be changed in the frame constructor.",
    );
  }

  const target = getMaterial(targetId);
  if (!target || target.status !== "active") {
    // A deleted / archived target must never be normalised into a domestic
    // material and allowed through.
    throw new MaterialReplacementError(
      MATERIAL_REPLACEMENT_TARGET_MISSING,
      "Target material is not available.",
      { materialId: targetId },
    );
  }

  // Pointing an existing row at a different material is a NEW link, so the
  // canonical M2 guard decides — using the stored project market.
  assertMaterialAvailableForProject({
    project,
    material: target,
    materialId: targetId,
    isNewLink: true,
    operation: "material_replacement",
  });

  const oldUnit = item.unit || "";
  const newUnit = target.unit || "";
  if (!unitsAreCompatible(oldUnit, newUnit) && !allowUnitMismatch) {
    throw new MaterialReplacementError(
      MATERIAL_REPLACEMENT_UNIT_MISMATCH,
      "Unit differs between the current and the target material.",
      { oldUnit, newUnit },
    );
  }

  // qty is carried across unchanged on purpose — no conversion, ever.
  return { noop: false, patch: materialIdentityPatch(target) };
}

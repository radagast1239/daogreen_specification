/**
 * M5 — explicit replacement of the material behind an existing project item.
 *
 * Replacement changes catalogue identity only. Quantity is never converted and
 * the project-owned commercial state (price, actualPrice, purchase status,
 * comments, placement) is never touched, so a replaced row keeps its history
 * instead of being deleted and re-added.
 */

export const MATERIAL_REPLACEMENT_UNIT_MISMATCH = "MATERIAL_REPLACEMENT_UNIT_MISMATCH";
export const MATERIAL_REPLACEMENT_TARGET_MISSING = "MATERIAL_REPLACEMENT_TARGET_MISSING";
export const MATERIAL_REPLACEMENT_UNSUPPORTED_OWNER = "MATERIAL_REPLACEMENT_UNSUPPORTED_OWNER";

/**
 * Same normalisation the purchase merge uses for units: trimmed, lower-cased,
 * trailing dots dropped, so «м.п.» and «м.п» are the same unit and «шт.» and
 * «м.п.» are not.
 *
 * @param {string} unit
 * @returns {string}
 */
export function normalizeReplacementUnit(unit) {
  return String(unit || "").trim().toLowerCase().replace(/\.+$/, "");
}

/**
 * Units are compatible when they normalise equal. An unknown unit on either
 * side is treated as incompatible so the admin is asked rather than silently
 * carrying a quantity across a unit change.
 *
 * @param {string} oldUnit
 * @param {string} newUnit
 * @returns {boolean}
 */
export function unitsAreCompatible(oldUnit, newUnit) {
  const a = normalizeReplacementUnit(oldUnit);
  const b = normalizeReplacementUnit(newUnit);
  if (!a || !b) return false;
  return a === b;
}

/**
 * Catalogue identity copied from the target material onto the row. Everything
 * absent here stays project-owned — notably qty, price, actualPrice, status,
 * clientComment, section, roomId, sortOrder and visibility.
 *
 * `name` is refreshed because the row must visibly become the new material;
 * `nameOverridden` is cleared for the same reason, since the retained title
 * belonged to the previous material.
 *
 * clientSection / clientSubsection are deliberately NOT here: where a row sits
 * in the client-facing document is the project's decision, not the catalogue's.
 * Copying them let a target with no placement blank a publishable row and fail
 * publication with `no_client_section`, so replacement leaves them untouched
 * whether the target's values are empty, equal or different.
 *
 * @param {object} material authoritative DB material row (domain shape)
 * @returns {object} patch to apply to the project item
 */
export function materialIdentityPatch(material) {
  return {
    materialId: material.id,
    materialOverridden: true,
    name: material.name || "",
    nameOverridden: false,
    nameEn: material.nameEn || "",
    unit: material.unit || "шт.",
    unitEn: material.unitEn || "",
    category: material.category || "Прочее",
    subcategory: material.subcategory || "",
    supplier: material.supplier || "",
    link: material.link || "",
    linkAlt: material.linkAlt || "",
    photoUrl: material.photoUrl || "",
    imageUrl: material.photoUrl || "",
  };
}

/** Admin-facing message for a unit change the admin must confirm. */
export function unitMismatchWarning(oldUnit, newUnit) {
  return `Единица измерения изменится с «${oldUnit}» на «${newUnit}». Количество не будет пересчитано.`;
}

/** Shown next to the replacement action: price is project-owned, never FX. */
export const REPLACEMENT_PRICE_NOTE = "Цена позиции не изменяется автоматически.";

/** Readable admin messages for replacement-specific server conflicts. */
export const REPLACEMENT_ERROR_MESSAGES = {
  [MATERIAL_REPLACEMENT_UNIT_MISMATCH]:
    "Единица измерения целевого материала отличается. Подтвердите замену — количество не будет пересчитано.",
  [MATERIAL_REPLACEMENT_TARGET_MISSING]:
    "Материал недоступен: он был удалён или архивирован. Обновите список и выберите другой.",
  [MATERIAL_REPLACEMENT_UNSUPPORTED_OWNER]:
    "Материал строки каркаса меняется в конструкторе каркаса и недоступен для замены здесь.",
  REVISION_CONFLICT:
    "Проект уже изменён в другой вкладке. Обновите страницу и повторите замену.",
};

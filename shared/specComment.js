/**
 * Project-item specification comment: override vs catalog snapshot.
 * Empty specComment means "no override" — fall back to project_items.client_note.
 * Do not live-lookup materials.client_note here.
 */

export function specCommentOverride(item = {}) {
  return item?.specComment ?? item?.spec_comment ?? "";
}

export function hasSpecCommentOverride(item = {}) {
  return String(specCommentOverride(item)).trim().length > 0;
}

/**
 * Effective client-visible item comment for this project row.
 * Returns the original stored override when it is non-empty after trim;
 * otherwise the catalog snapshot on the project item.
 */
export function resolveEffectiveSpecComment(item = {}) {
  const rawOverride = specCommentOverride(item);
  if (String(rawOverride).trim()) return String(rawOverride);
  return String(item?.clientNote ?? item?.client_note ?? "");
}

export function specCommentPlaceholder(item = {}) {
  const fallback = String(item?.clientNote ?? item?.client_note ?? "").trim();
  return fallback ? `Комментарий из материала: ${fallback}` : "Комментарий к позиции";
}

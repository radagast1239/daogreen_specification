/**
 * Farm-builder hydration provenance and fail-closed save guards.
 *
 * Missing farmSectionLines[sec.id] means NOT HYDRATED, never "user cleared the section".
 */

import { resolveVisibleFarmSections } from "./farmSectionsResolve.js";
import { resolveBuilderPrefixedStellageId } from "./frameBomProjectItems.js";

export { resolveVisibleFarmSections };

export const BUILDER_FARM_HYDRATION_INCOMPLETE = "BUILDER_FARM_HYDRATION_INCOMPLETE";
export const BUILDER_FARM_HYDRATION_MESSAGE =
  "Данные разделов ещё загружаются. Сохранение не выполнено.";

export const LEGACY_SECTION_MATCH = {
  SAFE_EXACT_UNIQUE: "SAFE_EXACT_UNIQUE",
  AMBIGUOUS: "AMBIGUOUS",
  UNMATCHED: "UNMATCHED",
};

const DISPLAY_CATALOG_KEYS = ["name", "imageUrl", "photoUrl", "unit", "category", "supplier"];

export function farmBuilderHydrationError(message = BUILDER_FARM_HYDRATION_MESSAGE) {
  const err = new Error(message);
  err.code = BUILDER_FARM_HYDRATION_INCOMPLETE;
  err.status = 409;
  return err;
}

export function resolveFarmSectionId(item) {
  return String(item?.farmSectionId || item?.farm_section_id || "").trim();
}

export function classifyLegacyFarmSectionName(sectionName, sections = []) {
  const name = String(sectionName || "").trim();
  if (!name) {
    return { status: LEGACY_SECTION_MATCH.UNMATCHED, sectionId: "" };
  }
  const hits = (sections || []).filter((s) => String(s?.name || "").trim() === name);
  if (hits.length === 1) {
    return { status: LEGACY_SECTION_MATCH.SAFE_EXACT_UNIQUE, sectionId: String(hits[0].id) };
  }
  if (hits.length > 1) {
    return { status: LEGACY_SECTION_MATCH.AMBIGUOUS, sectionId: "" };
  }
  return { status: LEGACY_SECTION_MATCH.UNMATCHED, sectionId: "" };
}

/**
 * Which current farm section a row provably belongs to.
 *
 * `known` is true only when the row itself states its section (stable
 * farmSectionId) or its legacy name maps to exactly one current section.
 * A display name that matches nothing, or matches several sections, is not
 * lineage — it leaves the row outside every authoritative domain.
 */
export function farmDomainSectionIdForItem(item, resolvedSections = []) {
  const sid = resolveFarmSectionId(item);
  if (sid) return { known: true, sectionId: sid };
  const cls = classifyLegacyFarmSectionName(item?.section || item?.module, resolvedSections);
  if (cls.status === LEGACY_SECTION_MATCH.SAFE_EXACT_UNIQUE && cls.sectionId) {
    return { known: true, sectionId: cls.sectionId };
  }
  return { known: false, sectionId: "" };
}

/** Normalize a declared farm-section domain to a Set, or undefined when absent. */
export function resolveFarmSectionAuthority(value) {
  if (value instanceof Set) return value.size ? value : undefined;
  if (Array.isArray(value)) {
    const set = new Set(value.map((id) => String(id || "").trim()).filter(Boolean));
    return set.size ? set : undefined;
  }
  return undefined;
}

/**
 * Positive proof that an incoming builder payload is authoritative for this
 * row's section — i.e. that "absent from the payload" really means "the user
 * removed it" and not "this caller never knew the section existed".
 *
 * Fail-closed. Delete authority is never inferred from a missing declaration,
 * a display-name mismatch, absence from the payload, or a client boolean.
 */
export function isFarmDeleteAuthorized(item, { farmSectionAuthority, resolvedFarmSections = [] } = {}) {
  const domain = resolveFarmSectionAuthority(farmSectionAuthority);
  if (!domain) return false;
  const { known, sectionId } = farmDomainSectionIdForItem(item, resolvedFarmSections);
  if (!known || !sectionId) return false;
  return domain.has(String(sectionId));
}

export function farmItemBelongsToSection(item, sec, sections = []) {
  if (!item || !sec) return false;
  const sid = resolveFarmSectionId(item);
  if (sid) return sid === String(sec.id);
  const cls = classifyLegacyFarmSectionName(item.section || item.module, sections);
  return cls.status === LEGACY_SECTION_MATCH.SAFE_EXACT_UNIQUE && cls.sectionId === String(sec.id);
}

export function isFarmSectionMapComplete(farmSectionLines, sections = []) {
  if (!sections.length) return false;
  const map = farmSectionLines && typeof farmSectionLines === "object" ? farmSectionLines : {};
  return sections.every((sec) => Array.isArray(map[sec.id]));
}

export function missingFarmSectionIds(farmSectionLines, sections = []) {
  const map = farmSectionLines && typeof farmSectionLines === "object" ? farmSectionLines : {};
  return (sections || [])
    .map((sec) => String(sec?.id || "").trim())
    .filter((id) => id && !Array.isArray(map[id]));
}

export function farmBuilderSourcesReady({
  settingsResolved = false,
  materialsResolved = false,
  projectResolved = true,
} = {}) {
  return !!(settingsResolved && materialsResolved && projectResolved);
}

export function farmSectionDraftRowCount(farmSectionLines, sectionId) {
  const lines = farmSectionLines?.[sectionId];
  if (!Array.isArray(lines)) return null;
  return lines.length;
}

export function farmSectionIncludedCount(farmSectionLines, sectionId) {
  const lines = farmSectionLines?.[sectionId];
  if (!Array.isArray(lines)) return null;
  return lines.filter((ln) => ln?.included).length;
}

export function formatFarmSectionBadge(farmSectionLines, sectionId) {
  const n = farmSectionDraftRowCount(farmSectionLines, sectionId);
  if (n == null) return "…";
  const included = farmSectionIncludedCount(farmSectionLines, sectionId) || 0;
  return included > 0 ? `${n} поз. · ${included} отм.` : `${n} поз.`;
}

export function assertFarmSectionMapComplete(farmSectionLines, sections = []) {
  const missing = missingFarmSectionIds(farmSectionLines, sections);
  if (missing.length) {
    throw farmBuilderHydrationError();
  }
}

/**
 * Fill only empty catalog *display* fields. Never touches qty, included,
 * price/link overrides, specComment, or clientNote.
 */
export function enrichEmptyCatalogDisplayFields(line, materials = []) {
  if (!line) return line;
  const materialId = String(line.materialId || "").trim();
  if (!materialId || !materials?.length) return line;
  const mat = materials.find((m) => (m.id || m.materialId) === materialId);
  if (!mat) return line;
  const next = { ...line };
  let changed = false;
  const img = mat.imageUrl || mat.photoUrl || "";
  for (const key of DISPLAY_CATALOG_KEYS) {
    const cur = next[key];
    const empty = cur == null || (typeof cur === "string" && !String(cur).trim());
    if (!empty) continue;
    if (key === "imageUrl" || key === "photoUrl") {
      if (img) {
        next.imageUrl = next.imageUrl || img;
        next.photoUrl = next.photoUrl || img;
        changed = true;
      }
      continue;
    }
    const val = mat[key];
    if (val != null && String(val).trim() !== "") {
      next[key] = val;
      changed = true;
    }
  }
  return changed ? next : line;
}

export function enrichFarmSectionLinesCatalogDisplay(farmSectionLines, materials = []) {
  const map = farmSectionLines && typeof farmSectionLines === "object" ? farmSectionLines : {};
  let changed = false;
  const out = {};
  for (const [id, lines] of Object.entries(map)) {
    if (!Array.isArray(lines)) {
      out[id] = lines;
      continue;
    }
    const nextLines = lines.map((ln) => enrichEmptyCatalogDisplayFields(ln, materials));
    const lineChanged = nextLines.some((ln, i) => ln !== lines[i]);
    out[id] = lineChanged ? nextLines : lines;
    if (lineChanged) changed = true;
  }
  if (!changed) {
    const prevKeys = Object.keys(map);
    const nextKeys = Object.keys(out);
    if (prevKeys.length === nextKeys.length && prevKeys.every((k) => k in out)) {
      return map;
    }
  }
  return { ...map, ...out };
}

/**
 * Add catalog/project lines for section ids that are not yet in the map.
 * Existing hydrated keys are left untouched (including user overlays).
 * Unknown/orphan catalog keys are ignored.
 */
export function mergeMissingFarmSectionLines(
  prev,
  { sections = [], hydrateSection = null } = {},
) {
  const next = { ...(prev && typeof prev === "object" ? prev : {}) };
  for (const sec of sections || []) {
    const id = String(sec?.id || "").trim();
    if (!id) continue;
    if (Array.isArray(next[id])) continue;
    if (typeof hydrateSection !== "function") continue;
    next[id] = hydrateSection(sec);
  }
  return next;
}

export function existingFarmBuilderItems(existingItems = [], resolvedSections = []) {
  return (existingItems || []).filter((it) => {
    if (resolveBuilderPrefixedStellageId(it)) return false;
    if (it?.roomId) return false;
    const sid = resolveFarmSectionId(it);
    if (sid && resolvedSections.some((s) => String(s.id) === sid)) return true;
    const cls = classifyLegacyFarmSectionName(it.section || it.module, resolvedSections);
    return cls.status === LEGACY_SECTION_MATCH.SAFE_EXACT_UNIQUE;
  });
}

export function mustAssertFarmHydration(patch, { existingItems = [], resolvedSections = [] } = {}) {
  if (!patch || typeof patch !== "object") return false;
  const mode = String(patch.builderSaveMode || "").trim().toLowerCase();
  if (mode === "title" || mode === "title-only") return false;
  const isBuilder = patch.builderSave === true || patch.saveSource === "builder" || mode === "full";
  if (!isBuilder) return false;
  if (!Array.isArray(patch.items)) return false;
  if (!resolvedSections.length) return false;
  if (patch.builderFarmHydration != null) return true;
  return existingFarmBuilderItems(existingItems, resolvedSections).length > 0;
}

export function assertBuilderFarmHydrationPayload(patch, { resolvedSections = [] } = {}) {
  const hyd = patch?.builderFarmHydration;
  if (!hyd || hyd.ready !== true || !Array.isArray(hyd.sectionIds)) {
    throw farmBuilderHydrationError();
  }
  const declared = new Set(hyd.sectionIds.map((id) => String(id)));
  for (const sec of resolvedSections) {
    const id = String(sec?.id || "").trim();
    if (id && !declared.has(id)) throw farmBuilderHydrationError();
  }
}

/**
 * Server-side delete authority for a builder save.
 *
 * Derived from the sections the server itself resolved, intersected with what
 * the payload declared — never from the client list alone, so a forged extra id
 * cannot widen the domain. Returns undefined when nothing is proven.
 */
export function resolveServerFarmSectionAuthority(patch, { resolvedSections = [] } = {}) {
  const hyd = patch?.builderFarmHydration;
  if (!hyd || hyd.ready !== true || !Array.isArray(hyd.sectionIds)) return undefined;
  const declared = new Set(hyd.sectionIds.map((id) => String(id || "").trim()).filter(Boolean));
  const proven = (resolvedSections || [])
    .map((s) => String(s?.id || "").trim())
    .filter((id) => id && declared.has(id));
  return proven.length ? new Set(proven) : undefined;
}

/**
 * Declaration of which sections this client actually hydrated.
 *
 * When the draft map is supplied the ids are read from it, so the declaration
 * is evidence rather than an echo of the resolved section list.
 */
export function buildBuilderFarmHydration(sections = [], farmSectionLines = undefined) {
  const all = (sections || []).map((s) => String(s?.id || "").trim()).filter(Boolean);
  if (farmSectionLines === undefined) {
    return { ready: true, sectionIds: all };
  }
  const map = farmSectionLines && typeof farmSectionLines === "object" ? farmSectionLines : {};
  const hydrated = all.filter((id) => Array.isArray(map[id]));
  return {
    ready: all.length > 0 && hydrated.length === all.length,
    sectionIds: hydrated,
  };
}

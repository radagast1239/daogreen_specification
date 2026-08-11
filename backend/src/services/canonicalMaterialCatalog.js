import { db, rowToMaterial } from "../db.js";
import {
  MARKET_SCOPE_DOMESTIC,
  materialCatalogScope,
} from "../../../shared/marketScope.js";
import { resolveMaterialModules } from "../../../shared/materialModules.js";
import { resolveMaterialFarmSections } from "../../../shared/materialFarmSections.js";

export const FOREIGN_MATERIAL_CANONICAL_CATALOG_CONFLICT =
  "FOREIGN_MATERIAL_CANONICAL_CATALOG_CONFLICT";

export class CanonicalMaterialCatalogError extends Error {
  constructor(materialId, references = {}) {
    super("A non-domestic material cannot be referenced by a canonical catalog.");
    this.name = "CanonicalMaterialCatalogError";
    this.code = FOREIGN_MATERIAL_CANONICAL_CATALOG_CONFLICT;
    this.status = 409;
    this.materialId = String(materialId || "");
    this.references = references;
  }
}

function parseJson(raw, fallback) {
  try {
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function materialIdsInCatalog(value) {
  const ids = [];
  const stack = [value];
  while (stack.length) {
    const current = stack.pop();
    if (!current || typeof current !== "object") continue;
    if (Array.isArray(current)) {
      for (const entry of current) stack.push(entry);
      continue;
    }
    const id = String(current.materialId || "").trim();
    if (id) ids.push(id);
    for (const entry of Object.values(current)) stack.push(entry);
  }
  return ids;
}

function settingsCatalogReferenceCounts(database, materialId) {
  const counts = { farmSectionCatalogs: 0, stellageModuleCatalogs: 0 };
  for (const key of Object.keys(counts)) {
    const row = database.prepare("SELECT value FROM settings WHERE key = ?").get(key);
    counts[key] = materialIdsInCatalog(parseJson(row?.value, {}))
      .filter((id) => id === materialId).length;
  }
  return counts;
}

export function canonicalMaterialReferenceCounts(material, { database = db } = {}) {
  const id = String(material?.id || "").trim();
  const stored = id
    ? settingsCatalogReferenceCounts(database, id)
    : { farmSectionCatalogs: 0, stellageModuleCatalogs: 0 };
  return {
    moduleCatalog: resolveMaterialModules(material).length,
    farmSectionMembership: resolveMaterialFarmSections(material).length,
    ...stored,
  };
}

export function assertMaterialCanonicalCatalogCompatible(material, options = {}) {
  if (!material || materialCatalogScope(material) === MARKET_SCOPE_DOMESTIC) return;
  const references = canonicalMaterialReferenceCounts(material, options);
  if (Object.values(references).some((count) => Number(count) > 0)) {
    throw new CanonicalMaterialCatalogError(material.id, references);
  }
}

export function assertDomesticCanonicalMaterial(material, reference = "canonicalCatalog") {
  if (!material || materialCatalogScope(material) === MARKET_SCOPE_DOMESTIC) return;
  throw new CanonicalMaterialCatalogError(material.id, { [reference]: 1 });
}

/** Validate incoming farm/stellage settings before any setting is written. */
export function assertCanonicalCatalogSettingsDomestic(values, { database = db } = {}) {
  const ids = [];
  for (const key of ["farmSectionCatalogs", "stellageModuleCatalogs"]) {
    if (!values?.has(key)) continue;
    ids.push(...materialIdsInCatalog(parseJson(values.get(key), {})));
  }
  const unique = [...new Set(ids)];
  if (!unique.length) return;
  const placeholders = unique.map(() => "?").join(", ");
  const rows = database
    .prepare(`SELECT * FROM materials WHERE id IN (${placeholders})`)
    .all(...unique);
  for (const row of rows) {
    assertDomesticCanonicalMaterial(rowToMaterial(row), "settingsCatalog");
  }
}

export function sendCanonicalMaterialCatalogError(res, error) {
  if (error?.code !== FOREIGN_MATERIAL_CANONICAL_CATALOG_CONFLICT) return false;
  res.status(error.status || 409).json({
    error: error.code,
    code: error.code,
    message: error.message,
    ...(error.references ? { references: error.references } : {}),
  });
  return true;
}

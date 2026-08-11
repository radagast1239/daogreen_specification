import { db, rowToMaterial } from "../db.js";
import { isMaterialAvailableForProject } from "../../../shared/marketScope.js";

export const MATERIAL_NOT_AVAILABLE_FOR_PROJECT_MARKET =
  "MATERIAL_NOT_AVAILABLE_FOR_PROJECT_MARKET";

export class MaterialAvailabilityError extends Error {
  constructor({ projectId = "", materialId = "", operation = "" } = {}) {
    super("Material is not available for this project market.");
    this.name = "MaterialAvailabilityError";
    this.code = MATERIAL_NOT_AVAILABLE_FOR_PROJECT_MARKET;
    this.status = 409;
    this.projectId = projectId;
    this.materialId = materialId;
    this.operation = operation;
  }
}

function materialIdOf(value) {
  return String(value?.materialId ?? value?.material_id ?? value?.id ?? "").trim();
}

export function assertMaterialAvailableForProject({
  project,
  material,
  materialId = "",
  isNewLink,
  operation = "",
} = {}) {
  const id = materialIdOf(material) || String(materialId || "").trim();
  if (!id || isNewLink === false) return;
  if (!material || isMaterialAvailableForProject(material, project)) return;
  throw new MaterialAvailabilityError({
    projectId: String(project?.id || ""),
    materialId: id,
    operation,
  });
}

export function projectMaterialLinkSnapshot(projectId) {
  const rows = db
    .prepare("SELECT id, material_id FROM project_items WHERE project_id = ?")
    .all(projectId);
  return new Map(rows.map((row) => [String(row.id), String(row.material_id || "")]));
}

function projectForAvailability(projectId, project) {
  if (project) return project;
  const row = db.prepare("SELECT id, market_scope FROM projects WHERE id = ?").get(projectId);
  return row ? { id: row.id, marketScope: row.market_scope } : null;
}

function materialsById(ids) {
  const unique = [...new Set(ids.map((id) => String(id || "").trim()).filter(Boolean))];
  if (!unique.length) return new Map();
  const placeholders = unique.map(() => "?").join(", ");
  const rows = db.prepare(`SELECT * FROM materials WHERE id IN (${placeholders})`).all(...unique);
  return new Map(rows.map((row) => [String(row.id), rowToMaterial(row)]));
}

/**
 * Validate an incoming project-item batch before any destructive write.
 * Existing id + same material id is a persisted relationship and remains valid.
 */
export function assertProjectMaterialLinksAvailable({
  projectId,
  project = null,
  items = [],
  previousMaterialByItemId = null,
  preservePersistedCloneLinks = false,
  operation = "",
} = {}) {
  const list = Array.isArray(items) ? items : [];
  const target = projectForAvailability(projectId, project);
  if (!target) return;
  const previous = previousMaterialByItemId || projectMaterialLinkSnapshot(projectId);

  const candidates = [];
  for (const item of list) {
    const materialId = materialIdOf(item);
    if (!materialId || preservePersistedCloneLinks) continue;
    const itemId = String(item?.id || "");
    const oldMaterialId = itemId && previous.has(itemId)
      ? String(previous.get(itemId) || "")
      : "";
    if (oldMaterialId === materialId) continue;
    candidates.push({ materialId, item });
  }

  const index = materialsById(candidates.map((entry) => entry.materialId));
  for (const entry of candidates) {
    assertMaterialAvailableForProject({
      project: target,
      material: index.get(entry.materialId) || null,
      materialId: entry.materialId,
      isNewLink: true,
      operation,
    });
  }
}

export function sendMaterialAvailabilityError(res, error) {
  if (error?.code !== MATERIAL_NOT_AVAILABLE_FOR_PROJECT_MARKET) return false;
  res.status(error.status || 409).json({
    error: error.code,
    code: error.code,
    message: error.message,
  });
  return true;
}

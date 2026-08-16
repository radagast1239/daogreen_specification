import { db } from "../db.js";

/** Найти похожие материалы по нормализованному имени */
export function findDuplicateGroups() {
  const rows = db.prepare("SELECT id, name, module, base_price, supplier, catalog_scope FROM materials ORDER BY name").all();
  const map = new Map();
  for (const r of rows) {
    const identity = r.name.trim().toLowerCase().replace(/\s+/g, " ");
    const scope = r.catalog_scope === "foreign" ? "foreign" : "domestic";
    const key = `${scope}\u0000${identity}`;
    if (!map.has(key)) map.set(key, { identity, scope, items: [] });
    map.get(key).items.push(r);
  }
  return [...map.values()]
    .filter((group) => group.items.length > 1)
    .map((group) => ({ key: group.identity, catalogScope: group.scope, items: group.items }));
}

/**
 * Слить duplicateId в keepId: перепривязать project_items, удалить дубликат.
 *
 * Перепривязка меняет данные проекта, поэтому revision затронутых проектов
 * обязан вырасти в ТОЙ ЖЕ транзакции. Иначе снапшот, загруженный до слияния,
 * остаётся численно актуальным по basis и проходит optimistic lock: полное
 * сохранение вернуло бы материал, которого уже нет (orphan для строк вне
 * PURCHASABLE_TYPES, ITEM_VALIDATION 400 для остальных).
 *
 * Bump здесь безусловный, без expectedRevision: слияние — операция каталога,
 * у неё нет и не может быть basis конкретного проекта.
 */
export function mergeMaterials(keepId, duplicateId) {
  if (keepId === duplicateId) throw new Error("Same material");
  const keep = db.prepare("SELECT id, catalog_scope FROM materials WHERE id = ?").get(keepId);
  const dup = db.prepare("SELECT id, catalog_scope FROM materials WHERE id = ?").get(duplicateId);
  if (!keep || !dup) throw new Error("Material not found");
  const keepScope = keep.catalog_scope === "foreign" ? "foreign" : "domestic";
  const duplicateScope = dup.catalog_scope === "foreign" ? "foreign" : "domestic";
  if (keepScope !== duplicateScope) {
    const error = new Error("Materials from different catalog scopes cannot be merged.");
    error.code = "MATERIAL_MERGE_SCOPE_CONFLICT";
    error.status = 409;
    throw error;
  }

  const run = db.transaction(() => {
    // Список затронутых проектов снимается ДО remap: после него строк с
    // duplicateId уже не останется. DISTINCT — десять строк одного проекта
    // дают ровно один bump, а не десять.
    const affectedProjectIds = db
      .prepare(
        `SELECT DISTINCT project_id FROM project_items
         WHERE material_id = ? AND project_id IS NOT NULL AND TRIM(project_id) <> ''`
      )
      .all(duplicateId)
      .map((row) => row.project_id);

    db.prepare("UPDATE project_items SET material_id = ? WHERE material_id = ?").run(keepId, duplicateId);
    db.prepare("UPDATE materials SET alternative_material_id = ? WHERE alternative_material_id = ?").run(
      keepId,
      duplicateId
    );
    db.prepare("DELETE FROM materials WHERE id = ?").run(duplicateId);

    const bump = db.prepare(
      "UPDATE projects SET revision = revision + 1, updated_at = datetime('now') WHERE id = ?"
    );
    for (const projectId of affectedProjectIds) bump.run(projectId);

    return affectedProjectIds;
  });
  const bumpedProjectIds = run();
  return { ok: true, keepId, removedId: duplicateId, bumpedProjectIds };
}

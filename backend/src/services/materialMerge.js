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

/** Слить duplicateId в keepId: перепривязать project_items, удалить дубликат */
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
    db.prepare("UPDATE project_items SET material_id = ? WHERE material_id = ?").run(keepId, duplicateId);
    db.prepare("UPDATE materials SET alternative_material_id = ? WHERE alternative_material_id = ?").run(
      keepId,
      duplicateId
    );
    db.prepare("DELETE FROM materials WHERE id = ?").run(duplicateId);
  });
  run();
  return { ok: true, keepId, removedId: duplicateId };
}

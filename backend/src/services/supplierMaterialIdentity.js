/**
 * Catalog supplier identity: materials.supplier_id is the link to suppliers.id.
 *
 * Unlinked materials store SQL NULL (never '').
 * Automap / write-time name resolution uses EXACT equality only:
 *   materials.supplier = suppliers.name
 * Trim, casefold and fuzzy matching are intentionally not used.
 */

export function normalizeSupplierId(value) {
  if (value == null) return null;
  const id = String(value).trim();
  if (!id || id === "__unlinked__") return null;
  return id;
}

export function normalizeEmptySupplierIds(database) {
  database.exec(`
    UPDATE materials
    SET supplier_id = NULL
    WHERE supplier_id IS NOT NULL AND TRIM(supplier_id) = ''
  `);
}

export function backfillExactSupplierIds(database) {
  normalizeEmptySupplierIds(database);
  database.exec(`
    UPDATE materials
    SET supplier_id = (
      SELECT s.id FROM suppliers s WHERE s.name = materials.supplier
    )
    WHERE supplier_id IS NULL
      AND supplier IS NOT NULL
      AND TRIM(supplier) <> ''
      AND (
        SELECT COUNT(*) FROM suppliers s WHERE s.name = materials.supplier
      ) = 1
  `);
}

export function countMaterialsUsingSupplier(database, { id, name } = {}) {
  const supplierId = normalizeSupplierId(id);
  const supplierName = name == null ? "" : String(name);
  const row = database.prepare(`
    SELECT COUNT(*) AS c
    FROM materials
    WHERE (supplier_id IS NOT NULL AND supplier_id = ?)
       OR (supplier_id IS NULL AND supplier = ?)
  `).get(supplierId, supplierName);
  return Number(row?.c) || 0;
}

export function resolveMaterialSupplierLink(database, { supplierId, supplier } = {}) {
  const id = normalizeSupplierId(supplierId);
  if (id) {
    const row = database.prepare("SELECT id, name FROM suppliers WHERE id = ?").get(id);
    if (!row) {
      const error = new Error("Supplier not found");
      error.code = "SUPPLIER_NOT_FOUND";
      error.status = 404;
      throw error;
    }
    return { supplierId: row.id, supplier: row.name };
  }

  if (supplier == null) {
    return { supplierId: null, supplier: "" };
  }
  const text = String(supplier);
  if (!text.trim()) {
    return { supplierId: null, supplier: "" };
  }

  const matches = database.prepare("SELECT id, name FROM suppliers WHERE name = ?").all(text);
  if (matches.length > 1) {
    const error = new Error("Ambiguous supplier name");
    error.code = "SUPPLIER_NAME_AMBIGUOUS";
    error.status = 409;
    throw error;
  }
  if (matches.length === 1) {
    return { supplierId: matches[0].id, supplier: matches[0].name };
  }
  return { supplierId: null, supplier: text };
}

export function resolveMaterialSupplierFromPatch(database, current, patch = {}) {
  if (Object.prototype.hasOwnProperty.call(patch, "supplierId")) {
    return resolveMaterialSupplierLink(database, {
      supplierId: patch.supplierId,
      supplier: Object.prototype.hasOwnProperty.call(patch, "supplier") ? patch.supplier : current?.supplier,
    });
  }
  if (Object.prototype.hasOwnProperty.call(patch, "supplier")) {
    return resolveMaterialSupplierLink(database, { supplier: patch.supplier });
  }
  return {
    supplierId: normalizeSupplierId(current?.supplierId),
    supplier: current?.supplier || "",
  };
}

export function syncLinkedMaterialSupplierText(database, supplierId, name) {
  const id = normalizeSupplierId(supplierId);
  if (!id) return;
  database.prepare("UPDATE materials SET supplier = ? WHERE supplier_id = ?").run(name, id);
}

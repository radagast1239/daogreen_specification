/**
 * Catalog supplier identity: materials.supplier_id is the link to suppliers.id.
 *
 * Unlinked materials store SQL NULL (never '').
 * Generic create/update never infer identity from a mutable name.
 * Exact-name matching is only allowed in named conversion boundaries:
 *   1. migration/backfill
 *   2. Excel/import compatibility
 */

export function normalizeSupplierId(value) {
  if (value == null) return null;
  const id = String(value).trim();
  if (!id || id === "__unlinked__") return null;
  return id;
}

export function hasOwnSupplierId(payload) {
  return !!payload && Object.prototype.hasOwnProperty.call(payload, "supplierId");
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

export function lookupExactSupplierByName(database, name) {
  const text = name == null ? "" : String(name);
  if (!text) return null;
  const matches = database.prepare("SELECT id, name FROM suppliers WHERE name = ?").all(text);
  if (matches.length === 1) return matches[0];
  return null;
}

/**
 * Named Excel/import boundary: exact name → supplierId.
 * No trim/casefold/fuzzy. No auto-create.
 */
export function applyExactSupplierIdentityForImport(database, materials = []) {
  return (materials || []).map((row) => {
    if (hasOwnSupplierId(row) && normalizeSupplierId(row.supplierId)) {
      const id = normalizeSupplierId(row.supplierId);
      const card = database.prepare("SELECT id, name FROM suppliers WHERE id = ?").get(id);
      if (!card) {
        const error = new Error("Supplier not found");
        error.code = "SUPPLIER_NOT_FOUND";
        error.status = 404;
        throw error;
      }
      return { ...row, supplierId: card.id, supplier: card.name };
    }
    const text = row?.supplier == null ? "" : String(row.supplier);
    const card = lookupExactSupplierByName(database, text);
    if (card) return { ...row, supplierId: card.id, supplier: card.name };
    return { ...row, supplierId: null, supplier: text };
  });
}

/**
 * Generic material write resolver.
 * Distinguishes supplierId property presence from the normalized value.
 * Never exact-name auto-links.
 */
export function resolveMaterialSupplierLink(database, payload = {}) {
  const textPresent = Object.prototype.hasOwnProperty.call(payload || {}, "supplier");
  const text = textPresent ? String(payload.supplier ?? "") : "";

  if (hasOwnSupplierId(payload)) {
    const id = normalizeSupplierId(payload.supplierId);
    if (!id) {
      return { supplierId: null, supplier: text };
    }
    const row = database.prepare("SELECT id, name FROM suppliers WHERE id = ?").get(id);
    if (!row) {
      const error = new Error("Supplier not found");
      error.code = "SUPPLIER_NOT_FOUND";
      error.status = 404;
      throw error;
    }
    return { supplierId: row.id, supplier: row.name };
  }

  return { supplierId: null, supplier: textPresent ? text : "" };
}

export function resolveMaterialSupplierFromPatch(database, current, patch = {}) {
  const idPresent = hasOwnSupplierId(patch);
  const textPresent = Object.prototype.hasOwnProperty.call(patch || {}, "supplier");
  if (!idPresent && !textPresent) {
    return {
      supplierId: normalizeSupplierId(current?.supplierId),
      supplier: current?.supplier || "",
    };
  }
  if (idPresent) {
    return resolveMaterialSupplierLink(database, patch);
  }
  return { supplierId: null, supplier: String(patch.supplier ?? "") };
}

export function syncLinkedMaterialSupplierText(database, supplierId, name) {
  const id = normalizeSupplierId(supplierId);
  if (!id) return;
  database.prepare("UPDATE materials SET supplier = ? WHERE supplier_id = ?").run(name, id);
}

export function isSupplierForeignKeyError(error) {
  return /FOREIGN KEY constraint failed/i.test(String(error?.message || error || ""));
}

export const MATERIALS_SUPPLIER_ID_FK =
  "TEXT REFERENCES suppliers(id) ON DELETE RESTRICT";

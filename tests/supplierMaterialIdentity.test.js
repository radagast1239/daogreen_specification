/**
 * SUPPLIER_MATERIAL_IDENTITY_MINIMAL_FIX
 *
 * materials.supplier_id is the catalog link. Unlinked = SQL NULL.
 * Name automap is exact equality only.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const tempRoot = path.join(
  os.tmpdir(),
  `daogreen-supplier-id-${Date.now()}-${Math.random().toString(16).slice(2)}`,
);
fs.mkdirSync(tempRoot, { recursive: true });
process.env.DATABASE_PATH = path.join(tempRoot, "identity.db");
process.env.NODE_ENV = "test";

let db;
let initDb;
let createMaterial;
let updateMaterial;
let getMaterial;
let backfillExactSupplierIds;
let resolveMaterialSupplierLink;
let countMaterialsUsingSupplier;

beforeAll(async () => {
  const dbMod = await import("../backend/src/db.js");
  const materialsMod = await import("../backend/src/routes/materials.js");
  const identityMod = await import("../backend/src/services/supplierMaterialIdentity.js");
  db = dbMod.db;
  initDb = dbMod.initDb;
  dbMod.initDb();
  createMaterial = materialsMod.createMaterial;
  updateMaterial = materialsMod.updateMaterial;
  getMaterial = materialsMod.getMaterial;
  backfillExactSupplierIds = identityMod.backfillExactSupplierIds;
  resolveMaterialSupplierLink = identityMod.resolveMaterialSupplierLink;
  countMaterialsUsingSupplier = identityMod.countMaterialsUsingSupplier;
});

afterAll(() => {
  delete process.env.DATABASE_PATH;
  try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch { /* ignore */ }
});

beforeEach(() => {
  db.prepare("DELETE FROM materials").run();
  db.prepare("DELETE FROM suppliers").run();
});

function seedSupplier(id, name, extras = {}) {
  db.prepare("INSERT INTO suppliers (id, name, phone, site, note) VALUES (?, ?, ?, ?, ?)").run(
    id,
    name,
    extras.phone || "",
    extras.site || "",
    extras.note || "",
  );
}

function dbSupplierId(materialId) {
  return db.prepare("SELECT supplier_id FROM materials WHERE id = ?").get(materialId).supplier_id;
}

function emptySupplierIdCount() {
  return db.prepare(`
    SELECT COUNT(*) AS c FROM materials
    WHERE supplier_id IS NOT NULL AND TRIM(supplier_id) = ''
  `).get().c;
}

describe("exact automap only", () => {
  it("links on exact name equality and ignores trim/case variants", () => {
    seedSupplier("sup_a", "ООО Поставщик");
    expect(resolveMaterialSupplierLink(db, { supplier: "ООО Поставщик" })).toEqual({
      supplierId: "sup_a",
      supplier: "ООО Поставщик",
    });
    expect(resolveMaterialSupplierLink(db, { supplier: "ООО Поставщик " }).supplierId).toBeNull();
    expect(resolveMaterialSupplierLink(db, { supplier: "ооо поставщик" }).supplierId).toBeNull();
    expect(resolveMaterialSupplierLink(db, { supplier: " ООО Поставщик" }).supplierId).toBeNull();
  });

  it("backfills only exact unique matches and leaves unmatched NULL", () => {
    seedSupplier("sup_a", "Card A");
    seedSupplier("sup_b", "Card B");
    db.prepare(`
      INSERT INTO materials (id, name, unit, module, category, supplier, supplier_id)
      VALUES
        ('m1', 'M1', 'шт.', 'g', 'Прочее', 'Card A', NULL),
        ('m2', 'M2', 'шт.', 'g', 'Прочее', 'card a', NULL),
        ('m3', 'M3', 'шт.', 'g', 'Прочее', 'Card A ', NULL),
        ('m4', 'M4', 'шт.', 'g', 'Прочее', 'Card B', NULL)
    `).run();
    backfillExactSupplierIds(db);
    const rows = db.prepare("SELECT id, supplier_id FROM materials ORDER BY id").all();
    expect(rows).toEqual([
      { id: "m1", supplier_id: "sup_a" },
      { id: "m2", supplier_id: null },
      { id: "m3", supplier_id: null },
      { id: "m4", supplier_id: "sup_b" },
    ]);
  });

  it("is idempotent and converts leftover empty strings to NULL", () => {
    seedSupplier("sup_a", "Card A");
    db.prepare(`
      INSERT INTO materials (id, name, unit, module, category, supplier, supplier_id)
      VALUES
        ('m1', 'M1', 'шт.', 'g', 'Прочее', 'Card A', ''),
        ('m2', 'M2', 'шт.', 'g', 'Прочее', 'No Card', '')
    `).run();
    backfillExactSupplierIds(db);
    backfillExactSupplierIds(db);
    expect(dbSupplierId("m1")).toBe("sup_a");
    expect(dbSupplierId("m2")).toBeNull();
    expect(emptySupplierIdCount()).toBe(0);
  });

  it("cannot persist two supplier cards with the same exact name", () => {
    seedSupplier("s1", "Dup");
    expect(() => seedSupplier("s2", "Dup")).toThrow(/UNIQUE/);
  });
});

describe("material write path", () => {
  it("creates a linked material from supplierId and keeps name in sync", () => {
    seedSupplier("sup_a", "Card A");
    const material = createMaterial({
      name: "Болт",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
    });
    expect(material.supplierId).toBe("sup_a");
    expect(material.supplier).toBe("Card A");
    expect(dbSupplierId(material.id)).toBe("sup_a");
    expect(emptySupplierIdCount()).toBe(0);
  });

  it("keeps unmatched free-text supplier unlinked as NULL", () => {
    const material = createMaterial({
      name: "Foreign pipe",
      unit: "м.п.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplier: "Local supplier",
    });
    expect(material.supplierId).toBeNull();
    expect(material.supplier).toBe("Local supplier");
    expect(dbSupplierId(material.id)).toBeNull();
  });

  it("relinks on exact name write and unlinks to NULL when text no longer matches", () => {
    seedSupplier("sup_a", "Card A");
    const material = createMaterial({
      name: "X",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplier: "Card A",
    });
    expect(material.supplierId).toBe("sup_a");

    const cleared = updateMaterial(material.id, { supplier: "Local supplier" });
    expect(cleared.supplierId).toBeNull();
    expect(cleared.supplier).toBe("Local supplier");
    expect(dbSupplierId(material.id)).toBeNull();
  });

  it("rejects an unknown supplierId", () => {
    expect(() => createMaterial({
      name: "X",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "missing",
    })).toThrow(/Supplier not found/);
  });

  it("reassigns A -> B and preserves the material id", () => {
    seedSupplier("sup_a", "Card A");
    seedSupplier("sup_b", "Card B");
    const material = createMaterial({
      name: "X",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
    });
    const updated = updateMaterial(material.id, { supplierId: "sup_b" });
    expect(updated.id).toBe(material.id);
    expect(updated.supplierId).toBe("sup_b");
    expect(updated.supplier).toBe("Card B");
    expect(dbSupplierId(material.id)).toBe("sup_b");
  });

  it("links two materials to one supplier", () => {
    seedSupplier("sup_a", "Card A");
    const a = createMaterial({
      name: "A",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
    });
    const b = createMaterial({
      name: "B",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
    });
    expect(a.supplierId).toBe("sup_a");
    expect(b.supplierId).toBe("sup_a");
    expect(countMaterialsUsingSupplier(db, { id: "sup_a", name: "Card A" })).toBe(2);
  });
});

describe("excel-style exact name import", () => {
  it("maps an exact supplier name and leaves unmatched free text NULL", () => {
    seedSupplier("sup_a", "Card A");
    const linked = createMaterial({
      name: "Imported exact",
      unit: "шт.",
      defaultQty: 0,
      module: "general",
      modules: ["general"],
      supplier: "Card A",
    });
    const free = createMaterial({
      name: "Imported free",
      unit: "шт.",
      defaultQty: 0,
      module: "general",
      modules: ["general"],
      supplier: "Card A ",
    });
    expect(linked.supplierId).toBe("sup_a");
    expect(linked.supplier).toBe("Card A");
    expect(free.supplierId).toBeNull();
    expect(free.supplier).toBe("Card A ");
    expect(emptySupplierIdCount()).toBe(0);
  });
});

describe("fresh schema", () => {
  it("creates materials.supplier_id as a nullable TEXT column", () => {
    initDb();
    const col = db.prepare("PRAGMA table_info(materials)").all().find((c) => c.name === "supplier_id");
    expect(col).toBeTruthy();
    expect(col.notnull).toBe(0);
    expect(col.dflt_value).toBeNull();
  });
});

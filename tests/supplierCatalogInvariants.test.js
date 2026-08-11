/**
 * M0.5 regression gate: фиксирует ТЕКУЩЕЕ поведение supplier, чтобы работа над
 * зарубежным каталогом не изменила его случайно. Ничего не исправляет.
 *
 * Доказанный в M0 контракт:
 *   shared/itemTypes.js :: resolveEffectiveSupplier — «catalog supplier wins»
 *   backend/src/db.js   :: rowToItem — отдаёт snapshot из project_items.supplier
 * То есть frontend/отчёты и backend-DTO расходятся намеренно.
 *
 * Дополнительно характеризует допущение M1/M3: обычная строка supplier
 * («Local supplier») работает без записи в таблице suppliers.
 *
 * Все БД временные. Production DB не используется.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, afterAll, describe, expect, it } from "vitest";

import { reconcileItemCatalogFields, resolveEffectiveSupplier } from "../shared/itemTypes.js";
import { resolveItemSupplier } from "../shared/projectReportsR1.js";
import { supplierPurchaseProgress } from "../shared/clientPurchaseStats.js";
import { buildShortPdfTableBody } from "../src/lib/clientPdfExport.js";

const tempRoot = path.join(
  os.tmpdir(),
  `daogreen-m05-supplier-${Date.now()}-${Math.random().toString(16).slice(2)}`,
);
fs.mkdirSync(tempRoot, { recursive: true });
process.env.DATABASE_PATH = path.join(tempRoot, "supplier.db");

let db;
let materials;
let projects;

beforeAll(async () => {
  ({ db } = await import("../backend/src/db.js"));
  materials = await import("../backend/src/routes/materials.js");
  projects = await import("../backend/src/routes/projects.js");
});

afterAll(() => {
  try {
    db.close();
  } catch {
    /* соединение уже закрыто */
  }
  delete process.env.DATABASE_PATH;
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    /* временный каталог вне репозитория; блокировка файла на Windows не важна */
  }
});

const CATALOG_SUPPLIER = "Catalog Supplier";
const PROJECT_SNAPSHOT_SUPPLIER = "Old Project Supplier";

function makeMaterial(overrides = {}) {
  return materials.createMaterial({
    name: "Тестовый материал",
    unit: "шт.",
    basePrice: 100,
    // matToParams делает Number(m.defaultQty) ?? 1, а Number(undefined) === NaN,
    // поэтому поле обязательно — так же, как его всегда шлёт админская форма.
    defaultQty: 0,
    category: "Прочее",
    supplier: CATALOG_SUPPLIER,
    modules: ["Прочее"],
    ...overrides,
  });
}

function makeProjectWithItem(material, itemOverrides = {}) {
  return projects.createProject({
    name: "M0.5 supplier fixture",
    items: [
      {
        id: `it_${material.id}`,
        materialId: material.id,
        module: "Прочее",
        section: "Прочее",
        name: material.name,
        unit: material.unit,
        category: material.category,
        supplier: PROJECT_SNAPSHOT_SUPPLIER,
        qty: 3,
        price: 100,
        itemType: "material",
        includedInProject: true,
        visibleToClient: true,
        status: "not_bought",
        ...itemOverrides,
      },
    ],
  });
}

describe("supplier: catalog vs project snapshot (current contract, frozen)", () => {
  it("pure helper prefers the catalog value for a linked item", () => {
    expect(
      resolveEffectiveSupplier(
        { materialId: "m1", supplier: PROJECT_SNAPSHOT_SUPPLIER },
        { supplier: CATALOG_SUPPLIER },
      ),
    ).toBe(CATALOG_SUPPLIER);
  });

  it("pure helper keeps the project value when the material is gone or absent", () => {
    expect(
      resolveEffectiveSupplier({ materialId: "missing", supplier: PROJECT_SNAPSHOT_SUPPLIER }, null),
    ).toBe(PROJECT_SNAPSHOT_SUPPLIER);
    expect(resolveEffectiveSupplier({ supplier: "Manual" }, null)).toBe("Manual");
  });

  it("backend DTO keeps the stored snapshot, frontend and reports show the catalog value", () => {
    const material = makeMaterial({ name: "Материал A" });
    const project = makeProjectWithItem(material);

    // 1. Raw DB row — snapshot.
    const row = db
      .prepare("SELECT supplier FROM project_items WHERE project_id = ?")
      .get(project.id);
    expect(row.supplier).toBe(PROJECT_SNAPSHOT_SUPPLIER);

    // 2. backend rowToItem / loadProjectItems — тоже snapshot.
    const backendItem = project.items[0];
    expect(backendItem.supplier).toBe(PROJECT_SNAPSHOT_SUPPLIER);

    // 3. Frontend store path (StoreContext.reconcileStoredItem) — каталог.
    expect(reconcileItemCatalogFields(backendItem, material).supplier).toBe(CATALOG_SUPPLIER);

    // 4. Отчёты R1/R2/R3 — каталог.
    const index = new Map([[material.id, material]]);
    expect(resolveItemSupplier(backendItem, index)).toBe(CATALOG_SUPPLIER);
  });

  it("global supplier edit changes admin/report view but not the stored snapshot", () => {
    const material = makeMaterial({ name: "Материал B", supplier: "Supplier A" });
    const project = makeProjectWithItem(material, { supplier: "Supplier A" });

    materials.updateMaterial(material.id, { supplier: "Supplier B" });
    const updated = materials.getMaterial(material.id);
    expect(updated.supplier).toBe("Supplier B");

    // Проект НЕ обновлялся (refresh-from-material не вызывался).
    const reloaded = projects.listProjects().find((p) => p.id === project.id);
    expect(reloaded).toBeTruthy();

    const storedRow = db
      .prepare("SELECT supplier FROM project_items WHERE project_id = ?")
      .get(project.id);
    expect(storedRow.supplier).toBe("Supplier A");

    const backendItem = project.items[0];
    expect(backendItem.supplier).toBe("Supplier A");

    const index = new Map([[material.id, updated]]);
    expect(reconcileItemCatalogFields(backendItem, updated).supplier).toBe("Supplier B");
    expect(resolveItemSupplier(backendItem, index)).toBe("Supplier B");
  });

  it("a full item save from the UI converges the snapshot onto the catalog value", () => {
    const material = makeMaterial({ name: "Материал C", supplier: "Supplier A" });
    const project = makeProjectWithItem(material, { supplier: "Supplier A" });

    materials.updateMaterial(material.id, { supplier: "Supplier B" });
    const updated = materials.getMaterial(material.id);

    // Ровно то, что отправляет фронт: позиции, прошедшие reconcileItemCatalogFields.
    const uiItems = project.items.map((it) => reconcileItemCatalogFields(it, updated));
    projects.saveItems(project.id, uiItems);

    const storedRow = db
      .prepare("SELECT supplier FROM project_items WHERE project_id = ?")
      .get(project.id);
    expect(storedRow.supplier).toBe("Supplier B");
  });
});

describe('foreign default supplier characterization: plain "Local supplier" string', () => {
  const LOCAL = "Local supplier";

  it("creates and reads a material whose supplier has no suppliers-table row", () => {
    const material = makeMaterial({ name: "Foreign fixture material", supplier: LOCAL });
    expect(material.supplier).toBe(LOCAL);

    const supplierRow = db.prepare("SELECT id FROM suppliers WHERE name = ?").get(LOCAL);
    expect(supplierRow).toBeUndefined();

    const listed = materials.listMaterials().find((m) => m.id === material.id);
    expect(listed.supplier).toBe(LOCAL);
    expect(materials.getMaterial(material.id).supplier).toBe(LOCAL);
  });

  it("carries the string into the project item snapshot without FK errors", () => {
    const material = makeMaterial({ name: "Foreign fixture material 2", supplier: LOCAL });
    const project = makeProjectWithItem(material, { supplier: LOCAL });

    const row = db
      .prepare("SELECT supplier FROM project_items WHERE project_id = ?")
      .get(project.id);
    expect(row.supplier).toBe(LOCAL);
    expect(project.items[0].supplier).toBe(LOCAL);
    expect(reconcileItemCatalogFields(project.items[0], material).supplier).toBe(LOCAL);
  });

  it("counts materials by supplier name the same way GET /api/suppliers does", () => {
    const counts = db
      .prepare("SELECT supplier, COUNT(*) as c FROM materials WHERE supplier != '' GROUP BY supplier")
      .all();
    const local = counts.find((r) => r.supplier === LOCAL);
    expect(local.c).toBeGreaterThan(0);
  });

  it("renders in the client PDF supplier cell and in dashboard grouping", () => {
    const item = {
      id: "it_local",
      materialId: "m_local",
      name: "Foreign pipe",
      unit: "м.п.",
      qty: 5,
      price: 10,
      supplier: LOCAL,
      itemRole: "purchase",
      itemType: "material",
      status: "not_bought",
      includedInProject: true,
      visibleToClient: true,
      approved: true,
    };

    const [row] = buildShortPdfTableBody([item], { currency: "AED" }, "en");
    expect(row[5]).toBe(LOCAL);

    const [group] = supplierPurchaseProgress([item]);
    expect(group.supplier).toBe(LOCAL);
    expect(group.totalCount).toBe(1);
  });
});

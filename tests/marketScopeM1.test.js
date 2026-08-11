import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  MARKET_SCOPE_DOMESTIC,
  MARKET_SCOPE_FOREIGN,
  allowedCatalogScopes,
  isMaterialAvailableForProject,
  isValidMarketScope,
  materialCatalogScope,
  normalizeMarketScope,
  projectMarketScope,
} from "../shared/marketScope.js";
import { buildReleaseSnapshotPayload } from "../shared/projectPublishedRelease.js";
import { validXlsx } from "./helpers/spreadsheetFixtures.js";
import { parseExcelBuffer } from "../backend/src/services/excelImport.js";

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "daogreen-m1-domain-"));
const tempDb = path.join(tempRoot, "m1.db");

let db;
let initDb;
let getDbPath;
let loadProject;
let materials;
let projects;
let clientCatalogForProject;
let buildClientProjectFromRelease;

function deleteIfPresent(table) {
  try {
    db.prepare(`DELETE FROM ${table}`).run();
  } catch {
    // Some auxiliary tables are created lazily by their owning service.
  }
}

function itemFor(material, overrides = {}) {
  return {
    id: `it_${material.id}_${Math.random().toString(16).slice(2)}`,
    materialId: material.id,
    module: material.module || "Прочее",
    section: "Прочее",
    name: material.name,
    unit: material.unit,
    category: material.category,
    supplier: material.supplier || "",
    qty: 2,
    price: 123,
    includedInProject: true,
    visibleToClient: true,
    visible: true,
    approved: true,
    enabled: true,
    itemType: "material",
    status: "not_bought",
    ...overrides,
  };
}

beforeAll(async () => {
  process.env.DATABASE_PATH = tempDb;
  vi.resetModules();
  const dbMod = await import("../backend/src/db.js");
  materials = await import("../backend/src/routes/materials.js");
  projects = await import("../backend/src/routes/projects.js");
  ({ clientCatalogForProject } = await import("../backend/src/services/clientCatalog.js"));
  ({ buildClientProjectFromRelease } = await import("../backend/src/services/publishedReleaseService.js"));
  db = dbMod.db;
  initDb = dbMod.initDb;
  getDbPath = dbMod.getDbPath;
  loadProject = dbMod.loadProject;
  initDb();
});

beforeEach(() => {
  for (const table of [
    "project_activity",
    "frame_drawings",
    "spec_versions",
    "project_items",
    "projects",
    "material_translations",
    "material_price_history",
    "files",
    "materials",
  ]) deleteIfPresent(table);
});

afterAll(() => {
  try { db.close(); } catch { /* already closed */ }
  delete process.env.DATABASE_PATH;
  vi.resetModules();
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Windows may retain a SQLite handle briefly after the worker exits.
  }
});

describe("M1 market/catalog scope helper", () => {
  it("exports only the canonical enum and validates writes strictly", () => {
    expect(MARKET_SCOPE_DOMESTIC).toBe("domestic");
    expect(MARKET_SCOPE_FOREIGN).toBe("foreign");
    expect(isValidMarketScope("domestic")).toBe(true);
    expect(isValidMarketScope("foreign")).toBe(true);
    for (const value of ["", "uae", "dubai", "international", "RU", "FOREIGN", null, undefined]) {
      expect(isValidMarketScope(value)).toBe(false);
    }
  });

  it("locks the required normalization and availability truth table", () => {
    expect(normalizeMarketScope("foreign")).toBe("foreign");
    expect(normalizeMarketScope("FOREIGN")).toBe("domestic");
    expect(projectMarketScope({ manualParams: { marketScope: "foreign" } })).toBe("foreign");
    expect(materialCatalogScope({ catalog_scope: "foreign" })).toBe("foreign");
    expect(allowedCatalogScopes({ marketScope: "domestic" })).toEqual(["domestic"]);
    expect(allowedCatalogScopes({ marketScope: "foreign" })).toEqual(["domestic", "foreign"]);

    expect(isMaterialAvailableForProject({}, {})).toBe(true);
    expect(isMaterialAvailableForProject({ catalogScope: "domestic" }, { marketScope: "domestic" })).toBe(true);
    expect(isMaterialAvailableForProject({ catalogScope: "foreign" }, { marketScope: "domestic" })).toBe(false);
    expect(isMaterialAvailableForProject({ catalogScope: "domestic" }, { marketScope: "foreign" })).toBe(true);
    expect(isMaterialAvailableForProject({ catalogScope: "foreign" }, { marketScope: "foreign" })).toBe(true);
    expect(isMaterialAvailableForProject({ catalogScope: "foreign" }, { marketScope: "unknown" })).toBe(false);
    expect(isMaterialAvailableForProject({ catalogScope: "unknown" }, { marketScope: "foreign" })).toBe(true);
  });
});

describe("M1 schema and fresh DB", () => {
  it("uses an isolated absolutely fresh database with exact additive columns", () => {
    expect(getDbPath()).toBe(tempDb);
    const projectColumn = db.prepare("PRAGMA table_info(projects)").all().find((c) => c.name === "market_scope");
    const materialColumn = db.prepare("PRAGMA table_info(materials)").all().find((c) => c.name === "catalog_scope");
    expect(projectColumn).toMatchObject({ type: "TEXT", notnull: 1, dflt_value: "'domestic'" });
    expect(materialColumn).toMatchObject({ type: "TEXT", notnull: 1, dflt_value: "'domestic'" });
    const itemColumns = db.prepare("PRAGMA table_info(project_items)").all().map((c) => c.name);
    expect(itemColumns).not.toContain("market_scope");
    expect(itemColumns).not.toContain("catalog_scope");
    const schema = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name IN ('projects','materials') ORDER BY name").all().map((r) => r.sql).join("\n");
    expect(schema).not.toMatch(/CHECK\s*\(\s*(market_scope|catalog_scope)/i);
    const indexes = db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map((r) => r.name);
    expect(indexes.some((name) => /market_scope|catalog_scope/.test(name))).toBe(false);
  });

  it("is stable across ten repeated init passes without business-row changes", () => {
    const material = materials.createMaterial({ id: "m_idem", name: "Idempotent", defaultQty: 1 });
    projects.createProject({ projectId: undefined, name: "Idempotent", items: [itemFor(material)] });
    const before = {
      projects: db.prepare("SELECT * FROM projects ORDER BY id").all(),
      materials: db.prepare("SELECT * FROM materials ORDER BY id").all(),
      items: db.prepare("SELECT * FROM project_items ORDER BY id").all(),
    };
    for (let i = 0; i < 10; i += 1) initDb();
    expect(db.prepare("SELECT * FROM projects ORDER BY id").all()).toEqual(before.projects);
    expect(db.prepare("SELECT * FROM materials ORDER BY id").all()).toEqual(before.materials);
    expect(db.prepare("SELECT * FROM project_items ORDER BY id").all()).toEqual(before.items);
    expect(db.prepare("PRAGMA table_info(projects)").all().filter((c) => c.name === "market_scope")).toHaveLength(1);
    expect(db.prepare("PRAGMA table_info(materials)").all().filter((c) => c.name === "catalog_scope")).toHaveLength(1);
  });
});

describe("M1 project persistence", () => {
  it("persists missing/domestic/foreign and rejects malformed or snake_case writes", () => {
    const defaulted = projects.createProject({ name: "Default", items: [], manualParams: { marketScope: "foreign" } });
    const domestic = projects.createProject({ name: "Domestic", marketScope: "domestic", items: [] });
    const foreign = projects.createProject({ name: "Foreign", marketScope: "foreign", items: [] });
    expect(defaulted.marketScope).toBe("domestic");
    expect(domestic.marketScope).toBe("domestic");
    expect(foreign.marketScope).toBe("foreign");
    expect(loadProject(foreign.id).marketScope).toBe("foreign");
    for (const marketScope of ["uae", "dubai", "international", "RU", "FOREIGN", ""]) {
      expect(() => projects.createProject({ name: "Bad", marketScope, items: [] })).toThrowError(
        expect.objectContaining({ code: "PROJECT_MARKET_SCOPE_INVALID" }),
      );
    }
    expect(() => projects.createProject({ name: "Snake", market_scope: "foreign", items: [] })).toThrowError(
      expect.objectContaining({ code: "PROJECT_MARKET_SCOPE_FIELD_INVALID" }),
    );
  });

  it("updates both directions and preserves scope on unrelated writes", () => {
    const created = projects.createProject({ name: "Scope update", marketScope: "domestic", items: [] });
    const foreign = projects.updateProject(created.id, { expectedRevision: created.revision, marketScope: "foreign" });
    expect(foreign.marketScope).toBe("foreign");
    const renamed = projects.updateProject(created.id, { expectedRevision: foreign.revision, name: "Renamed" });
    expect(renamed).toMatchObject({ name: "Renamed", marketScope: "foreign" });
    const domestic = projects.updateProject(created.id, { expectedRevision: renamed.revision, marketScope: "domestic" });
    expect(domestic.marketScope).toBe("domestic");
    for (const marketScope of ["uae", "FOREIGN", ""]) {
      expect(() => projects.updateProject(created.id, { expectedRevision: domestic.revision, marketScope })).toThrowError(
        expect.objectContaining({ code: "PROJECT_MARKET_SCOPE_INVALID" }),
      );
    }
    expect(() => projects.updateProject(created.id, { expectedRevision: domestic.revision, market_scope: "foreign" })).toThrowError(
      expect.objectContaining({ code: "PROJECT_MARKET_SCOPE_FIELD_INVALID" }),
    );
  });

  it("keeps scope independent from currency and client language", () => {
    const foreignRubleRussian = projects.createProject({
      name: "Foreign RUB ru",
      marketScope: "foreign",
      currencyCode: "RUB",
      manualParams: { clientLanguage: "ru" },
      items: [],
    });
    const domesticAedEnglish = projects.createProject({
      name: "Domestic AED en",
      marketScope: "domestic",
      currencyCode: "AED",
      manualParams: { clientLanguage: "en" },
      items: [],
    });
    expect(foreignRubleRussian).toMatchObject({ marketScope: "foreign", currencyCode: "RUB" });
    expect(foreignRubleRussian.manualParams.clientLanguage).toBe("ru");
    expect(domesticAedEnglish).toMatchObject({ marketScope: "domestic", currencyCode: "AED" });
    expect(domesticAedEnglish.manualParams.clientLanguage).toBe("en");
  });

  it("clones domestic, foreign and defaulted legacy sources without filtering items", () => {
    const foreignMaterial = materials.createMaterial({
      id: "m_clone_foreign",
      name: "Foreign clone material",
      catalogScope: "foreign",
      defaultQty: 1,
    });
    const source = projects.createProject({
      name: "Foreign source",
      marketScope: "foreign",
      items: [itemFor(foreignMaterial, { id: "it_foreign_source", qty: 7, price: 987 })],
    });
    const foreignClone = projects.duplicateProject(source.id, { name: "Foreign clone", mode: "copy_as_is" });
    expect(foreignClone.marketScope).toBe("foreign");
    expect(loadProject(foreignClone.id).marketScope).toBe("foreign");
    expect(foreignClone.items).toHaveLength(1);
    expect(foreignClone.items[0]).toMatchObject({ materialId: foreignMaterial.id, qty: 7, price: 987 });
    expect(foreignClone.items[0]).not.toHaveProperty("catalogScope");

    const domestic = projects.createProject({ name: "Domestic source", marketScope: "domestic", items: [] });
    expect(projects.duplicateProject(domestic.id, { name: "Domestic clone" }).marketScope).toBe("domestic");
    const legacy = projects.createProject({ name: "Legacy source", items: [] });
    expect(projects.duplicateProject(legacy.id, { name: "Legacy clone" }).marketScope).toBe("domestic");
  });

  it("normalizes a malformed legacy DB value on read without mutating it", () => {
    const created = projects.createProject({ name: "Malformed", items: [] });
    db.prepare("UPDATE projects SET market_scope='international' WHERE id=?").run(created.id);
    expect(loadProject(created.id).marketScope).toBe("domestic");
    expect(db.prepare("SELECT market_scope FROM projects WHERE id=?").get(created.id).market_scope).toBe("international");
  });
});

describe("M1 material persistence and non-filtering", () => {
  it("persists missing/domestic/foreign, returns the field, and rejects invalid writes", () => {
    const defaulted = materials.createMaterial({ id: "m_default", name: "Default", defaultQty: 1 });
    const domestic = materials.createMaterial({ id: "m_domestic", name: "Domestic", catalogScope: "domestic", defaultQty: 1 });
    const foreign = materials.createMaterial({ id: "m_foreign", name: "Foreign", catalogScope: "foreign", defaultQty: 1 });
    expect(defaulted.catalogScope).toBe("domestic");
    expect(domestic.catalogScope).toBe("domestic");
    expect(foreign.catalogScope).toBe("foreign");
    expect(materials.getMaterial(foreign.id).catalogScope).toBe("foreign");
    expect(materials.listMaterials().map((m) => m.id)).toEqual(expect.arrayContaining([defaulted.id, domestic.id, foreign.id]));
    for (const catalogScope of ["uae", "dubai", "international", "RU", "FOREIGN", ""]) {
      expect(() => materials.createMaterial({ name: "Bad", catalogScope, defaultQty: 1 })).toThrowError(
        expect.objectContaining({ code: "MATERIAL_CATALOG_SCOPE_INVALID" }),
      );
    }
    expect(() => materials.createMaterial({ name: "Snake", catalog_scope: "foreign", defaultQty: 1 })).toThrowError(
      expect.objectContaining({ code: "MATERIAL_CATALOG_SCOPE_FIELD_INVALID" }),
    );
  });

  it("updates both directions, preserves unrelated fields, and does not touch project_items", () => {
    const material = materials.createMaterial({
      id: "m_item_scope",
      name: "Scoped material",
      catalogScope: "domestic",
      supplier: "Existing supplier",
      basePrice: 456,
      defaultQty: 1,
    });
    const project = projects.createProject({ name: "Existing item", items: [itemFor(material, { id: "it_scope" })] });
    const itemBefore = db.prepare("SELECT * FROM project_items WHERE id='it_scope'").get();
    const foreign = materials.updateMaterial(material.id, { catalogScope: "foreign" });
    expect(foreign).toMatchObject({ catalogScope: "foreign", supplier: "Existing supplier", basePrice: 456 });
    expect(db.prepare("SELECT * FROM project_items WHERE id='it_scope'").get()).toEqual(itemBefore);
    expect(loadProject(project.id).items).toHaveLength(1);
    const renamed = materials.updateMaterial(material.id, { name: "Renamed material" });
    expect(renamed.catalogScope).toBe("foreign");
    expect(materials.updateMaterial(material.id, { catalogScope: "domestic" }).catalogScope).toBe("domestic");
    expect(() => materials.updateMaterial(material.id, { catalogScope: "FOREIGN" })).toThrowError(
      expect.objectContaining({ code: "MATERIAL_CATALOG_SCOPE_INVALID" }),
    );
    expect(() => materials.updateMaterial(material.id, { catalog_scope: "foreign" })).toThrowError(
      expect.objectContaining({ code: "MATERIAL_CATALOG_SCOPE_FIELD_INVALID" }),
    );
  });

  it("normalizes a malformed legacy material value on read without mutating it", () => {
    const material = materials.createMaterial({ id: "m_malformed", name: "Malformed", defaultQty: 1 });
    db.prepare("UPDATE materials SET catalog_scope='international' WHERE id=?").run(material.id);
    expect(materials.getMaterial(material.id).catalogScope).toBe("domestic");
    expect(db.prepare("SELECT catalog_scope FROM materials WHERE id=?").get(material.id).catalog_scope).toBe("international");
  });

  it("defaults existing Excel import rows to domestic without adding a column", () => {
    const parsed = parseExcelBuffer(validXlsx());
    expect(parsed.materials.length).toBeGreaterThan(0);
    expect(parsed.materials.every((m) => !("catalogScope" in m) && !("catalog_scope" in m))).toBe(true);
    materials.bulkUpsertMaterials(parsed.materials, "merge");
    expect(materials.listMaterials()).toHaveLength(parsed.materials.length);
    expect(materials.listMaterials().every((m) => m.catalogScope === "domestic")).toBe(true);
  });

  it("keeps clientCatalogForProject behavior and strict public allowlists unchanged", () => {
    const material = materials.createMaterial({
      id: "m_public_foreign",
      name: "Foreign but still resolvable in M1",
      catalogScope: "foreign",
      defaultQty: 1,
    });
    const initiallyForeign = projects.createProject({
      name: "Domestic with existing foreign item",
      marketScope: "foreign",
      items: [itemFor(material, { id: "it_public_foreign" })],
    });
    const project = projects.updateProject(initiallyForeign.id, {
      expectedRevision: initiallyForeign.revision,
      marketScope: "domestic",
    });
    const catalog = clientCatalogForProject(project);
    expect(catalog.materials).toEqual([
      { id: material.id, name: material.name, subcategory: material.subcategory, category: material.category },
    ]);
    expect(catalog.materials[0]).not.toHaveProperty("catalogScope");

    const payload = buildReleaseSnapshotPayload(project);
    const clientDto = buildClientProjectFromRelease(project, payload, { overlayLive: false });
    const publicJson = JSON.stringify({ payload, clientDto });
    expect(publicJson).not.toContain("marketScope");
    expect(publicJson).not.toContain("catalogScope");
    expect(clientDto.items[0]).not.toHaveProperty("catalogScope");
  });
});

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const sourceDb = String(process.env.M2_PRODUCTION_COPY_PATH || "").trim();
const productionCopyDescribe = sourceDb ? describe : describe.skip;

let tempRoot;
let db;
let loadProject;
let projects;
let materials;
let refreshFrameBomProject;
let buildReleaseSnapshotPayload;
let buildClientProjectFromRelease;
let projectTotals;
let buildClientWorkbook;
let writeClientWorkbookArray;
let buildShortPdfTableBody;
let originalProjectIds;
let originalMaterialIds;
let originalSnapshots;

function digest(rows) {
  return crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

function placeholders(values) {
  return values.map(() => "?").join(",");
}

function snapshotOriginalRows() {
  const projectParams = [...originalProjectIds];
  const materialParams = [...originalMaterialIds];
  return {
    projects: digest(db.prepare(
      `SELECT * FROM projects WHERE id IN (${placeholders(projectParams)}) ORDER BY id`,
    ).all(...projectParams)),
    materials: digest(db.prepare(
      `SELECT * FROM materials WHERE id IN (${placeholders(materialParams)}) ORDER BY id`,
    ).all(...materialParams)),
    items: digest(db.prepare(
      `SELECT * FROM project_items WHERE project_id IN (${placeholders(projectParams)}) ORDER BY id`,
    ).all(...projectParams)),
  };
}

function materialLine(id, material, overrides = {}) {
  return {
    id,
    materialId: material.id,
    name: material.name,
    unit: material.unit || "шт.",
    module: "M2 production-copy proof",
    section: "M2 production-copy proof",
    category: material.category || "Прочее",
    qty: 1,
    price: Number(material.basePrice) || 1,
    supplier: material.supplier || "",
    link: material.link || "",
    photoUrl: material.photoUrl || "",
    itemType: "material",
    includedInProject: true,
    enabled: true,
    visibleToClient: true,
    approved: true,
    status: "not_bought",
    ...overrides,
  };
}

productionCopyDescribe("M2 fresh WAL-safe production-copy proof", () => {
  beforeAll(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "daogreen-m2-production-copy-"));
    const workingDb = path.join(tempRoot, "working.db");
    fs.copyFileSync(sourceDb, workingDb);
    process.env.DATABASE_PATH = workingDb;
    process.env.DB_PATH = workingDb;
    process.env.UPLOAD_ROOT = path.join(tempRoot, "uploads");
    process.env.NODE_ENV = "test";
    vi.resetModules();

    const dbModule = await import("../backend/src/db.js");
    projects = await import("../backend/src/routes/projects.js");
    materials = await import("../backend/src/routes/materials.js");
    ({ refreshFrameBomProject } = await import("../backend/src/services/frameBomRefresh.js"));
    ({ buildReleaseSnapshotPayload } = await import("../shared/projectPublishedRelease.js"));
    ({ buildClientProjectFromRelease } = await import("../backend/src/services/publishedReleaseService.js"));
    ({ projectTotals } = await import("../backend/src/services/buildItems.js"));
    ({ buildClientWorkbook, writeClientWorkbookArray } = await import("../src/lib/clientExcelExport.js"));
    ({ buildShortPdfTableBody } = await import("../src/lib/clientPdfExport.js"));
    const { initActivityLog } = await import("../backend/src/services/activityLog.js");

    db = dbModule.db;
    loadProject = dbModule.loadProject;
    dbModule.initDb();
    initActivityLog();

    originalProjectIds = db.prepare("SELECT id FROM projects ORDER BY id").all().map((row) => row.id);
    originalMaterialIds = db.prepare("SELECT id FROM materials ORDER BY id").all().map((row) => row.id);
    expect(originalProjectIds).toHaveLength(9);
    expect(originalMaterialIds).toHaveLength(179);
    expect(db.prepare("SELECT COUNT(*) AS count FROM project_items").get().count).toBe(1049);
    expect(db.prepare("SELECT DISTINCT market_scope FROM projects").all()).toEqual([{ market_scope: "domestic" }]);
    expect(db.prepare("SELECT DISTINCT catalog_scope FROM materials").all()).toEqual([{ catalog_scope: "domestic" }]);
    originalSnapshots = snapshotOriginalRows();
  });

  afterAll(() => {
    try { db?.close(); } catch { /* already closed */ }
    delete process.env.DATABASE_PATH;
    delete process.env.DB_PATH;
    delete process.env.UPLOAD_ROOT;
    vi.resetModules();
    if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("runs ordinary domestic shadow workflows without changing production-like rows", () => {
    const domesticMaterial = materials.getMaterial(originalMaterialIds[0]);
    const created = projects.createProject({
      name: "M2 domestic workflow shadow",
      marketScope: "domestic",
      items: [materialLine("m2proof_builder", domesticMaterial)],
    }, { projectId: "m2proof_domestic" });

    projects.addItem(created.id, materialLine("m2proof_add", domesticMaterial, { qty: 2 }));
    let current = loadProject(created.id);
    current = projects.updateProject(created.id, {
      expectedRevision: current.revision,
      builderSave: true,
      builderSaveMode: "full",
      items: current.items.map((item) => ({ ...item, qty: item.id === "m2proof_builder" ? 3 : item.qty })),
    });
    expect(current.items.find((item) => item.id === "m2proof_builder").qty).toBe(3);

    projects.saveItemsWithin(created.id, [
      ...current.items,
      materialLine("m2proof_planner", domesticMaterial, { sourceType: "planner", qty: 4 }),
    ], { operation: "planner_production_copy_proof" });
    current = loadProject(created.id);
    expect(current.items.find((item) => item.id === "m2proof_planner").materialId).toBe(domesticMaterial.id);

    const frameResult = refreshFrameBomProject(created.id, {
      expectedRevision: current.revision,
      moduleRackKey: "m2proof:frame-rack",
      stellageId: "frame-rack",
      mode: "full",
      purchaseDraft: [{
        key: "m2proof_frame_line",
        materialId: domesticMaterial.id,
        name: domesticMaterial.name,
        unit: domesticMaterial.unit || "шт.",
        qty: 1,
        price: Number(domesticMaterial.basePrice) || 1,
        supplier: domesticMaterial.supplier || "",
        link: domesticMaterial.link || "",
        photoUrl: domesticMaterial.photoUrl || "",
      }],
    }, { saveItemsWithin: projects.saveItemsWithin });
    expect(frameResult).toBeTruthy();

    const clone = projects.duplicateProject(created.id, { name: "M2 domestic workflow clone", mode: "copy_as_is" });
    expect(clone.items).toHaveLength(loadProject(created.id).items.length);
    const version = projects.createVersion(created.id, "m2-production-copy", { force: true });
    expect(version?.versionNumber).toBeGreaterThan(0);

    current = loadProject(created.id);
    const snapshot = buildReleaseSnapshotPayload(current);
    const clientDto = buildClientProjectFromRelease(current, snapshot, { overlayLive: false });
    expect(JSON.stringify(clientDto)).not.toMatch(/marketScope|catalogScope|market_scope|catalog_scope/);
    expect(projectTotals(current).total).toBeGreaterThan(0);

    const workbook = buildClientWorkbook(current, current.items);
    expect(writeClientWorkbookArray(workbook).byteLength).toBeGreaterThan(1000);
    expect(buildShortPdfTableBody(current.items, current).length).toBeGreaterThan(0);
    expect(snapshotOriginalRows()).toEqual(originalSnapshots);
  });

  it("adds one foreign shadow material/project with 179 vs 180 availability and no original-row mutation", () => {
    const foreignMaterial = materials.createMaterial({
      id: "m2proof_foreign_material",
      name: "M2 foreign shadow material",
      catalogScope: "foreign",
      unit: "шт.",
      basePrice: 10,
      defaultQty: 1,
    });
    const foreignProject = projects.createProject({
      name: "M2 foreign shadow project",
      marketScope: "foreign",
      items: [],
    }, { projectId: "m2proof_foreign" });
    const productionLikeDomestic = loadProject(originalProjectIds[0]);

    const domesticAvailable = projects.listMaterialsForProject(productionLikeDomestic);
    const foreignAvailable = projects.listMaterialsForProject(foreignProject);
    expect(domesticAvailable).toHaveLength(179);
    expect(domesticAvailable.some((material) => material.id === foreignMaterial.id)).toBe(false);
    expect(foreignAvailable).toHaveLength(180);
    expect(foreignAvailable.some((material) => material.id === foreignMaterial.id)).toBe(true);
    expect(materials.listMaterials()).toHaveLength(180);
    expect(snapshotOriginalRows()).toEqual(originalSnapshots);
  });
});

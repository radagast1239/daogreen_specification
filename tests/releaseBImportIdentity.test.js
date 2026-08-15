/**
 * Release B — N-03 (cross-project logical identity on import) + N-04 (Frame ownership rebind).
 *
 * Runs against the real production functions (importToProject / applySectionTemplate /
 * duplicateProject / refreshFrameBomProject) on a disposable SQLite file.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const express = require("../backend/node_modules/express");

const testId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const tempDir = path.join(os.tmpdir(), `daogreen-release-b-import-${testId}`);
const tempDbPath = path.join(tempDir, "release-b-import.db");

const SOURCE_ID = "p_source";
const TARGET_ID = "p_target";
const SOURCE_DRAWING_ID = "fd_source";
const TARGET_DRAWING_ID = "fd_target";
const RACK_A = "mod_seedling:st_a";
const SECTION = "Раздел A";

let db;
let loadProject;
let importToProject;
let previewImportToProject;
let applySectionTemplate;
let saveSectionAsTemplate;
let duplicateProject;
let saveItemsAppend;
let saveItemsWithin;
let refreshFrameBomProject;
let isFrameBomLine;
let resolveFrameBomItemBomKey;
let resolveFrameBomItemModuleRackKey;
let server;
let baseUrl;

async function request(method, urlPath, body) {
  const response = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

function seedMaterial(id, name = id) {
  db.prepare(`
    INSERT INTO materials (
      id, name, unit, category, base_price, module, supplier, link, photo_url
    ) VALUES (?, ?, 'шт.', 'Каркас и крепёж', 10, 'general',
              'ООО Поставщик', 'https://example.test/item', 'https://example.test/item.jpg')
  `).run(id, name);
}

function seedProject(id, name = id) {
  db.prepare(`
    INSERT INTO projects (
      id, name, client_token, city, status, manual_params, revision,
      selected_modules, stellage_configs
    ) VALUES (?, ?, ?, 'Москва', 'draft', '{}', 1, '[]', '[]')
  `).run(id, name, `token-${id}`);
}

function seedDrawing(drawingId, projectId) {
  db.prepare(`
    INSERT INTO frame_drawings (
      id, project_id, title, pdf_url, pdf_filename, is_client_visible,
      module_rack_key, frame_config_json
    ) VALUES (?, ?, 'Drawing', '/uploads/d.pdf', 'd.pdf', 1, ?, '{}')
  `).run(drawingId, projectId, RACK_A);
}

function catalogItem({
  id,
  materialId = "m1",
  name = "Каталожная позиция",
  module = SECTION,
  qty = 2,
  price = 100,
  clientSection = "",
  clientSubsection = "",
  source = "",
  purchaseKey = "",
  extra = {},
} = {}) {
  return {
    id,
    materialId,
    name,
    unit: "шт.",
    qty,
    price,
    module,
    section: module,
    category: "Каркас и крепёж",
    supplier: "ООО Поставщик",
    link: "https://example.test/item",
    photoUrl: "https://example.test/item.jpg",
    clientSection,
    clientSubsection,
    purchaseKey,
    source,
    sourceType: source,
    includedInProject: true,
    visibleToClient: true,
    visible: true,
    approved: true,
    enabled: true,
    itemType: "material",
    itemRole: "purchase",
    status: "not_bought",
    actualPrice: null,
    clientComment: "",
    sortOrder: 0,
    ...extra,
  };
}

function frameItem({
  id,
  projectId = SOURCE_ID,
  drawingId = SOURCE_DRAWING_ID,
  rackKey = RACK_A,
  bomKey = "bolt_m6x20",
  materialId = "m1",
  qty = 4,
} = {}) {
  const safeRack = rackKey.replace(/[^a-zA-Z0-9:_-]/g, "_");
  return {
    id: id || `it_fbom_${projectId}_${safeRack}_${bomKey}`,
    materialId,
    name: `Frame ${bomKey}`,
    unit: "шт.",
    qty,
    price: 10,
    module: rackKey,
    section: rackKey,
    category: "Каркас и крепёж",
    supplier: "ООО Поставщик",
    link: "https://example.test/item",
    photoUrl: "https://example.test/item.jpg",
    source: "frame_bom",
    sourceType: "frame_bom",
    sourceKey: `frame_bom:${drawingId}:${rackKey}:${bomKey}`,
    sourceObjectIds: {
      frameDrawingId: drawingId,
      drawingId,
      moduleRackKey: rackKey,
      stellageId: rackKey.split(":").at(-1),
      bomKey,
      projectId,
    },
    includedInProject: true,
    visibleToClient: true,
    visible: true,
    approved: true,
    enabled: true,
    itemType: "material",
    itemRole: "purchase",
    status: "not_bought",
    actualPrice: null,
    clientComment: "",
    sortOrder: 1,
  };
}

function addItems(projectId, items) {
  saveItemsAppend(projectId, items, {
    project: loadProject(projectId),
    operation: "test_seed",
    // Сид повторяет строки, прочитанные сервером, — сохраняем materialOverridden.
    preserveServerOwnedOverrides: true,
  });
}

function targetItems() {
  return loadProject(TARGET_ID).items;
}

function importSelected(itemIds, { skipExisting = true, targetModule = "" } = {}) {
  return importToProject(TARGET_ID, {
    sourceProjectId: SOURCE_ID,
    kind: "selected",
    itemIds,
    skipExisting,
    targetModule,
  });
}

function projectHash(projectId) {
  const rows = db
    .prepare("SELECT * FROM project_items WHERE project_id = ? ORDER BY id")
    .all(projectId);
  return crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

function projectStateHash(projectId) {
  const project = db.prepare("SELECT * FROM projects WHERE id = ?").get(projectId);
  const items = db.prepare("SELECT * FROM project_items WHERE project_id = ? ORDER BY id").all(projectId);
  return crypto.createHash("sha256").update(JSON.stringify({ project, items })).digest("hex");
}

function qtySum(items) {
  return items.reduce((sum, it) => sum + Number(it.qty || 0), 0);
}

beforeAll(async () => {
  fs.mkdirSync(tempDir, { recursive: true });
  process.env.DATABASE_PATH = tempDbPath;
  process.env.DB_PATH = tempDbPath;
  process.env.NODE_ENV = "test";
  vi.resetModules();

  const dbMod = await import("../backend/src/db.js");
  const projectsMod = await import("../backend/src/routes/projects.js");
  const refreshMod = await import("../backend/src/services/frameBomRefresh.js");
  const frameMod = await import("../shared/frameBomProjectItems.js");
  const activityMod = await import("../backend/src/services/activityLog.js");

  db = dbMod.db;
  loadProject = dbMod.loadProject;
  importToProject = projectsMod.importToProject;
  previewImportToProject = projectsMod.previewImportToProject;
  applySectionTemplate = projectsMod.applySectionTemplate;
  saveSectionAsTemplate = projectsMod.saveSectionAsTemplate;
  duplicateProject = projectsMod.duplicateProject;
  saveItemsAppend = projectsMod.saveItemsAppend;
  saveItemsWithin = projectsMod.saveItemsWithin;
  refreshFrameBomProject = refreshMod.refreshFrameBomProject;
  isFrameBomLine = frameMod.isFrameBomLine;
  resolveFrameBomItemBomKey = frameMod.resolveFrameBomItemBomKey;
  resolveFrameBomItemModuleRackKey = frameMod.resolveFrameBomItemModuleRackKey;
  dbMod.initDb();
  activityMod.initActivityLog();

  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use("/api/projects", projectsMod.default);
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
  db.prepare("DELETE FROM project_activity").run();
  db.prepare("DELETE FROM project_items").run();
  db.prepare("DELETE FROM frame_drawings").run();
  db.prepare("DELETE FROM spec_versions").run();
  db.prepare("DELETE FROM spec_presets").run();
  db.prepare("DELETE FROM projects").run();
  db.prepare("DELETE FROM materials").run();
  seedMaterial("m1", "Болт");
  seedMaterial("m2", "Гайка");
  seedProject(SOURCE_ID, "Источник");
  seedProject(TARGET_ID, "Цель");
  seedDrawing(SOURCE_DRAWING_ID, SOURCE_ID);
  seedDrawing(TARGET_DRAWING_ID, TARGET_ID);
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  try {
    db?.close();
  } catch {
    /* disposable db */
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("Release B — N-03 cross-project import identity", () => {
  it("1. imports one logical catalog row into exactly one target row", () => {
    addItems(SOURCE_ID, [catalogItem({ id: "s1" })]);

    const res = importSelected(["s1"]);

    expect(res.added).toHaveLength(1);
    expect(targetItems()).toHaveLength(1);
    expect(qtySum(targetItems())).toBe(2);
    // Physical id is regenerated — source and target ids can never be equal.
    expect(targetItems()[0].id).not.toBe("s1");
  });

  it("2. repeated import with skipExisting keeps one row and does not accumulate qty", () => {
    addItems(SOURCE_ID, [catalogItem({ id: "s1" })]);
    importSelected(["s1"]);

    const preview = previewImportToProject(TARGET_ID, {
      sourceProjectId: SOURCE_ID,
      kind: "selected",
      itemIds: ["s1"],
    });
    expect(preview.counts.alreadyExists).toBe(1);
    expect(preview.counts.added).toBe(0);

    const second = importSelected(["s1"]);
    expect(second.added).toHaveLength(0);
    expect(targetItems()).toHaveLength(1);
    expect(qtySum(targetItems())).toBe(2);
  });

  it("3. third identical import still leaves one row with unchanged qty", () => {
    addItems(SOURCE_ID, [catalogItem({ id: "s1" })]);
    importSelected(["s1"]);
    importSelected(["s1"]);
    importSelected(["s1"]);

    expect(targetItems()).toHaveLength(1);
    expect(qtySum(targetItems())).toBe(2);
  });

  it("4. matches logically even though source and target physical ids differ", () => {
    addItems(SOURCE_ID, [catalogItem({ id: "s1" })]);
    addItems(TARGET_ID, [catalogItem({ id: "t_existing" })]);

    const res = importSelected(["s1"]);

    expect(res.added).toHaveLength(0);
    expect(targetItems().map((it) => it.id)).toEqual(["t_existing"]);
  });

  it("5. same material in a different section stays distinct", () => {
    addItems(SOURCE_ID, [catalogItem({ id: "s1", module: "Раздел B" })]);
    addItems(TARGET_ID, [catalogItem({ id: "t1", module: SECTION })]);

    const res = importSelected(["s1"]);

    expect(res.added).toHaveLength(1);
    expect(targetItems()).toHaveLength(2);
  });

  it("6. same material with a different clientSubsection stays distinct", () => {
    addItems(SOURCE_ID, [catalogItem({ id: "s1", clientSubsection: "Полки" })]);
    addItems(TARGET_ID, [catalogItem({ id: "t1", clientSubsection: "Крепёж" })]);

    const res = importSelected(["s1"]);

    expect(res.added).toHaveLength(1);
    expect(targetItems()).toHaveLength(2);
  });

  it("7. manual row and catalog lookalike remain distinct", () => {
    addItems(SOURCE_ID, [catalogItem({ id: "s1", source: "" })]);
    addItems(TARGET_ID, [catalogItem({ id: "t_manual", source: "manual" })]);

    const res = importSelected(["s1"]);

    expect(res.added).toHaveLength(1);
    expect(targetItems()).toHaveLength(2);
  });

  it("8. different materialId with the same name remains distinct", () => {
    addItems(SOURCE_ID, [catalogItem({ id: "s1", materialId: "m2", name: "Общее имя" })]);
    addItems(TARGET_ID, [catalogItem({ id: "t1", materialId: "m1", name: "Общее имя" })]);

    const res = importSelected(["s1"]);

    expect(res.added).toHaveLength(1);
    expect(targetItems()).toHaveLength(2);
  });

  it("9. skipped import does not rewrite an existing overridden target row", () => {
    addItems(SOURCE_ID, [
      catalogItem({ id: "s1", qty: 2, price: 100, clientSubsection: "Крепёж" }),
    ]);
    addItems(TARGET_ID, [
      catalogItem({
        id: "t1",
        qty: 7,
        price: 999,
        // clientSection принадлежит целевому проекту — импорт его не переписывает
        clientSection: "Каркас",
        clientSubsection: "Крепёж",
        extra: {
          materialOverridden: true,
          nameOverridden: true,
          status: "bought",
          actualPrice: 555,
          clientComment: "куплено дешевле",
        },
      }),
    ]);
    const before = targetItems()[0];

    importSelected(["s1"]);
    importSelected(["s1"]);

    const after = targetItems();
    expect(after).toHaveLength(1);
    expect(after[0].id).toBe("t1");
    expect(after[0].qty).toBe(before.qty);
    expect(after[0].price).toBe(before.price);
    expect(after[0].actualPrice).toBe(555);
    expect(after[0].status).toBe("bought");
    expect(after[0].clientComment).toBe("куплено дешевле");
    expect(after[0].clientSection).toBe("Каркас");
    expect(after[0].clientSubsection).toBe("Крепёж");
    expect(after[0].materialOverridden).toBe(true);
  });

  it("10. two legitimate duplicate rows in the target survive a skipped import", () => {
    addItems(SOURCE_ID, [catalogItem({ id: "s1", qty: 2 })]);
    addItems(TARGET_ID, [
      catalogItem({ id: "t_dup_1", qty: 2 }),
      catalogItem({ id: "t_dup_2", qty: 3 }),
    ]);

    const res = importSelected(["s1"]);

    expect(res.added).toHaveLength(0);
    const after = targetItems();
    expect(after.map((it) => it.id).sort()).toEqual(["t_dup_1", "t_dup_2"]);
    expect(after.find((it) => it.id === "t_dup_1").qty).toBe(2);
    expect(after.find((it) => it.id === "t_dup_2").qty).toBe(3);
  });

  it("11. repeated Frame BOM import stays at one row without a UNIQUE failure", () => {
    addItems(SOURCE_ID, [frameItem({})]);

    importSelected([`it_fbom_${SOURCE_ID}_${RACK_A.replace(/[^a-zA-Z0-9:_-]/g, "_")}_bolt_m6x20`]);
    const sourceItemId = loadProject(SOURCE_ID).items[0].id;

    const firstFrames = targetItems().filter(isFrameBomLine);
    expect(firstFrames).toHaveLength(1);

    // skipExisting должен узнать уже перепривязанную строку по rack+bomKey,
    // а не по чертёж-зависимому sourceKey источника.
    const preview = previewImportToProject(TARGET_ID, {
      sourceProjectId: SOURCE_ID,
      kind: "selected",
      itemIds: [sourceItemId],
    });
    expect(preview.counts.alreadyExists).toBe(1);
    expect(preview.counts.added).toBe(0);

    let second;
    let third;
    expect(() => { second = importSelected([sourceItemId]); }).not.toThrow();
    expect(() => { third = importSelected([sourceItemId]); }).not.toThrow();
    expect(second.added).toHaveLength(0);
    expect(third.added).toHaveLength(0);

    const frames = targetItems().filter(isFrameBomLine);
    expect(frames).toHaveLength(1);
    expect(frames[0].id).toBe(firstFrames[0].id);
    expect(Number(frames[0].qty)).toBe(4);
  });

  it("12. within one batch two identical logical rows are both imported", () => {
    addItems(SOURCE_ID, [
      catalogItem({ id: "s1", qty: 2 }),
      catalogItem({ id: "s2", qty: 3 }),
    ]);

    const res = importSelected(["s1", "s2"]);

    expect(res.added).toHaveLength(2);
    expect(targetItems()).toHaveLength(2);
  });

  it("13. targetModule projection is used for the existence check", () => {
    addItems(SOURCE_ID, [catalogItem({ id: "s1", module: "Раздел B" })]);

    importToProject(TARGET_ID, {
      sourceProjectId: SOURCE_ID,
      kind: "selected",
      itemIds: ["s1"],
      targetModule: SECTION,
    });
    expect(targetItems()).toHaveLength(1);
    expect(targetItems()[0].module).toBe(SECTION);

    importToProject(TARGET_ID, {
      sourceProjectId: SOURCE_ID,
      kind: "selected",
      itemIds: ["s1"],
      targetModule: SECTION,
    });
    expect(targetItems()).toHaveLength(1);
  });

  it("14. existing Frame with skipExisting=false returns an explicit atomic 409", async () => {
    addItems(SOURCE_ID, [frameItem({})]);
    const sourceItemId = loadProject(SOURCE_ID).items[0].id;
    importSelected([sourceItemId]);
    db.prepare("UPDATE project_items SET qty = 7, price = 77 WHERE project_id = ? AND id = ?")
      .run(SOURCE_ID, sourceItemId);
    const targetBefore = projectStateHash(TARGET_ID);
    const sourceBefore = projectStateHash(SOURCE_ID);

    const response = await request("POST", `/api/projects/${TARGET_ID}/import-from-project`, {
      expectedRevision: loadProject(TARGET_ID).revision,
      sourceProjectId: SOURCE_ID,
      kind: "selected",
      itemIds: [sourceItemId],
      skipExisting: false,
    });

    expect(response).toMatchObject({
      status: 409,
      body: {
        code: "FRAME_BOM_IMPORT_CONFLICT",
        collisionCount: 1,
        operationApplied: false,
      },
    });
    expect(projectStateHash(TARGET_ID)).toBe(targetBefore);
    expect(projectStateHash(SOURCE_ID)).toBe(sourceBefore);
    expect(targetItems()).toHaveLength(1);
    expect(targetItems()[0]).toMatchObject({ qty: 4, price: 10 });
  });

  it("15. mixed ordinary + colliding Frame skipExisting=false is fully atomic", async () => {
    addItems(SOURCE_ID, [frameItem({}), catalogItem({ id: "s_new", materialId: "m2" })]);
    const sourceFrameId = loadProject(SOURCE_ID).items.find(isFrameBomLine).id;
    importSelected([sourceFrameId]);
    const before = projectStateHash(TARGET_ID);

    const response = await request("POST", `/api/projects/${TARGET_ID}/import-from-project`, {
      expectedRevision: loadProject(TARGET_ID).revision,
      sourceProjectId: SOURCE_ID,
      kind: "selected",
      itemIds: ["s_new", sourceFrameId],
      skipExisting: false,
    });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      code: "FRAME_BOM_IMPORT_CONFLICT",
      collisionCount: 1,
      operationApplied: false,
    });
    expect(projectStateHash(TARGET_ID)).toBe(before);
    expect(targetItems().some((item) => item.materialId === "m2")).toBe(false);
  });

  it("16. skipExisting=false ordinary duplicate behavior remains append-only", () => {
    addItems(SOURCE_ID, [catalogItem({ id: "s1" })]);
    addItems(TARGET_ID, [catalogItem({ id: "t1" })]);

    const result = importSelected(["s1"], { skipExisting: false });

    expect(result.added).toHaveLength(1);
    expect(targetItems()).toHaveLength(2);
  });

  it("17. Frame identities with a different rack or bomKey do not conflict", () => {
    addItems(SOURCE_ID, [
      frameItem({ id: "source_a", rackKey: RACK_A, bomKey: "bolt_m6x20" }),
      frameItem({ id: "source_b", rackKey: "mod_seedling:st_b", bomKey: "bolt_m6x20" }),
      frameItem({ id: "source_c", rackKey: RACK_A, bomKey: "bolt_m8x20" }),
    ]);

    importSelected(["source_a"]);
    const result = importSelected(["source_b", "source_c"], { skipExisting: false });

    expect(result.added).toHaveLength(2);
    expect(targetItems().filter(isFrameBomLine)).toHaveLength(3);
  });
});

describe("Release B — N-04 Frame ownership rebind", () => {
  function assertReboundToTarget(row, { bomKey = "bolt_m6x20", rackKey = RACK_A } = {}) {
    const safeRack = rackKey.replace(/[^a-zA-Z0-9:_-]/g, "_");
    expect(row.id).toBe(`it_fbom_${TARGET_ID}_${safeRack}_${bomKey}`);
    expect(row.sourceKey).toBe(`frame_bom:unsaved:${rackKey}:${bomKey}`);
    expect(row.sourceObjectIds.projectId).toBe(TARGET_ID);
    expect(row.sourceObjectIds.drawingId).toBe("");
    expect(row.sourceObjectIds.frameDrawingId).toBe("");
    expect(resolveFrameBomItemModuleRackKey(row)).toBe(rackKey);
    expect(resolveFrameBomItemBomKey(row)).toBe(bomKey);
  }

  it("1. full clone control — duplicateProject still rebinds Frame rows", () => {
    addItems(SOURCE_ID, [frameItem({})]);

    const clone = duplicateProject(SOURCE_ID, {});
    const cloneRows = loadProject(clone.id).items.filter(isFrameBomLine);

    expect(cloneRows).toHaveLength(1);
    const safeRack = RACK_A.replace(/[^a-zA-Z0-9:_-]/g, "_");
    expect(cloneRows[0].id).toBe(`it_fbom_${clone.id}_${safeRack}_bolt_m6x20`);
    expect(cloneRows[0].sourceKey).toBe(`frame_bom:unsaved:${RACK_A}:bolt_m6x20`);
    expect(cloneRows[0].sourceObjectIds.projectId).toBe(clone.id);
  });

  it("2. project import rebinds the Frame row to the target project", () => {
    addItems(SOURCE_ID, [frameItem({})]);
    const sourceItemId = loadProject(SOURCE_ID).items[0].id;

    importSelected([sourceItemId]);

    const rows = targetItems().filter(isFrameBomLine);
    expect(rows).toHaveLength(1);
    assertReboundToTarget(rows[0]);
  });

  it("3. section template application rebinds the Frame row to the target project", () => {
    addItems(SOURCE_ID, [frameItem({})]);
    const tpl = saveSectionAsTemplate(SOURCE_ID, RACK_A, { name: "Каркас A" });
    expect(tpl).toBeTruthy();

    applySectionTemplate(TARGET_ID, tpl.id, { targetModule: RACK_A });

    const rows = targetItems().filter(isFrameBomLine);
    expect(rows).toHaveLength(1);
    assertReboundToTarget(rows[0]);
  });

  it("4. source project rows are not mutated by import or template application", () => {
    addItems(SOURCE_ID, [frameItem({}), catalogItem({ id: "s_cat" })]);
    const before = projectHash(SOURCE_ID);
    const sourceItemId = loadProject(SOURCE_ID).items.find(isFrameBomLine).id;

    importSelected([sourceItemId, "s_cat"]);
    const tpl = saveSectionAsTemplate(SOURCE_ID, RACK_A, { name: "Каркас A" });
    applySectionTemplate(TARGET_ID, tpl.id, { targetModule: "Другой раздел" });

    expect(projectHash(SOURCE_ID)).toBe(before);
  });

  it("5. non-Frame import does not manufacture Frame ownership fields", () => {
    addItems(SOURCE_ID, [catalogItem({ id: "s1" })]);

    importSelected(["s1"]);

    const row = targetItems()[0];
    expect(isFrameBomLine(row)).toBe(false);
    expect(String(row.sourceKey || "")).not.toMatch(/^frame_bom:/);
    expect(String(row.id)).not.toMatch(/^it_fbom_/);
    expect(resolveFrameBomItemBomKey(row)).toBe("");
  });

  it("6. imported Frame row is not attached to an unrelated target drawing", () => {
    addItems(SOURCE_ID, [frameItem({})]);
    const sourceItemId = loadProject(SOURCE_ID).items[0].id;

    importSelected([sourceItemId]);

    const row = targetItems().filter(isFrameBomLine)[0];
    expect(row.sourceObjectIds.drawingId).toBe("");
    expect(row.sourceObjectIds.frameDrawingId).toBe("");
    expect(JSON.stringify(row.sourceObjectIds)).not.toContain(TARGET_DRAWING_ID);
    expect(JSON.stringify(row.sourceObjectIds)).not.toContain(SOURCE_DRAWING_ID);
    expect(String(row.sourceKey)).not.toContain(SOURCE_DRAWING_ID);
  });

  it("7. builder refresh for the same rack and bomKey keeps the imported row owned by the target", () => {
    addItems(SOURCE_ID, [frameItem({})]);
    const sourceItemId = loadProject(SOURCE_ID).items[0].id;
    importSelected([sourceItemId]);
    const importedId = targetItems().filter(isFrameBomLine)[0].id;

    const project = loadProject(TARGET_ID);
    const res = refreshFrameBomProject(TARGET_ID, {
      expectedRevision: project.revision,
      moduleRackKey: RACK_A,
      stellageId: RACK_A.split(":").at(-1),
      drawingId: "",
      rackLabel: RACK_A,
      purchaseDraft: [
        {
          key: "bolt_m6x20",
          materialId: "m1",
          name: "Frame bolt_m6x20",
          unit: "шт.",
          qty: 4,
          price: 10,
          supplier: "ООО Поставщик",
          link: "https://example.test/item",
          photoUrl: "https://example.test/item.jpg",
        },
      ],
      mode: "full",
    }, { saveItemsWithin });
    expect(res.blocked).toBeFalsy();

    const rows = targetItems().filter(isFrameBomLine);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(importedId);
    expect(resolveFrameBomItemBomKey(rows[0])).toBe("bolt_m6x20");
  });

  it("8. builder refresh does not delete unrelated non-Frame rows of the same rack", () => {
    addItems(SOURCE_ID, [frameItem({})]);
    const sourceItemId = loadProject(SOURCE_ID).items[0].id;
    importSelected([sourceItemId]);
    addItems(TARGET_ID, [
      catalogItem({ id: "t_manual", module: RACK_A, source: "manual", materialId: "m2" }),
    ]);

    const project = loadProject(TARGET_ID);
    refreshFrameBomProject(TARGET_ID, {
      expectedRevision: project.revision,
      moduleRackKey: RACK_A,
      stellageId: RACK_A.split(":").at(-1),
      drawingId: "",
      rackLabel: RACK_A,
      purchaseDraft: [
        {
          key: "bolt_m6x20",
          materialId: "m1",
          name: "Frame bolt_m6x20",
          unit: "шт.",
          qty: 4,
          price: 10,
          supplier: "ООО Поставщик",
          link: "https://example.test/item",
          photoUrl: "https://example.test/item.jpg",
        },
      ],
      mode: "full",
    }, { saveItemsWithin });

    expect(targetItems().some((it) => it.id === "t_manual")).toBe(true);
  });

  it("9. repeated Frame-only template apply is an explicit mutation-free no-op", async () => {
    addItems(SOURCE_ID, [frameItem({})]);
    const tpl = saveSectionAsTemplate(SOURCE_ID, RACK_A, { name: "Каркас A" });

    const first = await request("POST", `/api/projects/${TARGET_ID}/apply-section-template`, {
      expectedRevision: loadProject(TARGET_ID).revision,
      templateId: tpl.id,
      targetModule: RACK_A,
    });
    expect(first).toMatchObject({
      status: 200,
      body: { revision: 2, noOp: false, added: [{ qty: 4 }], alreadyExists: [] },
    });

    const frameId = targetItems().find(isFrameBomLine).id;
    db.prepare(`
      UPDATE project_items
      SET qty = 8, price = 88, status = 'bought', actual_price = 81, client_comment = 'keep'
      WHERE project_id = ? AND id = ?
    `).run(TARGET_ID, frameId);
    const before = projectStateHash(TARGET_ID);

    const second = await request("POST", `/api/projects/${TARGET_ID}/apply-section-template`, {
      expectedRevision: 2,
      templateId: tpl.id,
      targetModule: RACK_A,
    });

    expect(second).toMatchObject({
      status: 200,
      body: { revision: 2, noOp: true, added: [], alreadyExists: [{ id: frameId }] },
    });
    expect(projectStateHash(TARGET_ID)).toBe(before);
    expect(targetItems().find((item) => item.id === frameId)).toMatchObject({
      qty: 8,
      price: 88,
      status: "bought",
      actualPrice: 81,
      clientComment: "keep",
    });
  });

  it("10. mixed template adds only the new non-Frame row and reports the existing Frame", async () => {
    addItems(SOURCE_ID, [frameItem({}), catalogItem({ id: "s_cat", module: RACK_A, materialId: "m2" })]);
    const sourceFrameId = loadProject(SOURCE_ID).items.find(isFrameBomLine).id;
    importSelected([sourceFrameId]);
    const existingFrame = targetItems().find(isFrameBomLine);
    const tpl = saveSectionAsTemplate(SOURCE_ID, RACK_A, { name: "Смешанный" });

    const response = await request("POST", `/api/projects/${TARGET_ID}/apply-section-template`, {
      expectedRevision: loadProject(TARGET_ID).revision,
      templateId: tpl.id,
      targetModule: RACK_A,
    });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ revision: 2, noOp: false });
    expect(response.body.added).toHaveLength(1);
    expect(response.body.added[0]).toMatchObject({ materialId: "m2" });
    expect(response.body.alreadyExists).toEqual([
      expect.objectContaining({ id: existingFrame.id }),
    ]);
    expect(targetItems().filter(isFrameBomLine)).toHaveLength(1);
    expect(targetItems()).toHaveLength(2);
  });

  it("11. normal non-Frame template application remains additive", async () => {
    addItems(SOURCE_ID, [catalogItem({ id: "s_cat", module: SECTION })]);
    const tpl = saveSectionAsTemplate(SOURCE_ID, SECTION, { name: "Обычный" });

    const response = await request("POST", `/api/projects/${TARGET_ID}/apply-section-template`, {
      expectedRevision: 1,
      templateId: tpl.id,
      targetModule: SECTION,
    });

    expect(response).toMatchObject({
      status: 200,
      body: { revision: 2, noOp: false, alreadyExists: [] },
    });
    expect(response.body.added).toHaveLength(1);
    expect(targetItems()).toHaveLength(1);
  });

  it("12. a different Frame rack/bom identity still applies from a template", async () => {
    addItems(SOURCE_ID, [
      frameItem({ id: "source_a", rackKey: RACK_A, bomKey: "bolt_m6x20" }),
      frameItem({ id: "source_b", rackKey: "mod_seedling:st_b", bomKey: "bolt_m8x20" }),
    ]);
    importSelected(["source_a"]);
    const tpl = saveSectionAsTemplate(SOURCE_ID, "mod_seedling:st_b", { name: "Другой каркас" });

    const response = await request("POST", `/api/projects/${TARGET_ID}/apply-section-template`, {
      expectedRevision: 1,
      templateId: tpl.id,
      targetModule: "mod_seedling:st_b",
    });

    expect(response.status).toBe(200);
    expect(response.body.added).toHaveLength(1);
    expect(response.body.alreadyExists).toHaveLength(0);
    expect(targetItems().filter(isFrameBomLine)).toHaveLength(2);
  });
});

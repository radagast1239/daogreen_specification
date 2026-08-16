import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const testId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const tempDir = path.join(os.tmpdir(), `daogreen-clone-fbom-${testId}`);
const tempDbPath = path.join(tempDir, "clone-frame-bom.db");

const SOURCE_ID = "p_source";
const SOURCE_DRAWING_ID = "fd_source";
const RACK_A = "mod_seedling:st_a";
const RACK_B = "mod_seedling:st_b";

let db;
let loadProject;
let duplicateProject;
let saveItemsWithin;
let refreshFrameBomProject;
let isFrameBomLine;
let resolveFrameBomItemBomKey;
let resolveFrameBomItemModuleRackKey;

function seedMaterial(id, name = id) {
  db.prepare(`
    INSERT INTO materials (
      id, name, unit, category, base_price, module, supplier, link, photo_url
    ) VALUES (?, ?, 'шт.', 'Каркас и крепёж', 10, 'general',
              'ООО Поставщик', 'https://example.test/item', 'https://example.test/item.jpg')
  `).run(id, name);
}

function seedProject(id = SOURCE_ID, revision = 7) {
  db.prepare(`
    INSERT INTO projects (
      id, name, client_token, city, status, manual_params, revision,
      selected_modules, stellage_configs
    ) VALUES (?, 'Source Frame project', ?, 'Москва', 'draft', '{}', ?, '[]', '[]')
  `).run(id, `token-${id}`, revision);
}

function seedDrawing(projectId = SOURCE_ID) {
  db.prepare(`
    INSERT INTO frame_drawings (
      id, project_id, title, pdf_url, pdf_filename, is_client_visible,
      module_rack_key, frame_config_json
    ) VALUES (?, ?, 'Source drawing', '/uploads/source.pdf', 'source.pdf', 1, ?, '{}')
  `).run(SOURCE_DRAWING_ID, projectId, RACK_A);
}

function legacyFrameItem({
  projectId = SOURCE_ID,
  drawingId = SOURCE_DRAWING_ID,
  rackKey = RACK_A,
  bomKey = "bolt_m6x20",
  materialId = "m1",
  qty = 1,
  status = "not_bought",
  actualPrice = null,
  clientComment = "",
  comment = "",
  visibleToClient = true,
} = {}) {
  const safeRack = rackKey.replace(/[^a-zA-Z0-9:_-]/g, "_");
  return {
    id: `it_fbom_${drawingId}_${safeRack}_${bomKey}`,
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
    visibleToClient,
    visible: visibleToClient,
    approved: visibleToClient,
    enabled: true,
    itemType: "material",
    itemRole: "purchase",
    status,
    actualPrice,
    clientComment,
    comment,
    sortOrder: 1,
  };
}

function draftLine({
  key = "bolt_m6x20",
  materialId = "m1",
  qty = 1,
} = {}) {
  return {
    key,
    materialId,
    name: `Frame ${key}`,
    unit: "шт.",
    qty,
    price: 10,
    supplier: "ООО Поставщик",
    link: "https://example.test/item",
    photoUrl: "https://example.test/item.jpg",
  };
}

function frameItems(projectId, rackKey = null) {
  return loadProject(projectId).items.filter((item) => (
    isFrameBomLine(item)
    && (!rackKey || resolveFrameBomItemModuleRackKey(item) === rackKey)
  ));
}

function itemHash(projectId) {
  const rows = db.prepare(
    "SELECT * FROM project_items WHERE project_id = ? ORDER BY id",
  ).all(projectId);
  return crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

function projectFingerprint(projectId) {
  const project = db.prepare(
    "SELECT id, revision, updated_at FROM projects WHERE id = ?",
  ).get(projectId);
  return crypto.createHash("sha256").update(JSON.stringify({
    project,
    items: db.prepare("SELECT * FROM project_items WHERE project_id = ? ORDER BY id").all(projectId),
  })).digest("hex");
}

function refresh(projectId, {
  rackKey = RACK_A,
  drawingId = "",
  purchaseDraft = [draftLine()],
  extra = {},
} = {}) {
  const project = loadProject(projectId);
  return refreshFrameBomProject(projectId, {
    expectedRevision: project.revision,
    moduleRackKey: rackKey,
    stellageId: rackKey.split(":").at(-1),
    drawingId,
    rackLabel: rackKey,
    purchaseDraft,
    mode: "full",
    ...extra,
  }, { saveItemsWithin });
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
  duplicateProject = projectsMod.duplicateProject;
  saveItemsWithin = projectsMod.saveItemsWithin;
  refreshFrameBomProject = refreshMod.refreshFrameBomProject;
  isFrameBomLine = frameMod.isFrameBomLine;
  resolveFrameBomItemBomKey = frameMod.resolveFrameBomItemBomKey;
  resolveFrameBomItemModuleRackKey = frameMod.resolveFrameBomItemModuleRackKey;
  dbMod.initDb();
  activityMod.initActivityLog();
});

beforeEach(() => {
  db.prepare("DELETE FROM project_activity").run();
  db.prepare("DELETE FROM project_items").run();
  db.prepare("DELETE FROM frame_drawings").run();
  db.prepare("DELETE FROM spec_versions").run();
  db.prepare("DELETE FROM projects").run();
  db.prepare("DELETE FROM materials").run();
  seedMaterial("m1", "Bolt");
  seedMaterial("m2", "Nut");
  seedProject();
  seedDrawing();
  saveItemsWithin(SOURCE_ID, [
    legacyFrameItem(),
    legacyFrameItem({ bomKey: "nut_m6", materialId: "m2", qty: 2 }),
  ]);
});

afterAll(() => {
  delete process.env.DATABASE_PATH;
  delete process.env.DB_PATH;
  vi.resetModules();
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      fs.unlinkSync(tempDbPath + suffix);
    } catch {
      /* ignore */
    }
  }
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

describe("cloned project Frame BOM identity", () => {
  it("duplicates through the production path, rebinds provenance, and refreshes without touching source", () => {
    const sourceBefore = projectFingerprint(SOURCE_ID);
    const sourceDrawingBefore = db.prepare(
      "SELECT * FROM frame_drawings WHERE id = ?",
    ).get(SOURCE_DRAWING_ID);
    const clone = duplicateProject(SOURCE_ID, { name: "Clone B" });

    const sourceIds = new Set(frameItems(SOURCE_ID).map((item) => item.id));
    const initialCloneRows = frameItems(clone.id);
    expect(initialCloneRows).toHaveLength(2);
    expect(initialCloneRows.every((item) => !sourceIds.has(item.id))).toBe(true);
    expect(new Set(initialCloneRows.map((item) => item.id)).size).toBe(2);
    for (const item of initialCloneRows) {
      expect(item.id).toContain(`it_fbom_${clone.id}_${RACK_A}_`);
      expect(item.sourceKey).toContain("frame_bom:unsaved:");
      expect(item.sourceObjectIds.projectId).toBe(clone.id);
      expect(item.sourceObjectIds.frameDrawingId).toBe("");
      expect(item.sourceObjectIds.drawingId).toBe("");
      expect(resolveFrameBomItemModuleRackKey(item)).toBe(RACK_A);
    }
    expect(db.prepare(
      "SELECT COUNT(*) AS count FROM frame_drawings WHERE project_id = ?",
    ).get(clone.id).count).toBe(0);

    const idsBefore = initialCloneRows.map((item) => item.id).sort();
    const revisionBefore = clone.revision;
    const result = refresh(clone.id, {
      purchaseDraft: [draftLine(), draftLine({ key: "nut_m6", materialId: "m2", qty: 2 })],
    });
    expect(result.revision).toBe(revisionBefore + 1);
    expect(frameItems(clone.id).map((item) => item.id).sort()).toEqual(idsBefore);
    expect(projectFingerprint(SOURCE_ID)).toBe(sourceBefore);
    expect(db.prepare("SELECT * FROM frame_drawings WHERE id = ?").get(SOURCE_DRAWING_ID))
      .toEqual(sourceDrawingBefore);
  });

  it("keeps A/B/C namespaces disjoint and stable across 3 source refreshes, 3 clone refreshes, and 50 repeats", () => {
    const sourceIdsBefore = frameItems(SOURCE_ID).map((item) => item.id).sort();
    const sourceRevisionBefore = loadProject(SOURCE_ID).revision;
    const cloneB = duplicateProject(SOURCE_ID, { name: "Clone B" });
    const cloneC = duplicateProject(SOURCE_ID, { name: "Clone C" });
    const draft = [draftLine(), draftLine({ key: "nut_m6", materialId: "m2", qty: 2 })];

    for (let index = 0; index < 3; index += 1) {
      refresh(SOURCE_ID, { drawingId: SOURCE_DRAWING_ID, purchaseDraft: draft });
      refresh(cloneB.id, { purchaseDraft: draft });
      refresh(cloneC.id, { purchaseDraft: draft });
    }

    const idsA = frameItems(SOURCE_ID).map((item) => item.id).sort();
    const idsB = frameItems(cloneB.id).map((item) => item.id).sort();
    const idsC = frameItems(cloneC.id).map((item) => item.id).sort();
    expect(idsA).toEqual(sourceIdsBefore);
    expect(idsA.some((id) => idsB.includes(id) || idsC.includes(id))).toBe(false);
    expect(idsB.some((id) => idsC.includes(id))).toBe(false);
    // RELEASE C / F-03: only the first of the three identical refreshes changes
    // rows; the other two are true no-ops and no longer consume a revision.
    expect(loadProject(SOURCE_ID).revision).toBe(sourceRevisionBefore + 1);

    const stableHash = itemHash(cloneB.id);
    const revisionBeforeRepeats = loadProject(cloneB.id).revision;
    for (let index = 0; index < 50; index += 1) {
      refresh(cloneB.id, { purchaseDraft: draft });
      expect(itemHash(cloneB.id)).toBe(stableHash);
    }
    // 50 identical refreshes leave the items byte-stable, so they must leave the
    // revision stable too — this is exactly the churn F-03 removes.
    expect(loadProject(cloneB.id).revision).toBe(revisionBeforeRepeats);
  });

  it("keeps identity stable for 1→50→20→1 and isolates delete/recreate to the clone", () => {
    const sourceBefore = projectFingerprint(SOURCE_ID);
    const clone = duplicateProject(SOURCE_ID, { name: "Clone count changes" });
    const originalId = frameItems(clone.id, RACK_A)
      .find((item) => resolveFrameBomItemBomKey(item) === "bolt_m6x20").id;

    for (const qty of [1, 50, 20, 1]) {
      refresh(clone.id, { purchaseDraft: [draftLine({ qty })] });
      const rows = frameItems(clone.id, RACK_A);
      expect(rows).toHaveLength(1);
      expect(rows[0].id).toBe(originalId);
      expect(rows[0].qty).toBe(qty);
    }

    refresh(clone.id, { purchaseDraft: [] });
    expect(frameItems(clone.id, RACK_A)).toHaveLength(0);
    refresh(clone.id, {
      rackKey: RACK_B,
      purchaseDraft: [draftLine({ qty: 3 })],
    });
    const recreated = frameItems(clone.id, RACK_B);
    expect(recreated).toHaveLength(1);
    expect(recreated[0].id).not.toBe(originalId);
    expect(recreated[0].id).toContain(`it_fbom_${clone.id}_${RACK_B}_`);
    expect(projectFingerprint(SOURCE_ID)).toBe(sourceBefore);
  });

  it("does not merge same-material distinct bomKeys and preserves the existing duplicate purchase contract", () => {
    saveItemsWithin(SOURCE_ID, [
      legacyFrameItem({
        bomKey: "same_material_a",
        materialId: "m1",
        qty: 4,
        status: "bought",
        actualPrice: 77,
        clientComment: "client purchase note",
        comment: "admin note",
        visibleToClient: false,
      }),
      legacyFrameItem({
        bomKey: "same_material_b",
        materialId: "m1",
        qty: 5,
        status: "ordered",
        actualPrice: 88,
        clientComment: "second note",
      }),
    ]);
    const sourceBefore = projectFingerprint(SOURCE_ID);
    const resetClone = duplicateProject(SOURCE_ID, { name: "Clone new purchase" });
    expect(frameItems(resetClone.id).every((item) => (
      item.status === "not_bought"
      && item.actualPrice == null
      && item.clientComment === ""
    ))).toBe(true);
    const clone = duplicateProject(SOURCE_ID, { name: "Clone purchase", mode: "copy_as_is" });
    const initialIds = frameItems(clone.id).map((item) => item.id).sort();

    refresh(clone.id, {
      purchaseDraft: [
        draftLine({ key: "same_material_a", materialId: "m1", qty: 40 }),
        draftLine({ key: "same_material_b", materialId: "m1", qty: 50 }),
      ],
    });
    const rows = frameItems(clone.id).sort((a, b) => (
      resolveFrameBomItemBomKey(a).localeCompare(resolveFrameBomItemBomKey(b))
    ));
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((item) => item.id)).size).toBe(2);
    expect(rows.map((item) => item.id).sort()).toEqual(initialIds);
    expect(rows[0]).toMatchObject({
      qty: 40,
      status: "bought",
      actualPrice: 77,
      clientComment: "client purchase note",
      visibleToClient: false,
    });
    expect(rows[1]).toMatchObject({
      qty: 50,
      status: "ordered",
      actualPrice: 88,
      clientComment: "second note",
    });
    expect(projectFingerprint(SOURCE_ID)).toBe(sourceBefore);
  });

  it("rolls back a forced mid-refresh failure without revision, item, drawing, or source changes", () => {
    const clone = duplicateProject(SOURCE_ID, { name: "Clone failure" });
    const sourceBefore = projectFingerprint(SOURCE_ID);
    const cloneBefore = projectFingerprint(clone.id);
    const drawingBefore = db.prepare(
      "SELECT * FROM frame_drawings WHERE id = ?",
    ).get(SOURCE_DRAWING_ID);

    expect(() => refresh(clone.id, {
      purchaseDraft: [draftLine({ qty: 999 })],
      extra: { __testThrowAfterItems: true },
    })).toThrow("artificial mid-transaction failure");

    expect(projectFingerprint(clone.id)).toBe(cloneBefore);
    expect(projectFingerprint(SOURCE_ID)).toBe(sourceBefore);
    expect(db.prepare("SELECT * FROM frame_drawings WHERE id = ?").get(SOURCE_DRAWING_ID))
      .toEqual(drawingBefore);

    expect(() => refresh(clone.id, {
      drawingId: SOURCE_DRAWING_ID,
      purchaseDraft: [draftLine({ qty: 111 })],
      extra: { drawingMeta: { title: "must not cross project ownership" } },
    })).toThrow("Чертёж принадлежит другому проекту");
    expect(projectFingerprint(clone.id)).toBe(cloneBefore);
    expect(projectFingerprint(SOURCE_ID)).toBe(sourceBefore);
    expect(db.prepare("SELECT * FROM frame_drawings WHERE id = ?").get(SOURCE_DRAWING_ID))
      .toEqual(drawingBefore);
  });
});

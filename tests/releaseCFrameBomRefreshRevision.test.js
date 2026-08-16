/**
 * RELEASE C / F-03 + F-03b — Frame BOM refresh revision contract and operator-field
 * preservation, against a temp SQLite DB through the real service writer.
 *
 * F-03  a true no-op refresh must not bump the revision or write an activity row;
 *       a real mutation must still bump exactly once.
 * F-03b operator-owned fields with no catalog source must survive a rebuild of
 *       their own row.
 */
import { describe, it, expect, beforeEach, beforeAll, afterAll, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const testId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const tempDir = path.join(os.tmpdir(), `daogreen-rc-f03-${testId}`);
const tempDbPath = path.join(tempDir, "daogreen-test.db");

const RACK_A = "mod_protochka:st_rack_a";
const RACK_B = "mod_protochka:st_rack_b";
const DRAW_A = "fd_draw_a";
const DRAW_B = "fd_draw_b";

let db;
let initDb;
let loadProject;
let loadProjectItems;
let saveItemsWithin;
let patchItem;
let refreshFrameBomProject;

const revisionOf = (id = "p1") =>
  Number(db.prepare("SELECT COALESCE(revision, 0) AS r FROM projects WHERE id = ?").get(id).r);
const activityCount = (id = "p1") =>
  Number(db.prepare("SELECT COUNT(*) AS c FROM project_activity WHERE project_id = ?").get(id).c);
const rowOf = (itemId) => db.prepare("SELECT * FROM project_items WHERE id = ?").get(itemId);
/**
 * Row without sort_order. sort_order is absent from the project DTO, so every
 * full-snapshot save renormalizes it on the base commit too — it is not part of
 * the business state this release reasons about.
 */
const businessRow = (itemId) => {
  const { sort_order: _sortOrder, ...rest } = rowOf(itemId) || {};
  return rest;
};

/**
 * Seed a Frame row and settle it into the shape a rebuild produces, so a
 * following identical refresh is a genuine no-op rather than a catalog
 * normalization of hand-written fixture values.
 */
function settleFrameRow(items, draft) {
  saveItemsWithin("p1", items);
  refresh(fullBody(revisionOf(), draft));
}

function seedMaterial(id, name = id, extra = {}) {
  db.prepare(
    `INSERT INTO materials (id, name, unit, category, base_price, default_qty, module, supplier, link, tech_note, responsible)
     VALUES (?, ?, 'шт.', 'Каркас и крепёж', 10, 1, 'general', 'ООО Поставщик', ?, ?, ?)`
  ).run(id, name, extra.link || "https://catalog.test/x", extra.techNote || "", extra.responsible || "");
}

function seedProject(id = "p1", revision = 4) {
  db.prepare(
    `INSERT INTO projects (id, name, client_token, city, status, manual_params, revision)
     VALUES (?, 'Frame BOM project', ?, 'Москва', 'draft', '{}', ?)`
  ).run(id, `token-${id}`, revision);
}

function canonItem({
  drawingId = DRAW_A, moduleRackKey = RACK_A, stellageId = "st_rack_a",
  bomKey, materialId, qty, rackLabel = "Стеллаж A", ...rest
}) {
  return {
    id: `it_fbom_${drawingId}_${moduleRackKey.replace(/[^a-zA-Z0-9:_-]/g, "_")}_${bomKey}`,
    materialId, name: `BOM ${bomKey}`, unit: "шт.", qty, price: 10,
    module: rackLabel, section: rackLabel, category: "Каркас и крепёж",
    supplier: "ООО Поставщик", link: "https://catalog.test/x",
    source: "frame_bom", sourceType: "frame_bom",
    sourceKey: `frame_bom:${drawingId}:${moduleRackKey}:${bomKey}`,
    sourceObjectIds: { frameDrawingId: drawingId, drawingId, moduleRackKey, stellageId, bomKey },
    clientNote: "Из схемы стеллажа", includedInProject: true,
    visibleToClient: true, visible: true, approved: true, enabled: true,
    itemType: "material", itemRole: "purchase",
    status: "not_bought", actualPrice: null, clientComment: "",
    clientSection: "Каркас", clientSubsection: "Профиль", sortOrder: 1, ...rest,
  };
}

const manualItem = (over = {}) => ({
  id: "it_manual", materialId: "mM", name: "Ручная позиция", unit: "шт.", qty: 3, price: 50,
  module: "general", section: "Ручные", category: "Каркас и крепёж", supplier: "ООО Ручной",
  includedInProject: true, visibleToClient: true, visible: true, approved: true, enabled: true,
  itemType: "material", itemRole: "purchase",
  status: "bought", actualPrice: 777, clientComment: "ручной коммент",
  clientSection: "Прочее", clientSubsection: "Ручное",
  internalNote: "ручная внутренняя", deliveryDays: 3, purchasePriority: "low",
  source: "", sourceType: "", sourceKey: "", ...over,
});

const draftLine = ({ key, materialId, qty }) => ({
  key, materialId, name: `BOM ${key}`, unit: "шт.", qty, price: 10,
  supplier: "ООО Поставщик", link: "https://catalog.test/x",
});

const refresh = (body, projectId = "p1") =>
  refreshFrameBomProject(projectId, body, { saveItemsWithin });

const fullBody = (expectedRevision, purchaseDraft, over = {}) => ({
  expectedRevision, moduleRackKey: RACK_A, stellageId: "st_rack_a",
  drawingId: DRAW_A, rackLabel: "Стеллаж A", mode: "full", purchaseDraft, ...over,
});

beforeAll(async () => {
  fs.mkdirSync(tempDir, { recursive: true });
  process.env.DATABASE_PATH = tempDbPath;
  process.env.NODE_ENV = "test";
  vi.resetModules();

  const dbMod = await import("../backend/src/db.js");
  const projectsMod = await import("../backend/src/routes/projects.js");
  const refreshMod = await import("../backend/src/services/frameBomRefresh.js");
  const activityMod = await import("../backend/src/services/activityLog.js");

  db = dbMod.db;
  initDb = dbMod.initDb;
  loadProject = dbMod.loadProject;
  loadProjectItems = dbMod.loadProjectItems;
  saveItemsWithin = projectsMod.saveItemsWithin;
  patchItem = projectsMod.patchItem;
  refreshFrameBomProject = refreshMod.refreshFrameBomProject;

  initDb();
  activityMod.initActivityLog();
});

beforeEach(() => {
  db.prepare("DELETE FROM project_activity").run();
  db.prepare("DELETE FROM project_items").run();
  db.prepare("DELETE FROM frame_drawings").run();
  db.prepare("DELETE FROM projects").run();
  db.prepare("DELETE FROM materials").run();
  seedMaterial("m073", "Болт М6");
  seedMaterial("m072", "Краб G");
  seedMaterial("mM", "Ручной материал");
  seedProject("p1", 4);
});

afterAll(() => {
  delete process.env.DATABASE_PATH;
  vi.resetModules();
  for (const suffix of ["", "-wal", "-shm"]) {
    try { fs.unlinkSync(tempDbPath + suffix); } catch { /* ignore */ }
  }
  try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe("F-03 / 1. mutating refresh", () => {
  it("bumps the revision exactly once and applies the change", () => {
    saveItemsWithin("p1", [canonItem({ bomKey: "bolt", materialId: "m073", qty: 100 })]);
    const before = revisionOf();

    const result = refresh(fullBody(before, [draftLine({ key: "bolt", materialId: "m073", qty: 250 })]));

    expect(result.revision).toBe(before + 1);
    expect(revisionOf()).toBe(before + 1);
    expect(result.summary.noop).toBe(false);
    expect(Number(loadProjectItems("p1")[0].qty)).toBe(250);
    expect(activityCount()).toBe(1);
  });
});

describe("F-03 / 2-3. true no-op refresh", () => {
  it("leaves the revision untouched and writes no activity row", () => {
    settleFrameRow(
      [canonItem({ bomKey: "bolt", materialId: "m073", qty: 100 })],
      [draftLine({ key: "bolt", materialId: "m073", qty: 250 })]
    );
    const before = revisionOf();
    const itemsBefore = JSON.stringify(loadProjectItems("p1"));
    const activityBefore = activityCount();

    const result = refresh(fullBody(before, [draftLine({ key: "bolt", materialId: "m073", qty: 250 })]));

    expect(result.summary.noop).toBe(true);
    expect(result.revision).toBe(before);
    expect(revisionOf()).toBe(before);
    expect(activityCount()).toBe(activityBefore);
    expect(JSON.stringify(loadProjectItems("p1"))).toBe(itemsBefore);
  });

  it("reports a response revision equal to the DB revision", () => {
    settleFrameRow(
      [canonItem({ bomKey: "bolt", materialId: "m073", qty: 100 })],
      [draftLine({ key: "bolt", materialId: "m073", qty: 250 })]
    );
    const result = refresh(fullBody(revisionOf(), [draftLine({ key: "bolt", materialId: "m073", qty: 250 })]));
    expect(result.revision).toBe(revisionOf());
  });

  it("stays stable across repeated identical refreshes", () => {
    settleFrameRow(
      [canonItem({ bomKey: "bolt", materialId: "m073", qty: 100 })],
      [draftLine({ key: "bolt", materialId: "m073", qty: 250 })]
    );
    const start = revisionOf();
    const activityStart = activityCount();

    for (let n = 0; n < 4; n += 1) {
      refresh(fullBody(revisionOf(), [draftLine({ key: "bolt", materialId: "m073", qty: 250 })]));
    }

    expect(revisionOf()).toBe(start);
    expect(activityCount()).toBe(activityStart);
  });

  it("does not leave the project updated_at churning on a no-op", () => {
    settleFrameRow(
      [canonItem({ bomKey: "bolt", materialId: "m073", qty: 100 })],
      [draftLine({ key: "bolt", materialId: "m073", qty: 250 })]
    );
    db.prepare("UPDATE projects SET updated_at='2000-01-01 00:00:00' WHERE id='p1'").run();

    refresh(fullBody(revisionOf(), [draftLine({ key: "bolt", materialId: "m073", qty: 250 })]));

    expect(db.prepare("SELECT updated_at AS u FROM projects WHERE id='p1'").get().u)
      .toBe("2000-01-01 00:00:00");
  });

  it("still bumps when only the drawing metadata changes", () => {
    db.prepare(
      `INSERT INTO frame_drawings (id, project_id, title, pdf_url, is_client_visible, module_rack_key)
       VALUES (?, 'p1', 'Старое имя', '/pdf/x.pdf', 1, ?)`
    ).run(DRAW_A, RACK_A);
    settleFrameRow(
      [canonItem({ bomKey: "bolt", materialId: "m073", qty: 100 })],
      [draftLine({ key: "bolt", materialId: "m073", qty: 250 })]
    );
    const before = revisionOf();

    const result = refresh(fullBody(before, [draftLine({ key: "bolt", materialId: "m073", qty: 250 })], {
      drawingMeta: { title: "Новое имя" },
    }));

    expect(result.summary.noop).toBe(false);
    expect(revisionOf()).toBe(before + 1);
    expect(db.prepare("SELECT title AS t FROM frame_drawings WHERE id=?").get(DRAW_A).t).toBe("Новое имя");
  });
});

describe("F-03 / 6-7. external stale actors still conflict", () => {
  it("rejects a refresh whose basis is genuinely stale", () => {
    saveItemsWithin("p1", [canonItem({ bomKey: "bolt", materialId: "m073", qty: 100 })]);
    const staleBasis = revisionOf();
    db.prepare("UPDATE projects SET revision = revision + 1 WHERE id='p1'").run();
    const current = revisionOf();

    expect(() => refresh(fullBody(staleBasis, [draftLine({ key: "bolt", materialId: "m073", qty: 700 })])))
      .toThrow(/Проект изменился/);

    expect(revisionOf()).toBe(current);
    expect(Number(loadProjectItems("p1")[0].qty)).toBe(100);
  });

  it("reports PROJECT_REVISION_CONFLICT for the stale refresh", () => {
    saveItemsWithin("p1", [canonItem({ bomKey: "bolt", materialId: "m073", qty: 100 })]);
    const staleBasis = revisionOf();
    db.prepare("UPDATE projects SET revision = revision + 1 WHERE id='p1'").run();

    let thrown = null;
    try { refresh(fullBody(staleBasis, [draftLine({ key: "bolt", materialId: "m073", qty: 700 })])); }
    catch (e) { thrown = e; }
    expect(thrown?.code).toBe("PROJECT_REVISION_CONFLICT");
    expect(thrown?.status).toBe(409);
  });

  it("does not consume a revision when a no-op refresh is rejected as stale", () => {
    saveItemsWithin("p1", [canonItem({ bomKey: "bolt", materialId: "m073", qty: 250 })]);
    const staleBasis = revisionOf();
    db.prepare("UPDATE projects SET revision = revision + 1 WHERE id='p1'").run();
    const current = revisionOf();

    expect(() => refresh(fullBody(staleBasis, [draftLine({ key: "bolt", materialId: "m073", qty: 250 })])))
      .toThrow();
    expect(revisionOf()).toBe(current);
  });
});

describe("F-03 / 8. fresh DB rebuild control", () => {
  it("rebuilds from committed DB state and preserves unrelated user state", () => {
    saveItemsWithin("p1", [
      canonItem({ bomKey: "bolt", materialId: "m073", qty: 100 }),
      canonItem({ drawingId: DRAW_B, moduleRackKey: RACK_B, stellageId: "st_rack_b",
        bomKey: "krab", materialId: "m072", qty: 50, rackLabel: "Стеллаж B" }),
      manualItem(),
    ]);
    // a normal write lands first
    patchItem("p1", "it_manual", { status: "delivered", actualPrice: 4242, clientComment: "после записи" });
    const krabId = `it_fbom_${DRAW_B}_${RACK_B.replace(/[^a-zA-Z0-9:_-]/g, "_")}_krab`;
    const manualBefore = businessRow("it_manual");
    const otherRackBefore = businessRow(krabId);

    refresh(fullBody(revisionOf(), [draftLine({ key: "bolt", materialId: "m073", qty: 900 })]));

    const boltId = `it_fbom_${DRAW_A}_${RACK_A.replace(/[^a-zA-Z0-9:_-]/g, "_")}_bolt`;
    expect(Number(rowOf(boltId).qty)).toBe(900);
    expect(businessRow("it_manual")).toEqual(manualBefore);
    expect(businessRow(krabId)).toEqual(otherRackBefore);
  });
});

describe("F-03b / operator field preservation", () => {
  const boltId = `it_fbom_${DRAW_A}_${RACK_A.replace(/[^a-zA-Z0-9:_-]/g, "_")}_bolt`;

  it("keeps internalNote, deliveryDays and purchasePriority on a rebuilt row", () => {
    saveItemsWithin("p1", [canonItem({
      bomKey: "bolt", materialId: "m073", qty: 100,
      internalNote: "заметка оператора", deliveryDays: 7, purchasePriority: "high",
    })]);

    refresh(fullBody(revisionOf(), [draftLine({ key: "bolt", materialId: "m073", qty: 999 })]));

    const row = rowOf(boltId);
    expect(Number(row.qty)).toBe(999);
    expect(row.internal_note).toBe("заметка оператора");
    expect(Number(row.delivery_days)).toBe(7);
    expect(row.purchase_priority).toBe("high");
  });

  it("keeps the already-established preservation contract intact", () => {
    saveItemsWithin("p1", [canonItem({
      bomKey: "bolt", materialId: "m073", qty: 100,
      status: "bought", actualPrice: 111, clientComment: "клиентский коммент",
      clientSection: "Каркас", clientSubsection: "Болты", visibleToClient: true,
      internalNote: "заметка", deliveryDays: 5, purchasePriority: "high",
    })]);

    refresh(fullBody(revisionOf(), [draftLine({ key: "bolt", materialId: "m073", qty: 999 })]));

    const row = rowOf(boltId);
    expect(row.status).toBe("bought");
    expect(Number(row.actual_price)).toBe(111);
    expect(row.client_comment).toBe("клиентский коммент");
    expect(row.client_section).toBe("Каркас");
    expect(row.client_subsection).toBe("Болты");
    expect(Number(row.visible_to_client)).toBe(1);
  });

  it("does not leak operator values onto a genuinely new Frame row", () => {
    // The new line reuses m072, so it resolves a preserved entry through the
    // materialId fallback rather than an exact bomKey match. Purchase state may
    // ride along by the established contract; operator-only fields must not.
    saveItemsWithin("p1", [
      canonItem({
        bomKey: "bolt", materialId: "m073", qty: 100,
        internalNote: "заметка болта", deliveryDays: 7, purchasePriority: "high",
      }),
      canonItem({
        bomKey: "krab_old", materialId: "m072", qty: 4,
        internalNote: "заметка старого краба", deliveryDays: 11, purchasePriority: "high",
      }),
    ]);

    refresh(fullBody(revisionOf(), [
      draftLine({ key: "bolt", materialId: "m073", qty: 100 }),
      draftLine({ key: "krab_new", materialId: "m072", qty: 4 }),
    ]));

    const krabNew = loadProjectItems("p1").find((it) => /krab/.test(String(it.id)));
    expect(krabNew).toBeTruthy();
    expect(String(krabNew.id)).not.toContain("krab_old");
    expect(krabNew.internalNote || "").toBe("");
    expect(Number(krabNew.deliveryDays) || 0).toBe(0);
    expect(krabNew.purchasePriority || "").toBe("");
    // and the untouched row keeps its own values
    expect(rowOf(boltId).internal_note).toBe("заметка болта");
    expect(Number(rowOf(boltId).delivery_days)).toBe(7);
  });

  it("leaves a different-rack Frame row untouched", () => {
    const krabId = `it_fbom_${DRAW_B}_${RACK_B.replace(/[^a-zA-Z0-9:_-]/g, "_")}_krab`;
    saveItemsWithin("p1", [
      canonItem({ bomKey: "bolt", materialId: "m073", qty: 100, internalNote: "A", deliveryDays: 7 }),
      canonItem({ drawingId: DRAW_B, moduleRackKey: RACK_B, stellageId: "st_rack_b",
        bomKey: "krab", materialId: "m072", qty: 50, rackLabel: "Стеллаж B",
        internalNote: "B", deliveryDays: 9, purchasePriority: "low" }),
    ]);
    const before = businessRow(krabId);

    refresh(fullBody(revisionOf(), [draftLine({ key: "bolt", materialId: "m073", qty: 999 })]));

    expect(businessRow(krabId)).toEqual(before);
  });

  it("still removes only rack-scoped Frame rows for an empty draft", () => {
    saveItemsWithin("p1", [
      canonItem({ bomKey: "bolt", materialId: "m073", qty: 100, internalNote: "A", deliveryDays: 7 }),
      canonItem({ drawingId: DRAW_B, moduleRackKey: RACK_B, stellageId: "st_rack_b",
        bomKey: "krab", materialId: "m072", qty: 50, rackLabel: "Стеллаж B" }),
      manualItem(),
    ]);

    refresh(fullBody(revisionOf(), []));

    const ids = loadProjectItems("p1").map((it) => it.id);
    expect(ids).toContain("it_manual");
    expect(ids).toContain(`it_fbom_${DRAW_B}_${RACK_B.replace(/[^a-zA-Z0-9:_-]/g, "_")}_krab`);
    expect(ids).not.toContain(boltId);
  });
});

/**
 * RELEASE C / F-02 — material merge must bump the revision of every project whose
 * project_items it rewrote, inside the same transaction.
 *
 * Without the bump a snapshot loaded before the merge keeps a numerically current
 * basis, so the optimistic lock never engages: purchasable rows then fail with a
 * misleading 400 ITEM_VALIDATION, and non-purchasable rows are accepted and
 * resurrect a deleted material id as a real orphan.
 */
import { describe, it, expect, beforeEach, beforeAll, afterAll, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const testId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const tempDir = path.join(os.tmpdir(), `daogreen-rc-f02-${testId}`);
const tempDbPath = path.join(tempDir, "daogreen-test.db");

let db;
let initDb;
let loadProject;
let mergeMaterials;
let updateProject;
let patchItem;
let saveItemsWithin;

const revisionOf = (id) => Number(db.prepare("SELECT revision AS r FROM projects WHERE id = ?").get(id).r);
const updatedAtOf = (id) => db.prepare("SELECT updated_at AS u FROM projects WHERE id = ?").get(id).u;
const orphanRows = () =>
  db
    .prepare(
      `SELECT pi.id, pi.project_id, pi.material_id FROM project_items pi
       LEFT JOIN materials m ON m.id = pi.material_id
       WHERE pi.material_id IS NOT NULL AND TRIM(pi.material_id) <> '' AND m.id IS NULL`
    )
    .all();

function seedMaterial(id, name = id) {
  db.prepare(
    `INSERT INTO materials (id, name, unit, category, base_price, default_qty, module, supplier)
     VALUES (?, ?, 'шт.', 'Каркас и крепёж', 10, 1, 'general', 'ООО Поставщик')`
  ).run(id, name);
}

function seedProject(id, revision = 5) {
  db.prepare(
    `INSERT INTO projects (id, name, client_token, city, status, manual_params, revision)
     VALUES (?, ?, ?, 'Москва', 'draft', '{}', ?)`
  ).run(id, `Project ${id}`, `token-${id}`, revision);
}

function seedItem(id, projectId, materialId, itemType = "material") {
  db.prepare(
    `INSERT INTO project_items (id, project_id, material_id, module, section, name, unit, qty, price, item_type)
     VALUES (?, ?, ?, 'general', 'Каркас', ?, 'шт.', 1, 10, ?)`
  ).run(id, projectId, materialId, `Item ${id}`, itemType);
}

beforeAll(async () => {
  fs.mkdirSync(tempDir, { recursive: true });
  process.env.DATABASE_PATH = tempDbPath;
  process.env.NODE_ENV = "test";
  vi.resetModules();

  const dbMod = await import("../backend/src/db.js");
  const mergeMod = await import("../backend/src/services/materialMerge.js");
  const projectsMod = await import("../backend/src/routes/projects.js");
  const activityMod = await import("../backend/src/services/activityLog.js");

  db = dbMod.db;
  initDb = dbMod.initDb;
  loadProject = dbMod.loadProject;
  mergeMaterials = mergeMod.mergeMaterials;
  updateProject = projectsMod.updateProject;
  patchItem = projectsMod.patchItem;
  saveItemsWithin = projectsMod.saveItemsWithin;

  initDb();
  activityMod.initActivityLog();
});

beforeEach(() => {
  db.prepare("DELETE FROM project_activity").run();
  db.prepare("DELETE FROM project_items").run();
  db.prepare("DELETE FROM projects").run();
  db.prepare("DELETE FROM materials").run();
  seedMaterial("mA", "Материал A");
  seedMaterial("mB", "Материал B");
  seedMaterial("mC", "Материал C");
});

afterAll(() => {
  delete process.env.DATABASE_PATH;
  vi.resetModules();
  for (const suffix of ["", "-wal", "-shm"]) {
    try { fs.unlinkSync(tempDbPath + suffix); } catch { /* ignore */ }
  }
  try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe("F-02 / 1. one affected project", () => {
  it("bumps the affected project's revision by exactly one", () => {
    seedProject("p1", 5);
    seedItem("i1", "p1", "mA");

    expect(mergeMaterials("mB", "mA")).toMatchObject({ ok: true, keepId: "mB", removedId: "mA" });

    expect(revisionOf("p1")).toBe(6);
    expect(db.prepare("SELECT material_id AS m FROM project_items WHERE id='i1'").get().m).toBe("mB");
    expect(db.prepare("SELECT 1 AS x FROM materials WHERE id='mA'").get()).toBeUndefined();
  });

  it("also refreshes updated_at for the affected project", () => {
    seedProject("p1", 5);
    db.prepare("UPDATE projects SET updated_at = '2000-01-01 00:00:00' WHERE id='p1'").run();
    seedItem("i1", "p1", "mA");

    mergeMaterials("mB", "mA");

    expect(updatedAtOf("p1")).not.toBe("2000-01-01 00:00:00");
  });
});

describe("F-02 / 2. many rows in one project", () => {
  it("bumps once, not once per remapped row", () => {
    seedProject("p1", 5);
    for (let n = 0; n < 10; n += 1) seedItem(`i${n}`, "p1", "mA");

    mergeMaterials("mB", "mA");

    expect(revisionOf("p1")).toBe(6);
    expect(
      db.prepare("SELECT COUNT(*) AS c FROM project_items WHERE material_id='mB'").get().c
    ).toBe(10);
  });
});

describe("F-02 / 3-4. multiple projects and unaffected projects", () => {
  it("bumps each affected project exactly once and leaves others alone", () => {
    seedProject("p1", 5);
    seedProject("p2", 11);
    seedProject("p3", 2);
    seedItem("i1", "p1", "mA");
    seedItem("i2", "p1", "mA");
    seedItem("i3", "p2", "mA");
    seedItem("i4", "p3", "mC");

    const result = mergeMaterials("mB", "mA");

    expect(revisionOf("p1")).toBe(6);
    expect(revisionOf("p2")).toBe(12);
    expect(revisionOf("p3")).toBe(2);
    expect([...result.bumpedProjectIds].sort()).toEqual(["p1", "p2"]);
  });
});

describe("F-02 / 5. zero affected project_items", () => {
  it("still merges and deletes the source, bumping no project", () => {
    seedProject("p1", 5);
    seedItem("i1", "p1", "mC");

    expect(mergeMaterials("mB", "mA")).toMatchObject({ ok: true });

    expect(revisionOf("p1")).toBe(5);
    expect(db.prepare("SELECT 1 AS x FROM materials WHERE id='mA'").get()).toBeUndefined();
  });
});

describe("F-02 / 6. atomicity", () => {
  it("rolls back remap, deletion, alternative pointers and revision together", () => {
    seedProject("p1", 5);
    seedItem("i1", "p1", "mA");
    db.prepare("UPDATE materials SET alternative_material_id='mA' WHERE id='mC'").run();

    const before = {
      itemMaterial: db.prepare("SELECT material_id AS m FROM project_items WHERE id='i1'").get().m,
      alternative: db.prepare("SELECT alternative_material_id AS a FROM materials WHERE id='mC'").get().a,
      sourceExists: !!db.prepare("SELECT 1 AS x FROM materials WHERE id='mA'").get(),
      revision: revisionOf("p1"),
    };

    // Fail the merge at its last statement, after the remap has already run.
    db.exec(
      `CREATE TRIGGER rc_block_material_delete BEFORE DELETE ON materials
       BEGIN SELECT RAISE(ABORT, 'RC_TEST_FAULT'); END;`
    );
    try {
      expect(() => mergeMaterials("mB", "mA")).toThrow(/RC_TEST_FAULT/);
    } finally {
      db.exec("DROP TRIGGER rc_block_material_delete");
    }

    expect({
      itemMaterial: db.prepare("SELECT material_id AS m FROM project_items WHERE id='i1'").get().m,
      alternative: db.prepare("SELECT alternative_material_id AS a FROM materials WHERE id='mC'").get().a,
      sourceExists: !!db.prepare("SELECT 1 AS x FROM materials WHERE id='mA'").get(),
      revision: revisionOf("p1"),
    }).toEqual(before);
  });
});

describe("F-02 / 7-8. stale full snapshot after a merge", () => {
  const staleReplay = (projectId, snapshot) =>
    updateProject(projectId, { ...snapshot, expectedRevision: snapshot.revision, items: snapshot.items });

  it("rejects a purchasable stale snapshot with PROJECT_REVISION_CONFLICT, not ITEM_VALIDATION", () => {
    seedProject("p1", 5);
    seedItem("i1", "p1", "mA", "material");
    const snapshot = loadProject("p1");
    expect(snapshot.revision).toBe(5);

    mergeMaterials("mB", "mA");

    let thrown = null;
    try { staleReplay("p1", snapshot); } catch (e) { thrown = e; }
    expect(thrown).not.toBeNull();
    expect(thrown.code).toBe("PROJECT_REVISION_CONFLICT");
    expect(thrown.code).not.toBe("ITEM_VALIDATION");
    expect(thrown.expectedRevision).toBe(5);
    expect(thrown.currentRevision).toBe(6);
    expect(db.prepare("SELECT material_id AS m FROM project_items WHERE id='i1'").get().m).toBe("mB");
    expect(orphanRows()).toEqual([]);
  });

  it.each(["note", "video", "internal_note", "subtotal", "cooling_spec"])(
    "rejects a stale snapshot for non-purchasable line type %s and creates no orphan",
    (itemType) => {
      seedProject("p1", 5);
      seedItem("i1", "p1", "mA", itemType);
      const snapshot = loadProject("p1");

      mergeMaterials("mB", "mA");

      let thrown = null;
      try { staleReplay("p1", snapshot); } catch (e) { thrown = e; }
      expect(thrown).not.toBeNull();
      expect(thrown.code).toBe("PROJECT_REVISION_CONFLICT");
      expect(db.prepare("SELECT material_id AS m FROM project_items WHERE id='i1'").get().m).toBe("mB");
      expect(orphanRows()).toEqual([]);
    }
  );
});

describe("F-02 / 9. field-scoped write control", () => {
  it("keeps working on the post-merge basis and preserves the remapped material", () => {
    seedProject("p1", 5);
    seedItem("i1", "p1", "mA");
    mergeMaterials("mB", "mA");

    const current = revisionOf("p1");
    const patched = patchItem("p1", "i1", { qty: 99, clientComment: "после слияния" });

    expect(patched.materialId).toBe("mB");
    expect(Number(patched.qty)).toBe(99);
    // patchItem itself is field-scoped; the route wraps it in mutateWithRevision.
    expect(revisionOf("p1")).toBe(current);
  });
});

describe("F-02 / 10. external stale writer control", () => {
  it("still rejects a genuinely stale full snapshot with 409 and preserves the winner's write", () => {
    seedProject("p1", 5);
    seedItem("i1", "p1", "mC");
    const actorOneSnapshot = loadProject("p1");

    updateProject("p1", { expectedRevision: actorOneSnapshot.revision, name: "actor2 wrote" });

    let thrown = null;
    try {
      updateProject("p1", {
        ...actorOneSnapshot,
        expectedRevision: actorOneSnapshot.revision,
        name: "actor1 stale",
      });
    } catch (e) { thrown = e; }

    expect(thrown?.code).toBe("PROJECT_REVISION_CONFLICT");
    expect(loadProject("p1").name).toBe("actor2 wrote");
  });
});

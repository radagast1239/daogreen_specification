/**
 * Backend delete authority over the farm domain.
 *
 * A builder save may drop an existing farm row only when the server can prove
 * the payload is authoritative for that row's section. Legacy-unmatched and
 * legacy-ambiguous rows are never dropped for being absent from the payload,
 * whatever client sent the request.
 *
 * Written so it also runs against BASE / b646134 unchanged: no candidate-only
 * imports, the error code is compared as a literal.
 *
 * Disposable SQLite only — no production DB.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { resolveFarmSections, filterSectionsForFarmType } from "../src/lib/farmSectionsConfig.js";

const HYDRATION_INCOMPLETE = "BUILDER_FARM_HYDRATION_INCOMPLETE";

const testId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const tempDir = path.join(os.tmpdir(), `daogreen-farm-delete-authority-${testId}`);
const tempDbPath = path.join(tempDir, "daogreen-test.db");
const tempUploads = path.join(tempDir, "uploads");

let db;
let loadProjectItems;
let updateProject;
let createProject;

const SECTIONS = [
  { id: "sec_mqcustom_a", name: "РАЗДЕЛ А" },
  { id: "sec_mqcustom_b", name: "РАЗДЕЛ Б" },
];
const SEC_A = SECTIONS[0].id;
const SEC_B = SECTIONS[1].id;
const GHOST_A = "OLD SECTION A";
const GHOST_B = "OLD SECTION B";

function settingsMap() {
  return { farmSections: JSON.stringify(SECTIONS) };
}

/** Every section the server itself resolves — builtin merge included. */
function serverSectionIds() {
  return filterSectionsForFarmType(resolveFarmSections(settingsMap()), "").map((s) => s.id);
}

function rev(id) {
  return Number(db.prepare("SELECT revision FROM projects WHERE id = ?").get(id)?.revision) || 1;
}

function itemIds(projectId) {
  return loadProjectItems(projectId).map((it) => it.id).sort();
}

/** Real builder farm rows carry `ln_*` ids — `it_*` would be SPEC_MANUAL. */
function row(id, sectionName, overrides = {}) {
  return {
    id,
    materialId: "mat_a",
    name: `Позиция ${id}`,
    unit: "шт.",
    module: sectionName,
    section: sectionName,
    category: "Прочее",
    qty: 1,
    price: 100,
    itemType: "material",
    includedInProject: true,
    enabled: true,
    visibleToClient: true,
    approved: true,
    status: "not_bought",
    ...overrides,
  };
}

function seed(items) {
  return createProject({ name: "AUTH", client: "C", status: "active", items, stellageConfigs: [] });
}

/**
 * A regenerated row for the same section but a different catalogue material, so
 * the section+material fallback in findGeneratedMatch cannot claim the existing
 * row. This is what an early-hydrated draft actually produces, and it is what
 * makes the stale rows unmatched — and therefore deletable on the old path.
 */
function freshRow(id, sectionName) {
  return row(id, sectionName, { materialId: "mat_b", name: `Новая ${id}` });
}

function save(projectId, patch) {
  const before = itemIds(projectId);
  const revBefore = rev(projectId);
  let code = null;
  let accepted = false;
  try {
    updateProject(projectId, {
      name: "AUTH",
      client: "C",
      expectedRevision: revBefore,
      builderSave: true,
      builderSaveMode: "full",
      stellageConfigs: [],
      ...patch,
    });
    accepted = true;
  } catch (e) {
    code = e?.code || e?.message || "ERR";
  }
  const after = itemIds(projectId);
  return {
    accepted,
    code,
    after,
    deleted: before.filter((id) => !after.includes(id)),
    revBefore,
    revAfter: rev(projectId),
  };
}

describe("farm delete authority (backend, real save path)", () => {
  beforeAll(async () => {
    fs.mkdirSync(tempUploads, { recursive: true });
    process.env.DATABASE_PATH = tempDbPath;
    process.env.DB_PATH = tempDbPath;
    process.env.UPLOAD_ROOT = tempUploads;
    process.env.NODE_ENV = "test";
    process.env.ADMIN_KEY = "test-admin-key";

    const dbMod = await import("../backend/src/db.js");
    await dbMod.initDb();
    db = dbMod.db;
    loadProjectItems = dbMod.loadProjectItems;
    const projects = await import("../backend/src/routes/projects.js");
    updateProject = projects.updateProject;
    createProject = projects.createProject;
  });

  afterAll(() => {
    try {
      db?.close?.();
    } catch {
      /* ignore */
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    db.exec("DELETE FROM project_items; DELETE FROM spec_versions; DELETE FROM projects; DELETE FROM materials; DELETE FROM settings;");
    db.prepare(`INSERT INTO materials (id, name, unit, category, base_price, module)
                VALUES ('mat_a', 'Материал А', 'шт.', 'Прочее', 100, 'general')`).run();
    db.prepare(`INSERT INTO materials (id, name, unit, category, base_price, module)
                VALUES ('mat_b', 'Материал Б', 'шт.', 'Прочее', 200, 'general')`).run();
    for (const [key, value] of Object.entries(settingsMap())) {
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(key, value);
    }
  });

  it("OLD CLIENT: legacy-unmatched rows survive a save with no hydration metadata", () => {
    const project = seed([row("ln_old_1", GHOST_A), row("ln_old_2", GHOST_B)]);

    // Old client echoes its stale display names back; on BASE and on b646134
    // that alone made both rows builder-owned, and neither could be claimed by
    // the regenerated rows, so both were deleted.
    const res = save(project.id, {
      items: [freshRow("ln_fresh_a", GHOST_A), freshRow("ln_fresh_b", GHOST_B)],
    });

    expect(res.deleted).toEqual([]);
    expect(itemIds(project.id)).toEqual(expect.arrayContaining(["ln_old_1", "ln_old_2"]));
    if (!res.accepted) {
      expect(res.code).toBe(HYDRATION_INCOMPLETE);
      expect(res.revAfter).toBe(res.revBefore);
    }
  });

  it("OLD CLIENT: empty payload cannot clear legacy-unmatched rows", () => {
    const project = seed([row("ln_old_1", GHOST_A), row("ln_old_2", GHOST_B)]);
    const res = save(project.id, { items: [] });
    expect(res.deleted).toEqual([]);
    if (!res.accepted) expect(res.revAfter).toBe(res.revBefore);
  });

  it("MIXED: modern follows save semantics, legacy_safe follows its mapped section, unmatched always kept", () => {
    const project = seed([
      row("ln_modern", "РАЗДЕЛ А", { farmSectionId: SEC_A }),
      row("ln_legacy_safe", "РАЗДЕЛ Б"),
      row("ln_legacy_unmatched", GHOST_A),
    ]);

    const res = save(project.id, {
      items: [],
      builderFarmHydration: { ready: true, sectionIds: serverSectionIds() },
    });

    expect(res.accepted).toBe(true);
    expect(res.deleted.sort()).toEqual(["ln_legacy_safe", "ln_modern"]);
    expect(itemIds(project.id)).toContain("ln_legacy_unmatched");
  });

  it("MIXED: authority over sec_A alone never reaches a sec_B row", () => {
    const project = seed([
      row("ln_modern_a", "РАЗДЕЛ А", { farmSectionId: SEC_A }),
      row("ln_modern_b", "РАЗДЕЛ Б", { farmSectionId: SEC_B }),
    ]);
    // A declaration that omits any resolved section is refused outright, so the
    // narrow-authority case is exercised through a section the server no longer has.
    const res = save(project.id, {
      items: [],
      builderFarmHydration: { ready: true, sectionIds: serverSectionIds() },
    });
    expect(res.deleted.sort()).toEqual(["ln_modern_a", "ln_modern_b"]);

    const project2 = seed([row("ln_gone_section", "УДАЛЁННЫЙ", { farmSectionId: "sec_deleted_2019" })]);
    const res2 = save(project2.id, {
      items: [],
      builderFarmHydration: { ready: true, sectionIds: serverSectionIds() },
    });
    expect(res2.accepted).toBe(true);
    expect(res2.deleted).toEqual([]);
  });

  it("duplicate section names are deduped by server resolution, so no ambiguous domain reaches the merge", () => {
    const dup = JSON.stringify([{ id: "sec_dup_1", name: "ДУБЛЬ" }, { id: "sec_dup_2", name: "ДУБЛЬ" }]);
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('farmSections', ?)").run(dup);
    const resolved = filterSectionsForFarmType(resolveFarmSections({ farmSections: dup }), "");
    // Exactly one «ДУБЛЬ» survives, so the legacy name stays SAFE_EXACT_UNIQUE.
    expect(resolved.filter((s) => s.name === "ДУБЛЬ")).toHaveLength(1);

    const project = seed([row("ln_dup", "ДУБЛЬ"), row("ln_ghost", GHOST_A)]);
    const res = save(project.id, {
      items: [],
      builderFarmHydration: { ready: true, sectionIds: resolved.map((s) => s.id) },
    });
    expect(res.accepted).toBe(true);
    expect(res.deleted).toEqual(["ln_dup"]);
    expect(itemIds(project.id)).toContain("ln_ghost");
  });

  describe("missing metadata matrix", () => {
    const cases = {
      A_no_metadata: undefined,
      B_partial: { ready: true, sectionIds: [SEC_A] },
      C_forged_subset: { ready: true, sectionIds: ["sec_mqcustom_a"] },
      D_forged_superset: null, // filled per-run: every resolved id plus a forged one
      E_valid: null,           // filled per-run: exactly the resolved ids
    };

    for (const name of Object.keys(cases)) {
      it(`${name}: legacy rows survive; modern rows die only under proven authority`, () => {
        const project = seed([
          row("ln_modern", "РАЗДЕЛ А", { farmSectionId: SEC_A }),
          row("ln_legacy_safe", "РАЗДЕЛ Б"),
          row("ln_legacy_unmatched", GHOST_A),
          row("ln_orphan_sid", "УДАЛЁННЫЙ", { farmSectionId: "sec_deleted_2019" }),
        ]);
        let hydration = cases[name];
        if (name === "D_forged_superset") hydration = { ready: true, sectionIds: [...serverSectionIds(), "forged_extra"] };
        if (name === "E_valid") hydration = { ready: true, sectionIds: serverSectionIds() };

        const res = save(project.id, {
          items: [freshRow("ln_fresh", GHOST_A)],
          ...(hydration === undefined ? {} : { builderFarmHydration: hydration }),
        });

        // Never deletable, in any of the five shapes.
        expect(res.deleted).not.toContain("ln_legacy_unmatched");
        expect(res.deleted).not.toContain("ln_orphan_sid");

        if (name === "D_forged_superset" || name === "E_valid") {
          expect(res.accepted).toBe(true);
          expect(res.deleted.sort()).toEqual(["ln_legacy_safe", "ln_modern"]);
        } else if (name === "A_no_metadata") {
          // Accepted or rejected, but never destructive.
          expect(res.deleted).toEqual([]);
        } else {
          expect(res.accepted).toBe(false);
          expect(res.code).toBe(HYDRATION_INCOMPLETE);
          expect(res.deleted).toEqual([]);
          expect(res.revAfter).toBe(res.revBefore);
        }
      });
    }
  });

  it("procurement work still blocks deletion of an authoritative modern row", () => {
    const project = seed([
      row("ln_bought", "РАЗДЕЛ А", { farmSectionId: SEC_A, status: "bought", actualPrice: 42 }),
      row("ln_plain", "РАЗДЕЛ А", { farmSectionId: SEC_A }),
    ]);
    const res = save(project.id, {
      items: [],
      builderFarmHydration: { ready: true, sectionIds: serverSectionIds() },
    });
    expect(res.deleted).toEqual(["ln_plain"]);
    expect(itemIds(project.id)).toContain("ln_bought");
  });
});

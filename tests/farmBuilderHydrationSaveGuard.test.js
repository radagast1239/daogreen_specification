/**
 * Real backend fail-closed guard for incomplete farm-builder hydration.
 * Disposable SQLite only — no production DB.
 */
import { describe, it, expect, beforeEach, beforeAll, afterAll } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { BUILDER_FARM_HYDRATION_INCOMPLETE } from "../shared/farmBuilderHydration.js";
import { FARM_SECTIONS } from "../src/data/farmSections.js";
import { resolveFarmSections } from "../src/lib/farmSectionsConfig.js";

const testId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const tempDir = path.join(os.tmpdir(), `daogreen-farm-hydrate-guard-${testId}`);
const tempDbPath = path.join(tempDir, "daogreen-test.db");
const tempUploads = path.join(tempDir, "uploads");

let db;
let loadProjectItems;
let updateProject;
let createProject;

function rev(id) {
  return Number(db.prepare("SELECT revision FROM projects WHERE id = ?").get(id)?.revision) || 1;
}

function resolvedSectionIds() {
  return resolveFarmSections({}).map((s) => s.id);
}

/**
 * Real builder farm rows carry `ln_*` ids (blankLine → uid("ln")). An `it_*` id
 * is classified SPEC_MANUAL and preserved on every revision, so a fixture using
 * one cannot demonstrate the destructive regression at all.
 */
function farmItem(id, overrides = {}) {
  const sec = FARM_SECTIONS.find((s) => s.id === "sec_klimat") || FARM_SECTIONS[0];
  return {
    id,
    materialId: "mat_farm",
    name: "Климат позиция",
    unit: "шт.",
    module: sec.name,
    section: sec.name,
    farmSectionId: sec.id,
    category: "Климат",
    qty: 2,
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

describe("backend farm hydration destructive guard (P0)", () => {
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
    db.exec("DELETE FROM project_items; DELETE FROM spec_versions; DELETE FROM projects; DELETE FROM materials;");
    db.prepare(`
      INSERT INTO materials (id, name, unit, category, base_price, module,
                             supplier, link, photo_url, client_section, client_subsection)
      VALUES ('mat_farm', 'Климат позиция', 'шт.', 'Климат', 100, 'general',
              'Каталог', 'https://example.test/x', 'https://example.test/p.jpg', 'Климат', 'Вентиляция')
    `).run();
  });

  it("DATA_LOSS_ATTACK: incomplete hydration is rejected and existing BUILDER rows remain", () => {
    const created = createProject({
      name: "Farm P0",
      client: "C",
      status: "active",
      items: [farmItem("ln_farm_keep")],
      stellageConfigs: [],
    });
    expect(loadProjectItems(created.id)).toHaveLength(1);

    let thrown;
    try {
      updateProject(created.id, {
        name: "Farm P0",
        client: "C",
        builderSave: true,
        builderSaveMode: "full",
        expectedRevision: rev(created.id),
        items: [],
        stellageConfigs: [],
      });
    } catch (e) {
      thrown = e;
    }
    expect(thrown?.code).toBe(BUILDER_FARM_HYDRATION_INCOMPLETE);
    expect(loadProjectItems(created.id).map((it) => it.id)).toEqual(["ln_farm_keep"]);
  });

  it("incomplete builderFarmHydration payload is rejected", () => {
    const created = createProject({
      name: "Farm P0",
      client: "C",
      status: "active",
      items: [farmItem("ln_farm_keep")],
    });
    let thrown;
    try {
      updateProject(created.id, {
        builderSave: true,
        builderSaveMode: "full",
        expectedRevision: rev(created.id),
        items: [],
        builderFarmHydration: { ready: true, sectionIds: ["sec_klimat"] },
      });
    } catch (e) {
      thrown = e;
    }
    expect(thrown?.code).toBe(BUILDER_FARM_HYDRATION_INCOMPLETE);
    expect(loadProjectItems(created.id)).toHaveLength(1);
  });

  it("LEGIT_ZERO_SELECTION: hydrated section with 0 included may clear that section", () => {
    const created = createProject({
      name: "Farm P0",
      client: "C",
      status: "active",
      items: [farmItem("ln_farm_clear")],
    });
    const saved = updateProject(created.id, {
      name: "Farm P0",
      client: "C",
      builderSave: true,
      builderSaveMode: "full",
      expectedRevision: rev(created.id),
      items: [],
      stellageConfigs: [],
      builderFarmHydration: { ready: true, sectionIds: resolvedSectionIds() },
    });
    expect(saved).toBeTruthy();
    expect(loadProjectItems(created.id).find((it) => it.id === "ln_farm_clear")).toBeFalsy();
  });

  it("unmatched legacy section name is preserved even on hydrated save", () => {
    const created = createProject({
      name: "Farm P0",
      client: "C",
      status: "active",
      items: [farmItem("ln_unmatched", {
        id: "ln_unmatched",
        section: "Призрачный раздел 2019",
        module: "Призрачный раздел 2019",
        farmSectionId: "",
      })],
    });
    updateProject(created.id, {
      name: "Farm P0",
      client: "C",
      builderSave: true,
      builderSaveMode: "full",
      expectedRevision: rev(created.id),
      items: [],
      stellageConfigs: [],
      builderFarmHydration: { ready: true, sectionIds: resolvedSectionIds() },
    });
    expect(loadProjectItems(created.id).map((it) => it.id)).toContain("ln_unmatched");
  });

  it("persists farm_section_id on new builder items", () => {
    const sec = FARM_SECTIONS.find((s) => s.id === "sec_klimat");
    const created = createProject({
      name: "Farm P0",
      client: "C",
      status: "active",
      items: [],
    });
    updateProject(created.id, {
      name: "Farm P0",
      client: "C",
      builderSave: true,
      builderSaveMode: "full",
      expectedRevision: rev(created.id),
      items: [farmItem("ln_new_stamp", { farmSectionId: sec.id, section: sec.name })],
      stellageConfigs: [],
      builderFarmHydration: { ready: true, sectionIds: resolvedSectionIds() },
    });
    const row = loadProjectItems(created.id).find((it) => it.id === "ln_new_stamp");
    expect(row.farmSectionId).toBe(sec.id);
  });
});

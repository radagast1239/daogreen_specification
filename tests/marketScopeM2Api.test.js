import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const express = require("../backend/node_modules/express");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "daogreen-m2-api-"));
const tempDb = path.join(tempRoot, "api.db");

let db;
let server;
let baseUrl;
let projects;
const mats = {};

async function request(method, urlPath, body) {
  const response = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

function line(id, materialId, overrides = {}) {
  return {
    id,
    materialId,
    name: `Line ${id}`,
    unit: "шт.",
    module: "M2",
    section: "M2",
    category: "Прочее",
    qty: 1,
    price: 10,
    itemType: "material",
    includedInProject: true,
    enabled: true,
    visibleToClient: true,
    approved: true,
    status: "not_bought",
    ...overrides,
  };
}

async function createProject(scope, items = [], name = "M2 project") {
  const result = await request("POST", "/api/projects", { name, marketScope: scope, items });
  expect(result.status).toBe(201);
  return result.body;
}

beforeAll(async () => {
  process.env.DATABASE_PATH = tempDb;
  process.env.UPLOAD_ROOT = path.join(tempRoot, "uploads");
  process.env.NODE_ENV = "test";
  vi.resetModules();
  const dbMod = await import("../backend/src/db.js");
  const projectsMod = await import("../backend/src/routes/projects.js");
  const materialsApi = (await import("../backend/src/routes/materialsApi.js")).default;
  const { initActivityLog } = await import("../backend/src/services/activityLog.js");
  db = dbMod.db;
  projects = projectsMod;
  dbMod.initDb();
  initActivityLog();

  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use("/api/projects", projectsMod.default);
  app.use("/api/materials", materialsApi);
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  for (const [id, catalogScope, unit, basePrice] of [
    ["m2_d1", "domestic", "м", 100],
    ["m2_d2", "domestic", "шт.", 200],
    ["m2_f1", "foreign", "м", 10],
    ["m2_f2", "foreign", "шт.", 20],
    ["m2_f3", "foreign", "шт.", 30],
  ]) {
    const created = await request("POST", "/api/materials", {
      id, name: id, catalogScope, unit, basePrice, defaultQty: 1,
    });
    expect(created.status).toBe(201);
    mats[id] = created.body;
  }
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  try { db.close(); } catch { /* already closed */ }
  delete process.env.DATABASE_PATH;
  delete process.env.UPLOAD_ROOT;
  vi.resetModules();
  fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("M2 project-scoped availability and direct API enforcement", () => {
  it("returns D-only for domestic, D+F for foreign, while global/direct GET remain unrestricted", async () => {
    const domestic = await createProject("domestic", [], "list domestic");
    const foreign = await createProject("foreign", [], "list foreign");

    const domesticList = await request("GET", `/api/projects/${domestic.id}/available-materials`);
    const foreignList = await request("GET", `/api/projects/${foreign.id}/available-materials`);
    const globalList = await request("GET", "/api/materials");
    const directForeign = await request("GET", `/api/materials/${mats.m2_f1.id}`);
    const ids = (result) => result.body.map((m) => m.id).filter((id) => id.startsWith("m2_")).sort();

    expect(domesticList.status).toBe(200);
    expect(ids(domesticList)).toEqual(["m2_d1", "m2_d2"]);
    expect(ids(foreignList)).toEqual(["m2_d1", "m2_d2", "m2_f1", "m2_f2", "m2_f3"]);
    expect(ids(globalList)).toEqual(["m2_d1", "m2_d2", "m2_f1", "m2_f2", "m2_f3"]);
    expect(directForeign).toMatchObject({ status: 200, body: { id: "m2_f1", catalogScope: "foreign" } });
  });

  it("enforces all four direct-add combinations and leaves manual items unchanged", async () => {
    const domestic = await createProject("domestic", [], "add domestic");
    const foreign = await createProject("foreign", [], "add foreign");

    const dPlusD = await request("POST", `/api/projects/${domestic.id}/items`, {
      ...line("add_dd", "m2_d1"), expectedRevision: domestic.revision,
    });
    expect(dPlusD.status).toBe(201);

    const dPlusF = await request("POST", `/api/projects/${domestic.id}/items`, {
      ...line("add_df", "m2_f1"), expectedRevision: dPlusD.body.revision,
    });
    expect(dPlusF).toMatchObject({
      status: 409,
      body: { code: "MATERIAL_NOT_AVAILABLE_FOR_PROJECT_MARKET" },
    });
    expect(db.prepare("SELECT COUNT(*) c FROM project_items WHERE id='add_df'").get().c).toBe(0);

    const fPlusD = await request("POST", `/api/projects/${foreign.id}/items`, {
      ...line("add_fd", "m2_d1"), expectedRevision: foreign.revision,
    });
    expect(fPlusD.status).toBe(201);
    const fPlusF = await request("POST", `/api/projects/${foreign.id}/items`, {
      ...line("add_ff", "m2_f1"), expectedRevision: fPlusD.body.revision,
    });
    expect(fPlusF.status).toBe(201);

    const manual = await request("POST", `/api/projects/${domestic.id}/items`, {
      id: "manual_note",
      name: "Manual note",
      itemType: "internal_note",
      module: "M2",
      section: "M2",
      qty: 0,
      price: 0,
      expectedRevision: dPlusD.body.revision,
    });
    expect(manual.status).toBe(201);
  });

  it("preserves existing foreign links across market switch, edits, bulk save, refresh and clone", async () => {
    const initial = await createProject("foreign", [
      line("pres_d", "m2_d1"),
      line("pres_f1", "m2_f1", { price: 17, status: "bought", actualPrice: 16, clientComment: "keep" }),
      line("pres_f2", "m2_f2"),
    ], "preservation");

    const switched = await request("PATCH", `/api/projects/${initial.id}`, {
      expectedRevision: initial.revision,
      marketScope: "domestic",
    });
    expect(switched).toMatchObject({ status: 200, body: { marketScope: "domestic" } });
    expect(switched.body.items.find((it) => it.id === "pres_f1")).toMatchObject({
      materialId: "m2_f1", price: 17, status: "bought", actualPrice: 16, clientComment: "keep",
    });

    const edited = await request("PATCH", `/api/projects/${initial.id}/items/pres_f1`, {
      expectedRevision: switched.body.revision,
      qty: 7,
      price: 19,
    });
    expect(edited).toMatchObject({ status: 200, body: { materialId: "m2_f1", qty: 7, price: 19 } });

    const beforeBulk = (await request("GET", `/api/projects/${initial.id}`)).body;
    const bulk = await request("PATCH", `/api/projects/${initial.id}`, {
      expectedRevision: edited.body.revision,
      items: beforeBulk.items.map((it) => it.id === "pres_f2" ? { ...it, status: "bought" } : it),
    });
    expect(bulk.status).toBe(200);
    expect(bulk.body.items.filter((it) => it.materialId?.startsWith("m2_f"))).toHaveLength(2);

    const refreshed = await request("POST", `/api/projects/${initial.id}/items/refresh-from-material`, {
      expectedRevision: bulk.body.revision,
      itemIds: ["pres_f1"],
      fields: ["price"],
    });
    expect(refreshed.status).toBe(200);

    const current = (await request("GET", `/api/projects/${initial.id}`)).body;
    const clone = await request("POST", `/api/projects/${initial.id}/duplicate`, { mode: "copy_as_is" });
    expect(clone.status).toBe(201);
    expect(clone.body.marketScope).toBe("domestic");
    expect(clone.body.items.filter((it) => it.materialId?.startsWith("m2_f"))).toHaveLength(2);

    const rejected = await request("POST", `/api/projects/${initial.id}/items`, {
      ...line("pres_new_f3", "m2_f3"), expectedRevision: current.revision,
    });
    expect(rejected.status).toBe(409);
  });

  it("rejects a foreign row hidden among 100 rows and materialId changes with zero partial mutation", async () => {
    const project = await createProject("domestic", [line("atomic_keep", "m2_d1", { qty: 4 })], "atomic");
    const payload = Array.from({ length: 100 }, (_, index) =>
      line(`atomic_${index}`, index === 73 ? "m2_f1" : "m2_d1"));
    const rejected = await request("PATCH", `/api/projects/${project.id}`, {
      expectedRevision: project.revision,
      items: payload,
    });
    expect(rejected).toMatchObject({ status: 409, body: { code: "MATERIAL_NOT_AVAILABLE_FOR_PROJECT_MARKET" } });
    expect(db.prepare("SELECT id, material_id, qty FROM project_items WHERE project_id=?").all(project.id)).toEqual([
      expect.objectContaining({ id: "atomic_keep", material_id: "m2_d1", qty: 4 }),
    ]);

    const changedId = await request("PATCH", `/api/projects/${project.id}`, {
      expectedRevision: project.revision,
      items: [line("atomic_keep", "m2_f2", { qty: 4 })],
    });
    expect(changedId.status).toBe(409);
    expect(db.prepare("SELECT material_id FROM project_items WHERE id='atomic_keep'").get().material_id).toBe("m2_d1");
  });

  it("guards import-from-project and section-template paths atomically", async () => {
    const source = await createProject("foreign", [
      line("src_d", "m2_d1", { module: "Imported", section: "Imported" }),
      line("src_f", "m2_f1", { module: "Imported", section: "Imported" }),
    ], "source");
    const target = await createProject("domestic", [line("target_keep", "m2_d2")], "target");

    const imported = await request("POST", `/api/projects/${target.id}/import-from-project`, {
      expectedRevision: target.revision,
      sourceProjectId: source.id,
      kind: "selected",
      itemIds: ["src_d", "src_f"],
      skipExisting: false,
    });
    expect(imported).toMatchObject({
      status: 409,
      body: { code: "MATERIAL_NOT_AVAILABLE_FOR_PROJECT_MARKET" },
    });
    expect(db.prepare("SELECT id FROM project_items WHERE project_id=? ORDER BY id").all(target.id)).toEqual([
      { id: "target_keep" },
    ]);

    const savedTemplate = await request(
      "POST",
      `/api/projects/${source.id}/sections/${encodeURIComponent("Imported")}/save-template`,
      { name: "foreign template" },
    );
    expect(savedTemplate.status).toBe(201);
    const appliedDomestic = await request("POST", `/api/projects/${target.id}/apply-section-template`, {
      expectedRevision: target.revision,
      templateId: savedTemplate.body.id,
    });
    expect(appliedDomestic.status).toBe(409);
    expect(db.prepare("SELECT COUNT(*) c FROM project_items WHERE project_id=?").get(target.id).c).toBe(1);

    const foreignTarget = await createProject("foreign", [], "foreign template target");
    const appliedForeign = await request("POST", `/api/projects/${foreignTarget.id}/apply-section-template`, {
      expectedRevision: foreignTarget.revision,
      templateId: savedTemplate.body.id,
    });
    expect(appliedForeign.status).toBe(200);
    expect(appliedForeign.body.added).toHaveLength(2);
  });
});

describe("M2 project-scoped list performance", () => {
  it("uses one SQL scope predicate and remains practical at 1000 materials", () => {
    const insert = db.prepare("INSERT INTO materials (id, name, catalog_scope, unit, category, module) VALUES (?, ?, ?, 'шт.', 'Perf', '')");
    db.transaction(() => {
      for (let i = 0; i < 1000; i += 1) insert.run(`perf_${i}`, `Perf ${i}`, i % 2 ? "foreign" : "domestic");
    })();
    const started = performance.now();
    const list = projects.listMaterialsForProject({ id: "perf_project", marketScope: "domestic" });
    const elapsedMs = performance.now() - started;
    expect(list.filter((m) => m.id.startsWith("perf_"))).toHaveLength(500);
    expect(elapsedMs).toBeLessThan(1500);
  });
});

/**
 * Drives the real project API the way the M4 admin UI does: availability comes
 * from the server-derived project-scoped endpoint, never from a client-supplied
 * scope, and switching a market never rewrites project content.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildNewProjectPayload } from "../shared/projectCreation.js";
import { countForeignLinkedItems } from "../src/lib/projectMarket.js";

const require = createRequire(import.meta.url);
const express = require("../backend/node_modules/express");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "daogreen-m4-"));

let db;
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

/** Exactly what the picker calls: project id only, no scope hints. */
async function availableMaterialIds(projectId) {
  const result = await request("GET", `/api/projects/${projectId}/available-materials`);
  expect(result.status).toBe(200);
  return result.body.map((m) => m.id).filter((id) => /^[DF]\d$/.test(id)).sort();
}

function line(id, materialId, overrides = {}) {
  return {
    id, materialId, name: `L ${id}`, unit: "шт.", module: "M4", section: "M4",
    category: "Прочее", qty: 1, price: 10, itemType: "material",
    includedInProject: true, enabled: true, visibleToClient: true, approved: true,
    status: "not_bought", ...overrides,
  };
}

async function makeProject(marketScope, items = [], name = "M4") {
  const created = await request("POST", "/api/projects", { name, marketScope, items });
  expect(created.status).toBe(201);
  return created.body;
}

beforeAll(async () => {
  process.env.DATABASE_PATH = path.join(tempRoot, "m4.db");
  process.env.UPLOAD_ROOT = path.join(tempRoot, "uploads");
  process.env.NODE_ENV = "test";
  vi.resetModules();
  const dbMod = await import("../backend/src/db.js");
  const projectsApi = (await import("../backend/src/routes/projects.js")).default;
  const materialsApi = (await import("../backend/src/routes/materialsApi.js")).default;
  const { initActivityLog } = await import("../backend/src/services/activityLog.js");
  db = dbMod.db;
  dbMod.initDb();
  initActivityLog();

  const app = express();
  app.use(express.json({ limit: "3mb" }));
  app.use("/api/projects", projectsApi);
  app.use("/api/materials", materialsApi);
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  for (const [id, catalogScope] of [["D1", "domestic"], ["D2", "domestic"], ["F1", "foreign"], ["F2", "foreign"]]) {
    const created = await request("POST", "/api/materials", {
      id, name: `mat ${id}`, catalogScope, unit: "шт.", basePrice: 100, defaultQty: 1, category: "Прочее",
    });
    expect(created.status).toBe(201);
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

describe("M4 project creation carries the market", () => {
  it("defaults a new project to Россия", async () => {
    const payload = buildNewProjectPayload({ name: "Default market" });
    expect(payload.marketScope).toBe("domestic");
    const created = await request("POST", "/api/projects", payload);
    expect(created.status).toBe(201);
    expect(created.body.marketScope).toBe("domestic");
  });

  it("creates a foreign project when the admin picks За рубежом", async () => {
    const payload = {
      ...buildNewProjectPayload({ name: "Foreign market", marketScope: "foreign" }),
      items: [line("create_f1", "F1")],
    };
    expect(payload.marketScope).toBe("foreign");
    const created = await request("POST", "/api/projects", payload);
    expect(created.status).toBe(201);
    expect(created.body.marketScope).toBe("foreign");
    expect(created.body.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "create_f1", materialId: "F1" }),
    ]));
    // survives a reload — not local-only state
    const reloaded = await request("GET", `/api/projects/${created.body.id}`);
    expect(reloaded.body.marketScope).toBe("foreign");
    expect(reloaded.body.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "create_f1", materialId: "F1" }),
    ]));
    expect(await availableMaterialIds(created.body.id)).toEqual(["D1", "D2", "F1", "F2"]);
  });

  it("rejects an adversarial foreign link in a domestic create atomically", async () => {
    const before = db.prepare("SELECT COUNT(*) c FROM projects").get().c;
    const rejected = await request("POST", "/api/projects", {
      ...buildNewProjectPayload({ name: "Adversarial domestic", marketScope: "domestic" }),
      items: [line("blocked_create_f1", "F1")],
    });
    expect(rejected).toMatchObject({
      status: 409,
      body: { code: "MATERIAL_NOT_AVAILABLE_FOR_PROJECT_MARKET" },
    });
    expect(db.prepare("SELECT COUNT(*) c FROM projects").get().c).toBe(before);
    expect(db.prepare("SELECT COUNT(*) c FROM project_items WHERE id = ?").get("blocked_create_f1").c).toBe(0);
  });

  it("never infers a market from currency", async () => {
    const payload = buildNewProjectPayload({ name: "AED domestic", currency: "AED", currencyCode: "AED" });
    expect(payload.marketScope).toBe("domestic");
  });

  it("keeps the required market and currency combinations independent", () => {
    expect(buildNewProjectPayload({ name: "foreign RUB", marketScope: "foreign", currency: "RUB" }))
      .toMatchObject({ marketScope: "foreign", currency: "RUB" });
    expect(buildNewProjectPayload({ name: "foreign AED", marketScope: "foreign", currency: "AED" }))
      .toMatchObject({ marketScope: "foreign", currency: "AED" });
    expect(buildNewProjectPayload({ name: "domestic AED", marketScope: "domestic", currency: "AED" }))
      .toMatchObject({ marketScope: "domestic", currency: "AED" });
  });
});

describe("M4 picker availability comes from the server", () => {
  it("offers domestic only to a Россия project and both catalogues to За рубежом", async () => {
    const domestic = await makeProject("domestic", [], "picker domestic");
    const foreign = await makeProject("foreign", [], "picker foreign");
    expect(await availableMaterialIds(domestic.id)).toEqual(["D1", "D2"]);
    expect(await availableMaterialIds(foreign.id)).toEqual(["D1", "D2", "F1", "F2"]);
  });

  it("ignores any scope the browser tries to supply", async () => {
    const domestic = await makeProject("domestic", [], "forged scope");
    const forged = await request(
      "GET",
      `/api/projects/${domestic.id}/available-materials?marketScope=foreign&catalogScopes=foreign&allowedScopes=foreign`,
    );
    expect(forged.body.map((m) => m.id).filter((id) => /^[DF]\d$/.test(id)).sort()).toEqual(["D1", "D2"]);
  });

  it("follows the saved market after a switch, in both directions", async () => {
    const project = await makeProject("domestic", [], "live switch");
    expect(await availableMaterialIds(project.id)).toEqual(["D1", "D2"]);

    const toForeign = await request("PATCH", `/api/projects/${project.id}`, {
      expectedRevision: project.revision, marketScope: "foreign",
    });
    expect(toForeign.status).toBe(200);
    expect(await availableMaterialIds(project.id)).toEqual(["D1", "D2", "F1", "F2"]);

    const back = await request("PATCH", `/api/projects/${project.id}`, {
      expectedRevision: toForeign.body.revision, marketScope: "domestic",
    });
    expect(back.status).toBe(200);
    expect(await availableMaterialIds(project.id)).toEqual(["D1", "D2"]);
  });

  it("keeps an existing foreign link out of the pick list while the row still resolves", async () => {
    const project = await makeProject("foreign", [line("keep_f", "F1")], "existing foreign");
    await request("PATCH", `/api/projects/${project.id}`, {
      expectedRevision: project.revision, marketScope: "domestic",
    });
    // not offered for a NEW link…
    expect(await availableMaterialIds(project.id)).toEqual(["D1", "D2"]);
    // …but the persisted row is untouched and still resolvable
    const reloaded = await request("GET", `/api/projects/${project.id}`);
    expect(reloaded.body.items.find((i) => i.id === "keep_f")).toMatchObject({ materialId: "F1" });
  });
});

describe("M4 switching a market never rewrites project content", () => {
  it("preserves every business field of an existing foreign row", async () => {
    const project = await makeProject("foreign", [
      line("pres_f", "F1", {
        qty: 7, price: 19, actualPrice: 16, status: "bought", clientComment: "keep",
        section: "Секция", sortOrder: 3, visibleToClient: true,
      }),
      line("pres_d", "D1"),
    ], "preservation");

    const before = db.prepare("SELECT * FROM project_items WHERE project_id = ? ORDER BY id").all(project.id);
    const switched = await request("PATCH", `/api/projects/${project.id}`, {
      expectedRevision: project.revision, marketScope: "domestic",
    });
    expect(switched.status).toBe(200);
    expect(switched.body.marketScope).toBe("domestic");

    const after = db.prepare("SELECT * FROM project_items WHERE project_id = ? ORDER BY id").all(project.id);
    expect(after).toEqual(before);
  });

  it("reports the right number of foreign rows for the warning", async () => {
    const project = await makeProject("foreign", [
      line("w_f1", "F1"), line("w_f2", "F2"), line("w_d", "D1"),
      { ...line("w_manual", null), itemType: "note", materialId: null },
    ], "warning count");
    const materials = (await request("GET", "/api/materials")).body;
    const reloaded = await request("GET", `/api/projects/${project.id}`);
    expect(countForeignLinkedItems(reloaded.body.items, materials)).toBe(2);
  });

  it("leaves currency and client language alone when the market changes", async () => {
    const project = await makeProject("domestic", [], "independence");
    const withMeta = await request("PATCH", `/api/projects/${project.id}`, {
      expectedRevision: project.revision,
      currency: "AED",
      manualParams: { ...(project.manualParams || {}), clientLanguage: "en" },
    });
    expect(withMeta.status).toBe(200);

    const switched = await request("PATCH", `/api/projects/${project.id}`, {
      expectedRevision: withMeta.body.revision, marketScope: "foreign",
    });
    expect(switched.status).toBe(200);
    expect(switched.body).toMatchObject({ marketScope: "foreign", currency: "AED" });
    expect(switched.body.manualParams.clientLanguage).toBe("en");
  });

  it("keeps foreign + Russian client language independent in both directions", async () => {
    const project = await makeProject("foreign", [], "foreign Russian");
    const russian = await request("PATCH", `/api/projects/${project.id}`, {
      expectedRevision: project.revision,
      manualParams: { ...(project.manualParams || {}), clientLanguage: "ru" },
    });
    expect(russian.body).toMatchObject({ marketScope: "foreign" });
    expect(russian.body.manualParams.clientLanguage).toBe("ru");
    const domestic = await request("PATCH", `/api/projects/${project.id}`, {
      expectedRevision: russian.body.revision,
      marketScope: "domestic",
    });
    expect(domestic.body.manualParams.clientLanguage).toBe("ru");
  });

  it("does not change the market when only the currency changes", async () => {
    const project = await makeProject("foreign", [], "currency only");
    const patched = await request("PATCH", `/api/projects/${project.id}`, {
      expectedRevision: project.revision, currency: "₽",
    });
    expect(patched.body.marketScope).toBe("foreign");
  });
});

describe("M4 clone follows the cloned project's market", () => {
  it("keeps a foreign clone foreign and offers both catalogues", async () => {
    const project = await makeProject("foreign", [line("cl_f", "F1")], "clone foreign");
    const clone = await request("POST", `/api/projects/${project.id}/duplicate`, { mode: "copy_as_is" });
    expect(clone.status).toBe(201);
    expect(clone.body.marketScope).toBe("foreign");
    expect(await availableMaterialIds(clone.body.id)).toEqual(["D1", "D2", "F1", "F2"]);
  });

  it("keeps a domestic clone domestic while preserving its legacy foreign row", async () => {
    const project = await makeProject("foreign", [line("cl2_f", "F1")], "clone domestic");
    await request("PATCH", `/api/projects/${project.id}`, {
      expectedRevision: project.revision, marketScope: "domestic",
    });
    const clone = await request("POST", `/api/projects/${project.id}/duplicate`, { mode: "copy_as_is" });
    expect(clone.status).toBe(201);
    expect(clone.body.marketScope).toBe("domestic");
    expect(clone.body.items.some((i) => i.materialId === "F1")).toBe(true);
    expect(await availableMaterialIds(clone.body.id)).toEqual(["D1", "D2"]);
  });
});

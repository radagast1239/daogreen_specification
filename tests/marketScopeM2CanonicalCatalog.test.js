import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const express = require("../backend/node_modules/express");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "daogreen-m2-catalog-"));
const tempDb = path.join(tempRoot, "catalog.db");

let db;
let server;
let baseUrl;
let materials;
let merge;

async function request(method, urlPath, body) {
  const response = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

beforeAll(async () => {
  process.env.DATABASE_PATH = tempDb;
  process.env.UPLOAD_ROOT = path.join(tempRoot, "uploads");
  process.env.NODE_ENV = "test";
  vi.resetModules();
  const dbMod = await import("../backend/src/db.js");
  materials = await import("../backend/src/routes/materials.js");
  merge = await import("../backend/src/services/materialMerge.js");
  const materialsApi = (await import("../backend/src/routes/materialsApi.js")).default;
  const adminApi = (await import("../backend/src/routes/admin.js")).default;
  db = dbMod.db;
  dbMod.initDb();

  const app = express();
  app.use(express.json({ limit: "3mb" }));
  app.use("/api/materials", materialsApi);
  app.use("/api/admin", adminApi);
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
  db.exec("DELETE FROM project_items; DELETE FROM projects; DELETE FROM materials; DELETE FROM modules; DELETE FROM settings;");
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  try { db.close(); } catch { /* already closed */ }
  delete process.env.DATABASE_PATH;
  delete process.env.UPLOAD_ROOT;
  vi.resetModules();
  fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("M2 canonical catalogs are domestic-only", () => {
  it("accepts a domestic module reference and rejects a foreign one through the real material API", async () => {
    const domestic = await request("POST", "/api/materials", {
      id: "canon_d", name: "Domestic canonical", catalogScope: "domestic", modules: ["Canonical"], defaultQty: 1,
    });
    expect(domestic.status).toBe(201);

    const foreign = await request("POST", "/api/materials", {
      id: "canon_f", name: "Foreign canonical", catalogScope: "foreign", modules: ["Canonical"], defaultQty: 1,
    });
    expect(foreign).toMatchObject({
      status: 409,
      body: { code: "FOREIGN_MATERIAL_CANONICAL_CATALOG_CONFLICT" },
    });
    expect(db.prepare("SELECT COUNT(*) c FROM materials WHERE id='canon_f'").get().c).toBe(0);
  });

  it("blocks domestic-to-foreign scope flip while canonically referenced, but allows unreferenced flips", async () => {
    materials.createMaterial({ id: "flip_ref", name: "Referenced", modules: ["Canonical"], defaultQty: 1 });
    const blocked = await request("PATCH", "/api/materials/flip_ref", { catalogScope: "foreign" });
    expect(blocked).toMatchObject({ status: 409, body: { code: "FOREIGN_MATERIAL_CANONICAL_CATALOG_CONFLICT" } });
    expect(materials.getMaterial("flip_ref").catalogScope).toBe("domestic");

    materials.createMaterial({ id: "flip_free", name: "Unreferenced", defaultQty: 1 });
    const allowed = await request("PATCH", "/api/materials/flip_free", { catalogScope: "foreign" });
    expect(allowed).toMatchObject({ status: 200, body: { catalogScope: "foreign" } });
  });

  it("rejects foreign farm/stellage settings references before any setting is written", async () => {
    materials.createMaterial({ id: "settings_f", name: "Foreign free", catalogScope: "foreign", defaultQty: 1 });
    const result = await request("PATCH", "/api/admin/settings", {
      companyName: "must not commit",
      farmSectionCatalogs: JSON.stringify({ sec_1: [{ materialId: "settings_f", defaultQty: 1 }] }),
      stellageModuleCatalogs: JSON.stringify({ mod_1: [{ materialId: "settings_f", defaultQty: 1 }] }),
    });
    expect(result).toMatchObject({ status: 409, body: { code: "FOREIGN_MATERIAL_CANONICAL_CATALOG_CONFLICT" } });
    expect(db.prepare("SELECT COUNT(*) c FROM settings").get().c).toBe(0);
  });

  it("preserves scope during duplicateModule and atomically rejects an invalid foreign canonical fixture", () => {
    const source = materials.createModule({ id: "mod_src", name: "Source", type: "general" });
    db.prepare(`
      INSERT INTO materials (id, name, catalog_scope, unit, category, module, modules_json)
      VALUES ('dup_foreign', 'Foreign fixture', 'foreign', 'шт.', 'Прочее', ?, ?)
    `).run(source.name, JSON.stringify([source.name]));

    expect(() => materials.duplicateModule(source.id)).toThrowError(
      expect.objectContaining({ code: "FOREIGN_MATERIAL_CANONICAL_CATALOG_CONFLICT" }),
    );
    expect(db.prepare("SELECT COUNT(*) c FROM modules").get().c).toBe(1);
    expect(db.prepare("SELECT catalog_scope FROM materials WHERE id='dup_foreign'").get().catalog_scope).toBe("foreign");
  });
});

describe("M2 duplicate and merge scope isolation", () => {
  function seed(id, name, scope) {
    db.prepare(`
      INSERT INTO materials (id, name, catalog_scope, unit, category, module)
      VALUES (?, ?, ?, 'шт.', 'Прочее', '')
    `).run(id, name, scope);
  }

  it("groups duplicate identities only within catalogScope", () => {
    seed("dd1", "Same", "domestic");
    seed("dd2", " same ", "domestic");
    seed("ff1", "Foreign same", "foreign");
    seed("ff2", " foreign   same ", "foreign");
    seed("cross_f", "Same", "foreign");

    const groups = merge.findDuplicateGroups();
    expect(groups.map((group) => [group.catalogScope, group.items.map((m) => m.id).sort()])).toEqual([
      ["foreign", ["ff1", "ff2"]],
      ["domestic", ["dd1", "dd2"]],
    ]);
    expect(groups.some((group) => group.items.some((m) => m.id === "cross_f"))).toBe(false);
  });

  it("rejects cross-scope merge with 409 before project-item rewrites", async () => {
    seed("merge_d", "Merge", "domestic");
    seed("merge_f", "Merge", "foreign");
    db.prepare("INSERT INTO projects (id, name, client_token) VALUES ('merge_p', 'P', 'token')").run();
    db.prepare(`
      INSERT INTO project_items (id, project_id, material_id, module, name, unit, category)
      VALUES ('merge_item', 'merge_p', 'merge_f', '', 'Line', 'шт.', 'Прочее')
    `).run();

    const rejected = await request("POST", "/api/materials/merge", {
      keepId: "merge_d", duplicateId: "merge_f",
    });
    expect(rejected).toMatchObject({ status: 409, body: { code: "MATERIAL_MERGE_SCOPE_CONFLICT" } });
    expect(db.prepare("SELECT material_id FROM project_items WHERE id='merge_item'").get().material_id).toBe("merge_f");
    expect(db.prepare("SELECT COUNT(*) c FROM materials WHERE id='merge_f'").get().c).toBe(1);
  });

  it("retains existing same-scope merge behavior for domestic and foreign pairs", () => {
    for (const scope of ["domestic", "foreign"]) {
      seed(`${scope}_keep`, `Keep ${scope}`, scope);
      seed(`${scope}_dup`, `Dup ${scope}`, scope);
      expect(merge.mergeMaterials(`${scope}_keep`, `${scope}_dup`)).toMatchObject({ ok: true });
      expect(db.prepare("SELECT COUNT(*) c FROM materials WHERE id=?").get(`${scope}_dup`).c).toBe(0);
    }
  });
});

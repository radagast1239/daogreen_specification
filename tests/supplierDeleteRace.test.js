/**
 * F-02: two SQLite connections cannot orphan materials.supplier_id.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const express = require("../backend/node_modules/express");

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "daogreen-supplier-race-"));
const tempDb = path.join(tempRoot, "race.db");

let db;
let createMaterial;
let server;
let baseUrl;

function orphans(connection) {
  return connection.prepare(`
    SELECT m.id, m.supplier_id
    FROM materials m
    LEFT JOIN suppliers s ON s.id = m.supplier_id
    WHERE m.supplier_id IS NOT NULL AND s.id IS NULL
  `).all();
}

function openSecond() {
  const conn = new DatabaseSync(tempDb);
  conn.exec("PRAGMA foreign_keys = ON");
  return conn;
}

async function request(method, urlPath, body) {
  const response = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed = {};
  if (text) {
    try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
  }
  return { status: response.status, body: parsed };
}

beforeAll(async () => {
  process.env.DATABASE_PATH = tempDb;
  process.env.UPLOAD_ROOT = path.join(tempRoot, "uploads");
  process.env.NODE_ENV = "test";
  vi.resetModules();
  const dbMod = await import("../backend/src/db.js");
  const materialsMod = await import("../backend/src/routes/materials.js");
  const materialsApi = (await import("../backend/src/routes/materialsApi.js")).default;
  const suppliersApi = (await import("../backend/src/routes/suppliersApi.js")).default;
  db = dbMod.db;
  dbMod.initDb();
  createMaterial = materialsMod.createMaterial;
  const app = express();
  app.use(express.json({ limit: "3mb" }));
  app.use("/api/materials", materialsApi);
  app.use("/api/suppliers", suppliersApi);
  server = (await import("node:http")).createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  try { db.close(); } catch { /* ignore */ }
  delete process.env.DATABASE_PATH;
  delete process.env.UPLOAD_ROOT;
  vi.resetModules();
  fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

beforeEach(() => {
  db.prepare("DELETE FROM materials").run();
  db.prepare("DELETE FROM suppliers").run();
});

describe("F-02 two-connection race", () => {
  it("CASE A — link wins: later delete is 409 and the link stays valid", async () => {
    db.prepare("INSERT INTO suppliers (id, name, phone, site, note) VALUES ('sup_a','GROST','','','')").run();
    const conn2 = openSecond();
    conn2.exec("BEGIN IMMEDIATE");
    conn2.prepare(`
      INSERT INTO materials (id, name, unit, module, category, supplier, supplier_id)
      VALUES ('m_link', 'Bolt', 'шт.', 'general', 'Прочее', 'GROST', 'sup_a')
    `).run();
    conn2.exec("COMMIT");
    conn2.close();

    const deleted = await request("DELETE", "/api/suppliers/sup_a");
    expect(deleted.status).toBe(409);
    expect(deleted.body.code).toBe("SUPPLIER_IN_USE");
    expect(db.prepare("SELECT id FROM suppliers WHERE id='sup_a'").get()).toBeTruthy();
    expect(db.prepare("SELECT supplier_id FROM materials WHERE id='m_link'").get().supplier_id).toBe("sup_a");
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(orphans(db)).toEqual([]);
  });

  it("CASE B — delete wins: later link is rejected and no dangling id", async () => {
    db.prepare("INSERT INTO suppliers (id, name, phone, site, note) VALUES ('sup_a','GROST','','','')").run();
    const conn2 = openSecond();
    conn2.exec("BEGIN IMMEDIATE");
    conn2.prepare("DELETE FROM suppliers WHERE id='sup_a'").run();
    conn2.exec("COMMIT");
    conn2.close();

    expect(() => createMaterial({
      name: "Bolt",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
    })).toThrow(/Supplier not found/);
    expect(db.prepare("SELECT id FROM suppliers WHERE id='sup_a'").get()).toBeUndefined();
    expect(db.prepare("SELECT COUNT(*) AS c FROM materials").get().c).toBe(0);
    expect(orphans(db)).toEqual([]);
  });

  it("reviewer attack: count=0 then concurrent link then delete cannot orphan", async () => {
    db.prepare("INSERT INTO suppliers (id, name, phone, site, note) VALUES ('sup_a','GROST','','','')").run();
    const countBefore = db.prepare(`
      SELECT COUNT(*) AS c FROM materials
      WHERE supplier_id='sup_a' OR (supplier_id IS NULL AND supplier='GROST')
    `).get().c;
    expect(countBefore).toBe(0);

    const conn2 = openSecond();
    conn2.prepare(`
      INSERT INTO materials (id, name, unit, module, category, supplier, supplier_id)
      VALUES ('m_race', 'Bolt', 'шт.', 'general', 'Прочее', 'GROST', 'sup_a')
    `).run();
    conn2.close();

    const deleted = await request("DELETE", "/api/suppliers/sup_a");
    expect(deleted.status).toBe(409);
    expect(db.prepare("SELECT id FROM suppliers WHERE id='sup_a'").get()).toBeTruthy();
    expect(orphans(db)).toEqual([]);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });
});

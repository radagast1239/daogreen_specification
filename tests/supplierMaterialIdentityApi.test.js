/**
 * HTTP surface for SUPPLIER_MATERIAL_IDENTITY_MINIMAL_FIX.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const express = require("../backend/node_modules/express");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "daogreen-supplier-id-api-"));
const tempDb = path.join(tempRoot, "identity-api.db");

let db;
let server;
let baseUrl;

async function request(method, urlPath, body) {
  const response = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed = {};
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { raw: text };
    }
  }
  return { status: response.status, body: parsed };
}

beforeAll(async () => {
  process.env.DATABASE_PATH = tempDb;
  process.env.UPLOAD_ROOT = path.join(tempRoot, "uploads");
  process.env.NODE_ENV = "test";
  vi.resetModules();
  const dbMod = await import("../backend/src/db.js");
  const materialsApi = (await import("../backend/src/routes/materialsApi.js")).default;
  const suppliersApi = (await import("../backend/src/routes/suppliersApi.js")).default;
  db = dbMod.db;
  dbMod.initDb();

  const app = express();
  app.use(express.json({ limit: "3mb" }));
  app.use("/api/materials", materialsApi);
  app.use("/api/suppliers", suppliersApi);
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  try { db.close(); } catch { /* already closed */ }
  delete process.env.DATABASE_PATH;
  delete process.env.UPLOAD_ROOT;
  vi.resetModules();
  fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

beforeEach(() => {
  db.prepare("DELETE FROM materials").run();
  db.prepare("DELETE FROM suppliers").run();
});

function seedSupplier(id, name, extras = {}) {
  db.prepare("INSERT INTO suppliers (id, name, phone, site, note) VALUES (?, ?, ?, ?, ?)").run(
    id,
    name,
    extras.phone || "",
    extras.site || "",
    extras.note || "",
  );
}

function materialRow(id) {
  return db.prepare("SELECT id, supplier, supplier_id FROM materials WHERE id = ?").get(id);
}

describe("GET /api/suppliers materialCount", () => {
  it("counts linked materials by supplier_id, not leftover name text", async () => {
    seedSupplier("sup_a", "Card A");
    seedSupplier("sup_b", "Card B");
    const linked = await request("POST", "/api/materials", {
      name: "Linked",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
    });
    expect(linked.status).toBe(201);
    const leftover = await request("POST", "/api/materials", {
      name: "Orphan text",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplier: "No such card",
    });
    expect(leftover.status).toBe(201);
    db.prepare("UPDATE materials SET supplier = ? WHERE id = ?").run("Card A", leftover.body.id);

    const listed = await request("GET", "/api/suppliers");
    expect(listed.status).toBe(200);
    const cardA = listed.body.find((s) => s.id === "sup_a");
    const cardB = listed.body.find((s) => s.id === "sup_b");
    expect(cardA.materialCount).toBe(2);
    expect(cardB.materialCount).toBe(0);
  });
});

describe("rename mirror and identity-preserving edits", () => {
  it("PATCH name updates linked catalog text and keeps the same supplier_id", async () => {
    seedSupplier("sup_a", "Old Name");
    const created = await request("POST", "/api/materials", {
      name: "Bolt",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
    });
    expect(created.status).toBe(201);
    expect(materialRow(created.body.id)).toEqual({
      id: created.body.id,
      supplier: "Old Name",
      supplier_id: "sup_a",
    });

    const patched = await request("PATCH", "/api/suppliers/sup_a", { name: "New Name" });
    expect(patched.status).toBe(200);
    expect(patched.body.name).toBe("New Name");
    expect(materialRow(created.body.id)).toEqual({
      id: created.body.id,
      supplier: "New Name",
      supplier_id: "sup_a",
    });
  });

  it("site and phone edits preserve supplier_id and mirror text", async () => {
    seedSupplier("sup_a", "Card A", { phone: "111", site: "https://old.example" });
    const created = await request("POST", "/api/materials", {
      name: "Bolt",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
    });
    const site = await request("PATCH", "/api/suppliers/sup_a", { site: "https://new.example" });
    expect(site.status).toBe(200);
    expect(site.body.site).toBe("https://new.example/");
    expect(materialRow(created.body.id)).toEqual({
      id: created.body.id,
      supplier: "Card A",
      supplier_id: "sup_a",
    });

    const phone = await request("PATCH", "/api/suppliers/sup_a", { phone: "999" });
    expect(phone.status).toBe(200);
    expect(phone.body.phone).toBe("999");
    expect(materialRow(created.body.id)).toEqual({
      id: created.body.id,
      supplier: "Card A",
      supplier_id: "sup_a",
    });
  });
});

describe("DELETE /api/suppliers/:id", () => {
  it("returns 409 SUPPLIER_IN_USE and does not unlink or delete", async () => {
    seedSupplier("sup_a", "Card A");
    const created = await request("POST", "/api/materials", {
      name: "Pipe",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
    });
    expect(created.status).toBe(201);

    const deleted = await request("DELETE", "/api/suppliers/sup_a");
    expect(deleted.status).toBe(409);
    expect(deleted.body).toEqual({
      code: "SUPPLIER_IN_USE",
      materialCount: 1,
    });
    expect(db.prepare("SELECT id FROM suppliers WHERE id = ?").get("sup_a")).toBeTruthy();
    expect(materialRow(created.body.id)).toEqual({
      id: created.body.id,
      supplier: "Card A",
      supplier_id: "sup_a",
    });
  });

  it("returns 204 for an unused supplier", async () => {
    seedSupplier("sup_free", "Unused");
    const deleted = await request("DELETE", "/api/suppliers/sup_free");
    expect(deleted.status).toBe(204);
    expect(db.prepare("SELECT id FROM suppliers WHERE id = ?").get("sup_free")).toBeUndefined();
  });
});

describe("material write HTTP identity", () => {
  it("rejects an unknown supplierId with 404", async () => {
    const created = await request("POST", "/api/materials", {
      name: "X",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "missing",
    });
    expect(created.status).toBe(404);
    expect(created.body.code).toBe("SUPPLIER_NOT_FOUND");
  });

  it("keeps unmatched free-text supplier as NULL", async () => {
    const created = await request("POST", "/api/materials", {
      name: "Foreign pipe",
      unit: "м.п.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplier: "Local supplier",
    });
    expect(created.status).toBe(201);
    expect(created.body.supplierId).toBeNull();
    expect(created.body.supplier).toBe("Local supplier");
    expect(materialRow(created.body.id).supplier_id).toBeNull();
  });
});

describe("supplier site validation", () => {
  it("rejects unsafe site URLs on POST and PATCH", async () => {
    const created = await request("POST", "/api/suppliers", {
      name: "Bad",
      site: "javascript:alert(1)",
    });
    expect(created.status).toBe(400);
    expect(created.body.code).toBe("SUPPLIER_SITE_UNSAFE");

    seedSupplier("sup_a", "Card A");
    const patched = await request("PATCH", "/api/suppliers/sup_a", {
      site: "data:text/html,hi",
    });
    expect(patched.status).toBe(400);
    expect(patched.body.code).toBe("SUPPLIER_SITE_UNSAFE");
  });
});

describe("F-01 HTTP explicit null", () => {
  it("POST supplierId:null + GROST does not auto-link", async () => {
    seedSupplier("sup_a", "GROST");
    const created = await request("POST", "/api/materials", {
      name: "Bolt",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: null,
      supplier: "GROST",
    });
    expect(created.status).toBe(201);
    expect(created.body.supplierId).toBeNull();
    expect(created.body.supplier).toBe("GROST");
    expect(materialRow(created.body.id).supplier_id).toBeNull();
  });

  it("PATCH supplierId:null unlinks a previously linked material", async () => {
    seedSupplier("sup_a", "GROST");
    const created = await request("POST", "/api/materials", {
      name: "Bolt",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
    });
    const updated = await request("PATCH", `/api/materials/${created.body.id}`, {
      supplierId: null,
      supplier: "GROST",
    });
    expect(updated.status).toBe(200);
    expect(updated.body.supplierId).toBeNull();
    expect(materialRow(created.body.id).supplier_id).toBeNull();
  });

  it("PATCH without supplierId keeps identity", async () => {
    seedSupplier("sup_a", "GROST");
    const created = await request("POST", "/api/materials", {
      name: "Bolt",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
    });
    const updated = await request("PATCH", `/api/materials/${created.body.id}`, {
      clientNote: "x",
    });
    expect(updated.status).toBe(200);
    expect(updated.body.supplierId).toBe("sup_a");
    expect(materialRow(created.body.id).supplier_id).toBe("sup_a");
  });
});

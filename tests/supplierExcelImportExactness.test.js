/**
 * F-03: real XLSX import must exact-match supplier text.
 * Trim/casefold before identity is forbidden.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parseExcelBuffer } from "../backend/src/services/excelImport.js";
import { applyExactSupplierIdentityForImport } from "../backend/src/services/supplierMaterialIdentity.js";
import { HEADERS, XLSX_MIME } from "./helpers/spreadsheetFixtures.js";

const require = createRequire(import.meta.url);
const express = require("../backend/node_modules/express");
const XLSX = require("../backend/node_modules/xlsx");

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "daogreen-supplier-xlsx-"));
const tempDb = path.join(tempRoot, "xlsx.db");

let db;
let server;
let baseUrl;

const ROWS = [
  HEADERS,
  ["Exact GROST", "шт.", 1, 10, "GROST", "Прочее", "", ""],
  ["Trailing space", "шт.", 1, 10, "GROST ", "Прочее", "", ""],
  ["Leading space", "шт.", 1, 10, " GROST", "Прочее", "", ""],
  ["Lowercase", "шт.", 1, 10, "grost", "Прочее", "", ""],
  ["Missing card", "шт.", 1, 10, "Missing", "Прочее", "", ""],
  ["Blank supplier", "шт.", 1, 10, "", "Прочее", "", ""],
];

function supplierXlsx() {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(ROWS);
  // Force literal strings so SheetJS cannot coerce away surrounding spaces.
  ws.E3 = { t: "s", v: "GROST " };
  ws.E4 = { t: "s", v: " GROST" };
  ws.E5 = { t: "s", v: "grost" };
  XLSX.utils.book_append_sheet(wb, ws, "Проточка");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
}

async function postImport(buffer) {
  const form = new FormData();
  form.set("file", new File([buffer], "suppliers.xlsx", { type: XLSX_MIME }));
  form.set("module", "general");
  form.set("mode", "merge");
  form.set("photos", "false");
  const response = await fetch(`${baseUrl}/api/materials/import/excel`, {
    method: "POST",
    body: form,
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

function rowByName(name) {
  return db.prepare("SELECT name, supplier, supplier_id FROM materials WHERE name = ?").get(name);
}

beforeAll(async () => {
  process.env.DATABASE_PATH = tempDb;
  process.env.UPLOAD_ROOT = path.join(tempRoot, "uploads");
  process.env.NODE_ENV = "test";
  vi.resetModules();
  const dbMod = await import("../backend/src/db.js");
  const materialsApi = (await import("../backend/src/routes/materialsApi.js")).default;
  db = dbMod.db;
  dbMod.initDb();
  const app = express();
  app.use("/api/materials", materialsApi);
  server = http.createServer(app);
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
  db.prepare("INSERT INTO suppliers (id, name, phone, site, note) VALUES ('sup_G', 'GROST', '', '', '')").run();
});

describe("F-03 real XLSX supplier exactness", () => {
  it("parseExcelBuffer preserves raw supplier cell text including spaces", () => {
    const parsed = parseExcelBuffer(supplierXlsx(), "general");
    const byName = Object.fromEntries(parsed.materials.map((m) => [m.name, m.supplier]));
    expect(byName["Exact GROST"]).toBe("GROST");
    expect(byName["Trailing space"]).toBe("GROST ");
    expect(byName["Leading space"]).toBe(" GROST");
    expect(byName["Lowercase"]).toBe("grost");
    expect(byName["Missing card"]).toBe("Missing");
    expect(byName["Blank supplier"]).toBe("");
  });

  it("mutation proof: trimming before exact match would wrongly link spaced variants", () => {
    const parsed = parseExcelBuffer(supplierXlsx(), "general");
    const trimmedCopy = parsed.materials.map((row) => ({
      ...row,
      supplier: String(row.supplier ?? "").trim(),
    }));
    const mutated = applyExactSupplierIdentityForImport(db, trimmedCopy);
    expect(mutated.find((m) => m.name === "Trailing space").supplierId).toBe("sup_G");
    expect(mutated.find((m) => m.name === "Leading space").supplierId).toBe("sup_G");
    const exact = applyExactSupplierIdentityForImport(db, parsed.materials);
    expect(exact.find((m) => m.name === "Trailing space").supplierId).toBeNull();
    expect(exact.find((m) => m.name === "Leading space").supplierId).toBeNull();
    expect(exact.find((m) => m.name === "Exact GROST").supplierId).toBe("sup_G");
  });

  it("POST /api/materials/import/excel persists exact links and raw free text", async () => {
    const imported = await postImport(supplierXlsx());
    expect(imported.status).toBe(200);
    expect(imported.body.imported).toBe(6);

    expect(rowByName("Exact GROST")).toEqual({
      name: "Exact GROST",
      supplier: "GROST",
      supplier_id: "sup_G",
    });
    expect(rowByName("Trailing space")).toEqual({
      name: "Trailing space",
      supplier: "GROST ",
      supplier_id: null,
    });
    expect(rowByName("Leading space")).toEqual({
      name: "Leading space",
      supplier: " GROST",
      supplier_id: null,
    });
    expect(rowByName("Lowercase")).toEqual({
      name: "Lowercase",
      supplier: "grost",
      supplier_id: null,
    });
    expect(rowByName("Missing card")).toEqual({
      name: "Missing card",
      supplier: "Missing",
      supplier_id: null,
    });
    expect(rowByName("Blank supplier")).toEqual({
      name: "Blank supplier",
      supplier: "",
      supplier_id: null,
    });
    expect(db.prepare(`
      SELECT COUNT(*) AS c FROM materials
      WHERE supplier_id IS NOT NULL AND TRIM(supplier_id) = ''
    `).get().c).toBe(0);
  });
});

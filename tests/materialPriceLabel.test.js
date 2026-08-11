/**
 * A material has no currency of its own: basePrice is a plain catalog number and
 * the project decides the money semantics. The editor must therefore never
 * advertise a currency, for either catalogue.
 *
 * The suite runs on vitest's node environment (no DOM harness), so the editor
 * markup is asserted at source level and the value contract through the real API.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  applyCatalogScopeSelection,
  buildMaterialSavePayload,
} from "../src/lib/materialCatalogScope.js";

const require = createRequire(import.meta.url);
const express = require("../backend/node_modules/express");
const repoRoot = path.dirname(fileURLToPath(new URL("../package.json", import.meta.url)));
const pageSource = fs.readFileSync(
  path.join(repoRoot, "src/pages/admin/MaterialsPage.jsx"),
  "utf8",
);

/** The material edit modal only — the catalog table and price history are separate UI. */
function materialEditorSource() {
  const start = pageSource.indexOf('className="material-edit-modal"');
  const end = pageSource.indexOf("</Modal>", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return pageSource.slice(start, end);
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "daogreen-m31-price-"));
let db;
let server;
let baseUrl;
let materials;

async function request(method, urlPath, body) {
  const response = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

/** Mirrors MaterialsPage.save(): material row first, then the EN translation. */
async function saveThroughEditor(draft) {
  const { payload, translation } = buildMaterialSavePayload(draft);
  const saved = payload.id
    ? await request("PATCH", `/api/materials/${payload.id}`, payload)
    : await request("POST", "/api/materials", payload);
  if (saved.status >= 400) return saved;
  if (translation) await request("PUT", `/api/materials/${saved.body.id}/translation`, translation);
  return saved;
}

beforeAll(async () => {
  process.env.DATABASE_PATH = path.join(tempRoot, "m31.db");
  process.env.UPLOAD_ROOT = path.join(tempRoot, "uploads");
  process.env.NODE_ENV = "test";
  vi.resetModules();
  const dbMod = await import("../backend/src/db.js");
  materials = await import("../backend/src/routes/materials.js");
  const materialsApi = (await import("../backend/src/routes/materialsApi.js")).default;
  db = dbMod.db;
  dbMod.initDb();

  const app = express();
  app.use(express.json({ limit: "3mb" }));
  app.use("/api/materials", materialsApi);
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

describe("M3.1 material editor carries no currency claim", () => {
  it("labels the price field «Базовая цена»", () => {
    expect(materialEditorSource()).toContain(
      '<label htmlFor="material-base-price">Базовая цена</label>',
    );
  });

  it("no longer contains the old «Цена, ₽» label", () => {
    expect(pageSource).not.toContain("Цена, ₽");
  });

  it("shows no currency symbol or code anywhere in the editor", () => {
    const editor = materialEditorSource();
    for (const symbol of ["₽", "€", "£", "¥"]) {
      expect(editor).not.toContain(symbol);
    }
    // word boundaries: «За рубежом» must not read as a rouble abbreviation
    expect(editor).not.toMatch(/\b(AED|RUB|USD|EUR|дирхам)\b/i);
    expect(editor).not.toMatch(/руб\.|рубл/i);
  });

  it("uses one static label for both catalogues, not a scope-dependent one", () => {
    const editor = materialEditorSource();
    // A literal element cannot vary by catalogScope; there is exactly one of them.
    expect(editor.match(/Базовая цена/g)).toHaveLength(1);
    expect(editor).not.toMatch(/catalogScope[^\n]*Базовая цена/);
    expect(editor).not.toMatch(/Базовая цена[^\n]*catalogScope/);
    expect(editor).not.toMatch(/(englishFirst|catalogScope|foreign)[^\n]*(цена|Цена)/i);
  });

  it("keeps the price input bound to the same basePrice field", () => {
    const editor = materialEditorSource();
    expect(editor).toMatch(/id="material-base-price"[\s\S]{0,120}value=\{editing\.basePrice\}/);
    expect(editor).toMatch(/basePrice: Number\(e\.target\.value\) \|\| 0/);
  });
});

describe("M3.1 basePrice value contract is untouched", () => {
  it("round-trips a foreign 12.5 without conversion", async () => {
    const draft = applyCatalogScopeSelection(
      {
        name: "PPR Pipe PN20 25 mm",
        clientNote: "PN20 polypropylene pipe",
        unit: "шт.",
        basePrice: 12.5,
        supplier: "",
        defaultQty: 1,
      },
      "foreign",
    );
    const saved = await saveThroughEditor(draft);
    expect(saved.status).toBe(201);
    expect(materials.getMaterial(saved.body.id)).toMatchObject({
      catalogScope: "foreign",
      basePrice: 12.5,
    });
  });

  it("keeps an existing domestic price exactly as stored", async () => {
    const saved = await saveThroughEditor({
      name: "Труба PPR 25",
      unit: "шт.",
      basePrice: 250,
      defaultQty: 1,
    });
    expect(saved.status).toBe(201);
    const id = saved.body.id;
    expect(materials.getMaterial(id).basePrice).toBe(250);

    // editing an unrelated field must not touch the number
    await saveThroughEditor({
      ...materials.getMaterial(id),
      originalCatalogScope: "domestic",
      supplier: "ВентТорг",
    });
    expect(materials.getMaterial(id)).toMatchObject({ basePrice: 250, supplier: "ВентТорг" });
  });

  it("survives domestic → foreign → domestic with no price drift", async () => {
    const saved = await saveThroughEditor({
      name: "Материал для флипа",
      unit: "шт.",
      basePrice: 77.25,
      defaultQty: 1,
    });
    const id = saved.body.id;

    const toForeign = applyCatalogScopeSelection(
      { ...materials.getMaterial(id), originalCatalogScope: "domestic" },
      "foreign",
    );
    expect((await saveThroughEditor(toForeign)).status).toBe(200);
    expect(materials.getMaterial(id)).toMatchObject({ catalogScope: "foreign", basePrice: 77.25 });

    const backToDomestic = applyCatalogScopeSelection(
      { ...materials.getMaterial(id), originalCatalogScope: "foreign" },
      "domestic",
    );
    expect((await saveThroughEditor(backToDomestic)).status).toBe(200);
    expect(materials.getMaterial(id)).toMatchObject({ catalogScope: "domestic", basePrice: 77.25 });
  });

  it("applies no FX: the scope selection never rewrites basePrice", () => {
    const draft = { name: "X", basePrice: 12.5, supplier: "" };
    expect(applyCatalogScopeSelection(draft, "foreign").basePrice).toBe(12.5);
    expect(applyCatalogScopeSelection(draft, "domestic").basePrice).toBe(12.5);
    expect(buildMaterialSavePayload({ ...draft, catalogScope: "foreign" }).payload.basePrice).toBe(12.5);
  });
});

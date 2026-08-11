/**
 * Drives the real material API with exactly the payloads the M3 admin editor
 * builds, so the UI contract is proven end to end rather than in isolation.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  applyCatalogScopeSelection,
  buildMaterialSavePayload,
} from "../src/lib/materialCatalogScope.js";

const require = createRequire(import.meta.url);
const express = require("../backend/node_modules/express");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "daogreen-m3-materials-"));
const tempDb = path.join(tempRoot, "m3.db");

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
  if (saved.status >= 400) return { saved, translationResult: null };
  const translationResult = translation
    ? await request("PUT", `/api/materials/${saved.body.id}/translation`, translation)
    : null;
  return { saved, translationResult };
}

beforeAll(async () => {
  process.env.DATABASE_PATH = tempDb;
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

describe("M3 foreign material creation is English-first", () => {
  it("persists one English name/description into both canonical and EN translation", async () => {
    const draft = applyCatalogScopeSelection(
      {
        name: "PPR Pipe PN20 25 mm",
        clientNote: "PN20 polypropylene pipe for hydroponic installations",
        unit: "шт.",
        basePrice: 12.5,
        supplier: "",
        link: "https://example.invalid/ppr-pipe",
        photoUrl: "/uploads/materials/ppr-pipe.jpg",
        category: "Прочее",
        defaultQty: 1,
      },
      "foreign",
    );
    expect(draft.supplier).toBe("Local supplier");

    const { saved, translationResult } = await saveThroughEditor(draft);
    expect(saved.status).toBe(201);
    expect(translationResult.status).toBe(200);

    const reloaded = materials.getMaterial(saved.body.id);
    expect(reloaded).toMatchObject({
      catalogScope: "foreign",
      name: "PPR Pipe PN20 25 mm",
      nameEn: "PPR Pipe PN20 25 mm",
      descriptionEn: "PN20 polypropylene pipe for hydroponic installations",
      translationStatus: "translated",
      translationStale: false,
      supplier: "Local supplier",
      link: "https://example.invalid/ppr-pipe",
      photoUrl: "/uploads/materials/ppr-pipe.jpg",
      basePrice: 12.5,
    });
    expect(reloaded.clientNote).toBe("PN20 polypropylene pipe for hydroponic installations");
  });

  it("keeps the EN translation fresh when the foreign name is edited once", async () => {
    const created = await saveThroughEditor({
      name: "CPVC Pipe 25 mm",
      clientNote: "CPVC pipe",
      catalogScope: "foreign",
      unit: "шт.",
      basePrice: 9,
      defaultQty: 1,
    });
    const id = created.saved.body.id;

    const draft = { ...materials.getMaterial(id), originalCatalogScope: "foreign", name: "CPVC Pipe PN25 25 mm" };
    const { saved } = await saveThroughEditor(draft);
    expect(saved.status).toBe(200);

    expect(materials.getMaterial(id)).toMatchObject({
      name: "CPVC Pipe PN25 25 mm",
      nameEn: "CPVC Pipe PN25 25 mm",
      translationStatus: "translated",
      translationStale: false,
    });
  });

  it("syncs an edited foreign description into the EN translation", async () => {
    const created = await saveThroughEditor({
      name: "Drip Emitter 2 l/h",
      clientNote: "Pressure compensating emitter",
      catalogScope: "foreign",
      unit: "шт.",
      basePrice: 1,
      defaultQty: 1,
    });
    const id = created.saved.body.id;

    const draft = {
      ...materials.getMaterial(id),
      originalCatalogScope: "foreign",
      clientNote: "Pressure compensating emitter with anti-drain valve",
    };
    await saveThroughEditor(draft);

    expect(materials.getMaterial(id)).toMatchObject({
      clientNote: "Pressure compensating emitter with anti-drain valve",
      descriptionEn: "Pressure compensating emitter with anti-drain valve",
      translationStale: false,
    });
  });
});

describe("M3 domestic workflow is unchanged", () => {
  it("creates a domestic material with the existing separate RU/EN workflow", async () => {
    const draft = {
      name: "Труба PPR 25",
      clientNote: "Русское пояснение клиенту",
      unit: "шт.",
      basePrice: 250,
      supplier: "",
      defaultQty: 1,
      nameEn: "PPR pipe 25",
      descriptionEn: "English description",
      translationStatus: "translated",
    };
    const { saved } = await saveThroughEditor(draft);
    expect(saved.status).toBe(201);

    const reloaded = materials.getMaterial(saved.body.id);
    expect(reloaded).toMatchObject({
      catalogScope: "domestic",
      name: "Труба PPR 25",
      nameEn: "PPR pipe 25",
      descriptionEn: "English description",
      clientNote: "Русское пояснение клиенту",
    });
    // no Local supplier default leaked into the domestic creation path
    expect(reloaded.supplier).toBe("");
  });

  it("lets a domestic material edit only its EN translation without touching canonical RU", async () => {
    const created = await saveThroughEditor({
      name: "Кран шаровый 25",
      clientNote: "Русское пояснение",
      unit: "шт.",
      basePrice: 100,
      defaultQty: 1,
      nameEn: "Ball valve 25",
      translationStatus: "translated",
    });
    const id = created.saved.body.id;

    await saveThroughEditor({
      ...materials.getMaterial(id),
      originalCatalogScope: "domestic",
      nameEn: "Ball valve DN25",
      descriptionEn: "Brass ball valve",
    });

    expect(materials.getMaterial(id)).toMatchObject({
      name: "Кран шаровый 25",
      clientNote: "Русское пояснение",
      nameEn: "Ball valve DN25",
      descriptionEn: "Brass ball valve",
    });
  });
});

describe("M3 scope flips through the real API", () => {
  it("flips an unreferenced material both ways with no field drift", async () => {
    const created = await saveThroughEditor({
      name: "Свободный материал",
      unit: "шт.",
      basePrice: 77,
      supplier: "ВентТорг",
      link: "https://example.invalid/free",
      defaultQty: 1,
    });
    const id = created.saved.body.id;
    const before = materials.getMaterial(id);

    const toForeign = applyCatalogScopeSelection({ ...before, originalCatalogScope: "domestic" }, "foreign");
    expect((await saveThroughEditor(toForeign)).saved.status).toBe(200);
    const asForeign = materials.getMaterial(id);
    expect(asForeign.catalogScope).toBe("foreign");
    expect({ ...asForeign, catalogScope: "domestic", updatedAt: before.updatedAt })
      .toEqual({ ...before, updatedAt: before.updatedAt });

    const backToDomestic = applyCatalogScopeSelection({ ...asForeign, originalCatalogScope: "foreign" }, "domestic");
    expect((await saveThroughEditor(backToDomestic)).saved.status).toBe(200);
    const restored = materials.getMaterial(id);
    expect(restored.catalogScope).toBe("domestic");
    expect(restored).toMatchObject({
      name: "Свободный материал",
      supplier: "ВентТорг",
      link: "https://example.invalid/free",
      basePrice: 77,
    });
  });

  it("rejects a canonical-catalogue material with 409 and leaves it domestic", async () => {
    materials.createModule({ id: "m3_mod", name: "M3 Canonical", type: "general" });
    const created = await saveThroughEditor({
      name: "Материал в каталоге модулей",
      unit: "шт.",
      basePrice: 55,
      supplier: "ВентТорг",
      modules: ["M3 Canonical"],
      defaultQty: 1,
    });
    const id = created.saved.body.id;
    const before = materials.getMaterial(id);

    const flipped = applyCatalogScopeSelection({ ...before, originalCatalogScope: "domestic" }, "foreign");
    const { saved } = await saveThroughEditor(flipped);
    expect(saved).toMatchObject({
      status: 409,
      body: { code: "FOREIGN_MATERIAL_CANONICAL_CATALOG_CONFLICT" },
    });

    // nothing at all was written: scope, name and every other field survive
    expect(materials.getMaterial(id)).toEqual(before);
  });
});

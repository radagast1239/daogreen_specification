/**
 * Supplier publicComment + project specComment: schema, freeze, override, catalog safety.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parseReleaseSnapshot, patchTouchesClientDelivery, mergeLivePurchaseOverlay } from "../shared/projectPublishedRelease.js";
import { CLIENT_LIVE_PURCHASE_OVERLAY_FIELDS } from "../shared/publishedLiveOverlays.js";
import { resolveEffectiveSpecComment } from "../shared/specComment.js";
import { REFRESH_FROM_MATERIAL_FIELDS } from "../shared/itemTypes.js";
import { buildProjectItemFromMaterial } from "../src/lib/addProjectItemFromMaterial.js";
import { hydrateCatalogEditorLine } from "../src/lib/specLineCore.js";
import { buildProjectFromBuilder } from "../src/lib/projectBuilder.js";

const require = createRequire(import.meta.url);
const express = require("../backend/node_modules/express");

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "daogreen-spec-comments-"));
const tempDb = path.join(tempRoot, "comments.db");
const tempUploads = path.join(tempRoot, "uploads");

let db;
let saveItems;
let createVersion;
let loadProject;
let patchItem;
let planRefreshItemsFromMaterial;
let loadVersionRow;
let buildHistoricalClientPreview;
let buildClientProjectFromRelease;
let prepareSnapshotItemForClient;
let createMaterial;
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
    try { parsed = JSON.parse(text); } catch { parsed = { raw: text }; }
  }
  return { status: response.status, body: parsed };
}

beforeAll(async () => {
  fs.mkdirSync(tempUploads, { recursive: true });
  process.env.DATABASE_PATH = tempDb;
  process.env.UPLOAD_ROOT = tempUploads;
  process.env.NODE_ENV = "test";
  vi.resetModules();
  const dbMod = await import("../backend/src/db.js");
  const projectsMod = await import("../backend/src/routes/projects.js");
  const releaseMod = await import("../backend/src/services/publishedReleaseService.js");
  const materialsMod = await import("../backend/src/routes/materials.js");
  const suppliersApi = (await import("../backend/src/routes/suppliersApi.js")).default;
  db = dbMod.db;
  dbMod.initDb();
  saveItems = projectsMod.saveItems;
  createVersion = projectsMod.createVersion;
  loadProject = dbMod.loadProject;
  patchItem = projectsMod.patchItem;
  planRefreshItemsFromMaterial = projectsMod.planRefreshItemsFromMaterial;
  loadVersionRow = releaseMod.loadVersionRow;
  buildHistoricalClientPreview = releaseMod.buildHistoricalClientPreview;
  buildClientProjectFromRelease = releaseMod.buildClientProjectFromRelease;
  prepareSnapshotItemForClient = releaseMod.prepareSnapshotItemForClient;
  createMaterial = materialsMod.createMaterial;

  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use("/api/suppliers", suppliersApi);
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  delete process.env.DATABASE_PATH;
  delete process.env.UPLOAD_ROOT;
  vi.resetModules();
  try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch { /* ignore */ }
});

beforeEach(() => {
  db.prepare("DELETE FROM spec_versions").run();
  db.prepare("DELETE FROM project_items").run();
  db.prepare("DELETE FROM materials").run();
  db.prepare("DELETE FROM suppliers").run();
  db.prepare("DELETE FROM projects").run();
});

function seedSupplier(id, name, site, extras = {}) {
  db.prepare(
    "INSERT INTO suppliers (id, name, phone, site, note, public_comment) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(id, name, extras.phone || "", site, extras.note || "", extras.publicComment || "");
}

function seedProject(id = "p1") {
  db.prepare(`
    INSERT INTO projects (id, name, client, city, client_token, status, manual_params, rooms, currency, vat, version, comment, stellage_configs, revision)
    VALUES (?, 'Pub', 'Client', 'City', ?, 'active', '{}', '[]', '₽', 1, 0, '', '[]', 1)
  `).run(id, `token-${id}`);
}

function itemFromMaterial(material, overrides = {}) {
  return {
    id: "it1",
    materialId: material.id,
    name: material.name,
    unit: material.unit,
    module: "general",
    qty: 2,
    price: 100,
    supplier: material.supplier,
    visibleToClient: true,
    includedInProject: true,
    enabled: true,
    approved: true,
    itemType: "material",
    status: "not_bought",
    clientSection: "Каркас",
    clientSubsection: "Крепёж",
    clientNote: material.clientNote || "",
    specComment: "",
    clientComment: "",
    ...overrides,
  };
}

function snapshotOf(projectId, versionId) {
  return parseReleaseSnapshot(JSON.parse(loadVersionRow(projectId, versionId).snapshot));
}

function historicalClient(projectId, versionId) {
  return buildHistoricalClientPreview(projectId, versionId, loadProject(projectId)).project;
}

describe("schema", () => {
  it("adds public_comment and spec_comment as empty defaults", () => {
    const supplierCols = db.prepare("PRAGMA table_info(suppliers)").all().map((c) => c.name);
    const itemCols = db.prepare("PRAGMA table_info(project_items)").all().map((c) => c.name);
    expect(supplierCols).toContain("public_comment");
    expect(supplierCols).toContain("note");
    expect(itemCols).toContain("spec_comment");
    expect(itemCols).toContain("client_note");
    expect(itemCols).toContain("client_comment");
  });
});

describe("supplier admin CRUD", () => {
  it("keeps note and publicComment independently editable", async () => {
    const created = await request("POST", "/api/suppliers", {
      name: "GROST",
      site: "https://grost.example",
      note: "internal memo",
      publicComment: "Доставка 5 дней",
    });
    expect(created.status).toBe(201);
    expect(created.body.note).toBe("internal memo");
    expect(created.body.publicComment).toBe("Доставка 5 дней");

    const onlyPublic = await request("PATCH", `/api/suppliers/${created.body.id}`, {
      publicComment: "Доставка 10 дней",
    });
    expect(onlyPublic.body.note).toBe("internal memo");
    expect(onlyPublic.body.publicComment).toBe("Доставка 10 дней");

    const onlyNote = await request("PATCH", `/api/suppliers/${created.body.id}`, {
      note: "still internal",
    });
    expect(onlyNote.body.note).toBe("still internal");
    expect(onlyNote.body.publicComment).toBe("Доставка 10 дней");
  });
});

describe("supplier publication freeze", () => {
  it("freezes public comment in V1 and does not live-lookup later edits", () => {
    seedSupplier("sup_a", "GROST", "https://old.example", {
      note: "SECRET INTERNAL",
      publicComment: "Доставка 5 дней",
    });
    const material = createMaterial({
      name: "Bolt",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
      clientNote: "CATALOG SNAPSHOT",
    });
    seedProject("p1");
    saveItems("p1", [itemFromMaterial(material)]);
    const v1 = createVersion("p1", "admin", { force: true });
    const v1Snap = snapshotOf("p1", v1.id);
    expect(v1Snap.items[0].supplierPublicComment).toBe("Доставка 5 дней");
    expect(JSON.stringify(v1Snap.items[0])).not.toMatch(/SECRET INTERNAL/);

    const v1Raw = loadVersionRow("p1", v1.id).snapshot;
    db.prepare("UPDATE suppliers SET site = ?, public_comment = ?, note = ? WHERE id = ?").run(
      "https://new.example",
      "Доставка 10 дней",
      "new secret",
      "sup_a",
    );

    const v1Client = historicalClient("p1", v1.id);
    expect(v1Client.items[0].supplierSite).toBe("https://old.example/");
    expect(v1Client.items[0].supplierPublicComment).toBe("Доставка 5 дней");
    expect(v1Client.items[0]).not.toHaveProperty("note");
    expect(JSON.stringify(v1Client.items[0])).not.toMatch(/secret/i);
    expect(loadVersionRow("p1", v1.id).snapshot).toBe(v1Raw);

    const v2 = createVersion("p1", "admin", { force: true });
    const v2Client = historicalClient("p1", v2.id);
    expect(v2Client.items[0].supplierSite).toBe("https://new.example/");
    expect(v2Client.items[0].supplierPublicComment).toBe("Доставка 10 дней");
    expect(historicalClient("p1", v1.id).items[0].supplierPublicComment).toBe("Доставка 5 дней");
  });

  it("legacy snapshot without supplierPublicComment still renders name/site", () => {
    seedProject("p1");
    const dto = buildClientProjectFromRelease(
      { id: "p1", items: [], currency: "₽" },
      {
        schema: "legacy_items_array",
        items: [{
          id: "it1",
          name: "Legacy bolt",
          unit: "шт.",
          qty: 1,
          price: 10,
          supplier: "Old Card",
          visibleToClient: true,
          includedInProject: true,
          itemType: "material",
          status: "not_bought",
        }],
      },
      { historicalMode: true, overlayLive: false },
    );
    expect(dto.items[0].supplier).toBe("Old Card");
    expect(dto.items[0].supplierPublicComment || "").toBe("");
  });
});

describe("project specComment", () => {
  it("copies catalog client_note on add and leaves spec_comment empty", () => {
    seedSupplier("sup_a", "GROST", "https://grost.example");
    const material = createMaterial({
      name: "Bolt",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
      clientNote: "CATALOG COMMENT",
    });
    const built = buildProjectItemFromMaterial(material, "general");
    expect(built.clientNote).toBe("CATALOG COMMENT");
    expect(built.specComment || "").toBe("");

    seedProject("p1");
    saveItems("p1", [itemFromMaterial(material, { id: built.id || "it1" })]);
    const row = db.prepare("SELECT client_note, spec_comment FROM project_items WHERE project_id = ?").get("p1");
    expect(row.client_note).toBe("CATALOG COMMENT");
    expect(row.spec_comment || "").toBe("");
  });

  it("overrides, clears back to snapshot, and never writes the material catalog", () => {
    seedSupplier("sup_a", "GROST", "https://grost.example");
    const material = createMaterial({
      name: "Bolt",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
      clientNote: "CATALOG COMMENT",
    });
    seedProject("p1");
    saveItems("p1", [itemFromMaterial(material, { clientNote: "CATALOG COMMENT" })]);

    expect(resolveEffectiveSpecComment(loadProject("p1").items[0])).toBe("CATALOG COMMENT");
    patchItem("p1", "it1", { specComment: "PROJECT COMMENT" });
    const after = loadProject("p1").items[0];
    expect(after.specComment).toBe("PROJECT COMMENT");
    expect(after.clientNote).toBe("CATALOG COMMENT");
    expect(resolveEffectiveSpecComment(after)).toBe("PROJECT COMMENT");
    expect(db.prepare("SELECT client_note FROM materials WHERE id = ?").get(material.id).client_note).toBe("CATALOG COMMENT");

    patchItem("p1", "it1", { qty: 9 });
    expect(loadProject("p1").items[0].specComment).toBe("PROJECT COMMENT");

    patchItem("p1", "it1", { specComment: "" });
    const cleared = loadProject("p1").items[0];
    expect(cleared.specComment || "").toBe("");
    expect(resolveEffectiveSpecComment(cleared)).toBe("CATALOG COMMENT");
    expect(db.prepare("SELECT client_note FROM materials WHERE id = ?").get(material.id).client_note).toBe("CATALOG COMMENT");
    expect(db.prepare("SELECT spec_comment FROM project_items WHERE id = ?").get("it1").spec_comment).toBe("");
  });

  it("refresh and replacement SQL preserve specComment and placement", () => {
    expect(REFRESH_FROM_MATERIAL_FIELDS).not.toContain("specComment");
    const replaceSrc = fs.readFileSync("backend/src/routes/projects.js", "utf8");
    const start = replaceSrc.indexOf("const REPLACE_ITEM_MATERIAL");
    const end = replaceSrc.indexOf("WHERE id=@id AND project_id=@project_id", start);
    const block = replaceSrc.slice(start, end);
    expect(block).not.toMatch(/spec_comment/);
    expect(block).not.toMatch(/client_section/);
    expect(block).not.toMatch(/client_comment/);
    expect(block).not.toMatch(/internal_note/);

    seedSupplier("sup_a", "GROST", "https://grost.example");
    const material = createMaterial({
      name: "Bolt",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
      clientNote: "CATALOG COMMENT",
    });
    seedProject("p1");
    saveItems("p1", [itemFromMaterial(material, {
      specComment: "KEEP OVERRIDE",
      clientComment: "client purchase",
      internalNote: "admin only",
      status: "ordered",
    })]);

    const project = loadProject("p1");
    const planned = planRefreshItemsFromMaterial(project, { itemIds: ["it1"], fields: ["all"] });
    for (const row of planned.plans) {
      expect(row.patch).not.toHaveProperty("specComment");
      patchItem("p1", row.itemId, row.patch);
    }
    const refreshed = loadProject("p1").items[0];
    expect(refreshed.specComment).toBe("KEEP OVERRIDE");
    expect(refreshed.clientSection).toBe("Каркас");
    expect(refreshed.clientSubsection).toBe("Крепёж");
    expect(refreshed.clientComment).toBe("client purchase");
    expect(refreshed.internalNote).toBe("admin only");
    expect(refreshed.status).toBe("ordered");

    db.prepare(`
      UPDATE project_items SET
        material_id=@material_id, material_overridden=1,
        name=@name, name_overridden=0, name_en=@name_en,
        unit=@unit, unit_en=@unit_en, category=@category, subcategory=@subcategory,
        supplier=@supplier, link=@link, link_alt=@link_alt, photo_url=@photo_url
      WHERE id=@id AND project_id=@project_id
    `).run({
      id: "it1",
      project_id: "p1",
      material_id: material.id,
      name: "Bolt 2",
      name_en: "",
      unit: "шт.",
      unit_en: "",
      category: "Прочее",
      subcategory: "other",
      supplier: "GROST",
      link: "",
      link_alt: "",
      photo_url: "",
    });
    const replaced = loadProject("p1").items[0];
    expect(replaced.specComment).toBe("KEEP OVERRIDE");
    expect(replaced.clientSection).toBe("Каркас");
    expect(replaced.clientSubsection).toBe("Крепёж");
    expect(replaced.status).toBe("ordered");
  });
});

describe("publication freeze of effective item comment", () => {
  it("V1 freezes snapshot; later override does not mutate V1; V2 picks override", () => {
    seedSupplier("sup_a", "GROST", "https://grost.example");
    const material = createMaterial({
      name: "Bolt",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
      clientNote: "LIVE CATALOG",
    });
    seedProject("p1");
    saveItems("p1", [itemFromMaterial(material, { clientNote: "CATALOG SNAPSHOT", specComment: "" })]);
    const v1 = createVersion("p1", "admin", { force: true });
    expect(snapshotOf("p1", v1.id).items[0].displayDescription).toBe("CATALOG SNAPSHOT");
    expect(historicalClient("p1", v1.id).items[0].clientNote).toBe("CATALOG SNAPSHOT");
    expect(historicalClient("p1", v1.id).items[0]).not.toHaveProperty("specComment");

    db.prepare("UPDATE materials SET client_note = ? WHERE id = ?").run("CHANGED CATALOG", material.id);
    patchItem("p1", "it1", { specComment: "PROJECT OVERRIDE" });
    expect(historicalClient("p1", v1.id).items[0].clientNote).toBe("CATALOG SNAPSHOT");

    const v2 = createVersion("p1", "admin", { force: true });
    expect(historicalClient("p1", v2.id).items[0].clientNote).toBe("PROJECT OVERRIDE");
    expect(historicalClient("p1", v1.id).items[0].clientNote).toBe("CATALOG SNAPSHOT");
    expect(patchTouchesClientDelivery({ specComment: "PROJECT OVERRIDE" })).toBe(true);
  });

  it("override1 V1 / override2 V2 stay independently frozen", () => {
    seedSupplier("sup_a", "GROST", "https://grost.example");
    const material = createMaterial({
      name: "Bolt",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
      clientNote: "CATALOG SNAPSHOT",
    });
    seedProject("p1");
    saveItems("p1", [itemFromMaterial(material, {
      clientNote: "CATALOG SNAPSHOT",
      specComment: "PROJECT OVERRIDE 1",
    })]);
    const v1 = createVersion("p1", "admin", { force: true });
    patchItem("p1", "it1", { specComment: "PROJECT OVERRIDE 2" });
    const v2 = createVersion("p1", "admin", { force: true });
    expect(historicalClient("p1", v1.id).items[0].clientNote).toBe("PROJECT OVERRIDE 1");
    expect(historicalClient("p1", v2.id).items[0].clientNote).toBe("PROJECT OVERRIDE 2");
  });

  it("does not overlay live specComment onto a historical freeze", () => {
    seedSupplier("sup_a", "GROST", "https://grost.example");
    const material = createMaterial({
      name: "Bolt",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
      clientNote: "CATALOG SNAPSHOT",
    });
    seedProject("p1");
    saveItems("p1", [itemFromMaterial(material, { clientNote: "CATALOG SNAPSHOT", specComment: "" })]);
    const v1 = createVersion("p1", "admin", { force: true });
    patchItem("p1", "it1", { specComment: "LIVE OVERRIDE" });
    const snap = snapshotOf("p1", v1.id).items;
    const live = loadProject("p1").items;
    const merged = mergeLivePurchaseOverlay(snap, live);
    expect(CLIENT_LIVE_PURCHASE_OVERLAY_FIELDS).not.toContain("specComment");
    expect(prepareSnapshotItemForClient(merged[0]).clientNote).toBe("CATALOG SNAPSHOT");
    expect(prepareSnapshotItemForClient(merged[0])).not.toHaveProperty("specComment");
  });
});

describe("clientComment purchase overlay regression", () => {
  it("keeps clientComment as a live overlay and not as the spec override", () => {
    seedSupplier("sup_a", "GROST", "https://grost.example");
    const material = createMaterial({
      name: "Bolt",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
      clientNote: "CATALOG SNAPSHOT",
    });
    seedProject("p1");
    saveItems("p1", [itemFromMaterial(material, { clientNote: "CATALOG SNAPSHOT" })]);
    const v1 = createVersion("p1", "admin", { force: true });
    patchItem("p1", "it1", { clientComment: "нужен сертификат", specComment: "PROJECT OVERRIDE" });

    const current = buildClientProjectFromRelease(
      loadProject("p1"),
      JSON.parse(loadVersionRow("p1", v1.id).snapshot),
      { historicalMode: false, overlayLive: true },
    );
    expect(current.items[0].clientComment).toBe("нужен сертификат");
    expect(current.items[0].clientNote).toBe("CATALOG SNAPSHOT");
    expect(resolveEffectiveSpecComment(loadProject("p1").items[0])).toBe("PROJECT OVERRIDE");
  });
});

describe("builder candidate specComment draft → project_items", () => {
  function frontendMaterial(material) {
    return {
      ...material,
      status: material.status || "active",
      basePrice: Number(material.basePrice) || 100,
    };
  }

  function saveBuiltLine(material, lineOverrides = {}) {
    const mat = frontendMaterial(material);
    const hydrated = hydrateCatalogEditorLine({
      id: "ln_builder",
      materialId: material.id,
      included: true,
      qty: 1,
      specComment: "",
      ...lineOverrides,
    }, [mat]);
    const built = buildProjectFromBuilder({
      form: { name: "P", client: "C", manualParams: {} },
      stellages: [],
      farmSections: [{ sectionName: "general", items: [hydrated] }],
      materials: [mat],
      rooms: [],
    });
    expect(built.items).toHaveLength(1);
    seedProject("p1");
    saveItems("p1", [{ ...built.items[0], id: "it1" }]);
    return built.items[0];
  }

  it("create with pending override writes spec_comment and snapshots client_note", () => {
    seedSupplier("sup_a", "GROST", "https://grost.example");
    const material = createMaterial({
      name: "Bolt",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
      clientNote: "CATALOG",
    });
    const pending = hydrateCatalogEditorLine({
      id: "ln_builder",
      materialId: material.id,
      included: false,
      qty: 1,
      specComment: "PROJECT",
    }, [frontendMaterial(material)]);
    expect(pending.specComment).toBe("PROJECT");
    expect(pending.clientNote).toBe("CATALOG");

    saveBuiltLine(material, { specComment: pending.specComment, included: true, qty: 1 });
    const row = db.prepare("SELECT client_note, spec_comment FROM project_items WHERE id = ?").get("it1");
    expect(row.client_note).toBe("CATALOG");
    expect(row.spec_comment).toBe("PROJECT");
    expect(db.prepare("SELECT client_note FROM materials WHERE id = ?").get(material.id).client_note).toBe("CATALOG");
  });

  it("create without override keeps spec_comment empty", () => {
    seedSupplier("sup_a", "GROST", "https://grost.example");
    const material = createMaterial({
      name: "Bolt",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
      clientNote: "CATALOG",
    });
    saveBuiltLine(material, { specComment: "", included: true, qty: 1 });
    const row = db.prepare("SELECT client_note, spec_comment FROM project_items WHERE id = ?").get("it1");
    expect(row.client_note).toBe("CATALOG");
    expect(row.spec_comment).toBe("");
    expect(resolveEffectiveSpecComment(loadProject("p1").items[0])).toBe("CATALOG");
    expect(db.prepare("SELECT client_note FROM materials WHERE id = ?").get(material.id).client_note).toBe("CATALOG");
  });

  it("qty-only edit does not serialize the catalog fallback into spec_comment", () => {
    seedSupplier("sup_a", "GROST", "https://grost.example");
    const material = createMaterial({
      name: "Bolt",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
      clientNote: "Комментарий из материала",
    });
    const mat = frontendMaterial(material);
    let line = hydrateCatalogEditorLine({
      id: "ln_builder",
      materialId: material.id,
      included: true,
      qty: 1,
    }, [mat]);
    expect(line.specComment).toBe("");
    expect(line.clientNote).toBe("Комментарий из материала");
    line = hydrateCatalogEditorLine({ ...line, qty: 9 }, [mat]);
    expect(line.specComment).toBe("");
    saveBuiltLine(material, { specComment: line.specComment, included: true, qty: line.qty });
    const row = db.prepare("SELECT spec_comment, client_note FROM project_items WHERE id = ?").get("it1");
    expect(row.spec_comment).toBe("");
    expect(row.client_note).toBe("Комментарий из материала");
    expect(row.spec_comment).not.toBe("Комментарий из материала");
    expect(db.prepare("SELECT client_note FROM materials WHERE id = ?").get(material.id).client_note).toBe("Комментарий из материала");
  });

  it("STATE A create publishes PROJECT in V1; clearing override does not mutate V1; V2 shows CATALOG", () => {
    seedSupplier("sup_a", "GROST", "https://grost.example");
    const material = createMaterial({
      name: "Bolt",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
      clientNote: "CATALOG",
    });
    saveBuiltLine(material, { specComment: "PROJECT", included: true, qty: 1 });
    const v1 = createVersion("p1", "admin", { force: true });
    expect(historicalClient("p1", v1.id).items[0].clientNote).toBe("PROJECT");
    patchItem("p1", "it1", { specComment: "" });
    expect(historicalClient("p1", v1.id).items[0].clientNote).toBe("PROJECT");
    const v2 = createVersion("p1", "admin", { force: true });
    expect(historicalClient("p1", v2.id).items[0].clientNote).toBe("CATALOG");
    expect(historicalClient("p1", v1.id).items[0].clientNote).toBe("PROJECT");
    expect(db.prepare("SELECT client_note FROM materials WHERE id = ?").get(material.id).client_note).toBe("CATALOG");
  });
});

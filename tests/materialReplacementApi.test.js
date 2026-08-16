/**
 * M5 — replacing the material behind an existing project item.
 *
 * Drives the real project API: the row keeps its identity and its commercial
 * state, the market guard still decides, and the durable override survives the
 * canonical Builder reconciliation that used to overwrite it.
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildProjectItemsAfterBuilderSave } from "../shared/buildProjectItemsAfterBuilderSave.js";
import { applyProjectCatalogUpdates } from "../shared/applyProjectCatalogUpdates.js";
import {
  buildMaterialChangesReview,
  mapFieldsToCatalogApply,
  mapFieldsToRefreshPayload,
} from "../shared/materialChangesReview.js";

const require = createRequire(import.meta.url);
const express = require("../backend/node_modules/express");
const XLSX = require("../backend/node_modules/xlsx");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "daogreen-m5-"));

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

async function requestBuffer(urlPath) {
  const response = await fetch(`${baseUrl}${urlPath}`);
  return { status: response.status, body: Buffer.from(await response.arrayBuffer()) };
}

const getProject = async (id) => (await request("GET", `/api/projects/${id}`)).body;
const revisionOf = async (id) => (await getProject(id)).revision;

async function replaceMaterial(projectId, itemId, materialId, extra = {}) {
  return request("PATCH", `/api/projects/${projectId}/items/${itemId}/material`, {
    materialId,
    expectedRevision: await revisionOf(projectId),
    ...extra,
  });
}

/** The same two-stage path used by MaterialChangesReviewPanel.onUpdateOne. */
async function applyMaterialReviewOne(projectId, itemId, material) {
  const before = await getProject(projectId);
  const review = buildMaterialChangesReview(before.items, [material]);
  const row = review.rows.find((entry) => entry.itemId === itemId);
  if (!row) return { review, refresh: null, catalogUpdated: [], projectSave: null };
  const fields = row.fieldDiffs.filter((diff) => diff.canUpdate).map((diff) => diff.field);
  const refreshFields = mapFieldsToRefreshPayload(fields);
  let refresh = null;
  if (refreshFields.length) {
    refresh = await request("POST", `/api/projects/${projectId}/items/refresh-from-material`, {
      itemIds: [itemId], fields: refreshFields, expectedRevision: before.revision,
    });
    expect(refresh.status, JSON.stringify(refresh.body)).toBe(200);
  }

  const catalogFields = mapFieldsToCatalogApply(fields);
  const afterRefresh = await getProject(projectId);
  const catalog = applyProjectCatalogUpdates(afterRefresh.items, [material], {
    itemIds: [itemId], fields: catalogFields,
  });
  let projectSave = null;
  if (catalog.updated.length) {
    projectSave = await request("PATCH", `/api/projects/${projectId}`, {
      items: catalog.items, expectedRevision: afterRefresh.revision,
    });
    expect(projectSave.status, JSON.stringify(projectSave.body)).toBe(200);
  }
  return { review, refresh, catalogUpdated: catalog.updated, projectSave };
}

/** A row carrying real project-owned state, so preservation is provable. */
function pricedItem(id, materialId, overrides = {}) {
  return {
    id, materialId, name: `L ${id}`, unit: "шт.", module: "Сантехника", section: "Сантехника",
    category: "Прочее", qty: 14, price: 350, itemType: "material",
    actualPrice: 320, status: "ordered", clientComment: "test",
    roomId: "", sortOrder: 3, includedInProject: true, enabled: true,
    visibleToClient: true, approved: true, ...overrides,
  };
}

async function makeProject(marketScope, items = [], name = "M5", extra = {}) {
  const created = await request("POST", "/api/projects", { name, marketScope, items, ...extra });
  expect(created.status).toBe(201);
  return created.body;
}

beforeAll(async () => {
  process.env.DATABASE_PATH = path.join(tempRoot, "m5.db");
  process.env.UPLOAD_ROOT = path.join(tempRoot, "uploads");
  process.env.NODE_ENV = "test";
  vi.resetModules();
  const dbMod = await import("../backend/src/db.js");
  const { initActivityLog } = await import("../backend/src/services/activityLog.js");
  const projectsRoutes = await import("../backend/src/routes/projects.js");
  const projectsApi = projectsRoutes.default;
  db = dbMod.db;
  // Match normal backend startup; clone and PATCH routes write audit events.
  initActivityLog();

  const material = (id, scope, unit, extra = {}) => ({
    id, name: `Mat ${id}`, catalog_scope: scope, unit, base_price: 12.5, default_qty: 1,
    module: "", category: "Прочее", subcategory: "", farm_section_id: "", item_type: "material",
    supplier: extra.supplier || "", link: extra.link || "", link_alt: "", photo_url: extra.photo || "",
    vat_rate: 0, vat_included: 0, client_note: "", tech_note: "", internal_note: "",
    status: "active", needs_approval: 0, is_consumable: 0, is_spare_part: 0,
    client_visible_default: 1, responsible: "general", cooling_kw: 0, cooling_btu: "",
    exhaust_m3: 0, tags: "", alternative_material_id: null, min_order_qty: 0, order_step: 0,
    default_item_role: "purchase", pipe_cuts: "[]", breaker_specs: "[]", flow_specs: "[]",
    split_specs: "[]", modules_json: "[]", farm_sections_json: "[]",
    client_section: extra.clientSection || "", client_subsection: extra.clientSubsection || "",
    updated_at: new Date().toISOString(),
  });

  const cols = Object.keys(material("x", "domestic", "шт."));
  const insert = db.prepare(
    `INSERT INTO materials (${cols.join(", ")}) VALUES (${cols.map((c) => `@${c}`).join(", ")})`,
  );
  insert.run(material("D1", "domestic", "шт.", { supplier: "RU supplier", link: "https://ru/d1", photo: "/d1.jpg" }));
  insert.run(material("D2", "domestic", "шт."));
  insert.run(material("F1", "foreign", "шт.", { supplier: "Local supplier", link: "https://f/f1", photo: "/f1.jpg" }));
  insert.run(material("F2", "foreign", "шт."));
  insert.run(material("DM", "domestic", "м.п."));
  insert.run(material("GONE", "domestic", "шт."));
  // M5.2 — a target that carries its own, different client placement. Proves the
  // row keeps the project's placement rather than merely resisting blank values.
  insert.run(material("CSALT", "domestic", "шт.", {
    clientSection: "electrics", clientSubsection: "Автоматы и защита",
  }));

  const app = express();
  app.use(express.json({ limit: "10mb" }));
  app.use("/api/projects", projectsApi);
  app.use("/api/client", projectsRoutes.clientRouter);
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  try { db?.close(); } catch { /* already closed */ }
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe("M5 schema", () => {
  it("creates material_overridden on a fresh database, defaulting to 0", () => {
    const cols = db.prepare("PRAGMA table_info(project_items)").all();
    const col = cols.find((c) => c.name === "material_overridden");
    expect(col).toBeTruthy();
    expect(col.notnull).toBe(1);
    expect(String(col.dflt_value)).toContain("0");
  });

  it("leaves every ordinary row un-overridden", async () => {
    const p = await makeProject("foreign", [pricedItem("plain", "D1")]);
    expect(p.items[0].materialOverridden).toBe(false);
    const raw = db.prepare("SELECT material_overridden FROM project_items WHERE id = ?").get("plain");
    expect(raw.material_overridden).toBe(0);
  });
});

describe("M5 material override is server-owned", () => {
  it.each([
    ["camel boolean", { materialOverridden: true }],
    ["camel number", { materialOverridden: 1 }],
    ["camel string", { materialOverridden: "true" }],
    ["snake number", { material_overridden: 1 }],
  ])("blocks ordinary full-save forgery: %s", async (_label, forged) => {
    const p = await makeProject("foreign", [pricedItem(`forge-${_label}`, "D1")]);
    const loaded = await getProject(p.id);
    const items = loaded.items.map((item) => ({ ...item, ...forged }));
    const saved = await request("PATCH", `/api/projects/${p.id}`, {
      items, expectedRevision: loaded.revision,
    });
    expect(saved.status).toBe(200);
    const after = (await getProject(p.id)).items[0];
    expect(after.materialOverridden).toBe(false);
    expect(db.prepare("SELECT material_overridden FROM project_items WHERE id = ?").get(after.id).material_overridden).toBe(0);
  });

  it.each([
    ["omitted", null],
    ["camel false", { materialOverridden: false }],
    ["camel zero", { materialOverridden: 0 }],
    ["snake zero", { material_overridden: 0 }],
  ])("blocks ordinary full-save clearing: %s", async (_label, stale) => {
    const p = await makeProject("foreign", [pricedItem(`clear-${_label}`, "D1")]);
    await replaceMaterial(p.id, p.items[0].id, "F1");
    const loaded = await getProject(p.id);
    const item = { ...loaded.items[0] };
    delete item.materialOverridden;
    if (stale) Object.assign(item, stale);
    const saved = await request("PATCH", `/api/projects/${p.id}`, {
      items: [item], expectedRevision: loaded.revision,
    });
    expect(saved.status).toBe(200);
    const after = (await getProject(p.id)).items[0];
    expect(after.materialId).toBe("F1");
    expect(after.materialOverridden).toBe(true);
    expect(db.prepare("SELECT material_overridden FROM project_items WHERE id = ?").get(after.id).material_overridden).toBe(1);
  });

  it("forces a forged new ordinary item to 0", async () => {
    const p = await makeProject("foreign", []);
    const added = await request("POST", `/api/projects/${p.id}/items`, {
      ...pricedItem("new-forge", "D1"),
      materialOverridden: true,
      material_overridden: 1,
      expectedRevision: p.revision,
    });
    expect(added.status).toBe(201);
    const after = (await getProject(p.id)).items.find((item) => item.id === "new-forge");
    expect(after.materialOverridden).toBe(false);
    expect(db.prepare("SELECT material_overridden FROM project_items WHERE id = ?").get("new-forge").material_overridden).toBe(0);
  });

  it("blocks camel and snake override changes through generic item PATCH", async () => {
    const p = await makeProject("foreign", [pricedItem("generic-owner", "D1")]);
    let res = await request("PATCH", `/api/projects/${p.id}/items/generic-owner`, {
      materialOverridden: true,
      material_overridden: 1,
      expectedRevision: await revisionOf(p.id),
    });
    expect(res.status).toBe(200);
    expect((await getProject(p.id)).items[0].materialOverridden).toBe(false);

    await replaceMaterial(p.id, "generic-owner", "F1");
    res = await request("PATCH", `/api/projects/${p.id}/items/generic-owner`, {
      materialOverridden: false,
      material_overridden: 0,
      expectedRevision: await revisionOf(p.id),
    });
    expect(res.status).toBe(200);
    expect((await getProject(p.id)).items[0].materialOverridden).toBe(true);
  });
});

describe("M5 replacement preserves the row", () => {
  it("keeps the same item id and every project-owned field", async () => {
    const p = await makeProject("foreign", [pricedItem("I1", "D1")]);
    const before = p.items.find((i) => i.id === "I1");

    const res = await replaceMaterial(p.id, "I1", "F1");
    expect(res.status).toBe(200);

    const after = (await getProject(p.id)).items.find((i) => i.id === "I1");
    expect(after.id).toBe(before.id);
    expect(after.materialId).toBe("F1");
    expect(after.materialOverridden).toBe(true);

    // project-owned state: untouched
    expect(after.qty).toBe(14);
    expect(after.price).toBe(350);           // NOT the target's basePrice of 12.5
    expect(after.actualPrice).toBe(320);
    expect(after.status).toBe("ordered");
    expect(after.clientComment).toBe("test");
    expect(after.section).toBe(before.section);
    expect(after.roomId).toBe(before.roomId);
    expect(after.sortOrder).toBe(before.sortOrder);
    expect(after.visibleToClient).toBe(before.visibleToClient);
  });

  it("adopts the target material's presentation coherently", async () => {
    const p = await makeProject("foreign", [pricedItem("I2", "D1")]);
    await replaceMaterial(p.id, "I2", "F1");
    const after = (await getProject(p.id)).items.find((i) => i.id === "I2");
    expect(after.name).toBe("Mat F1");
    expect(after.supplier).toBe("Local supplier");
    expect(after.link).toBe("https://f/f1");
    expect(after.photoUrl).toBe("/f1.jpg");
    // no half-state: unit belongs to the new material too
    expect(after.unit).toBe("шт.");
  });

  it("preserves project-owned notes while moving the complete catalog identity", async () => {
    const p = await makeProject("foreign", [pricedItem("I2b", "D1", {
      techNote: "project tech",
      clientNote: "project client",
      supplier: "old supplier",
      link: "https://old",
      linkAlt: "https://old-alt",
    })]);
    await replaceMaterial(p.id, "I2b", "F1");
    const after = (await getProject(p.id)).items.find((i) => i.id === "I2b");
    expect(after).toMatchObject({
      materialId: "F1", name: "Mat F1", unit: "шт.", category: "Прочее",
      supplier: "Local supplier", link: "https://f/f1", photoUrl: "/f1.jpg",
      techNote: "project tech", clientNote: "project client",
    });
  });

  it("replaces in place rather than delete+add", async () => {
    const p = await makeProject("foreign", [pricedItem("I3", "D1")]);
    const rowidBefore = db.prepare("SELECT rowid FROM project_items WHERE id = ?").get("I3").rowid;
    await replaceMaterial(p.id, "I3", "F1");
    const rowidAfter = db.prepare("SELECT rowid FROM project_items WHERE id = ?").get("I3").rowid;
    expect(rowidAfter).toBe(rowidBefore);
    expect(db.prepare("SELECT COUNT(*) c FROM project_items WHERE project_id = ?").get(p.id).c).toBe(1);
  });
});

describe("M5 public DTO boundary", () => {
  it("leaks no override metadata into frozen/client/PDF/Excel output", async () => {
    const p = await makeProject("foreign", [pricedItem("PUBLIC1", "D1")]);
    await replaceMaterial(p.id, "PUBLIC1", "F1");
    const published = await request("POST", `/api/projects/${p.id}/versions`, {
      force: true,
      expectedRevision: await revisionOf(p.id),
    });
    expect(published.status, JSON.stringify(published.body)).toBe(201);

    const rawSnapshot = db.prepare("SELECT snapshot FROM spec_versions WHERE id = ?").get(published.body.id).snapshot;
    expect(rawSnapshot).not.toMatch(/materialOverridden|material_overridden/);

    const frozen = await request("GET", `/api/projects/${p.id}/versions/${published.body.id}`);
    expect(JSON.stringify(frozen.body)).not.toMatch(/materialOverridden|material_overridden/);

    const current = await getProject(p.id);
    const client = await request("GET", `/api/client/p/${current.clientToken}`);
    expect(client.status, JSON.stringify(client.body)).toBe(200);
    expect(JSON.stringify(client.body)).not.toMatch(/materialOverridden|material_overridden/);

    const pdf = await request("GET", `/api/projects/${p.id}/versions/${published.body.id}/pdf`);
    expect(pdf.status, JSON.stringify(pdf.body)).toBe(200);
    expect(JSON.stringify(pdf.body)).not.toMatch(/materialOverridden|material_overridden/);

    const excel = await requestBuffer(`/api/projects/${p.id}/versions/${published.body.id}/excel`);
    expect(excel.status).toBe(200);
    const workbook = XLSX.read(excel.body, { type: "buffer" });
    const csv = workbook.SheetNames.map((name) => XLSX.utils.sheet_to_csv(workbook.Sheets[name])).join("\n");
    expect(csv).not.toMatch(/materialOverridden|material_overridden/);
  });

  it("keeps the old publication immutable and publishes the replacement only in the next version", async () => {
    const p = await makeProject("foreign", [pricedItem("PUBSEQ", "D1")]);
    const v1 = await request("POST", `/api/projects/${p.id}/versions`, {
      force: true, expectedRevision: p.revision,
    });
    expect(v1.status, JSON.stringify(v1.body)).toBe(201);
    await replaceMaterial(p.id, "PUBSEQ", "F1");
    const v2 = await request("POST", `/api/projects/${p.id}/versions`, {
      force: true, expectedRevision: await revisionOf(p.id),
    });
    expect(v2.status, JSON.stringify(v2.body)).toBe(201);
    const snapshot = (id) => JSON.parse(db.prepare("SELECT snapshot FROM spec_versions WHERE id = ?").get(id).snapshot);
    expect(snapshot(v1.body.id).items[0].materialId).toBe("D1");
    expect(snapshot(v2.body.id).items[0].materialId).toBe("F1");
    expect(JSON.stringify(snapshot(v1.body.id))).not.toMatch(/materialOverridden|material_overridden/);
    expect(JSON.stringify(snapshot(v2.body.id))).not.toMatch(/materialOverridden|material_overridden/);
  });
});

describe("M5.2 client placement stays project-owned", () => {
  /** A row that is already placed in the client document, per the real taxonomy. */
  const SECTION = "irrigation";
  const SUBSECTION = "Фитинги подачи";
  const placed = (id, materialId) => pricedItem(id, materialId, {
    clientSection: SECTION, clientSubsection: SUBSECTION,
  });

  it.each([
    ["a target with no placement of its own", "D2", "", ""],
    ["a target with a different placement", "CSALT", "electrics", "Автоматы и защита"],
  ])("keeps the project's placement when replacing and refreshing %s", async (_label, target, tgtSection, tgtSubsection) => {
    // The target really does carry the placement the row must NOT adopt.
    const targetRow = db.prepare("SELECT client_section, client_subsection FROM materials WHERE id = ?").get(target);
    expect(targetRow.client_section).toBe(tgtSection);
    expect(targetRow.client_subsection).toBe(tgtSubsection);

    const p = await makeProject("domestic", [placed(`CS_${target}`, "D1")]);
    const replaced = await replaceMaterial(p.id, `CS_${target}`, target);
    expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);

    const after = (await getProject(p.id)).items.find((i) => i.id === `CS_${target}`);
    expect(after.clientSection).toBe(SECTION);
    expect(after.clientSubsection).toBe(SUBSECTION);
    const raw = db.prepare(
      "SELECT client_section, client_subsection FROM project_items WHERE id = ?",
    ).get(`CS_${target}`);
    expect(raw.client_section).toBe(SECTION);
    expect(raw.client_subsection).toBe(SUBSECTION);

    // The rest of the M5 replacement contract is unchanged by this fix.
    expect(after).toMatchObject({
      id: `CS_${target}`, materialId: target, materialOverridden: true,
      qty: 14, price: 350, actualPrice: 320, status: "ordered", clientComment: "test",
      name: `Mat ${target}`, nameOverridden: false, unit: "шт.",
    });

    const refreshed = await request("POST", `/api/projects/${p.id}/items/refresh-from-material`, {
      itemIds: [`CS_${target}`], fields: ["all"], expectedRevision: await revisionOf(p.id),
    });
    expect(refreshed.status, JSON.stringify(refreshed.body)).toBe(200);
    const afterRefresh = (await getProject(p.id)).items.find((i) => i.id === `CS_${target}`);
    expect(afterRefresh.clientSection).toBe(SECTION);
    expect(afterRefresh.clientSubsection).toBe(SUBSECTION);
    expect(afterRefresh.materialId).toBe(target);
    expect(afterRefresh.materialOverridden).toBe(true);
  });

  it("does not turn a publishable project into a 422 no_client_section", async () => {
    const p = await makeProject("domestic", [placed("CSPUB", "D1")]);

    const before = await request("GET", `/api/projects/${p.id}/publish-check`);
    expect(before.status).toBe(200);
    expect(before.body.critical, JSON.stringify(before.body.critical)).toEqual([]);

    // Publish for real — no `force`, so the publish gate genuinely applies.
    const v1 = await request("POST", `/api/projects/${p.id}/versions`, {
      expectedRevision: await revisionOf(p.id),
    });
    expect(v1.status, JSON.stringify(v1.body)).toBe(201);

    const replaced = await replaceMaterial(p.id, "CSPUB", "D2");
    expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);

    const after = await request("GET", `/api/projects/${p.id}/publish-check`);
    expect(after.status).toBe(200);
    expect(after.body.critical, JSON.stringify(after.body.critical)).toEqual([]);
    expect(JSON.stringify(after.body.critical)).not.toMatch(/no_client_section|no_client_subsection/);

    const v2 = await request("POST", `/api/projects/${p.id}/versions`, {
      expectedRevision: await revisionOf(p.id),
    });
    expect(v2.status, JSON.stringify(v2.body)).toBe(201);

    const refreshed = await request("POST", `/api/projects/${p.id}/items/refresh-from-material`, {
      itemIds: ["CSPUB"], fields: ["all"], expectedRevision: await revisionOf(p.id),
    });
    expect(refreshed.status, JSON.stringify(refreshed.body)).toBe(200);
    const afterRefreshItem = (await getProject(p.id)).items.find((i) => i.id === "CSPUB");
    expect(afterRefreshItem.clientSection).toBe(SECTION);
    expect(afterRefreshItem.clientSubsection).toBe(SUBSECTION);
    const afterRefreshCheck = await request("GET", `/api/projects/${p.id}/publish-check`);
    expect(afterRefreshCheck.body.critical, JSON.stringify(afterRefreshCheck.body.critical)).toEqual([]);
    const v3 = await request("POST", `/api/projects/${p.id}/versions`, {
      expectedRevision: await revisionOf(p.id),
    });
    expect(v3.status, JSON.stringify(v3.body)).toBe(201);

    // The earlier publication is untouched and still names the old material.
    const snapshot = (id) => JSON.parse(db.prepare("SELECT snapshot FROM spec_versions WHERE id = ?").get(id).snapshot);
    expect(snapshot(v1.body.id).items[0].materialId).toBe("D1");
    expect(snapshot(v2.body.id).items[0].materialId).toBe("D2");
    expect(snapshot(v1.body.id).items[0].clientSection).toBe(SECTION);
    expect(snapshot(v2.body.id).items[0].clientSection).toBe(SECTION);
    expect(snapshot(v3.body.id).items[0].clientSection).toBe(SECTION);
    expect(snapshot(v3.body.id).items[0].clientSubsection).toBe(SUBSECTION);
  });

  it("stays publishable through replacement, refresh, catalog review and Builder x2", async () => {
    const itemId = "st_m522__line";
    const farmSection = "Полив/дренаж + обвязка насоса проточка";
    const lineage = { source: "builder", sourceType: "builder", sourceObjectIds: { stellageId: "st_m522" } };
    const stellageConfigs = [{ id: "st_m522", name: "M522 rack", moduleId: "mod_protochka" }];
    const p = await makeProject("domestic", [placed(itemId, "D1")], "m522-e2e", { stellageConfigs });
    let loaded = await getProject(p.id);
    loaded = await request("PATCH", `/api/projects/${p.id}`, {
      items: loaded.items.map((entry) => entry.id === itemId
        ? { ...entry, ...lineage, section: farmSection, module: farmSection, roomId: "room-m522", sortOrder: 17 }
        : entry),
      expectedRevision: loaded.revision,
    }).then((result) => result.body);

    const critical = async () => (await request("GET", `/api/projects/${p.id}/publish-check`)).body.critical;
    expect(await critical()).toEqual([]);
    const v1 = await request("POST", `/api/projects/${p.id}/versions`, {
      expectedRevision: await revisionOf(p.id),
    });
    expect(v1.status, JSON.stringify(v1.body)).toBe(201);
    const oldSnapshotRaw = db.prepare("SELECT snapshot FROM spec_versions WHERE id = ?").get(v1.body.id).snapshot;

    expect((await replaceMaterial(p.id, itemId, "CSALT")).status).toBe(200);
    expect(await critical()).toEqual([]);

    // Keep the project's price stable while exercising every other ordinary refresh field.
    db.prepare(`UPDATE materials SET base_price=?, name=?, supplier=?, link=?, link_alt=?, photo_url=?, tech_note=?,
      client_section=?, client_subsection=? WHERE id=?`).run(
      350, "Mat CSALT reviewed", "Reviewed supplier", "https://reviewed/main", "https://reviewed/alt",
      "/reviewed.jpg", "reviewed tech", "", "", "CSALT",
    );
    const refreshed = await request("POST", `/api/projects/${p.id}/items/refresh-from-material`, {
      itemIds: [itemId], fields: ["all"], expectedRevision: await revisionOf(p.id),
    });
    expect(refreshed.status, JSON.stringify(refreshed.body)).toBe(200);
    expect(await critical()).toEqual([]);

    const { getMaterialById } = await import("../backend/src/services/refreshItemFromMaterial.js");
    const target = getMaterialById("CSALT");
    // Create one real non-refresh snapshot change plus a conflicting placement change.
    db.prepare("UPDATE materials SET tech_note=?, client_section=?, client_subsection=? WHERE id=?")
      .run("reviewed tech v2", "electrics", "Автоматы и защита", "CSALT");
    const reviewTarget = getMaterialById("CSALT");
    expect(target.clientSection).toBe("");
    const reviewResult = await applyMaterialReviewOne(p.id, itemId, reviewTarget);
    expect(reviewResult.review.rows[0].fieldDiffs.map((diff) => diff.field)).toContain("techNote");
    expect(reviewResult.review.rows[0].fieldDiffs.map((diff) => diff.field)).not.toEqual(
      expect.arrayContaining(["clientSection", "clientSubsection"]),
    );
    expect(reviewResult.catalogUpdated).toHaveLength(1);
    expect(await critical()).toEqual([]);

    const generated = pricedItem(itemId, "D1", {
      ...lineage, section: farmSection, module: farmSection, roomId: "room-m522", sortOrder: 17,
      qty: 14, clientSection: "electrics", clientSubsection: "Автоматы и защита",
    });
    for (const pass of [1, 2]) {
      const saved = await request("PATCH", `/api/projects/${p.id}`, {
        builderSave: true, builderSaveMode: "full", stellageConfigs,
        items: [generated], expectedRevision: await revisionOf(p.id),
      });
      expect(saved.status, `pass ${pass}: ${JSON.stringify(saved.body)}`).toBe(200);
      expect(await critical()).toEqual([]);
    }

    const finalItem = (await getProject(p.id)).items.find((entry) => entry.id === itemId);
    expect(finalItem).toMatchObject({
      id: itemId, materialId: "CSALT", materialOverridden: true,
      name: "Mat CSALT reviewed", price: 350, actualPrice: 320, qty: 14,
      status: "ordered", clientComment: "test", visibleToClient: true,
      clientSection: SECTION, clientSubsection: SUBSECTION,
      section: farmSection, roomId: "room-m522",
      source: "builder", sourceType: "builder",
    });
    expect(finalItem.sourceObjectIds).toEqual({ stellageId: "st_m522" });
    expect(db.prepare("SELECT sort_order FROM project_items WHERE id = ?").get(itemId).sort_order).toBe(17);

    const v2 = await request("POST", `/api/projects/${p.id}/versions`, {
      expectedRevision: await revisionOf(p.id),
    });
    expect(v2.status, JSON.stringify(v2.body)).toBe(201);
    expect(db.prepare("SELECT snapshot FROM spec_versions WHERE id = ?").get(v1.body.id).snapshot).toBe(oldSnapshotRaw);
    const newSnapshot = JSON.parse(db.prepare("SELECT snapshot FROM spec_versions WHERE id = ?").get(v2.body.id).snapshot);
    expect(newSnapshot.items[0]).toMatchObject({
      materialId: "CSALT", clientSection: SECTION, clientSubsection: SUBSECTION,
    });
  });

  it("ignores explicit adversarial placement refresh fields", async () => {
    const p = await makeProject("domestic", [placed("CS_EXPLICIT", "CSALT")]);
    const beforeRevision = await revisionOf(p.id);
    const refreshed = await request("POST", `/api/projects/${p.id}/items/refresh-from-material`, {
      itemIds: ["CS_EXPLICIT"], fields: ["clientSection", "clientSubsection"],
      expectedRevision: beforeRevision,
    });
    expect(refreshed.status, JSON.stringify(refreshed.body)).toBe(200);
    expect(refreshed.body.updated).toEqual([]);
    expect(refreshed.body.revision).toBe(beforeRevision);
    const after = (await getProject(p.id)).items.find((i) => i.id === "CS_EXPLICIT");
    expect(after.clientSection).toBe(SECTION);
    expect(after.clientSubsection).toBe(SUBSECTION);
  });

  it("catalog-review placement-only drift is a project revision no-op", async () => {
    const itemId = "CS_REVIEW_NOOP";
    const p = await makeProject("domestic", [placed(itemId, "D2")]);
    const refreshed = await request("POST", `/api/projects/${p.id}/items/refresh-from-material`, {
      itemIds: [itemId], fields: ["all"], expectedRevision: await revisionOf(p.id),
    });
    expect(refreshed.status, JSON.stringify(refreshed.body)).toBe(200);
    const beforeRevision = await revisionOf(p.id);
    const { getMaterialById } = await import("../backend/src/services/refreshItemFromMaterial.js");
    const result = await applyMaterialReviewOne(p.id, itemId, getMaterialById("D2"));

    expect(result.review.rows).toEqual([]);
    expect(result.refresh).toBeNull();
    expect(result.catalogUpdated).toEqual([]);
    expect(result.projectSave).toBeNull();
    expect(await revisionOf(p.id)).toBe(beforeRevision);
    expect((await getProject(p.id)).items.find((entry) => entry.id === itemId)).toMatchObject({
      clientSection: SECTION, clientSubsection: SUBSECTION,
    });
  });

  it("keeps the placement across two consecutive Builder saves", async () => {
    const FARM_SECTION = "Полив/дренаж + обвязка насоса проточка";
    const itemId = "st_r1__ln_cs_durability";
    const lineage = { source: "builder", sourceType: "builder", sourceObjectIds: { stellageId: "st_r1" } };
    const stellageConfigs = [{ id: "st_r1", name: "Rack 1", moduleId: "mod_protochka" }];
    const p = await makeProject("domestic", [pricedItem(itemId, "D1", {
      ...lineage, section: FARM_SECTION, module: FARM_SECTION,
      clientSection: SECTION, clientSubsection: SUBSECTION,
    })], "cs-durability", { stellageConfigs });

    expect((await replaceMaterial(p.id, itemId, "CSALT")).status).toBe(200);

    const refreshed = await request("POST", `/api/projects/${p.id}/items/refresh-from-material`, {
      itemIds: [itemId], fields: ["all"], expectedRevision: await revisionOf(p.id),
    });
    expect(refreshed.status, JSON.stringify(refreshed.body)).toBe(200);
    const afterRefresh = (await getProject(p.id)).items.find((i) => i.id === itemId);
    expect(afterRefresh).toMatchObject({
      materialId: "CSALT", materialOverridden: true,
      clientSection: SECTION, clientSubsection: SUBSECTION,
    });
    expect((await request("GET", `/api/projects/${p.id}/publish-check`)).body.critical).toEqual([]);

    // The builder regenerates the row from the canonical material, and the
    // canonical line carries the catalogue's own placement.
    const generated = pricedItem(itemId, "D1", {
      ...lineage, section: FARM_SECTION, module: FARM_SECTION,
      name: "Mat D1", qty: 20,
      clientSection: "electrics", clientSubsection: "Автоматы и защита",
    });
    for (const pass of [1, 2]) {
      const saved = await request("PATCH", `/api/projects/${p.id}`, {
        builderSave: true, builderSaveMode: "full", stellageConfigs,
        items: [generated], expectedRevision: await revisionOf(p.id),
      });
      expect(saved.status, `pass ${pass}: ${JSON.stringify(saved.body)}`).toBe(200);

      const after = (await getProject(p.id)).items.find((i) => i.id === itemId);
      expect(after.clientSection, `pass ${pass}`).toBe(SECTION);
      expect(after.clientSubsection, `pass ${pass}`).toBe(SUBSECTION);
      expect(after.materialOverridden, `pass ${pass}`).toBe(true);
      expect(after.materialId, `pass ${pass}`).toBe("CSALT");
      expect(after.qty, `pass ${pass}`).toBe(20);          // builder still owns quantity
      expect(after.actualPrice, `pass ${pass}`).toBe(320); // project still owns money
      expect((await request("GET", `/api/projects/${p.id}/publish-check`)).body.critical).toEqual([]);
    }
  });

  it("keeps placement out of the catalogue-identity group", async () => {
    const { materialIdentityPatch } = await import("../shared/materialReplacement.js");
    const { MATERIAL_IDENTITY_FIELD_KEYS, PROJECT_OWNED_FIELD_KEYS } =
      await import("../shared/projectItemOwnership.js");

    const patch = materialIdentityPatch({
      id: "CSALT", name: "Mat CSALT", unit: "шт.",
      clientSection: "electrics", clientSubsection: "Автоматы и защита",
    });
    expect(patch).not.toHaveProperty("clientSection");
    expect(patch).not.toHaveProperty("clientSubsection");

    // Exactly one owner per field — the ambiguity that caused the bug is gone.
    for (const key of ["clientSection", "clientSubsection", "specComment"]) {
      expect(PROJECT_OWNED_FIELD_KEYS).toContain(key);
      expect(MATERIAL_IDENTITY_FIELD_KEYS).not.toContain(key);
    }
    expect(patch).not.toHaveProperty("specComment");
  });
});

describe("M5 market enforcement reuses the M2 guard", () => {
  it("rejects a foreign target in a Россия project and leaves the row intact", async () => {
    const p = await makeProject("domestic", [pricedItem("B1", "D1")]);
    const res = await replaceMaterial(p.id, "B1", "F1");
    expect(res).toMatchObject({ status: 409, body: { code: "MATERIAL_NOT_AVAILABLE_FOR_PROJECT_MARKET" } });
    const after = (await getProject(p.id)).items.find((i) => i.id === "B1");
    expect(after.materialId).toBe("D1");
    expect(after.materialOverridden).toBe(false);
    expect(after.qty).toBe(14);
  });

  it("allows domestic -> different domestic, foreign -> foreign and foreign -> domestic", async () => {
    const dom = await makeProject("domestic", [pricedItem("C1", "D1")]);
    expect((await replaceMaterial(dom.id, "C1", "D2")).status).toBe(200);

    const frn = await makeProject("foreign", [pricedItem("C2", "F1")]);
    expect((await replaceMaterial(frn.id, "C2", "F2")).status).toBe(200);
    expect((await replaceMaterial(frn.id, "C2", "D1")).status).toBe(200);
  });

  it("marks the override for any explicit choice, not only foreign ones", async () => {
    const dom = await makeProject("domestic", [pricedItem("C3", "D1")]);
    await replaceMaterial(dom.id, "C3", "D2");
    const after = (await getProject(dom.id)).items.find((i) => i.id === "C3");
    expect(after.materialId).toBe("D2");
    expect(after.materialOverridden).toBe(true);
  });
});

describe("M5 unit compatibility", () => {
  it("refuses a unit change until the admin confirms, without touching the row", async () => {
    const p = await makeProject("domestic", [pricedItem("U1", "D1")]);
    const res = await replaceMaterial(p.id, "U1", "DM");
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("MATERIAL_REPLACEMENT_UNIT_MISMATCH");
    expect(res.body).toMatchObject({ oldUnit: "шт.", newUnit: "м.п." });
    const after = (await getProject(p.id)).items.find((i) => i.id === "U1");
    expect(after.materialId).toBe("D1");
    expect(after.unit).toBe("шт.");
  });

  it("carries the quantity across unchanged once confirmed", async () => {
    const p = await makeProject("domestic", [pricedItem("U2", "D1")]);
    const res = await replaceMaterial(p.id, "U2", "DM", { allowUnitMismatch: true });
    expect(res.status).toBe(200);
    const after = (await getProject(p.id)).items.find((i) => i.id === "U2");
    expect(after.unit).toBe("м.п.");
    expect(after.qty).toBe(14);   // identical number, never converted
    expect(after.price).toBe(350);
  });
});

describe("M5 target availability", () => {
  it("refuses a missing target instead of normalising it to domestic", async () => {
    const p = await makeProject("domestic", [pricedItem("T1", "D1")]);
    const res = await replaceMaterial(p.id, "T1", "does-not-exist");
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("MATERIAL_REPLACEMENT_TARGET_MISSING");
    expect((await getProject(p.id)).items[0].materialId).toBe("D1");
  });

  it("refuses a target that has been archived", async () => {
    const p = await makeProject("domestic", [pricedItem("T2", "D1")]);
    db.prepare("UPDATE materials SET status = 'archived' WHERE id = ?").run("GONE");
    const res = await replaceMaterial(p.id, "T2", "GONE");
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("MATERIAL_REPLACEMENT_TARGET_MISSING");
    expect((await getProject(p.id)).items[0].materialId).toBe("D1");
  });
});

describe("M5 ownership support", () => {
  it("rejects Frame-owned replacement without mutation", async () => {
    const frame = pricedItem("FRAME1", "D1", {
      source: "frame_bom",
      sourceType: "frame_bom",
      sourceKey: "frame_bom:d1:mod:st_r1:bolt",
      sourceObjectIds: { moduleRackKey: "mod:st_r1", stellageId: "st_r1", bomKey: "bolt" },
      moduleRackKey: "mod:st_r1",
    });
    const p = await makeProject("foreign", [frame]);
    const res = await replaceMaterial(p.id, "FRAME1", "F1");
    expect(res).toMatchObject({ status: 409, body: { code: "MATERIAL_REPLACEMENT_UNSUPPORTED_OWNER" } });
    expect((await getProject(p.id)).items[0]).toMatchObject({ materialId: "D1", materialOverridden: false });
  });
});

describe("M5 same-material request is a safe no-op", () => {
  it("rewrites nothing and does not invent an override", async () => {
    const p = await makeProject("foreign", [pricedItem("N1", "D1")]);
    const res = await replaceMaterial(p.id, "N1", "D1");
    expect(res.status).toBe(200);
    const after = (await getProject(p.id)).items.find((i) => i.id === "N1");
    expect(after.materialId).toBe("D1");
    expect(after.materialOverridden).toBe(false);
    expect(after.qty).toBe(14);
    expect(after.price).toBe(350);
    expect(after.actualPrice).toBe(320);
    expect(after.status).toBe("ordered");
  });

  it("keeps an existing override when the same material is re-selected", async () => {
    const p = await makeProject("foreign", [pricedItem("N2", "D1")]);
    await replaceMaterial(p.id, "N2", "F1");
    await replaceMaterial(p.id, "N2", "F1");
    const after = (await getProject(p.id)).items.find((i) => i.id === "N2");
    expect(after.materialId).toBe("F1");
    expect(after.materialOverridden).toBe(true);
  });
});

describe("M5 optimistic locking and races", () => {
  it("rejects a stale revision and leaves the row unchanged", async () => {
    const p = await makeProject("foreign", [pricedItem("R1", "D1")]);
    const stale = await revisionOf(p.id);
    await request("PATCH", `/api/projects/${p.id}`, { name: "moved on", expectedRevision: stale });
    const res = await request("PATCH", `/api/projects/${p.id}/items/R1/material`, {
      materialId: "F1", expectedRevision: stale,
    });
    expect(res.status).toBe(409);
    expect((await getProject(p.id)).items[0].materialId).toBe("D1");
  });

  it("rolls back the complete identity and revision when the SQL update fails", async () => {
    const p = await makeProject("foreign", [pricedItem("ATOMIC1", "D1")]);
    const before = await getProject(p.id);
    db.exec(`CREATE TRIGGER m5_abort_replace BEFORE UPDATE OF material_id ON project_items
      WHEN OLD.id = 'ATOMIC1' BEGIN SELECT RAISE(ABORT, 'm5 injected failure'); END;`);
    const res = await replaceMaterial(p.id, "ATOMIC1", "F1");
    expect(res.status).toBe(400);
    db.exec("DROP TRIGGER m5_abort_replace");
    const after = await getProject(p.id);
    expect(after.revision).toBe(before.revision);
    expect(after.items[0]).toEqual(before.items[0]);
  });

  it("re-reads the project market, so a market switch mid-flight rejects", async () => {
    const p = await makeProject("foreign", [pricedItem("R2", "D1")]);
    await request("PATCH", `/api/projects/${p.id}`, {
      marketScope: "domestic", expectedRevision: await revisionOf(p.id),
    });
    const res = await replaceMaterial(p.id, "R2", "F1");
    expect(res).toMatchObject({ status: 409, body: { code: "MATERIAL_NOT_AVAILABLE_FOR_PROJECT_MARKET" } });
    expect((await getProject(p.id)).items[0].materialId).toBe("D1");
  });

  it("re-reads the target scope, so a material flipped to foreign rejects", async () => {
    const p = await makeProject("domestic", [pricedItem("R3", "D1")]);
    db.prepare("UPDATE materials SET catalog_scope = 'foreign' WHERE id = ?").run("D2");
    const res = await replaceMaterial(p.id, "R3", "D2");
    expect(res).toMatchObject({ status: 409, body: { code: "MATERIAL_NOT_AVAILABLE_FOR_PROJECT_MARKET" } });
    expect((await getProject(p.id)).items[0].materialId).toBe("D1");
    db.prepare("UPDATE materials SET catalog_scope = 'domestic' WHERE id = ?").run("D2");
  });
});

describe("M5 override survives reconciliation and copying", () => {
  it("survives an ordinary Builder save, where an un-overridden row reverts", () => {
    const SECTION = "Полив/дренаж + обвязка насоса проточка";
    const ctx = { farmSectionNames: new Set([SECTION]), activeStellageIds: new Set(["st_r1"]) };
    const base = { id: "it_plumb", section: SECTION, module: SECTION, source: "builder" };
    const generated = [{ ...base, materialId: "D1", name: "Mat D1", unit: "шт.", category: "Трубы", photoUrl: "/d1.jpg", qty: 20 }];
    const replaced = {
      ...base, materialId: "F1", name: "Mat F1", unit: "шт.", category: "Прочее", photoUrl: "/f1.jpg",
      qty: 14, price: 350, actualPrice: 320, status: "ordered",
    };

    const withoutFlag = buildProjectItemsAfterBuilderSave({
      existingItems: [{ ...replaced, materialOverridden: false }],
      generatedBuilderItems: generated, builderContext: ctx, materials: [],
    }).items[0];
    expect(withoutFlag.materialId).toBe("D1");   // canonical wins — legacy behaviour

    const withFlag = buildProjectItemsAfterBuilderSave({
      existingItems: [{ ...replaced, materialOverridden: true }],
      generatedBuilderItems: generated, builderContext: ctx, materials: [],
    }).items[0];
    expect(withFlag.materialId).toBe("F1");
    expect(withFlag.name).toBe("Mat F1");
    expect(withFlag.category).toBe("Прочее");
    expect(withFlag.photoUrl).toBe("/f1.jpg");
    // identity is frozen, but the builder still owns the engineering quantity
    expect(withFlag.qty).toBe(20);
    expect(withFlag.actualPrice).toBe(320);
  });

  it.each([
    ["omitted", undefined],
    ["false", false],
    ["true", true],
  ])("survives real plumbing Builder lineage when the payload flag is %s", async (_label, payloadFlag) => {
    const SECTION = "Полив/дренаж + обвязка насоса проточка";
    const itemId = `st_r1__ln_plumb_${_label}`;
    const lineage = {
      id: itemId,
      source: "builder",
      sourceType: "builder",
      // Real non-Frame Builder rack lineage. Frame markers (bomKey or a
      // moduleRackKey+sourceKey pair) would correctly classify this as Frame.
      sourceObjectIds: { stellageId: "st_r1" },
    };
    const p = await makeProject("foreign", [pricedItem(itemId, "D1", {
      ...lineage, section: SECTION, module: SECTION,
    })], `plumbing-${_label}`, {
      stellageConfigs: [{ id: "st_r1", name: "Rack 1", moduleId: "mod_protochka" }],
    });
    const replacement = await replaceMaterial(p.id, itemId, "F1");
    expect(replacement.status, JSON.stringify(replacement.body)).toBe(200);
    const generated = pricedItem(itemId, "D1", {
      ...lineage,
      section: SECTION,
      module: SECTION,
      name: "Mat D1",
      supplier: "RU supplier",
      link: "https://ru/d1",
      photoUrl: "/d1.jpg",
      qty: 20,
      price: 12.5,
      actualPrice: null,
      status: "not_bought",
      clientComment: "",
    });
    if (payloadFlag !== undefined) generated.materialOverridden = payloadFlag;
    const builderSaved = await request("PATCH", `/api/projects/${p.id}`, {
      builderSave: true,
      builderSaveMode: "full",
      stellageConfigs: [{ id: "st_r1", name: "Rack 1", moduleId: "mod_protochka" }],
      items: [generated],
      expectedRevision: await revisionOf(p.id),
    });
    expect(builderSaved.status, JSON.stringify(builderSaved.body)).toBe(200);
    let after = (await getProject(p.id)).items.find((item) => item.id === itemId);
    expect(after).toMatchObject({
      materialId: "F1", materialOverridden: true, name: "Mat F1",
      supplier: "Local supplier", link: "https://f/f1", photoUrl: "/f1.jpg",
      qty: 20, price: 350, actualPrice: 320, status: "ordered", clientComment: "test",
    });

    const saved = await request("PATCH", `/api/projects/${p.id}`, {
      items: [{ ...after, materialOverridden: false }], expectedRevision: (await getProject(p.id)).revision,
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    after = (await getProject(p.id)).items.find((item) => item.id === itemId);
    expect(after.materialId).toBe("F1");
    expect(after.materialOverridden).toBe(true);
    expect(after.unit).toBe("шт.");
    expect(after.price).toBe(350);
    expect(after.actualPrice).toBe(320);
  });

  it("round-trips the flag through a full project save", async () => {
    const p = await makeProject("foreign", [pricedItem("S1", "D1")]);
    await replaceMaterial(p.id, "S1", "F1");
    const loaded = await getProject(p.id);
    const saved = await request("PATCH", `/api/projects/${p.id}`, {
      items: loaded.items, expectedRevision: loaded.revision,
    });
    expect(saved.status).toBe(200);
    const after = (await getProject(p.id)).items.find((i) => i.id === "S1");
    expect(after.materialId).toBe("F1");
    expect(after.materialOverridden).toBe(true);
  });

  it("carries the override into a clone, so the copy cannot silently revert", async () => {
    const p = await makeProject("foreign", [pricedItem("K1", "D1")]);
    await replaceMaterial(p.id, "K1", "F1");
    const clone = await request("POST", `/api/projects/${p.id}/duplicate`, {});
    expect(clone.status, JSON.stringify(clone.body)).toBe(201);
    const cloned = (await getProject(clone.body.id)).items.find((i) => i.materialId === "F1");
    expect(cloned).toBeTruthy();
    expect(cloned.materialOverridden).toBe(true);

    const canonicalPayload = { ...cloned, materialId: "D1", materialOverridden: false, name: "Mat D1" };
    const builderSaved = await request("PATCH", `/api/projects/${clone.body.id}`, {
      builderSave: true,
      builderSaveMode: "full",
      items: [canonicalPayload],
      expectedRevision: (await getProject(clone.body.id)).revision,
    });
    expect(builderSaved.status, JSON.stringify(builderSaved.body)).toBe(200);
    const durable = (await getProject(clone.body.id)).items[0];
    expect(durable.materialId).toBe("F1");
    expect(durable.materialOverridden).toBe(true);
  });

  it("refreshes from the current target without clearing ownership", async () => {
    const p = await makeProject("foreign", [pricedItem("REF1", "D1", {
      clientSection: "irrigation", clientSubsection: "Фитинги подачи",
      clientNote: "project client note", techNote: "project tech note",
    })]);
    await replaceMaterial(p.id, "REF1", "F1");
    db.prepare(`UPDATE materials SET name = ?, base_price = ?, supplier = ?, link = ?, link_alt = ?, photo_url = ?,
      client_section = ?, client_subsection = ? WHERE id = ?`).run(
      "Mat F1 refreshed", 777, "Fresh supplier", "https://fresh/f1", "https://fresh-alt/f1", "/fresh-f1.jpg",
      "electrics", "Автоматы и защита", "F1",
    );
    const refreshed = await request("POST", `/api/projects/${p.id}/items/refresh-from-material`, {
      itemIds: ["REF1"], fields: ["all"], expectedRevision: await revisionOf(p.id),
    });
    expect(refreshed.status, JSON.stringify(refreshed.body)).toBe(200);
    const after = (await getProject(p.id)).items.find((item) => item.id === "REF1");
    expect(after.materialId).toBe("F1");
    expect(after.materialOverridden).toBe(true);
    expect(after.name).toBe("Mat F1 refreshed");
    expect(after).toMatchObject({
      price: 777,
      supplier: "Fresh supplier",
      link: "https://fresh/f1",
      linkAlt: "https://fresh-alt/f1",
      photoUrl: "/fresh-f1.jpg",
      clientSection: "irrigation",
      clientSubsection: "Фитинги подачи",
      actualPrice: 320,
      status: "ordered",
      clientComment: "test",
      clientNote: "project client note",
      techNote: "project tech note",
    });
    db.prepare(`UPDATE materials SET name = ?, base_price = ?, supplier = ?, link = ?, link_alt = ?, photo_url = ?,
      client_section = ?, client_subsection = ? WHERE id = ?`).run(
      "Mat F1", 12.5, "Local supplier", "https://f/f1", "", "/f1.jpg", "", "", "F1",
    );
  });

  it("imports a server-read override into a foreign target and M2 rejects it for domestic", async () => {
    const source = await makeProject("foreign", [pricedItem("IMP1", "D1")]);
    await replaceMaterial(source.id, "IMP1", "F1");
    const foreignTarget = await makeProject("foreign", []);
    let imported = await request("POST", `/api/projects/${foreignTarget.id}/import-from-project`, {
      sourceProjectId: source.id, kind: "selected", itemIds: ["IMP1"],
      expectedRevision: foreignTarget.revision,
    });
    expect(imported.status, JSON.stringify(imported.body)).toBe(200);
    expect(imported.body.project.items[0]).toMatchObject({ materialId: "F1", materialOverridden: true });

    const domesticTarget = await makeProject("domestic", []);
    imported = await request("POST", `/api/projects/${domesticTarget.id}/import-from-project`, {
      sourceProjectId: source.id, kind: "selected", itemIds: ["IMP1"],
      expectedRevision: domesticTarget.revision,
    });
    expect(imported).toMatchObject({ status: 409, body: { code: "MATERIAL_NOT_AVAILABLE_FOR_PROJECT_MARKET" } });
    expect((await getProject(domesticTarget.id)).items).toEqual([]);
  });

  it("is not clearable through the ordinary item PATCH", async () => {
    const p = await makeProject("foreign", [pricedItem("P1", "D1")]);
    await replaceMaterial(p.id, "P1", "F1");
    const res = await request("PATCH", `/api/projects/${p.id}/items/P1`, {
      materialId: "D1", materialOverridden: false, qty: 5,
      expectedRevision: await revisionOf(p.id),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const after = (await getProject(p.id)).items.find((i) => i.id === "P1");
    expect(after.materialId).toBe("F1");          // generic PATCH cannot move the material
    expect(after.materialOverridden).toBe(true);  // nor forge/clear the override
    expect(after.qty).toBe(5);                    // ordinary fields still patch
  });
});

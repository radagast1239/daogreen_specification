/**
 * Publication freeze for supplierName / supplierSite.
 * Historical reads never live-lookup the suppliers table.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parseReleaseSnapshot } from "../shared/projectPublishedRelease.js";
import { resolveClientSupplierName, resolveClientSupplierSite } from "../shared/supplierClientDisplay.js";

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "daogreen-supplier-pub-"));
const tempDb = path.join(tempRoot, "pub.db");
const tempUploads = path.join(tempRoot, "uploads");

let db;
let saveItems;
let createVersion;
let loadProject;
let loadVersionRow;
let loadPublishedReleaseSnapshot;
let buildClientProjectFromRelease;
let buildHistoricalClientPreview;
let createMaterial;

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
  db = dbMod.db;
  dbMod.initDb();
  saveItems = projectsMod.saveItems;
  createVersion = projectsMod.createVersion;
  loadProject = dbMod.loadProject;
  loadVersionRow = releaseMod.loadVersionRow;
  loadPublishedReleaseSnapshot = releaseMod.loadPublishedReleaseSnapshot;
  buildClientProjectFromRelease = releaseMod.buildClientProjectFromRelease;
  buildHistoricalClientPreview = releaseMod.buildHistoricalClientPreview;
  createMaterial = materialsMod.createMaterial;
});

afterAll(() => {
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

function seedSupplier(id, name, site) {
  db.prepare("INSERT INTO suppliers (id, name, phone, site, note) VALUES (?, ?, '', ?, '')").run(id, name, site);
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
    ...overrides,
  };
}

function snapshotOf(projectId, versionId) {
  return parseReleaseSnapshot(JSON.parse(loadVersionRow(projectId, versionId).snapshot));
}

function clientOf(projectId, versionId) {
  return buildHistoricalClientPreview(projectId, versionId, loadProject(projectId)).project;
}

describe("publication freeze", () => {
  it("freezes V1 name+site, keeps V1 after live edit, and refreshes only V2", () => {
    seedSupplier("sup_a", "Old Name", "https://old.example");
    const material = createMaterial({
      name: "Bolt",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
    });
    seedProject("p1");
    saveItems("p1", [itemFromMaterial(material)]);

    const v1 = createVersion("p1", "admin", { force: true });
    const v1Snap = snapshotOf("p1", v1.id);
    expect(v1Snap.items[0].supplierName).toBe("Old Name");
    expect(v1Snap.items[0].supplierSite).toBe("https://old.example/");
    expect(v1Snap.items[0].supplier).toBe("Old Name");

    const v1RawBefore = loadVersionRow("p1", v1.id).snapshot;
    db.prepare("UPDATE suppliers SET name = ?, site = ? WHERE id = ?").run(
      "New Name",
      "https://new.example",
      "sup_a",
    );
    db.prepare("UPDATE materials SET supplier = ? WHERE id = ?").run("New Name", material.id);

    const v1AfterEdit = clientOf("p1", v1.id);
    expect(v1AfterEdit.items[0].supplierName).toBe("Old Name");
    expect(v1AfterEdit.items[0].supplierSite).toBe("https://old.example/");
    expect(resolveClientSupplierName(v1AfterEdit.items[0])).toBe("Old Name");
    expect(resolveClientSupplierSite(v1AfterEdit.items[0])).toBe("https://old.example/");
    expect(loadVersionRow("p1", v1.id).snapshot).toBe(v1RawBefore);

    const v2 = createVersion("p1", "admin", { force: true });
    const v2Client = clientOf("p1", v2.id);
    expect(v2Client.items[0].supplierName).toBe("New Name");
    expect(v2Client.items[0].supplierSite).toBe("https://new.example/");
    expect(clientOf("p1", v1.id).items[0].supplierName).toBe("Old Name");
    expect(clientOf("p1", v1.id).items[0].supplierSite).toBe("https://old.example/");
  });

  it("legacy snapshot with only supplier still renders the name and no site", () => {
    seedProject("p1");
    const legacy = {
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
    };
    const dto = buildClientProjectFromRelease(
      { id: "p1", items: [], currency: "₽" },
      legacy,
      { historicalMode: true, overlayLive: false },
    );
    expect(dto.items[0].supplier).toBe("Old Card");
    expect(resolveClientSupplierName(dto.items[0])).toBe("Old Card");
    expect(resolveClientSupplierSite(dto.items[0])).toBe("");
    expect(dto.items[0].supplierSite || "").toBe("");
  });

  it("does not break V1 after the live supplier is unlinked and deleted", () => {
    seedSupplier("sup_a", "Old Name", "https://old.example");
    const material = createMaterial({
      name: "Bolt",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
    });
    seedProject("p1");
    saveItems("p1", [itemFromMaterial(material)]);
    const v1 = createVersion("p1", "admin", { force: true });

    db.prepare("UPDATE materials SET supplier_id = NULL WHERE id = ?").run(material.id);
    db.prepare("DELETE FROM suppliers WHERE id = ?").run("sup_a");

    const historical = clientOf("p1", v1.id);
    expect(historical.items[0].supplierName).toBe("Old Name");
    expect(historical.items[0].supplierSite).toBe("https://old.example/");
  });

  it("client DTO keeps supplier fields and strips identity leaks", () => {
    seedSupplier("sup_a", "GROST", "https://grost.example");
    const material = createMaterial({
      name: "Bolt",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
    });
    seedProject("p1");
    saveItems("p1", [itemFromMaterial(material)]);
    const v1 = createVersion("p1", "admin", { force: true });
    const raw = JSON.parse(loadVersionRow("p1", v1.id).snapshot);
    raw.items[0].supplierId = "sup_a";
    raw.items[0].phone = "123";
    raw.items[0].note = "secret";
    raw.items[0].supplierPhone = "123";
    raw.items[0].supplierNote = "secret";

    const dto = buildClientProjectFromRelease(loadProject("p1"), raw, {
      historicalMode: true,
      overlayLive: false,
    });
    const item = dto.items[0];
    expect(item.supplier).toBe("GROST");
    expect(item.supplierName).toBe("GROST");
    expect(item.supplierSite).toBe("https://grost.example/");
    expect(item).not.toHaveProperty("supplierId");
    expect(item).not.toHaveProperty("supplier_id");
    expect(item).not.toHaveProperty("phone");
    expect(item).not.toHaveProperty("note");
    expect(item).not.toHaveProperty("supplierPhone");
    expect(item).not.toHaveProperty("supplierNote");
    expect(JSON.stringify(item)).not.toMatch(/sup_a/);
    expect(JSON.stringify(item)).not.toMatch(/secret/);
  });

  it("does not mutate project_items.supplier when the card is renamed after publish", () => {
    seedSupplier("sup_a", "Old Name", "https://old.example");
    const material = createMaterial({
      name: "Bolt",
      unit: "шт.",
      defaultQty: 1,
      module: "general",
      modules: ["general"],
      supplierId: "sup_a",
    });
    seedProject("p1");
    saveItems("p1", [itemFromMaterial(material, { supplier: "Project Snapshot" })]);
    createVersion("p1", "admin", { force: true });
    db.prepare("UPDATE suppliers SET name = ? WHERE id = ?").run("New Name", "sup_a");
    const row = db.prepare("SELECT supplier FROM project_items WHERE id = ?").get("it1");
    expect(row.supplier).toBe("Project Snapshot");
  });
});

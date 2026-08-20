import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const express = require("../backend/node_modules/express");

const tempDir = path.join(
  os.tmpdir(),
  `daogreen-publication-version-${Date.now()}-${Math.random().toString(16).slice(2)}`,
);
const tempDbPath = path.join(tempDir, "publication-version.db");
const tempUploads = path.join(tempDir, "uploads");

let db;
let initDb;
let loadProject;
let projectsApi;
let clientRouter;
let setFailurePoint;
let server;
let baseUrl;

async function request(method, urlPath, body) {
  const response = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const raw = await response.text();
  let data = {};
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    data = { raw };
  }
  return { status: response.status, data };
}

function fixtureItem(qty = 1) {
  return {
    id: "it-parity",
    materialId: "mat-parity",
    module: "general",
    name: "Version parity material",
    unit: "шт.",
    category: "Каркас",
    qty,
    price: 125,
    supplier: "Fixture supplier",
    link: "https://example.test/material",
    photoUrl: "/uploads/material.png",
    visibleToClient: true,
    includedInProject: true,
    enabled: true,
    approved: true,
    itemType: "material",
    clientSection: "Каркас",
    clientSubsection: "Крепёж",
    status: "not_bought",
  };
}

function seedMaterial() {
  db.prepare(`
    INSERT INTO materials (
      id, name, unit, category, base_price, module, supplier, link, photo_url,
      client_section, client_subsection
    ) VALUES (
      'mat-parity', 'Version parity material', 'шт.', 'Каркас', 125,
      'general', 'Fixture supplier', 'https://example.test/material', '/uploads/material.png',
      'Каркас', 'Крепёж'
    )
  `).run();
}

async function createFixture(name = "Publication version fixture") {
  const created = await request("POST", "/api/projects", {
    name,
    client: "Version client",
    city: "Moscow",
    status: "active",
    currency: "₽",
    manualParams: { clientLanguage: "ru" },
    items: [fixtureItem()],
  });
  expect(created.status).toBe(201);
  return created.data;
}

async function publish(projectId, expectedRevision) {
  return request("POST", `/api/projects/${projectId}/versions`, {
    expectedRevision,
    force: true,
    createdBy: "parity-test",
  });
}

function storedVersion(projectId, versionId) {
  const row = db.prepare(`
    SELECT id, project_id, version_number, snapshot
    FROM spec_versions
    WHERE id = ? AND project_id = ?
  `).get(versionId, projectId);
  return { ...row, parsed: JSON.parse(row.snapshot) };
}

async function activeClient(token) {
  const response = await request("GET", `/api/client/p/${encodeURIComponent(token)}`);
  expect(response.status).toBe(200);
  return response.data;
}

async function expectParity(projectId, versionId, token, expected) {
  const project = loadProject(projectId);
  const row = storedVersion(projectId, versionId);
  const client = await activeClient(token);
  expect({
    project: project.version,
    pointer: project.manualParams.publishedRelease.versionNumber,
    row: row.version_number,
    snapshot: row.parsed.projectMeta.versionNumber,
    client: client.project.version,
    clientPointer: client.publishedRelease.versionNumber,
    clientVersionInfo: client.versionInfo.versionNumber,
  }).toEqual({
    project: expected,
    pointer: expected,
    row: expected,
    snapshot: expected,
    client: expected,
    clientPointer: expected,
    clientVersionInfo: expected,
  });
  return { project, row, client };
}

function versionState(projectId) {
  const project = loadProject(projectId);
  return {
    version: project.version,
    revision: project.revision,
    pointer: project.manualParams.publishedRelease || null,
    rows: db.prepare(`
      SELECT id, version_number, snapshot
      FROM spec_versions
      WHERE project_id = ?
      ORDER BY version_number
    `).all(projectId),
  };
}

function businessPayload(snapshot) {
  const copy = structuredClone(snapshot);
  delete copy.publishedAt;
  if (copy.projectMeta) {
    // Publication identity/provenance changes between otherwise identical
    // releases; it is not client business-content drift.
    delete copy.projectMeta.versionNumber;
    delete copy.projectMeta.revision;
    delete copy.projectMeta.createdAt;
  }
  return copy;
}

function releaseFiles(projectId) {
  const root = path.join(tempUploads, "releases", projectId);
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { recursive: true }).map(String).sort();
}

beforeAll(async () => {
  fs.mkdirSync(tempUploads, { recursive: true });
  fs.writeFileSync(path.join(tempUploads, "material.png"), Buffer.from("version-fixture-image"));
  process.env.DATABASE_PATH = tempDbPath;
  process.env.DB_PATH = tempDbPath;
  process.env.UPLOAD_ROOT = tempUploads;
  process.env.NODE_ENV = "test";
  vi.resetModules();

  const dbMod = await import("../backend/src/db.js");
  const projectsMod = await import("../backend/src/routes/projects.js");
  const activityMod = await import("../backend/src/services/activityLog.js");
  const stageMod = await import("../backend/src/services/publicationAssetStage.js");
  db = dbMod.db;
  initDb = dbMod.initDb;
  loadProject = dbMod.loadProject;
  projectsApi = projectsMod.default;
  clientRouter = projectsMod.clientRouter;
  setFailurePoint = stageMod.__setPublicationFailurePoint;
  initDb();
  activityMod.initActivityLog();

  const app = express();
  app.use(express.json());
  app.use("/api/projects", projectsApi);
  app.use("/api/client", clientRouter);
  app.use((error, _req, res, _next) => {
    res.status(500).json({ error: error.message, code: error.code });
  });
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
  setFailurePoint(null);
  db.prepare("DELETE FROM project_activity").run();
  db.prepare("DELETE FROM spec_versions").run();
  db.prepare("DELETE FROM project_items").run();
  db.prepare("DELETE FROM materials").run();
  db.prepare("DELETE FROM projects").run();
  fs.rmSync(path.join(tempUploads, "releases"), { recursive: true, force: true });
  seedMaterial();
});

afterAll(async () => {
  setFailurePoint(null);
  await new Promise((resolve) => server.close(resolve));
  try { db.close(); } catch { /* already closed */ }
  delete process.env.DATABASE_PATH;
  delete process.env.DB_PATH;
  delete process.env.UPLOAD_ROOT;
  delete process.env.NODE_ENV;
  vi.resetModules();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("publication version parity through real routes", () => {
  it("keeps V1 and status-triggered V2 equal across project, pointer, row, snapshot and active client", async () => {
    const fixture = await createFixture();
    const token = fixture.clientToken;

    const first = await publish(fixture.id, fixture.revision);
    expect(first.status).toBe(201);
    await expectParity(fixture.id, first.data.id, token, 1);

    const republished = await request("PATCH", `/api/projects/${fixture.id}`, {
      expectedRevision: first.data.revision,
      status: "ready_to_send",
      items: [fixtureItem(2)],
    });
    expect(republished.status).toBe(200);
    expect(republished.data.clientToken).toBe(token);
    const pointer = loadProject(fixture.id).manualParams.publishedRelease;
    await expectParity(fixture.id, pointer.versionId, token, 2);
  });

  it("publishes the strict sequence V1..V20, preserves old snapshots and has no same-content business drift", async () => {
    const fixture = await createFixture("V20 fixture");
    let revision = fixture.revision;
    let v1Raw = "";
    let v2Raw = "";
    let firstBusiness = null;

    for (let expected = 1; expected <= 20; expected += 1) {
      const result = await publish(fixture.id, revision);
      expect(result.status).toBe(201);
      expect(result.data.versionNumber).toBe(expected);
      revision = result.data.revision;
      const parity = await expectParity(fixture.id, result.data.id, fixture.clientToken, expected);
      if (expected === 1) {
        v1Raw = parity.row.snapshot;
        firstBusiness = businessPayload(parity.row.parsed);
      } else {
        expect(businessPayload(parity.row.parsed)).toEqual(firstBusiness);
      }
      if (expected === 2) v2Raw = parity.row.snapshot;
    }

    const history = await request("GET", `/api/projects/${fixture.id}/versions`);
    expect(history.status).toBe(200);
    expect(history.data.map((entry) => entry.versionNumber)).toEqual(
      Array.from({ length: 20 }, (_, index) => 20 - index),
    );
    expect(history.data.filter((entry) => entry.isCurrentPublished).map((entry) => entry.versionNumber)).toEqual([20]);
    expect(db.prepare(`
      SELECT version_number FROM spec_versions WHERE project_id = ? ORDER BY version_number
    `).all(fixture.id).map((row) => row.version_number)).toEqual(
      Array.from({ length: 20 }, (_, index) => index + 1),
    );

    const oldest = history.data.find((entry) => entry.versionNumber === 1);
    const second = history.data.find((entry) => entry.versionNumber === 2);
    const v1Preview = await request(
      "GET",
      `/api/projects/${fixture.id}/versions/${oldest.id}/client-preview`,
    );
    const v2Preview = await request(
      "GET",
      `/api/projects/${fixture.id}/versions/${second.id}/client-preview`,
    );
    expect(v1Preview.data.project.version).toBe(1);
    expect(v2Preview.data.project.version).toBe(2);
    expect(storedVersion(fixture.id, oldest.id).snapshot).toBe(v1Raw);
    expect(storedVersion(fixture.id, second.id).snapshot).toBe(v2Raw);

    const purchase = await request(
      "PATCH",
      `/api/client/p/${encodeURIComponent(fixture.clientToken)}/items/it-parity`,
      { expectedRevision: revision, status: "ordered" },
    );
    expect(purchase.status).toBe(200);
    const afterPurchase = await activeClient(fixture.clientToken);
    expect(afterPurchase.project.version).toBe(20);
    expect(afterPurchase.project.items[0].status).toBe("ordered");
  });

  it.each([
    "after_version_number_allocated",
    "before_version_insert",
    "after_version_insert",
  ])("rolls back publication atomically at %s and reuses the expected number", async (point) => {
    const fixture = await createFixture(`Failure fixture ${point}`);
    const first = await publish(fixture.id, fixture.revision);
    expect(first.status).toBe(201);
    const before = versionState(fixture.id);
    const filesBefore = releaseFiles(fixture.id);

    setFailurePoint(point);
    const failed = await publish(fixture.id, first.data.revision);
    expect(failed.status).toBe(500);
    expect(failed.data.code).toBe("INJECTED_PUBLICATION_FAILURE");
    expect(versionState(fixture.id)).toEqual(before);
    expect(releaseFiles(fixture.id)).toEqual(filesBefore);

    const retry = await publish(fixture.id, first.data.revision);
    expect(retry.status).toBe(201);
    expect(retry.data.versionNumber).toBe(2);
    await expectParity(fixture.id, retry.data.id, fixture.clientToken, 2);
  });

  it("serializes concurrent publish attempts: one V2 succeeds and one stale request conflicts", async () => {
    const fixture = await createFixture("Concurrent fixture");
    const first = await publish(fixture.id, fixture.revision);
    expect(first.status).toBe(201);

    const attempts = await Promise.all([
      publish(fixture.id, first.data.revision),
      publish(fixture.id, first.data.revision),
    ]);
    expect(attempts.map((entry) => entry.status).sort()).toEqual([201, 409]);
    const success = attempts.find((entry) => entry.status === 201);
    expect(success.data.versionNumber).toBe(2);
    expect(db.prepare(`
      SELECT version_number, COUNT(*) AS count
      FROM spec_versions
      WHERE project_id = ?
      GROUP BY version_number
      ORDER BY version_number
    `).all(fixture.id)).toEqual([
      { version_number: 1, count: 1 },
      { version_number: 2, count: 1 },
    ]);
    await expectParity(fixture.id, success.data.id, fixture.clientToken, 2);
  });

  it("rejects a stale admin tab without duplicating or rolling back V2", async () => {
    const fixture = await createFixture("Stale tab fixture");
    const first = await publish(fixture.id, fixture.revision);
    const staleRevision = first.data.revision;

    const tabB = await publish(fixture.id, staleRevision);
    expect(tabB.status).toBe(201);
    const afterTabB = versionState(fixture.id);

    const tabA = await publish(fixture.id, staleRevision);
    expect(tabA.status).toBe(409);
    expect(tabA.data.error.code).toBe("PROJECT_REVISION_CONFLICT");
    expect(versionState(fixture.id)).toEqual(afterTabB);
    expect(afterTabB.rows.map((row) => row.version_number)).toEqual([1, 2]);
    await expectParity(fixture.id, tabB.data.id, fixture.clientToken, 2);
  });
});

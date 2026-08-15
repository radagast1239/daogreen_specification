/**
 * RELEASE A — destructive retention hardening.
 *
 * N-01 hard delete of a project that owns published release authority must be
 *      refused, atomically, with zero partial mutation.
 * N-02 a live document that is the authoritative source of a pinned release
 *      copy must be protected by its stable identity (documentManifest
 *      sourceFileId), because publication rewrites the URL when it pins.
 *
 * Temporary SQLite + temporary UPLOAD_ROOT only. Nothing here touches the repo.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import fs from "fs";
import http from "http";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const require = createRequire(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "../backend/package.json"),
);
const express = require("express");

const testId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const tempDir = path.join(os.tmpdir(), `daogreen-release-a-${testId}`);
const tempUploads = path.join(tempDir, "uploads");

let db;
let loadProject;
let saveItems;
let deleteProject;
let PROJECT_HAS_PUBLISHED_RELEASES;
let assertCanDeleteOrOverwriteAsset;
let findPublishedAssetReferences;
let isAssetPinnedByPublishedRelease;
let pinClientDocumentsForRelease;
let beginPublicationAssetScope;
let buildReleaseSnapshotPayload;
let adminRouter;
let frameDrawingsRouter;

const item = (id) => ({
  id,
  materialId: "mat1",
  name: "Bolt",
  unit: "шт.",
  module: "general",
  section: "general",
  qty: 2,
  price: 100,
  supplier: "Sup",
  visibleToClient: true,
  includedInProject: true,
  enabled: true,
  approved: true,
  itemType: "material",
  status: "not_bought",
});

function seedProject(id) {
  db.prepare(`
    INSERT INTO projects (id, name, client, city, client_token, status, manual_params, rooms, currency, vat, version, comment, stellage_configs, revision)
    VALUES (?, 'Проект', 'Клиент', 'Город', ?, 'active', '{}', '[]', '₽', 1, 0, '', '[]', 1)
  `).run(id, `tok-${id}`);
  saveItems(id, [item(`it_${id}`)]);
}

/** Live plain document on disk + files row. Returns { fileId, url, abs }. */
function addLiveDocument(projectId, fileId, name = "doc.pdf") {
  const rel = `projects/${projectId}/${fileId}-${name}`;
  const abs = path.join(tempUploads, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, Buffer.from("%PDF-1.4\nrelease-a\n"));
  const url = `/uploads/${rel}`;
  db.prepare("INSERT INTO files (id, project_id, type, filename, url) VALUES (?, ?, 'other', ?, ?)")
    .run(fileId, projectId, name, url);
  return { fileId, url, abs };
}

/**
 * Publish `projectId` at `versionId`, pinning the given live documents through
 * the real pinning service so documentManifest[].sourceFileId is produced by
 * production code, not by the fixture.
 */
function publishWithDocuments(projectId, versionId, liveDocs, versionNumber = 1) {
  const scope = beginPublicationAssetScope();
  let manifest = [];
  try {
    const pinned = pinClientDocumentsForRelease({
      projectId,
      versionId,
      liveDocuments: liveDocs,
      uploadRoot: tempUploads,
      assetScope: scope,
    });
    manifest = pinned.documentManifest;
    scope.commit();
  } catch (e) {
    scope.rollback();
    throw e;
  }
  const project = loadProject(projectId);
  const snapshot = buildReleaseSnapshotPayload(project, project.items, {
    documentManifest: manifest,
    publishedAt: new Date().toISOString(),
  });
  db.prepare(`
    INSERT INTO spec_versions (id, project_id, version_number, created_by, summary, snapshot, release_comment)
    VALUES (?, ?, ?, 'test', '', ?, NULL)
  `).run(versionId, projectId, versionNumber, JSON.stringify(snapshot));
  return { manifest, snapshot };
}

/** Persist a supported release_v4 shape without normalizing its raw manifest first. */
function insertRawRelease(projectId, versionId, documentManifest, versionNumber = 1) {
  const project = loadProject(projectId);
  const snapshot = buildReleaseSnapshotPayload(project, project.items, {
    documentManifest: [],
    publishedAt: new Date().toISOString(),
  });
  snapshot.documentManifest = documentManifest;
  db.prepare(`
    INSERT INTO spec_versions (id, project_id, version_number, created_by, summary, snapshot, release_comment)
    VALUES (?, ?, ?, 'test', '', ?, NULL)
  `).run(versionId, projectId, versionNumber, JSON.stringify(snapshot));
  return snapshot;
}

function httpRequest(app, method, urlPath) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      const req = http.request(
        { hostname: "127.0.0.1", port, path: urlPath, method },
        (res) => {
          const chunks = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let body = null;
            try {
              body = text ? JSON.parse(text) : null;
            } catch {
              body = text;
            }
            server.close(() => resolve({ status: res.statusCode, body }));
          });
        },
      );
      req.on("error", (error) => server.close(() => reject(error)));
      req.end();
    });
  });
}

const counts = () => ({
  projects: db.prepare("SELECT COUNT(*) c FROM projects").get().c,
  versions: db.prepare("SELECT COUNT(*) c FROM spec_versions").get().c,
  items: db.prepare("SELECT COUNT(*) c FROM project_items").get().c,
  files: db.prepare("SELECT COUNT(*) c FROM files").get().c,
  drawings: db.prepare("SELECT COUNT(*) c FROM frame_drawings").get().c,
});

beforeAll(async () => {
  fs.mkdirSync(tempUploads, { recursive: true });
  process.env.DATABASE_PATH = path.join(tempDir, "release-a.db");
  process.env.DB_PATH = process.env.DATABASE_PATH;
  process.env.UPLOAD_ROOT = tempUploads;
  process.env.NODE_ENV = "test";
  vi.resetModules();
  const dbMod = await import("../backend/src/db.js");
  const projectsMod = await import("../backend/src/routes/projects.js");
  const retentionMod = await import("../backend/src/services/publishedAssetRetention.js");
  const pinMod = await import("../backend/src/services/releaseDocumentPinning.js");
  const stageMod = await import("../backend/src/services/publicationAssetStage.js");
  const releaseMod = await import("../shared/projectPublishedRelease.js");
  db = dbMod.db;
  loadProject = dbMod.loadProject;
  saveItems = projectsMod.saveItems;
  deleteProject = projectsMod.deleteProject;
  PROJECT_HAS_PUBLISHED_RELEASES = projectsMod.PROJECT_HAS_PUBLISHED_RELEASES;
  assertCanDeleteOrOverwriteAsset = retentionMod.assertCanDeleteOrOverwriteAsset;
  findPublishedAssetReferences = retentionMod.findPublishedAssetReferences;
  isAssetPinnedByPublishedRelease = retentionMod.isAssetPinnedByPublishedRelease;
  pinClientDocumentsForRelease = pinMod.pinClientDocumentsForRelease;
  beginPublicationAssetScope = stageMod.beginPublicationAssetScope;
  buildReleaseSnapshotPayload = releaseMod.buildReleaseSnapshotPayload;
  adminRouter = (await import("../backend/src/routes/admin.js")).default;
  frameDrawingsRouter = (await import("../backend/src/routes/frameDrawings.js")).default;
  (await import("../backend/src/services/activityLog.js")).initActivityLog();
  dbMod.initDb();
});

beforeEach(() => {
  db.prepare("DELETE FROM spec_versions").run();
  db.prepare("DELETE FROM frame_drawings").run();
  db.prepare("DELETE FROM project_items").run();
  db.prepare("DELETE FROM files").run();
  db.prepare("DELETE FROM projects").run();
  db.prepare("DELETE FROM materials").run();
  db.prepare(`INSERT INTO materials (id, name, unit, category, base_price, module)
              VALUES ('mat1','Bolt','шт.','Каркас',10,'general')`).run();
  fs.rmSync(path.join(tempUploads, "releases"), { recursive: true, force: true });
});

afterAll(() => {
  delete process.env.DATABASE_PATH;
  delete process.env.DB_PATH;
  delete process.env.UPLOAD_ROOT;
  vi.resetModules();
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

describe("N-01 — project delete vs published release authority", () => {
  it("PROOF A: refuses to delete a project that owns published versions", () => {
    seedProject("p_pub");
    const doc = addLiveDocument("p_pub", "f_pub");
    publishWithDocuments("p_pub", "v_pub", [{ id: doc.fileId, filename: "doc.pdf", url: doc.url }]);
    const before = counts();

    expect(() => deleteProject("p_pub")).toThrowError(
      expect.objectContaining({ code: PROJECT_HAS_PUBLISHED_RELEASES, status: 409 }),
    );

    // Nothing at all may have moved: the cascade must not have started.
    expect(counts()).toEqual(before);
    expect(loadProject("p_pub")).toBeTruthy();
    expect(db.prepare("SELECT COUNT(*) c FROM spec_versions WHERE project_id='p_pub'").get().c).toBe(1);
    // Client/historical authority still resolvable.
    const row = db.prepare("SELECT snapshot FROM spec_versions WHERE id='v_pub'").get();
    expect(JSON.parse(row.snapshot).documentManifest.length).toBe(1);
  });

  it("PROOF A2: the block carries the version count for the UI", () => {
    seedProject("p_pub2");
    publishWithDocuments("p_pub2", "v_a", [], 1);
    publishWithDocuments("p_pub2", "v_b", [], 2);
    try {
      deleteProject("p_pub2");
      throw new Error("expected block");
    } catch (e) {
      expect(e.code).toBe(PROJECT_HAS_PUBLISHED_RELEASES);
      expect(e.versionCount).toBe(2);
      expect(e.projectId).toBe("p_pub2");
    }
  });

  it("PROOF B: still deletes a never-published project", () => {
    seedProject("p_draft");
    addLiveDocument("p_draft", "f_draft");
    expect(db.prepare("SELECT COUNT(*) c FROM project_items WHERE project_id='p_draft'").get().c).toBe(1);

    const result = deleteProject("p_draft");
    expect(result).toEqual({ found: true, deleted: true });
    expect(loadProject("p_draft")).toBeFalsy();
    expect(db.prepare("SELECT COUNT(*) c FROM project_items WHERE project_id='p_draft'").get().c).toBe(0);
    // documented existing behaviour: files row survives with project_id NULL,
    // physical binary is left in place. Release A does not change this.
    const file = db.prepare("SELECT project_id FROM files WHERE id='f_draft'").get();
    expect(file).toBeTruthy();
    expect(file.project_id).toBeNull();
  });

  it("PROOF B2: deleting a missing project stays idempotent (no throw)", () => {
    expect(deleteProject("p_ghost")).toEqual({ found: false, deleted: false });
  });

  it("PROOF C: a publication committed before the call is seen inside the delete transaction", () => {
    seedProject("p_race");
    // Delete would succeed at this point.
    expect(db.prepare("SELECT COUNT(*) c FROM spec_versions WHERE project_id='p_race'").get().c).toBe(0);
    // Publication lands first.
    publishWithDocuments("p_race", "v_race", []);
    const before = counts();

    expect(() => deleteProject("p_race")).toThrowError(
      expect.objectContaining({ code: PROJECT_HAS_PUBLISHED_RELEASES }),
    );
    // Rolled back cleanly — the published version survives untouched.
    expect(counts()).toEqual(before);
    expect(db.prepare("SELECT COUNT(*) c FROM spec_versions WHERE id='v_race'").get().c).toBe(1);
  });

  it("PROOF C2: check and DELETE share one BEGIN IMMEDIATE transaction", () => {
    // Structural guarantee behind PROOF C: db.transaction() opens BEGIN IMMEDIATE,
    // so a concurrent writer cannot commit between the version check and DELETE.
    const src = fs
      .readFileSync(path.join(process.cwd(), "backend", "src", "routes", "projects.js"), "utf8")
      .replace(/\r\n/g, "\n");
    const start = src.indexOf("export function deleteProject(");
    expect(start).toBeGreaterThan(-1);
    const body = src.slice(start);
    const end = body.indexOf("\n}\n");
    expect(end).toBeGreaterThan(-1);
    const fn = body.slice(0, end + 3);
    expect(fn).toContain("db.transaction(");
    expect(fn.indexOf("FROM spec_versions")).toBeGreaterThan(fn.indexOf("db.transaction("));
    expect(fn.indexOf("DELETE FROM projects")).toBeGreaterThan(fn.indexOf("FROM spec_versions"));
  });

  it("blocks when an asset is pinned by a release even with no own versions", () => {
    seedProject("p_owner");
    seedProject("p_other");
    const doc = addLiveDocument("p_owner", "f_shared");
    // p_other publishes while referencing p_owner's file id in its manifest.
    publishWithDocuments("p_other", "v_other", [
      { id: doc.fileId, filename: "doc.pdf", url: doc.url },
    ]);
    expect(db.prepare("SELECT COUNT(*) c FROM spec_versions WHERE project_id='p_owner'").get().c).toBe(0);

    expect(() => deleteProject("p_owner")).toThrowError(
      expect.objectContaining({ code: PROJECT_HAS_PUBLISHED_RELEASES }),
    );
    expect(loadProject("p_owner")).toBeTruthy();
  });
});

describe("N-02 — plain document retention identity", () => {
  it("PROOF: a published document is protected by its sourceFileId", () => {
    seedProject("p_doc");
    const doc = addLiveDocument("p_doc", "f_doc");
    const { manifest } = publishWithDocuments("p_doc", "v_doc", [
      { id: doc.fileId, filename: "doc.pdf", url: doc.url },
    ]);

    // Publication rewrote the URL into the release tree...
    expect(manifest[0].url).toMatch(/^\/uploads\/releases\/p_doc\/v_doc\//);
    expect(manifest[0].url).not.toBe(doc.url);
    // ...and recorded the live file id as the stable identity.
    expect(manifest[0].sourceFileId).toBe("f_doc");

    // Root cause: a URL-only check cannot see it.
    expect(isAssetPinnedByPublishedRelease({ url: doc.url })).toBe(false);
    // Fix: the file id does.
    expect(isAssetPinnedByPublishedRelease({ url: doc.url, fileId: doc.fileId })).toBe(true);
    expect(() => assertCanDeleteOrOverwriteAsset({ url: doc.url, fileId: doc.fileId })).toThrowError(
      expect.objectContaining({ code: "ASSET_PINNED_BY_RELEASE" }),
    );
  });

  it("modern sourceFileId is authoritative when manifest id mismatches", () => {
    seedProject("p_mismatch");
    insertRawRelease("p_mismatch", "v_mismatch", [{
      id: "doc-B",
      sourceFileId: "doc-A",
      type: "other",
      filename: "A.pdf",
      url: "/uploads/releases/p_mismatch/v_mismatch/A.pdf",
    }]);

    expect(isAssetPinnedByPublishedRelease({ fileId: "doc-A" })).toBe(true);
    expect(isAssetPinnedByPublishedRelease({ fileId: "doc-B" })).toBe(false);
    expect(isAssetPinnedByPublishedRelease({ fileId: "doc-C" })).toBe(false);
  });

  it("explicit raw sourceFileId pins even when normalized manifest drops a missing id", () => {
    seedProject("p_noid");
    const snapshot = insertRawRelease("p_noid", "v_noid", [{
      sourceFileId: "doc-A",
      type: "other",
      filename: "A.pdf",
      url: "/uploads/releases/p_noid/v_noid/A.pdf",
    }]);
    expect(snapshot.schema).toBe("release_v4");
    const persisted = JSON.parse(
      db.prepare("SELECT snapshot FROM spec_versions WHERE id='v_noid'").get().snapshot,
    );
    expect(persisted.schema).toBe("release_v4");
    expect(persisted.documentManifest).toEqual([{
      sourceFileId: "doc-A",
      type: "other",
      filename: "A.pdf",
      url: "/uploads/releases/p_noid/v_noid/A.pdf",
    }]);
    expect(Object.prototype.hasOwnProperty.call(persisted.documentManifest[0], "id")).toBe(false);

    expect(isAssetPinnedByPublishedRelease({ fileId: "doc-A" })).toBe(true);
    expect(isAssetPinnedByPublishedRelease({ fileId: "doc-B" })).toBe(false);
    expect(isAssetPinnedByPublishedRelease({ fileId: "doc-C" })).toBe(false);
  });

  it("DELETE API honors sourceFileId-only pin and still deletes an unpinned sibling", async () => {
    seedProject("p_noid_api");
    const docA = addLiveDocument("p_noid_api", "doc-A", "A.pdf");
    const docB = addLiveDocument("p_noid_api", "doc-B", "B.pdf");
    insertRawRelease("p_noid_api", "v_noid_api", [{
      sourceFileId: docA.fileId,
      type: "other",
      filename: "A.pdf",
      url: "/uploads/releases/p_noid_api/v_noid_api/A.pdf",
    }]);

    const app = express();
    app.use("/api/admin", adminRouter);

    const blocked = await httpRequest(app, "DELETE", "/api/admin/documents/doc-A");
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe("ASSET_PINNED_BY_RELEASE");
    expect(db.prepare("SELECT id FROM files WHERE id = 'doc-A'").get()).toBeTruthy();
    expect(fs.existsSync(docA.abs)).toBe(true);

    const deleted = await httpRequest(app, "DELETE", "/api/admin/documents/doc-B");
    expect(deleted.status).toBe(204);
    expect(db.prepare("SELECT id FROM files WHERE id = 'doc-B'").get()).toBeUndefined();
    expect(fs.existsSync(docB.abs)).toBe(false);
  });

  it("modern entry with equal id and sourceFileId remains pinned", () => {
    seedProject("p_same");
    insertRawRelease("p_same", "v_same", [{
      id: "doc-A",
      sourceFileId: "doc-A",
      type: "other",
      filename: "A.pdf",
      url: "/uploads/releases/p_same/v_same/A.pdf",
    }]);

    expect(isAssetPinnedByPublishedRelease({ fileId: "doc-A" })).toBe(true);
  });

  it("two modern live documents stay asset-specific and unrelated B deletes normally", async () => {
    seedProject("p_two_docs");
    const docA = addLiveDocument("p_two_docs", "doc-A", "A.pdf");
    const docB = addLiveDocument("p_two_docs", "doc-B", "B.pdf");
    publishWithDocuments("p_two_docs", "v_two_docs", [
      { id: docA.fileId, filename: "A.pdf", url: docA.url },
    ]);

    expect(isAssetPinnedByPublishedRelease({ fileId: docA.fileId })).toBe(true);
    expect(isAssetPinnedByPublishedRelease({ fileId: docB.fileId })).toBe(false);

    const app = express();
    app.use("/api/admin", adminRouter);
    const response = await httpRequest(app, "DELETE", "/api/admin/documents/doc-B");
    expect(response.status).toBe(204);
    expect(db.prepare("SELECT id FROM files WHERE id = 'doc-B'").get()).toBeUndefined();
    expect(fs.existsSync(docB.abs)).toBe(false);
    expect(db.prepare("SELECT id FROM files WHERE id = 'doc-A'").get()).toBeTruthy();
    expect(fs.existsSync(docA.abs)).toBe(true);
  });

  it("id-only manifest does not invent source identity; supported legacy URL matching remains", () => {
    seedProject("p_legacy_doc");
    insertRawRelease("p_legacy_doc", "v_legacy_doc", [{
      id: "legacy-doc",
      type: "other",
      filename: "legacy.pdf",
      url: "/uploads/releases/p_legacy_doc/v_legacy_doc/legacy.pdf",
    }]);

    // documentManifest and sourceFileId were introduced together; repository
    // history proves no production-generated id-only source identity contract.
    expect(isAssetPinnedByPublishedRelease({ fileId: "legacy-doc" })).toBe(false);
    expect(isAssetPinnedByPublishedRelease({ fileId: "legacy" })).toBe(false);

    const legacyUrl = "/uploads/projects/p_legacy_doc/legacy-scheme.png";
    db.prepare(`
      INSERT INTO spec_versions (id, project_id, version_number, created_by, summary, snapshot, release_comment)
      VALUES ('v_legacy_url', 'p_legacy_doc', 2, 'test', '', ?, NULL)
    `).run(JSON.stringify({
      schema: "release_v3",
      assetsPinned: true,
      projectMeta: { id: "p_legacy_doc", name: "Legacy" },
      items: [],
      imageManifest: {
        projectSchemes: [{ id: "legacy-scheme", url: legacyUrl }],
        rackImages: [],
      },
      pinnedFrameDrawings: [],
    }));
    expect(isAssetPinnedByPublishedRelease({ url: legacyUrl })).toBe(true);
  });

  it("property presence distinguishes absent from null, empty, invalid and serialized undefined", () => {
    seedProject("p_presence");
    const beforeSerialization = {
      id: "undefined-doc",
      sourceFileId: undefined,
      type: "other",
      filename: "undefined.pdf",
      url: "/uploads/releases/p_presence/v_presence/undefined.pdf",
    };
    expect(Object.prototype.hasOwnProperty.call(beforeSerialization, "sourceFileId")).toBe(true);
    const afterSerialization = JSON.parse(JSON.stringify(beforeSerialization));
    expect(Object.prototype.hasOwnProperty.call(afterSerialization, "sourceFileId")).toBe(false);

    insertRawRelease("p_presence", "v_presence", [
      {
        id: "absent-doc",
        type: "other",
        filename: "absent.pdf",
        url: "/uploads/releases/p_presence/v_presence/absent.pdf",
      },
      {
        id: "null-doc",
        sourceFileId: null,
        type: "other",
        filename: "null.pdf",
        url: "/uploads/releases/p_presence/v_presence/null.pdf",
      },
      {
        id: "empty-doc",
        sourceFileId: "",
        type: "other",
        filename: "empty.pdf",
        url: "/uploads/releases/p_presence/v_presence/empty.pdf",
      },
      {
        id: "numeric-doc",
        sourceFileId: 123,
        type: "other",
        filename: "numeric.pdf",
        url: "/uploads/releases/p_presence/v_presence/numeric.pdf",
      },
      afterSerialization,
    ]);

    expect(isAssetPinnedByPublishedRelease({ fileId: "absent-doc" })).toBe(false);
    expect(isAssetPinnedByPublishedRelease({ fileId: "null-doc" })).toBe(false);
    expect(isAssetPinnedByPublishedRelease({ fileId: "empty-doc" })).toBe(false);
    expect(isAssetPinnedByPublishedRelease({ fileId: "numeric-doc" })).toBe(false);
    // JSON cannot persist undefined: after serialization it is genuinely absent,
    // and history proves absence is not a supported document source identity.
    expect(isAssetPinnedByPublishedRelease({ fileId: "undefined-doc" })).toBe(false);
    expect(isAssetPinnedByPublishedRelease({ fileId: "123" })).toBe(false);
  });

  it("multiple releases pin only through a valid modern sourceFileId reference", () => {
    seedProject("p_multi_identity");
    insertRawRelease("p_multi_identity", "v_unrelated", [{
      id: "target-doc",
      sourceFileId: "other-doc",
      type: "other",
      filename: "other.pdf",
      url: "/uploads/releases/p_multi_identity/v_unrelated/other.pdf",
    }], 1);
    insertRawRelease("p_multi_identity", "v_valid", [{
      id: "release-entry",
      sourceFileId: "target-doc",
      type: "other",
      filename: "target.pdf",
      url: "/uploads/releases/p_multi_identity/v_valid/target.pdf",
    }], 2);

    expect(findPublishedAssetReferences({ fileId: "target-doc" })).toEqual([
      { versionId: "v_valid", projectId: "p_multi_identity", versionNumber: 2 },
    ]);
  });

  it("historical release copy stays readable and immutable after a blocked delete", () => {
    seedProject("p_hist");
    const doc = addLiveDocument("p_hist", "f_hist");
    const { manifest } = publishWithDocuments("p_hist", "v_hist", [
      { id: doc.fileId, filename: "doc.pdf", url: doc.url },
    ]);
    const copyAbs = path.join(tempUploads, manifest[0].url.replace(/^\/uploads\//, ""));
    const beforeBytes = fs.readFileSync(copyAbs);

    expect(() => assertCanDeleteOrOverwriteAsset({ url: doc.url, fileId: doc.fileId })).toThrow();

    expect(fs.existsSync(copyAbs)).toBe(true);
    expect(fs.readFileSync(copyAbs).equals(beforeBytes)).toBe(true);
    expect(fs.existsSync(doc.abs)).toBe(true);
  });

  it("an unpinned document is still deletable", async () => {
    seedProject("p_free");
    const doc = addLiveDocument("p_free", "f_free");
    expect(isAssetPinnedByPublishedRelease({ url: doc.url, fileId: doc.fileId })).toBe(false);
    expect(() => assertCanDeleteOrOverwriteAsset({ url: doc.url, fileId: doc.fileId })).not.toThrow();

    const app = express();
    app.use("/api/admin", adminRouter);
    const response = await httpRequest(app, "DELETE", "/api/admin/documents/f_free");
    expect(response.status).toBe(204);
    expect(db.prepare("SELECT id FROM files WHERE id = 'f_free'").get()).toBeUndefined();
    expect(fs.existsSync(doc.abs)).toBe(false);
  });

  it("frame drawing pinning is unchanged (no regression)", async () => {
    seedProject("p_frame");
    const pdfRel = "frame/p_frame-drw.pdf";
    const abs = path.join(tempUploads, pdfRel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, Buffer.from("%PDF-1.4\nframe\n"));
    const pdfUrl = `/uploads/${pdfRel}`;
    db.prepare(
      "INSERT INTO files (id, project_id, type, filename, url) VALUES ('fdrw1', 'p_frame', 'frame_drawing', 'frame.pdf', ?)",
    ).run(pdfUrl);
    db.prepare(`
      INSERT INTO frame_drawings (
        id, project_id, source_type, title, pdf_url, pdf_filename, file_id, is_client_visible
      ) VALUES ('drw1', 'p_frame', 'project', 'Frame', ?, 'frame.pdf', 'fdrw1', 1)
    `).run(pdfUrl);

    const project = loadProject("p_frame");
    const snapshot = buildReleaseSnapshotPayload(project, project.items, {
      pinnedFrameDrawings: [{ drawingId: "drw1", fileId: "fdrw1", url: pdfUrl }],
    });
    db.prepare(`
      INSERT INTO spec_versions (id, project_id, version_number, created_by, summary, snapshot, release_comment)
      VALUES ('v_frame','p_frame',1,'test','',?,NULL)
    `).run(JSON.stringify(snapshot));

    expect(isAssetPinnedByPublishedRelease({ url: pdfUrl, drawingId: "drw1" })).toBe(true);
    expect(() => assertCanDeleteOrOverwriteAsset({ url: pdfUrl, drawingId: "drw1" })).toThrowError(
      expect.objectContaining({ code: "ASSET_PINNED_BY_RELEASE" }),
    );
    // Isolate the drawingId branch: the id alone must protect the drawing even
    // when no URL is supplied, so a URL match cannot mask a regression here.
    expect(isAssetPinnedByPublishedRelease({ drawingId: "drw1" })).toBe(true);
    expect(isAssetPinnedByPublishedRelease({ drawingId: "drw-unknown" })).toBe(false);

    const app = express();
    app.use("/api/frame-drawings", frameDrawingsRouter);
    const response = await httpRequest(app, "DELETE", "/api/frame-drawings/drw1");
    expect(response.status).toBe(409);
    expect(response.body.code).toBe("ASSET_PINNED_BY_RELEASE");
    expect(db.prepare("SELECT id FROM frame_drawings WHERE id = 'drw1'").get()).toBeTruthy();
    expect(fs.existsSync(abs)).toBe(true);
  });
});

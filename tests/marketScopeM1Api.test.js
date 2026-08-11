import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const express = require("../backend/node_modules/express");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "daogreen-m1-api-"));
const tempDb = path.join(tempRoot, "api.db");

let db;
let server;
let baseUrl;

async function request(method, urlPath, body) {
  const response = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    status: response.status,
    body: await response.json().catch(() => ({})),
  };
}

beforeAll(async () => {
  process.env.DATABASE_PATH = tempDb;
  process.env.UPLOAD_ROOT = path.join(tempRoot, "uploads");
  vi.resetModules();
  const dbMod = await import("../backend/src/db.js");
  const projectsApi = (await import("../backend/src/routes/projects.js")).default;
  const materialsApi = (await import("../backend/src/routes/materialsApi.js")).default;
  db = dbMod.db;
  dbMod.initDb();

  const app = express();
  app.use(express.json());
  app.use("/api/projects", projectsApi);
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
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch {
    // Windows may retain a SQLite handle briefly after the worker exits.
  }
});

describe("M1 canonical API write contract", () => {
  it("accepts camelCase project scope and rejects invalid/snake_case values with 400", async () => {
    const missing = await request("POST", "/api/projects", { name: "Missing", items: [] });
    expect(missing).toMatchObject({ status: 201, body: { marketScope: "domestic" } });
    const foreign = await request("POST", "/api/projects", { name: "Foreign", marketScope: "foreign", items: [] });
    expect(foreign).toMatchObject({ status: 201, body: { marketScope: "foreign" } });

    const invalid = await request("POST", "/api/projects", { name: "Bad", marketScope: "uae", items: [] });
    expect(invalid).toMatchObject({ status: 400, body: { code: "PROJECT_MARKET_SCOPE_INVALID" } });
    const snake = await request("POST", "/api/projects", { name: "Snake", market_scope: "foreign", items: [] });
    expect(snake).toMatchObject({ status: 400, body: { code: "PROJECT_MARKET_SCOPE_FIELD_INVALID" } });

    const badPatch = await request("PATCH", `/api/projects/${foreign.body.id}`, {
      expectedRevision: foreign.body.revision,
      marketScope: "FOREIGN",
    });
    expect(badPatch).toMatchObject({ status: 400, body: { code: "PROJECT_MARKET_SCOPE_INVALID" } });
    expect(db.prepare("SELECT market_scope FROM projects WHERE id=?").get(foreign.body.id).market_scope).toBe("foreign");
  });

  it("accepts camelCase material scope and rejects invalid/snake_case values with 400", async () => {
    const missing = await request("POST", "/api/materials", { name: "Missing", defaultQty: 1 });
    expect(missing).toMatchObject({ status: 201, body: { catalogScope: "domestic" } });
    const foreign = await request("POST", "/api/materials", {
      name: "Foreign",
      catalogScope: "foreign",
      defaultQty: 1,
    });
    expect(foreign).toMatchObject({ status: 201, body: { catalogScope: "foreign" } });

    const invalid = await request("POST", "/api/materials", {
      name: "Bad",
      catalogScope: "international",
      defaultQty: 1,
    });
    expect(invalid).toMatchObject({ status: 400, body: { code: "MATERIAL_CATALOG_SCOPE_INVALID" } });
    const snake = await request("POST", "/api/materials", {
      name: "Snake",
      catalog_scope: "foreign",
      defaultQty: 1,
    });
    expect(snake).toMatchObject({ status: 400, body: { code: "MATERIAL_CATALOG_SCOPE_FIELD_INVALID" } });

    const badPatch = await request("PATCH", `/api/materials/${foreign.body.id}`, { catalogScope: "FOREIGN" });
    expect(badPatch).toMatchObject({ status: 400, body: { code: "MATERIAL_CATALOG_SCOPE_INVALID" } });
    expect(db.prepare("SELECT catalog_scope FROM materials WHERE id=?").get(foreign.body.id).catalog_scope).toBe("foreign");
  });
});

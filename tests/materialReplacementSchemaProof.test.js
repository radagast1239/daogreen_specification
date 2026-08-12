import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync, backup } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const sourceDb = String(process.env.M5_PRODUCTION_DB_PATH || "").trim();
const productionCopyDescribe = sourceDb ? describe : describe.skip;
const BASE_SHA = "be285aca1b64d394b29ce7e620235eeb638de228";

let tempRoot;
let workingDb;
let candidateDb;
let before;

function digest(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function businessSnapshot(db, itemColumns) {
  return {
    projectCount: db.prepare("SELECT COUNT(*) count FROM projects").get().count,
    materialCount: db.prepare("SELECT COUNT(*) count FROM materials").get().count,
    items: digest(db.prepare(`SELECT ${itemColumns.map((name) => `\"${name}\"`).join(",")} FROM project_items ORDER BY id`).all()),
    itemCount: db.prepare("SELECT COUNT(*) count FROM project_items").get().count,
  };
}

productionCopyDescribe("M5 WAL-safe production-copy schema and rollback proof", () => {
  beforeAll(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "daogreen-m5-schema-proof-"));
    workingDb = path.join(tempRoot, "production-copy.db");

    // node:sqlite backup reads a consistent snapshot including committed WAL
    // frames without writing/checkpointing the live source database.
    const source = new DatabaseSync(sourceDb, { readOnly: true });
    try {
      await backup(source, workingDb);
    } finally {
      source.close();
    }

    const pre = new DatabaseSync(workingDb);
    const itemColumns = pre.prepare("PRAGMA table_info(project_items)").all().map((column) => column.name);
    expect(itemColumns).not.toContain("material_overridden");
    before = { itemColumns, snapshot: businessSnapshot(pre, itemColumns) };
    pre.close();

    process.env.DATABASE_PATH = workingDb;
    process.env.DB_PATH = workingDb;
    process.env.NODE_ENV = "test";
    vi.resetModules();
    const dbModule = await import("../backend/src/db.js");
    candidateDb = dbModule.db;
    for (let i = 0; i < 10; i += 1) dbModule.initDb();
  });

  afterAll(() => {
    try { candidateDb?.close(); } catch { /* already closed */ }
    delete process.env.DATABASE_PATH;
    delete process.env.DB_PATH;
    vi.resetModules();
    if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("adds exactly INTEGER NOT NULL DEFAULT 0 and rewrites no business rows", () => {
    const column = candidateDb.prepare("PRAGMA table_info(project_items)").all()
      .find((entry) => entry.name === "material_overridden");
    expect(column).toMatchObject({ type: "INTEGER", notnull: 1 });
    expect(String(column.dflt_value)).toBe("0");
    expect(candidateDb.prepare("SELECT COUNT(*) count FROM project_items WHERE material_overridden != 0").get().count).toBe(0);
    expect(businessSnapshot(candidateDb, before.itemColumns)).toEqual(before.snapshot);
  });

  it("is healthy after ten candidate startups", () => {
    expect(candidateDb.prepare("PRAGMA integrity_check").get().integrity_check).toBe("ok");
    expect(candidateDb.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("opens and reads through the exact old production source", () => {
    candidateDb.close();
    candidateDb = null;

    const archive = path.join(tempRoot, "base.tar");
    const baseRoot = path.join(tempRoot, "base-source");
    fs.mkdirSync(baseRoot);
    let run = spawnSync("git", ["archive", "--format=tar", `--output=${archive}`, BASE_SHA], {
      cwd: path.resolve("."), encoding: "utf8",
    });
    expect(run.status, run.stderr).toBe(0);
    run = spawnSync("tar", ["-xf", archive, "-C", baseRoot], { encoding: "utf8" });
    expect(run.status, run.stderr).toBe(0);

    const probe = path.join(tempRoot, "rollback-probe.mjs");
    fs.writeFileSync(probe, `
      import { pathToFileURL } from "node:url";
      process.env.DATABASE_PATH = ${JSON.stringify(workingDb)};
      process.env.DB_PATH = ${JSON.stringify(workingDb)};
      process.env.NODE_ENV = "test";
      const mod = await import(pathToFileURL(${JSON.stringify(path.join(baseRoot, "backend/src/db.js"))}).href);
      const count = mod.db.prepare("SELECT COUNT(*) count FROM projects").get().count;
      const project = mod.loadProject(mod.db.prepare("SELECT id FROM projects ORDER BY id LIMIT 1").get().id);
      if (!project || !Number.isInteger(count)) process.exit(2);
      if (Object.prototype.hasOwnProperty.call(project.items?.[0] || {}, "materialOverridden")) process.exit(3);
      mod.db.close();
    `);
    run = spawnSync(process.execPath, [probe], { encoding: "utf8" });
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
  });
});

/**
 * Prove ADD COLUMN supplier_id REFERENCES works on a BASE-like schema.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { MATERIALS_SUPPLIER_ID_FK, backfillExactSupplierIds } from "../backend/src/services/supplierMaterialIdentity.js";

describe("F-02 schema upgrade FK", () => {
  it("ADD COLUMN REFERENCES on a BASE-like materials table enforces ON DELETE RESTRICT", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "daogreen-fk-upgrade-"));
    const file = path.join(dir, "base.db");
    const db = new DatabaseSync(file);
    db.exec("PRAGMA foreign_keys = ON");
    db.exec(`
      CREATE TABLE suppliers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        phone TEXT DEFAULT '',
        site TEXT DEFAULT '',
        note TEXT DEFAULT ''
      );
      CREATE TABLE materials (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        unit TEXT NOT NULL DEFAULT 'шт.',
        module TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'Прочее',
        supplier TEXT DEFAULT ''
      );
    `);
    db.prepare("INSERT INTO suppliers (id, name) VALUES ('sup_a', 'GROST')").run();
    db.prepare(`
      INSERT INTO materials (id, name, unit, module, category, supplier)
      VALUES ('m1', 'Bolt', 'шт.', 'general', 'Прочее', 'GROST')
    `).run();

    expect(db.prepare("PRAGMA table_info(materials)").all().some((c) => c.name === "supplier_id")).toBe(false);
    db.exec(`ALTER TABLE materials ADD COLUMN supplier_id ${MATERIALS_SUPPLIER_ID_FK}`);
    const fks = db.prepare("PRAGMA foreign_key_list(materials)").all()
      .filter((fk) => fk.from === "supplier_id");
    expect(fks[0]?.table).toBe("suppliers");
    expect(String(fks[0]?.on_delete).toLowerCase()).toBe("restrict");

    backfillExactSupplierIds(db);
    expect(db.prepare("SELECT supplier_id FROM materials WHERE id='m1'").get().supplier_id).toBe("sup_a");

    expect(() => {
      db.exec("INSERT INTO materials (id, name, unit, module, category, supplier, supplier_id) VALUES ('m2','X','шт.','g','Прочее','Z','missing')");
    }).toThrow(/FOREIGN KEY constraint failed/);
    expect(() => {
      db.exec("DELETE FROM suppliers WHERE id='sup_a'");
    }).toThrow(/FOREIGN KEY constraint failed/);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

/**
 * Release B — Compare Projects must pair by cross-project logical identity
 * and must not collapse legitimate multiplicity inside one project.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compareProjectItems } from "../shared/projectCompare.js";
import {
  projectItemCompareKey,
  projectItemCrossProjectKey,
} from "../shared/projectItemKey.js";

function row({
  id,
  materialId = "m1",
  name = "Болт",
  module = "Раздел A",
  clientSubsection = "",
  source = "",
  qty = 2,
  price = 100,
  extra = {},
} = {}) {
  return {
    id,
    materialId,
    name,
    module,
    section: module,
    clientSubsection,
    source,
    qty,
    price,
    link: "https://example.test/item",
    supplier: "ООО Поставщик",
    ...extra,
  };
}

describe("Release B — Compare Projects logical pairing", () => {
  it("1. same logical row with different physical ids and qty change is 'changed'", () => {
    const cmp = compareProjectItems(
      [row({ id: "A1", qty: 2 })],
      [row({ id: "B1", qty: 3 })],
    );

    expect(cmp.counts.changed).toBe(1);
    expect(cmp.counts.added).toBe(0);
    expect(cmp.counts.removed).toBe(0);
    expect(cmp.changed[0].id).toBe("A1");
    expect(cmp.changed[0].otherId).toBe("B1");
    expect(cmp.changed[0].diffs.map((d) => d.field)).toContain("qty");
  });

  it("2. price change on the same logical row is 'changed'", () => {
    const cmp = compareProjectItems(
      [row({ id: "A1", price: 120 })],
      [row({ id: "B1", price: 100 })],
    );

    expect(cmp.counts.changed).toBe(1);
    expect(cmp.counts.added).toBe(0);
    expect(cmp.counts.removed).toBe(0);
    expect(cmp.changed[0].diffs.map((d) => d.field)).toContain("price");
  });

  it("3. different section is added/removed, not changed", () => {
    const cmp = compareProjectItems(
      [row({ id: "A1", module: "Раздел A" })],
      [row({ id: "B1", module: "Раздел B" })],
    );

    expect(cmp.counts.changed).toBe(0);
    expect(cmp.counts.added).toBe(1);
    expect(cmp.counts.removed).toBe(1);
  });

  it("4. different materialId with the same name is never paired", () => {
    const cmp = compareProjectItems(
      [row({ id: "A1", materialId: "m1", name: "Общее имя" })],
      [row({ id: "B1", materialId: "m2", name: "Общее имя" })],
    );

    expect(cmp.counts.changed).toBe(0);
    expect(cmp.counts.added).toBe(1);
    expect(cmp.counts.removed).toBe(1);
  });

  it("5. multiplicity 2 vs 2 pairs both rows and loses none", () => {
    const cmp = compareProjectItems(
      [row({ id: "A1", qty: 2 }), row({ id: "A2", qty: 9 })],
      [row({ id: "B1", qty: 4 }), row({ id: "B2", qty: 5 })],
    );

    expect(cmp.counts.added).toBe(0);
    expect(cmp.counts.removed).toBe(0);
    // Обе строки должны быть сопоставлены — ни одна не исчезает.
    expect(cmp.counts.changed).toBe(2);
    expect(cmp.changed.map((c) => [c.id, c.otherId])).toEqual([
      ["A1", "B1"],
      ["A2", "B2"],
    ]);
    expect(cmp.counts.baseTotal).toBe(2);
    expect(cmp.counts.otherTotal).toBe(2);
  });

  it("5b. multiplicity 2 vs 2 with identical values reports no difference at all", () => {
    const cmp = compareProjectItems(
      [row({ id: "A1", qty: 2 }), row({ id: "A2", qty: 9 })],
      [row({ id: "B1", qty: 2 }), row({ id: "B2", qty: 9 })],
    );

    expect(cmp.counts.added).toBe(0);
    expect(cmp.counts.removed).toBe(0);
    expect(cmp.counts.changed).toBe(0);
  });

  it("5c. reverse order of the same value multiset reports no changes", () => {
    const cmp = compareProjectItems(
      [row({ id: "A1", qty: 2, price: 10 }), row({ id: "A2", qty: 9, price: 90 })],
      [row({ id: "B1", qty: 9, price: 90 }), row({ id: "B2", qty: 2, price: 10 })],
    );

    expect(cmp.counts).toMatchObject({ added: 0, removed: 0, changed: 0 });
  });

  it("5d. reverse order preserves one exact pair and reports only one changed pair", () => {
    const cmp = compareProjectItems(
      [row({ id: "A1", qty: 2, price: 10 }), row({ id: "A2", qty: 9, price: 90 })],
      [row({ id: "B1", qty: 9, price: 90 }), row({ id: "B2", qty: 3, price: 10 })],
    );

    expect(cmp.counts).toMatchObject({ added: 0, removed: 0, changed: 1 });
    expect(cmp.changed[0]).toMatchObject({ id: "A1", otherId: "B2" });
    expect(cmp.changed[0].diffs.map((diff) => diff.field)).toEqual(["qty"]);
  });

  it("5e. 3 vs 2 identical rows chooses the same concrete surplus for every permutation", () => {
    const permutations = [
      ["A1", "A2", "A3"],
      ["A3", "A1", "A2"],
      ["A2", "A3", "A1"],
    ];
    const results = permutations.map((ids) => compareProjectItems(
      ids.map((id) => row({ id, qty: 2, price: 10 })),
      [row({ id: "B1", qty: 2, price: 10 }), row({ id: "B2", qty: 2, price: 10 })],
    ));

    for (const cmp of results) {
      expect(cmp.counts).toMatchObject({ added: 1, removed: 0, changed: 0 });
      expect(cmp.added.map((item) => item.id)).toEqual(["A3"]);
    }
  });

  it("5f. 2 vs 3 identical rows chooses the same concrete surplus for every permutation", () => {
    const permutations = [
      ["B1", "B2", "B3"],
      ["B3", "B1", "B2"],
      ["B2", "B3", "B1"],
    ];
    const results = permutations.map((ids) => compareProjectItems(
      [row({ id: "A1", qty: 2, price: 10 }), row({ id: "A2", qty: 2, price: 10 })],
      ids.map((id) => row({ id, qty: 2, price: 10 })),
    ));

    for (const cmp of results) {
      expect(cmp.counts).toMatchObject({ added: 0, removed: 1, changed: 0 });
      expect(cmp.removed.map((item) => item.id)).toEqual(["B3"]);
    }
  });

  it("5g. 3 vs 3 identical rows compare equal for every permutation", () => {
    const permutations = [
      ["A1", "A2", "A3"],
      ["A3", "A1", "A2"],
      ["A2", "A3", "A1"],
    ];
    for (const ids of permutations) {
      const cmp = compareProjectItems(
        ids.map((id) => row({ id, qty: 2, price: 10 })),
        ["B3", "B1", "B2"].map((id) => row({ id, qty: 2, price: 10 })),
      );
      expect(cmp.counts).toMatchObject({ added: 0, removed: 0, changed: 0 });
    }
  });

  it("6. multiplicity 2 vs 1 gives one pair and one added", () => {
    const cmp = compareProjectItems(
      [row({ id: "A1" }), row({ id: "A2" })],
      [row({ id: "B1" })],
    );

    expect(cmp.counts.added).toBe(1);
    expect(cmp.counts.removed).toBe(0);
    expect(cmp.added[0].id).toBe("A2");
  });

  it("7. multiplicity 1 vs 2 gives one pair and one removed", () => {
    const cmp = compareProjectItems(
      [row({ id: "A1" })],
      [row({ id: "B1" }), row({ id: "B2" })],
    );

    expect(cmp.counts.added).toBe(0);
    expect(cmp.counts.removed).toBe(1);
    expect(cmp.removed[0].id).toBe("B2");
  });

  it("8. manual row is never paired with a catalog lookalike", () => {
    const cmp = compareProjectItems(
      [row({ id: "A1", source: "manual" })],
      [row({ id: "B1", source: "" })],
    );

    expect(cmp.counts.changed).toBe(0);
    expect(cmp.counts.added).toBe(1);
    expect(cmp.counts.removed).toBe(1);
  });

  it("9. Frame rows pair by rack+bomKey across different source drawings", () => {
    const frame = (id, drawingId, qty) => ({
      id,
      materialId: "m1",
      name: "Frame bolt",
      module: "mod:st_a",
      section: "mod:st_a",
      qty,
      price: 10,
      source: "frame_bom",
      sourceKey: `frame_bom:${drawingId}:mod:st_a:bolt_m6x20`,
      sourceObjectIds: {
        drawingId,
        frameDrawingId: drawingId,
        moduleRackKey: "mod:st_a",
        bomKey: "bolt_m6x20",
        projectId: id,
      },
    });

    const cmp = compareProjectItems([frame("A1", "fd_a", 4)], [frame("B1", "fd_b", 6)]);

    expect(cmp.counts.added).toBe(0);
    expect(cmp.counts.removed).toBe(0);
    expect(cmp.counts.changed).toBe(1);
  });

  it("9b. different Frame rack or bomKey remain logically distinct", () => {
    const frame = (id, rack, bomKey) => ({
      id,
      materialId: "m1",
      name: "Frame bolt",
      module: rack,
      section: rack,
      qty: 4,
      price: 10,
      source: "frame_bom",
      sourceKey: `frame_bom:fd_source:${rack}:${bomKey}`,
      sourceObjectIds: { moduleRackKey: rack, bomKey },
    });

    for (const other of [
      frame("B1", "mod:st_b", "bolt_m6x20"),
      frame("B2", "mod:st_a", "bolt_m8x20"),
    ]) {
      const cmp = compareProjectItems(
        [frame("A1", "mod:st_a", "bolt_m6x20")],
        [other],
      );
      expect(cmp.counts).toMatchObject({ added: 1, removed: 1, changed: 0 });
    }
  });

  it("10. summary matchKey keeps its id-first UI contract", () => {
    const cmp = compareProjectItems([row({ id: "A1", qty: 2 })], [row({ id: "B1", qty: 3 })]);
    expect(cmp.changed[0].matchKey).toBe("id:A1");
  });
});

describe("Release B — key contracts", () => {
  it("cross-project key never prefers the persisted physical id", () => {
    const a = row({ id: "A1" });
    const b = row({ id: "B1" });

    expect(projectItemCrossProjectKey(a)).toBe(projectItemCrossProjectKey(b));
    expect(projectItemCrossProjectKey(a)).not.toContain("A1");
  });

  it("cross-project key ignores mutable qty/price", () => {
    expect(projectItemCrossProjectKey(row({ id: "A1", qty: 1, price: 5 }))).toBe(
      projectItemCrossProjectKey(row({ id: "A1", qty: 99, price: 999 })),
    );
  });

  it("in-project compare key keeps its id-first behaviour unchanged", () => {
    const a = row({ id: "A1" });
    const b = row({ id: "B1" });

    expect(projectItemCompareKey(a)).toBe("id:A1");
    expect(projectItemCompareKey(b)).toBe("id:B1");
    expect(projectItemCompareKey(a)).not.toBe(projectItemCompareKey(b));
  });

  it("cross-project key preserves legitimate logical distinctions", () => {
    const base = row({ id: "A1" });
    const variants = [
      row({ id: "A1", module: "Другой раздел" }),
      row({ id: "A1", clientSubsection: "Крепёж" }),
      row({ id: "A1", source: "manual" }),
      row({ id: "A1", materialId: "m2" }),
      row({ id: "A1", extra: { purchaseKey: "pk_2" } }),
    ];
    for (const variant of variants) {
      expect(projectItemCrossProjectKey(variant)).not.toBe(projectItemCrossProjectKey(base));
    }
  });
});

describe("Release B — DB-backed Compare order independence", () => {
  const tempDir = path.join(
    os.tmpdir(),
    `daogreen-release-b-compare-order-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  );
  const tempDbPath = path.join(tempDir, "compare-order.db");
  let db;
  let loadProject;
  let compareProjects;
  let saveItemsAppend;

  beforeAll(async () => {
    fs.mkdirSync(tempDir, { recursive: true });
    process.env.DATABASE_PATH = tempDbPath;
    process.env.DB_PATH = tempDbPath;
    process.env.NODE_ENV = "test";

    const dbMod = await import("../backend/src/db.js");
    const projectsMod = await import("../backend/src/routes/projects.js");
    db = dbMod.db;
    loadProject = dbMod.loadProject;
    compareProjects = projectsMod.compareProjects;
    saveItemsAppend = projectsMod.saveItemsAppend;
    dbMod.initDb();

    db.prepare(`
      INSERT INTO materials (id, name, unit, category, base_price, module)
      VALUES ('compare-m1', 'Compare bolt', 'шт.', 'Каркас', 10, 'general')
    `).run();
    for (const id of ["compare-order-a", "compare-order-b"]) {
      db.prepare(`
        INSERT INTO projects (
          id, name, client_token, city, status, manual_params, revision,
          selected_modules, stellage_configs
        ) VALUES (?, ?, ?, 'Москва', 'draft', '{}', 1, '[]', '[]')
      `).run(id, id, `token-${id}`);
    }

    const dbRow = (id, qty, price, sortOrder) => row({
      id,
      materialId: "compare-m1",
      name: "Compare bolt",
      qty,
      price,
      extra: {
        unit: "шт.",
        includedInProject: true,
        visibleToClient: true,
        visible: true,
        approved: true,
        enabled: true,
        itemType: "material",
        itemRole: "purchase",
        status: "not_bought",
        sortOrder,
      },
    });
    saveItemsAppend("compare-order-a", [dbRow("A1", 2, 10, 0), dbRow("A2", 9, 90, 1)], {
      project: loadProject("compare-order-a"),
      operation: "release_b_compare_order_test_seed",
    });
    saveItemsAppend("compare-order-b", [dbRow("B1", 9, 90, 0), dbRow("B2", 2, 10, 1)], {
      project: loadProject("compare-order-b"),
      operation: "release_b_compare_order_test_seed",
    });
  });

  afterAll(() => {
    try { db?.close(); } catch { /* already closed */ }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("reloads reversed persistence order through compareProjects without false changes", () => {
    const first = compareProjects("compare-order-a", "compare-order-b");
    const second = compareProjects("compare-order-a", "compare-order-b");

    expect(first.counts).toMatchObject({ added: 0, removed: 0, changed: 0 });
    expect(second).toEqual(first);
  });
});

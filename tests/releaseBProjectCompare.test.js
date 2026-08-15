/**
 * Release B — Compare Projects must pair by cross-project logical identity
 * and must not collapse legitimate multiplicity inside one project.
 */
import { describe, expect, it } from "vitest";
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

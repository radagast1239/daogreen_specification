import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildClientPurchaseMergedRows } from "../shared/clientPurchaseMerged.js";
import ClientSupplierLine from "../src/components/client/ClientSupplierLine.jsx";

const files = [
  "src/components/client/ClientItemCard.jsx",
  "src/components/client/ClientMergedItemCard.jsx",
  "src/components/client/ClientPurchaseTable.jsx",
  "src/components/client/ClientSupplierLine.jsx",
];

function mergeFixture(overrides = {}) {
  return {
    materialId: "m1",
    name: "Bolt",
    unit: "шт.",
    vatRate: 0,
    supplier: "GROST",
    link: "https://ex/a",
    specComment: "",
    visibleToClient: true,
    includedInProject: true,
    itemType: "material",
    status: "not_bought",
    supplierName: "GROST",
    supplierSite: "https://grost.example",
    supplierPublicComment: "PUBLIC TEXT",
    ...overrides,
  };
}

describe("client supplier render paths", () => {
  it("use the shared line, CTA keys, and safe blank-target links", () => {
    for (const file of files.slice(0, 3)) {
      const source = readFileSync(file, "utf8");
      expect(source).toContain("ClientSupplierLine");
    }
    const line = readFileSync("src/components/client/ClientSupplierLine.jsx", "utf8");
    expect(line).toContain("client.supplier.openSite");
    expect(line).toContain("client.itemCard.supplierCommentLabel");
    expect(line).toContain("resolveClientSupplierPublicComment");
    expect(line).toContain('target="_blank"');
    expect(line).toContain('rel="noreferrer"');
    expect(line).toContain("resolveClientSupplierSite");
    expect(line).not.toContain("{item.supplierSite}");
  });

  it("passes the merged row into ClientSupplierLine on merged card and table", () => {
    const card = readFileSync("src/components/client/ClientMergedItemCard.jsx", "utf8");
    const table = readFileSync("src/components/client/ClientPurchaseTable.jsx", "utf8");
    expect(card).toContain("<ClientSupplierLine item={row}");
    expect(table).toContain("<ClientSupplierLine item={row}");
  });

  it("renders supplier public comment once from a merged row", () => {
    const [row] = buildClientPurchaseMergedRows([
      mergeFixture({ id: "a", qty: 2, price: 10, clientNote: "A" }),
      mergeFixture({ id: "b", qty: 3, price: 10, clientNote: "B" }),
    ]);
    expect(row.supplierPublicComment).toBe("PUBLIC TEXT");
    const html = renderToStaticMarkup(
      React.createElement(ClientSupplierLine, { item: row, language: "ru", labeled: true }),
    );
    expect(html).toContain("Комментарий поставщика:");
    expect(html).toContain("PUBLIC TEXT");
    expect(html.split("Комментарий поставщика:").length - 1).toBe(1);
    expect(html.split("PUBLIC TEXT").length - 1).toBe(1);
    expect(html).not.toContain("A; B");
    expect(html).not.toContain("INTERNAL SECRET");
  });

  it("omits the supplier-comment line when the merged public comment is empty", () => {
    const [row] = buildClientPurchaseMergedRows([
      mergeFixture({ id: "a", qty: 1, price: 10, clientNote: "A", supplierPublicComment: "" }),
      mergeFixture({ id: "b", qty: 1, price: 10, clientNote: "B", supplierPublicComment: "" }),
    ]);
    expect(row.supplierPublicComment).toBe("");
    const html = renderToStaticMarkup(
      React.createElement(ClientSupplierLine, { item: row, language: "ru", labeled: true }),
    );
    expect(html).toContain("GROST");
    expect(html).not.toContain("Комментарий поставщика:");
    expect(html).not.toContain("client-supplier-comment");
  });
});

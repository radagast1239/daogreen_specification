import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const files = [
  "src/components/client/ClientItemCard.jsx",
  "src/components/client/ClientMergedItemCard.jsx",
  "src/components/client/ClientPurchaseTable.jsx",
  "src/components/client/ClientSupplierLine.jsx",
];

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
});

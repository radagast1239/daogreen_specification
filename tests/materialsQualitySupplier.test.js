import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

describe("Materials quality bulk supplier", () => {
  it("uses the suppliers API and a select with supplier id values including no supplier", () => {
    const source = readFileSync("src/pages/admin/MaterialsQualityPage.jsx", "utf8");
    expect(source).toContain("api.getSuppliers()");
    expect(source).toContain("{bulkAction === \"supplier\" && (");
    expect(source).toContain("<select");
    expect(source).toContain('<option value="">Без поставщика</option>');
    expect(source).toContain("value={supplier.id}");
    expect(source).toContain("supplierId: bulkValue || null");
  });
});

describe("Materials catalog bulk supplier", () => {
  it("assigns catalog bulk supplier by id, not by name", () => {
    const source = readFileSync("src/pages/admin/MaterialsPage.jsx", "utf8");
    expect(source).toContain("{bulkAction === \"supplier\" && (");
    expect(source).toContain('<option value="">Без поставщика</option>');
    expect(source).toContain("value={s.id}");
    expect(source).toContain("supplierId: bulkValue || null");
    expect(source).not.toContain("<option key={s.id} value={s.name}>");
  });
});

describe("Materials editor supplier preview", () => {
  it("binds the selector by supplierId and shows client preview text", () => {
    const source = readFileSync("src/pages/admin/MaterialsPage.jsx", "utf8");
    expect(source).toContain("value={editing.supplierId || (editing.supplier ? \"__unlinked__\" : \"\")}");
    expect(source).toContain("value={s.id}");
    expect(source).toContain("Клиент увидит:");
    expect(source).toContain("formatAdminSupplierClientPreview");
    expect(source).toContain("supplierId: null");
  });
});

describe("Suppliers page delete and site safety", () => {
  it("surfaces SUPPLIER_IN_USE 409 and only links safe sites", () => {
    const source = readFileSync("src/pages/admin/SuppliersPage.jsx", "utf8");
    expect(source).toContain("SUPPLIER_IN_USE");
    expect(source).toContain("normalizeSafeExternalUrl");
    expect(source).toContain("target=\"_blank\"");
    expect(source).toContain("rel=\"noreferrer\"");
  });
});

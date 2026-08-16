import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolveEffectiveSpecComment, hasSpecCommentOverride } from "../shared/specComment.js";
import { mergeClientItemNotes } from "../shared/clientPurchaseRows.js";
import { buildClientPurchaseMergedRows } from "../shared/clientPurchaseMerged.js";
import { patchTouchesClientDelivery } from "../shared/projectPublishedRelease.js";
import { PROJECT_OWNED_FIELD_KEYS, MATERIAL_IDENTITY_FIELD_KEYS } from "../shared/projectItemOwnership.js";
import { REFRESH_FROM_MATERIAL_FIELDS } from "../shared/itemTypes.js";
import { CATALOG_SNAPSHOT_FIELD_KEYS } from "../shared/materialCatalogSnapshot.js";
import { materialIdentityPatch } from "../shared/materialReplacement.js";
import { CLIENT_LIVE_PURCHASE_OVERLAY_FIELDS } from "../shared/publishedLiveOverlays.js";
import { CLIENT_SUPPLIER_LEAK_FIELDS, CLIENT_SUPPLIER_ALLOWED_FIELDS } from "../shared/supplierClientDisplay.js";
import { clientPdfNameCol } from "../src/lib/clientPdfExport.js";

describe("resolveEffectiveSpecComment", () => {
  it("uses catalog snapshot when specComment is empty", () => {
    expect(resolveEffectiveSpecComment({ clientNote: "CATALOG SNAPSHOT", specComment: "" })).toBe("CATALOG SNAPSHOT");
    expect(hasSpecCommentOverride({ specComment: "  " })).toBe(false);
  });

  it("uses the original override when non-empty after trim", () => {
    expect(resolveEffectiveSpecComment({
      clientNote: "CATALOG SNAPSHOT",
      specComment: "PROJECT OVERRIDE",
    })).toBe("PROJECT OVERRIDE");
    expect(resolveEffectiveSpecComment({
      clientNote: "CATALOG SNAPSHOT",
      specComment: "  keep spaces  ",
    })).toBe("  keep spaces  ");
  });

  it("does not copy fallback into the override field", () => {
    const item = { clientNote: "CATALOG SNAPSHOT", specComment: "" };
    resolveEffectiveSpecComment(item);
    expect(item.specComment).toBe("");
  });
});

describe("merged effective comments", () => {
  it("dedupes identical comments and ignores empty", () => {
    expect(mergeClientItemNotes([
      { clientNote: "A", specComment: "" },
      { clientNote: "A", specComment: "" },
    ])).toBe("A");
    expect(mergeClientItemNotes([
      { clientNote: "A", specComment: "" },
      { clientNote: "B", specComment: "" },
    ])).toBe("A; B");
    expect(mergeClientItemNotes([
      { clientNote: "A" },
      { clientNote: "" },
    ])).toBe("A");
    expect(mergeClientItemNotes([
      { clientNote: "" },
      { specComment: "" },
    ])).toBe("");
  });

  it("override replaces catalog snapshot before merge", () => {
    expect(mergeClientItemNotes([
      { clientNote: "CATALOG", specComment: "A" },
      { clientNote: "CATALOG", specComment: "B" },
    ])).toBe("A; B");
  });

  it("does not split purchase grouping or change qty/totals when comments differ", () => {
    const rows = buildClientPurchaseMergedRows([
      {
        id: "a", materialId: "m1", name: "Bolt", unit: "шт.", qty: 2, price: 10, vatRate: 0,
        supplier: "GROST", link: "https://ex/a", clientNote: "A", specComment: "",
        visibleToClient: true, includedInProject: true, itemType: "material", status: "not_bought",
      },
      {
        id: "b", materialId: "m1", name: "Bolt", unit: "шт.", qty: 3, price: 10, vatRate: 0,
        supplier: "GROST", link: "https://ex/a", clientNote: "B", specComment: "",
        visibleToClient: true, includedInProject: true, itemType: "material", status: "not_bought",
      },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].qty).toBe(5);
    expect(rows[0].sum).toBe(50);
    expect(rows[0].clientNote).toBe("A; B");
    expect(rows[0].sourceItems).toHaveLength(2);
  });

  it("copies first-source frozen supplierPublicComment onto the merged row", () => {
    const rows = buildClientPurchaseMergedRows([
      {
        id: "a", materialId: "m1", name: "Bolt", unit: "шт.", qty: 2, price: 10, vatRate: 0,
        supplier: "GROST", link: "https://ex/a", clientNote: "A", specComment: "",
        visibleToClient: true, includedInProject: true, itemType: "material", status: "not_bought",
        supplierName: "GROST", supplierSite: "https://grost.example", supplierPublicComment: "PUBLIC TEXT",
        note: "INTERNAL SECRET", phone: "999-SECRET-PHONE", supplierId: "sup_leak",
      },
      {
        id: "b", materialId: "m1", name: "Bolt", unit: "шт.", qty: 3, price: 10, vatRate: 0,
        supplier: "GROST", link: "https://ex/a", clientNote: "B", specComment: "",
        visibleToClient: true, includedInProject: true, itemType: "material", status: "not_bought",
        supplierName: "GROST", supplierSite: "https://grost.example", supplierPublicComment: "PUBLIC TEXT",
        note: "INTERNAL SECRET", phone: "999-SECRET-PHONE", supplierId: "sup_leak",
      },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].qty).toBe(5);
    expect(rows[0].sum).toBe(50);
    expect(rows[0].sourceItems).toHaveLength(2);
    expect(rows[0].supplierName).toBe("GROST");
    expect(rows[0].supplierSite).toBe("https://grost.example");
    expect(rows[0].supplierPublicComment).toBe("PUBLIC TEXT");
    expect(rows[0].clientNote).toBe("A; B");
    expect(rows[0].clientNote).not.toContain("PUBLIC TEXT");
    expect(rows[0]).not.toHaveProperty("note");
    expect(rows[0]).not.toHaveProperty("phone");
    expect(rows[0]).not.toHaveProperty("supplierId");
    expect(rows[0]).not.toHaveProperty("supplierNote");
  });

  it("keeps an empty frozen supplierPublicComment empty on the merged row", () => {
    const rows = buildClientPurchaseMergedRows([
      {
        id: "a", materialId: "m1", name: "Bolt", unit: "шт.", qty: 1, price: 10, vatRate: 0,
        supplier: "GROST", link: "https://ex/a", clientNote: "A", specComment: "",
        visibleToClient: true, includedInProject: true, itemType: "material", status: "not_bought",
        supplierName: "GROST", supplierSite: "https://grost.example", supplierPublicComment: "",
      },
      {
        id: "b", materialId: "m1", name: "Bolt", unit: "шт.", qty: 1, price: 10, vatRate: 0,
        supplier: "GROST", link: "https://ex/a", clientNote: "B", specComment: "",
        visibleToClient: true, includedInProject: true, itemType: "material", status: "not_bought",
        supplierName: "GROST", supplierSite: "https://grost.example", supplierPublicComment: "",
      },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].supplierPublicComment).toBe("");
  });

  it("does not split when only supplierPublicComment differs; first source wins", () => {
    const rows = buildClientPurchaseMergedRows([
      {
        id: "a", materialId: "m1", name: "Bolt", unit: "шт.", qty: 2, price: 10, vatRate: 0,
        supplier: "GROST", link: "https://ex/a", clientNote: "A", specComment: "",
        visibleToClient: true, includedInProject: true, itemType: "material", status: "not_bought",
        supplierName: "GROST", supplierSite: "https://grost.example", supplierPublicComment: "FIRST",
      },
      {
        id: "b", materialId: "m1", name: "Bolt", unit: "шт.", qty: 3, price: 10, vatRate: 0,
        supplier: "GROST", link: "https://ex/a", clientNote: "B", specComment: "",
        visibleToClient: true, includedInProject: true, itemType: "material", status: "not_bought",
        supplierName: "GROST", supplierSite: "https://grost.example", supplierPublicComment: "SECOND",
      },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].qty).toBe(5);
    expect(rows[0].supplierPublicComment).toBe("FIRST");
  });
});

describe("ownership and catalog isolation", () => {
  it("treats specComment as project-owned, never catalog/refresh/replacement identity", () => {
    expect(PROJECT_OWNED_FIELD_KEYS).toContain("specComment");
    expect(MATERIAL_IDENTITY_FIELD_KEYS).not.toContain("specComment");
    expect(REFRESH_FROM_MATERIAL_FIELDS).not.toContain("specComment");
    expect(CATALOG_SNAPSHOT_FIELD_KEYS).not.toContain("specComment");
    expect(materialIdentityPatch({
      id: "m", name: "X", unit: "шт.", clientNote: "catalog", specComment: "nope",
    })).not.toHaveProperty("specComment");
  });

  it("does not overlay specComment on published live purchase fields", () => {
    expect(CLIENT_LIVE_PURCHASE_OVERLAY_FIELDS).toContain("clientComment");
    expect(CLIENT_LIVE_PURCHASE_OVERLAY_FIELDS).not.toContain("specComment");
  });

  it("marks specComment as a client-delivery change", () => {
    expect(patchTouchesClientDelivery({ specComment: "x" })).toBe(true);
    expect(patchTouchesClientDelivery({ clientComment: "purchase" })).toBe(false);
  });
});

describe("client supplier field gates", () => {
  it("allows frozen public comment and keeps internal note as a leak", () => {
    expect(CLIENT_SUPPLIER_ALLOWED_FIELDS).toContain("supplierPublicComment");
    expect(CLIENT_SUPPLIER_LEAK_FIELDS).toContain("note");
    expect(CLIENT_SUPPLIER_LEAK_FIELDS).toContain("publicComment");
    expect(CLIENT_SUPPLIER_ALLOWED_FIELDS).not.toContain("note");
  });
});

describe("PDF / Excel effective item comment", () => {
  it("PDF name column uses the effective clientNote", () => {
    const text = clientPdfNameCol({
      name: "Bolt",
      clientNote: "PROJECT OVERRIDE",
      status: "not_bought",
      sourceItems: [{ name: "Bolt", clientNote: "PROJECT OVERRIDE", status: "not_bought" }],
    }, "ru");
    expect(text).toContain("PROJECT OVERRIDE");
    expect(text).not.toContain("CATALOG SNAPSHOT");
  });

  it("does not newly export supplier public comment or internal note", () => {
    const excel = readFileSync("src/lib/clientExcelExport.js", "utf8");
    const pdf = readFileSync("src/lib/clientPdfExport.js", "utf8");
    expect(excel).not.toMatch(/supplierPublicComment/);
    expect(excel).not.toMatch(/publicComment/);
    expect(pdf).not.toMatch(/supplierPublicComment/);
    expect(excel).toContain("Комментарий Daogreen");
    expect(excel).toContain("r.clientNote");
  });
});

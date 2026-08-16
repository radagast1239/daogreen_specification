import { describe, expect, it } from "vitest";
import { isSafeExternalUrl, normalizeSafeExternalUrl } from "../shared/safeExternalUrl.js";
import { t } from "../shared/clientI18n.js";
import {
  formatAdminSupplierClientPreview,
  resolveClientSupplierName,
  resolveClientSupplierSite,
  stripClientSupplierLeaks,
} from "../shared/supplierClientDisplay.js";

describe("safe external URL", () => {
  it("allows http and https", () => {
    expect(normalizeSafeExternalUrl("https://old.example")).toBe("https://old.example/");
    expect(normalizeSafeExternalUrl("http://shop.example/path")).toBe("http://shop.example/path");
    expect(isSafeExternalUrl("https://ok.example")).toBe(true);
    expect(isSafeExternalUrl("http://ok.example")).toBe(true);
  });

  it("rejects javascript/data/file/mailto/tel and schemeless garbage", () => {
    expect(normalizeSafeExternalUrl("javascript:alert(1)")).toBe("");
    expect(normalizeSafeExternalUrl("data:text/html,hi")).toBe("");
    expect(normalizeSafeExternalUrl("file:///etc/passwd")).toBe("");
    expect(normalizeSafeExternalUrl("mailto:a@b.c")).toBe("");
    expect(normalizeSafeExternalUrl("tel:+123")).toBe("");
    expect(normalizeSafeExternalUrl("example.com")).toBe("");
    expect(normalizeSafeExternalUrl("  ")).toBe("");
  });
});

describe("client supplier display", () => {
  it("prefers frozen supplierName and only exposes a safe site", () => {
    expect(resolveClientSupplierName({ supplier: "Legacy", supplierName: "Old Name" })).toBe("Old Name");
    expect(resolveClientSupplierName({ supplier: "Legacy" })).toBe("Legacy");
    expect(resolveClientSupplierSite({ supplierSite: "https://old.example" })).toBe("https://old.example/");
    expect(resolveClientSupplierSite({ supplierSite: "javascript:alert(1)" })).toBe("");
    expect(resolveClientSupplierSite({})).toBe("");
  });

  it("strips supplierId/phone/note and a full supplier object", () => {
    const cleaned = stripClientSupplierLeaks({
      supplier: { id: "sup_a", name: "GROST", phone: "123", note: "secret", site: "https://x" },
      supplierName: "GROST",
      supplierSite: "https://old.example",
      supplierId: "sup_a",
      supplier_id: "sup_a",
      phone: "123",
      note: "secret",
      supplierPhone: "123",
      supplierNote: "secret",
    });
    expect(cleaned.supplier).toBe("GROST");
    expect(cleaned.supplierName).toBe("GROST");
    expect(cleaned.supplierSite).toBe("https://old.example");
    expect(cleaned).not.toHaveProperty("supplierId");
    expect(cleaned).not.toHaveProperty("supplier_id");
    expect(cleaned).not.toHaveProperty("phone");
    expect(cleaned).not.toHaveProperty("note");
    expect(cleaned).not.toHaveProperty("supplierPhone");
    expect(cleaned).not.toHaveProperty("supplierNote");
  });

  it("exposes RU/EN supplier site CTAs", () => {
    expect(t("ru", "client.supplier.openSite")).toBe("Открыть сайт поставщика ↗");
    expect(t("en", "client.supplier.openSite")).toBe("Open supplier site ↗");
  });
});

describe("admin supplier preview", () => {
  it("describes linked site, missing site, and legacy free-text", () => {
    expect(formatAdminSupplierClientPreview({
      name: "GROST",
      site: "https://grost.example",
      linked: true,
    }).text).toBe("GROST · Открыть сайт поставщика ↗");
    expect(formatAdminSupplierClientPreview({
      name: "GROST",
      site: "",
      linked: true,
    }).text).toBe("GROST · ссылки нет");
    expect(formatAdminSupplierClientPreview({
      name: "Local supplier",
      linked: false,
    }).text).toBe("Local supplier · нет карточки поставщика");
  });
});

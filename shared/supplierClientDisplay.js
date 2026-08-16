/**
 * Catalog supplier display for client/publication/admin preview.
 * Historical reads must use frozen snapshot fields, never a live suppliers lookup.
 */
import { isSafeExternalUrl, normalizeSafeExternalUrl } from "./safeExternalUrl.js";

export const CLIENT_SUPPLIER_ALLOWED_FIELDS = ["supplier", "supplierName", "supplierSite", "supplierPublicComment"];

export const CLIENT_SUPPLIER_LEAK_FIELDS = [
  "supplierId",
  "supplier_id",
  "supplierPhone",
  "supplier_phone",
  "supplierNote",
  "supplier_note",
  "supplierCard",
  "supplierObject",
  "phone",
  "note",
  "publicComment",
  "public_comment",
];

export function resolveClientSupplierName(item = {}) {
  const named = String(item?.supplierName || "").trim();
  if (named) return named;
  const legacy = item?.supplier;
  if (legacy && typeof legacy === "object") return String(legacy.name || "").trim();
  return String(legacy || "").trim();
}

export function resolveClientSupplierSite(item = {}) {
  return normalizeSafeExternalUrl(item?.supplierSite);
}

export function resolveClientSupplierPublicComment(item = {}) {
  return String(item?.supplierPublicComment || "").trim();
}

export function freezePublishedSupplierFields(item = {}, { material = null, supplier = null } = {}) {
  const linked = !!(supplier && supplier.id);
  const supplierName = linked
    ? String(supplier.name || "").trim()
    : String(material?.supplier || item?.supplier || "").trim();
  const supplierSite = linked ? normalizeSafeExternalUrl(supplier.site) : "";
  const supplierPublicComment = linked
    ? String(supplier.publicComment || supplier.public_comment || "").trim()
    : "";
  return {
    ...item,
    supplierName,
    supplierSite,
    supplierPublicComment,
  };
}

export function stripClientSupplierLeaks(item = {}) {
  const out = { ...item };
  for (const key of CLIENT_SUPPLIER_LEAK_FIELDS) {
    delete out[key];
  }
  if (out.supplier && typeof out.supplier === "object") {
    out.supplier = String(out.supplier.name || "").trim();
  }
  if (out.supplierSite && !isSafeExternalUrl(out.supplierSite)) {
    out.supplierSite = "";
  }
  return out;
}

export function formatAdminSupplierClientPreview({ name = "", site = "", linked = false } = {}) {
  const displayName = String(name || "").trim();
  if (!linked) {
    return {
      linked: false,
      hasSite: false,
      name: displayName,
      text: displayName ? `${displayName} · нет карточки поставщика` : "не выбран",
    };
  }
  const safe = normalizeSafeExternalUrl(site);
  return {
    linked: true,
    hasSite: !!safe,
    name: displayName,
    site: safe,
    text: safe ? `${displayName} · Открыть сайт поставщика ↗` : `${displayName} · ссылки нет`,
  };
}

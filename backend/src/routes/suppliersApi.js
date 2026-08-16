import { Router } from "express";
import { db } from "../db.js";
import { uid } from "../services/buildItems.js";
import {
  countMaterialsUsingSupplier,
  isSupplierForeignKeyError,
  syncLinkedMaterialSupplierText,
} from "../services/supplierMaterialIdentity.js";
import { normalizeSafeExternalUrl } from "../../../shared/safeExternalUrl.js";

const router = Router();

function rowToSupplier(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    phone: row.phone || "",
    site: row.site || "",
    note: row.note || "",
    publicComment: row.public_comment || "",
  };
}

function normalizeSupplierSite(site) {
  const trimmed = String(site || "").trim();
  if (!trimmed) return "";
  const safe = normalizeSafeExternalUrl(trimmed);
  if (!safe) {
    const error = new Error("Unsafe supplier site URL");
    error.code = "SUPPLIER_SITE_UNSAFE";
    error.status = 400;
    throw error;
  }
  return safe;
}

const LIST = db.prepare("SELECT * FROM suppliers ORDER BY name");
const GET = db.prepare("SELECT * FROM suppliers WHERE id = ?");
const INSERT = db.prepare(`
  INSERT INTO suppliers (id, name, phone, site, note, public_comment) VALUES (@id, @name, @phone, @site, @note, @public_comment)
`);
const UPDATE = db.prepare(`
  UPDATE suppliers SET name=@name, phone=@phone, site=@site, note=@note, public_comment=@public_comment WHERE id=@id
`);
const DELETE = db.prepare("DELETE FROM suppliers WHERE id = ?");

router.get("/", (_req, res) => {
  res.json(
    LIST.all().map((r) => ({
      ...rowToSupplier(r),
      materialCount: countMaterialsUsingSupplier(db, { id: r.id, name: r.name }),
    }))
  );
});

router.post("/", (req, res) => {
  const name = String(req.body.name || "").trim();
  if (!name) return res.status(400).json({ error: "name required" });
  let site;
  try {
    site = normalizeSupplierSite(req.body.site);
  } catch (e) {
    return res.status(400).json({ error: e.message, code: e.code });
  }
  const id = uid("sup");
  try {
    INSERT.run({
      id,
      name,
      phone: req.body.phone || "",
      site,
      note: req.body.note || "",
      public_comment: req.body.publicComment || req.body.public_comment || "",
    });
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) return res.status(400).json({ error: "Поставщик уже есть" });
    throw e;
  }
  res.status(201).json(rowToSupplier(GET.get(id)));
});

router.patch("/:id", (req, res) => {
  const cur = rowToSupplier(GET.get(req.params.id));
  if (!cur) return res.status(404).json({ error: "Not found" });
  const merged = { ...cur, ...req.body, id: cur.id };
  const nextName = String(merged.name || "").trim() || cur.name;
  let site;
  try {
    site = Object.prototype.hasOwnProperty.call(req.body || {}, "site")
      ? normalizeSupplierSite(req.body.site)
      : cur.site;
  } catch (e) {
    return res.status(400).json({ error: e.message, code: e.code });
  }
  try {
    const run = db.transaction(() => {
      UPDATE.run({
        id: cur.id,
        name: nextName,
        phone: merged.phone || "",
        site,
        note: Object.prototype.hasOwnProperty.call(req.body || {}, "note")
          ? String(req.body.note || "")
          : cur.note || "",
        public_comment: Object.prototype.hasOwnProperty.call(req.body || {}, "publicComment")
          ? String(req.body.publicComment || "")
          : Object.prototype.hasOwnProperty.call(req.body || {}, "public_comment")
            ? String(req.body.public_comment || "")
            : cur.publicComment || "",
      });
      if (nextName !== cur.name) {
        syncLinkedMaterialSupplierText(db, cur.id, nextName);
      }
    });
    run();
  } catch (e) {
    if (String(e.message).includes("UNIQUE")) return res.status(400).json({ error: "Имя занято" });
    throw e;
  }
  res.json(rowToSupplier(GET.get(cur.id)));
});

router.delete("/:id", (req, res) => {
  const cur = GET.get(req.params.id);
  if (!cur) return res.status(404).json({ error: "Not found" });
  try {
    const run = db.transaction(() => {
      const materialCount = countMaterialsUsingSupplier(db, { id: cur.id, name: cur.name });
      if (materialCount > 0) {
        const error = new Error("Supplier in use");
        error.code = "SUPPLIER_IN_USE";
        error.status = 409;
        error.materialCount = materialCount;
        throw error;
      }
      DELETE.run(cur.id);
    });
    run();
  } catch (e) {
    if (e.code === "SUPPLIER_IN_USE") {
      return res.status(409).json({
        code: "SUPPLIER_IN_USE",
        materialCount: e.materialCount,
      });
    }
    if (isSupplierForeignKeyError(e)) {
      const materialCount = countMaterialsUsingSupplier(db, { id: cur.id, name: cur.name });
      return res.status(409).json({
        code: "SUPPLIER_IN_USE",
        materialCount,
      });
    }
    throw e;
  }
  res.status(204).end();
});

export default router;

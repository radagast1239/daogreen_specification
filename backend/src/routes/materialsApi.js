import { Router } from "express";
import multer from "multer";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { nanoid } from "nanoid";
import {
  listMaterials,
  getMaterial,
  createMaterial,
  updateMaterial,
  deleteMaterial,
  bulkUpsertMaterials,
  listModules,
  upsertModule,
} from "./materials.js";
import { parseExcelBuffer } from "../services/excelImport.js";
import { db } from "../db.js";
import { applyExactSupplierIdentityForImport } from "../services/supplierMaterialIdentity.js";
import {
  attachImagesToMaterials,
  extractExcelImages,
  importPhotosFromExcelBuffer,
} from "../services/excelImages.js";
import { bulkMatchUploads, importPhotosFromDir } from "../services/photoImport.js";
import { findDuplicateGroups, mergeMaterials } from "../services/materialMerge.js";
import { getPriceHistory } from "../services/priceHistory.js";
import { saveFile } from "../storage/index.js";
import { MaterialCatalogError, assertReplaceAllowed } from "../services/materialReferenceGuard.js";
import { resolveUploadRoot } from "../services/uploadRoot.js";
import {
  assertValidImageUpload,
  UploadValidationError,
} from "../services/uploadValidation.js";
import { multerFileFilter, multerSpreadsheetFilter } from "../services/uploadFilter.js";
import {
  SPREADSHEET_LIMITS,
  SpreadsheetUploadError,
  assertImportRowLimit,
  assertValidSpreadsheetUpload,
  IMPORT_FILE_TOO_LARGE,
  IMPORT_PARSE_FAILED,
} from "../services/spreadsheetUploadValidation.js";
import { sendSafeUploadFile } from "../services/secureFileServe.js";
import {
  getMaterialTranslation,
  materialTranslationCoverage,
  upsertMaterialTranslation,
} from "../services/materialTranslationService.js";
import XLSX from "xlsx";
import { sendCanonicalMaterialCatalogError } from "../services/canonicalMaterialCatalog.js";

function sendSupplierIdentityError(res, e) {
  if (e?.code === "SUPPLIER_NOT_FOUND" || e?.code === "SUPPLIER_NAME_AMBIGUOUS") {
    return res.status(e.status || 409).json({ error: e.message, code: e.code });
  }
  return false;
}

function sendMaterialCatalogError(res, e) {
  if (e instanceof MaterialCatalogError) {
    return res.status(e.status || 409).json({
      error: e.code,
      code: e.code,
      message: e.message,
      ...(e.references ? { references: e.references } : {}),
    });
  }
  return null;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const uploadDir = path.join(resolveUploadRoot(), "public");
fs.mkdirSync(uploadDir, { recursive: true });

const memUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: multerFileFilter(),
});
const memUploadDocs = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: multerFileFilter({ allowDocs: true }),
});

/**
 * Отдельный upload для Excel-импорта: только .xlsx/.xls, собственный лимит.
 * Не переиспользует memUpload/memUploadDocs, чтобы не менять поведение
 * фото- и документных загрузок.
 */
const spreadsheetUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: SPREADSHEET_LIMITS.maxUploadBytes },
  fileFilter: multerSpreadsheetFilter(),
});

/** Ответ об ошибке импорта: стабильный код клиенту, детали — только в лог. */
function sendImportError(res, e, context) {
  if (e instanceof SpreadsheetUploadError) {
    if (e.detail) console.warn(`[import] ${context} ${e.code}: ${e.detail}`);
    return res.status(e.status || 400).json({ error: e.message, code: e.code });
  }
  return null;
}

/**
 * Парсер вызывается только после проверки контейнера. Его собственные ошибки
 * наружу не отдаются: клиент получает стабильный код, текст — в лог.
 */
function parseSpreadsheetOrFail(buffer, moduleName) {
  try {
    return parseExcelBuffer(buffer, moduleName);
  } catch (e) {
    throw new SpreadsheetUploadError(
      IMPORT_PARSE_FAILED,
      "Не удалось прочитать книгу Excel.",
      400,
      String(e?.message || e),
    );
  }
}

/**
 * Оборачивает multer, чтобы его ошибки не превращались в 500:
 * превышение лимита → 413, отклонённый тип → 415.
 */
function spreadsheetUploadSingle(field) {
  const mw = spreadsheetUpload.single(field);
  return (req, res, next) => {
    mw(req, res, (err) => {
      if (!err) return next();
      if (err instanceof SpreadsheetUploadError) {
        return sendImportError(res, err, "filter");
      }
      if (err?.code === "LIMIT_FILE_SIZE") {
        console.warn(`[import] upload rejected: LIMIT_FILE_SIZE`);
        return res.status(413).json({
          error: `Файл слишком большой. Максимум ${Math.floor(
            SPREADSHEET_LIMITS.maxUploadBytes / (1024 * 1024)
          )} МБ.`,
          code: IMPORT_FILE_TOO_LARGE,
        });
      }
      console.warn(`[import] upload rejected: ${err?.code || err?.message}`);
      return res.status(400).json({
        error: "Не удалось принять файл.",
        code: "IMPORT_UPLOAD_REJECTED",
      });
    });
  };
}

const router = Router();

router.get("/", (req, res) => {
  res.json(
    listMaterials({
      module: req.query.module,
      category: req.query.category,
      q: req.query.q,
      translationFilter: req.query.translationFilter || req.query.translationStatus,
    })
  );
});

router.get("/meta/translation-coverage", (_req, res) => {
  res.json(materialTranslationCoverage());
});

router.put("/:id/translation", (req, res) => {
  try {
    const locale = req.body?.locale || "en";
    const dto = upsertMaterialTranslation(req.params.id, req.body || {}, locale);
    res.json(dto);
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message, code: e.code });
  }
});

router.get("/:id/translation", (req, res) => {
  const dto = getMaterialTranslation(req.params.id, req.query.locale || "en");
  if (!dto) return res.status(404).json({ error: "Not found" });
  res.json(dto);
});

router.get("/modules", (_req, res) => res.json(listModules()));

router.get("/meta/duplicates", (_req, res) => res.json(findDuplicateGroups()));

router.post("/merge", (req, res) => {
  try {
    res.json(mergeMaterials(req.body.keepId, req.body.duplicateId));
  } catch (e) {
    res.status(e.status || 400).json({ error: e.message, code: e.code });
  }
});

router.get("/:id/price-history", (req, res) => {
  res.json(getPriceHistory(req.params.id));
});

router.get("/:id/photo", (req, res) => {
  const m = getMaterial(req.params.id);
  if (!m) return res.status(404).json({ error: "Not found" });
  const url = String(m.imageUrl || m.photoUrl || "").trim();
  if (!url || !url.startsWith("/uploads/")) {
    return res.status(404).json({ error: "Not found" });
  }
  // Legacy private material photos until migrated to /uploads/public/; public URLs also work here.
  return sendSafeUploadFile(res, {
    url,
    filename: path.basename(url),
    inline: true,
    cacheControl: "private, max-age=300",
  });
});

router.get("/:id", (req, res) => {
  const m = getMaterial(req.params.id);
  if (!m) return res.status(404).json({ error: "Not found" });
  res.json(m);
});

router.post("/", (req, res) => {
  try {
    res.status(201).json(createMaterial(req.body));
  } catch (e) {
    if (sendCanonicalMaterialCatalogError(res, e)) return;
    if (sendSupplierIdentityError(res, e)) return;
    res.status(400).json({ error: e.message, code: e.code });
  }
});

router.patch("/:id", (req, res, next) => {
  try {
    const m = updateMaterial(req.params.id, req.body);
    if (!m) return res.status(404).json({ error: "Not found" });
    res.json(m);
  } catch (e) {
    if (sendCanonicalMaterialCatalogError(res, e)) return;
    if (sendSupplierIdentityError(res, e)) return;
    if (e.code?.startsWith("MATERIAL_CATALOG_SCOPE_")) {
      return res.status(400).json({ error: e.message, code: e.code });
    }
    next(e);
  }
});

router.delete("/:id", (req, res) => {
  try {
    const existing = getMaterial(req.params.id);
    if (!existing) return res.status(404).json({ error: "Not found" });
    deleteMaterial(req.params.id);
    res.status(204).end();
  } catch (e) {
    if (sendMaterialCatalogError(res, e)) return;
    res.status(400).json({ error: e.message });
  }
});

router.post("/import/excel", spreadsheetUploadSingle("file"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "No file" });
  const moduleName = req.body.module || "Импорт";
  const mode = req.body.mode || "merge";
  const withPhotos = req.body.photos !== "false";
  try {
    // Fail closed before parsing / photo side effects when replace is requested.
    assertReplaceAllowed(mode);
    // Содержимое проверяется ДО парсера: SheetJS иначе молча разберёт HTML/CSV.
    const upload = assertValidSpreadsheetUpload(req.file);
    const result = parseSpreadsheetOrFail(req.file.buffer, moduleName);
    // Лимит строк — до любой записи в БД, чтобы не было частичного импорта.
    assertImportRowLimit(result.materials.length);
    let photosLinked = 0;
    if (withPhotos && upload.ext === ".xlsx") {
      const wb = XLSX.read(req.file.buffer, { type: "buffer" });
      const images = await extractExcelImages(req.file.buffer, wb.SheetNames);
      photosLinked = await attachImagesToMaterials(result.materials, images, uploadDir);
    }
    const identified = applyExactSupplierIdentityForImport(db, result.materials);
    const count = bulkUpsertMaterials(identified, mode);
    res.json({ ...result, materials: identified, imported: count, photosLinked });
  } catch (e) {
    if (sendImportError(res, e, "import/excel")) return;
    if (sendMaterialCatalogError(res, e)) return;
    res.status(400).json({ error: e.message });
  }
});

router.post("/import/excel-photos", spreadsheetUploadSingle("file"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "No file" });
  try {
    // Тот же контракт, что и у /import/excel: раньше этот роут использовал
    // image-only фильтр и отклонял корректно помеченный .xlsx.
    assertValidSpreadsheetUpload(req.file);
    const moduleName = req.body.module || undefined;
    const materials = listMaterials();
    const result = await importPhotosFromExcelBuffer(
      req.file.buffer,
      req.file.originalname || "import.xlsx",
      materials,
      uploadDir,
      updateMaterial,
      moduleName
    );
    res.json(result);
  } catch (e) {
    if (sendImportError(res, e, "import/excel-photos")) return;
    console.warn(`[import] import/excel-photos failed: ${e?.message}`);
    res.status(400).json({ error: "Не удалось прочитать книгу Excel.", code: IMPORT_PARSE_FAILED });
  }
});

router.post("/upload-photo", memUpload.single("file"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "No file" });
  try {
    assertValidImageUpload(req.file);
    const ext = path.extname(req.file.originalname).toLowerCase() || ".jpg";
    const filename = `${nanoid(12)}${ext}`;
    const url = await saveFile(req.file.buffer, filename, { visibility: "public" });
    res.json({ url, filename });
  } catch (e) {
    if (e instanceof UploadValidationError) {
      return res.status(e.status || 400).json({ error: e.code, code: e.code, message: e.message });
    }
    res.status(500).json({ error: e.message });
  }
});

router.post("/bulk-photos", memUpload.array("files", 500), async (req, res) => {
  if (!req.files?.length) return res.status(400).json({ error: "No files" });
  try {
    const result = await bulkMatchUploads(req.files, uploadDir);
    res.json(result);
  } catch (e) {
    if (e instanceof UploadValidationError) {
      return res.status(e.status || 400).json({ error: e.code, code: e.code, message: e.message });
    }
    res.status(500).json({ error: e.message });
  }
});

router.post("/import-photos-folder", (_req, res) => {
  const sourceDir = path.join(__dirname, "../../../materials-photos");
  const result = importPhotosFromDir(sourceDir, uploadDir);
  if (result.error) return res.status(400).json(result);
  res.json(result);
});

router.post("/modules", (req, res) => {
  upsertModule(req.body);
  res.json(req.body);
});

export default router;

/**
 * T-05/T-06: безопасность импорта таблиц.
 *
 * Ключевое утверждение: недопустимый файл отклоняется ДО вызова SheetJS.
 * Для этого parseExcelBuffer обёрнут счётчиком вызовов, и тесты проверяют
 * parserReached === false, а не только код ответа.
 *
 * Все БД/uploads временные. Production не используется.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

// express живёт в backend/node_modules.
const require = createRequire(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "../backend/package.json"),
);
const express = require("express");

// Фикстуры и валидатор чисты (без env) — импортируются статически,
// потому что таблицы тест-кейсов строятся на этапе сборки describe.
import * as fx from "./helpers/spreadsheetFixtures.js";
import * as V from "../backend/src/services/spreadsheetUploadValidation.js";

/**
 * Счётчик обращений к парсеру.
 *
 * Мокается сервис-обёртка parseExcelBuffer, а не пакет "xlsx": в этом репозитории
 * xlsx установлен и в корне, и в backend/, поэтому мок по имени пакета не
 * перехватил бы вызовы backend-кода. Валидные кейсы проверяют read > 0 — если
 * мок вдруг перестанет применяться, тесты упадут, а не станут вечнозелёными.
 */
const parserCalls = { read: 0 };
globalThis.__SPREADSHEET_PARSER_CALLS__ = parserCalls;
vi.mock("../backend/src/services/excelImport.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    parseExcelBuffer: (...args) => {
      globalThis.__SPREADSHEET_PARSER_CALLS__.read += 1;
      return actual.parseExcelBuffer(...args);
    },
  };
});

const testId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const tempDir = path.join(os.tmpdir(), `daogreen-import-sec-${testId}`);
const tempDbPath = path.join(tempDir, "test.db");
const tempUploads = path.join(tempDir, "uploads");
const ADMIN_KEY = "test-admin-key-import-sec";

let db;
let materialsRouter;
let adminAuthMiddleware;

beforeAll(async () => {
  fs.mkdirSync(tempDir, { recursive: true });
  fs.mkdirSync(tempUploads, { recursive: true });
  process.env.DATABASE_PATH = tempDbPath;
  process.env.DB_PATH = tempDbPath;
  process.env.UPLOAD_ROOT = tempUploads;
  process.env.NODE_ENV = "test";
  process.env.ADMIN_KEY = ADMIN_KEY;
  vi.resetModules();

  const dbMod = await import("../backend/src/db.js");
  const activityMod = await import("../backend/src/services/activityLog.js");
  activityMod.initActivityLog();
  const materialsMod = await import("../backend/src/routes/materialsApi.js");
  const authMod = await import("../backend/src/auth.js");

  db = dbMod.db;
  materialsRouter = materialsMod.default;
  adminAuthMiddleware = authMod.adminAuthMiddleware;
  dbMod.initDb();
});

beforeEach(() => {
  db.prepare("DELETE FROM materials").run();
  parserCalls.read = 0;
  for (const name of fs.readdirSync(tempUploads)) {
    fs.rmSync(path.join(tempUploads, name), { recursive: true, force: true });
  }
});

afterAll(() => {
  delete process.env.DATABASE_PATH;
  delete process.env.DB_PATH;
  delete process.env.UPLOAD_ROOT;
  delete process.env.ADMIN_KEY;
  vi.resetModules();
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // Windows держит handle на WAL-файле SQLite — временный каталог заберёт ОС.
  }
});

function adminApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/materials", (req, res, next) => adminAuthMiddleware(req, res, next), materialsRouter);
  app.use((err, _req, res, _next) => {
    res.status(err.status || 400).json({ error: err.code || err.message, code: err.code });
  });
  return app;
}

/** POST multipart на реальный роут. */
async function postFile(
  urlPath,
  { bytes, filename, mime, fields = {}, key = ADMIN_KEY } = {},
) {
  const app = adminApp();
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const { port } = server.address();
  try {
    const form = new FormData();
    if (bytes != null) form.set("file", new File([bytes], filename, { type: mime }));
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
      method: "POST",
      headers: key ? { "x-admin-key": key } : {},
      body: form,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, text, json };
  } finally {
    server.close();
  }
}

const materialsCount = () =>
  db.prepare("SELECT COUNT(*) AS n FROM materials").get().n;

const uploadedFiles = () => {
  const pub = path.join(tempUploads, "public");
  return fs.existsSync(pub) ? fs.readdirSync(pub) : [];
};

/** Ответ не должен содержать путей, стеков и внутренностей ZIP/парсера. */
function expectNoLeak(text) {
  expect(text).not.toMatch(/[A-Za-z]:\\|\/home\/|\/opt\//);
  expect(text).not.toMatch(/at .*\(.*:\d+:\d+\)/);
  expect(text).not.toMatch(/node_modules/);
  expect(text).not.toMatch(/xl\/workbook\.xml|central directory|Unsupported ZIP/i);
}

// ---------------------------------------------------------------------------
// Метаданные: расширение + MIME (T-06)
// ---------------------------------------------------------------------------
describe("validateSpreadsheetUploadMetadata", () => {
  const ok = (f) => V.validateSpreadsheetUploadMetadata(f);
  const code = (f) => {
    try { V.validateSpreadsheetUploadMetadata(f); return "ACCEPT"; }
    catch (e) { return e.code; }
  };

  it("принимает .xlsx и .xls с корректным MIME", () => {
    expect(ok({ originalname: "a.xlsx", mimetype: fx.XLSX_MIME, size: 10 }).ext).toBe(".xlsx");
    expect(ok({ originalname: "A.XLSX", mimetype: fx.XLSX_MIME, size: 10 }).ext).toBe(".xlsx");
    expect(ok({ originalname: "a.xls", mimetype: fx.XLS_MIME, size: 10 }).ext).toBe(".xls");
  });

  it("octet-stream допускается только как нейтральный MIME", () => {
    expect(ok({ originalname: "a.xlsx", mimetype: "application/octet-stream", size: 10 }).mimeNeutral).toBe(true);
    expect(ok({ originalname: "a.xlsx", mimetype: "", size: 10 }).mimeNeutral).toBe(true);
  });

  it("OR-семантика устранена: одного MIME недостаточно", () => {
    expect(code({ originalname: "evil.exe", mimetype: "text/csv", size: 10 })).toBe(V.IMPORT_EXTENSION_NOT_ALLOWED);
    expect(code({ originalname: "payload.bin", mimetype: fx.XLSX_MIME, size: 10 })).toBe(V.IMPORT_EXTENSION_NOT_ALLOWED);
    expect(code({ originalname: "payload.bin", mimetype: "image/png", size: 10 })).toBe(V.IMPORT_EXTENSION_NOT_ALLOWED);
    expect(code({ originalname: "noextension", mimetype: fx.XLSX_MIME, size: 10 })).toBe(V.IMPORT_EXTENSION_NOT_ALLOWED);
  });

  it("одного расширения тоже недостаточно", () => {
    for (const mime of ["text/html", "text/plain", "text/csv", "application/zip", "application/xml", "image/png", "application/pdf"]) {
      expect(code({ originalname: "book.xlsx", mimetype: mime, size: 10 })).toBe(V.IMPORT_MIME_MISMATCH);
    }
  });

  it("отклоняет форматы вне контракта (.csv, .xlsm, .ods)", () => {
    expect(code({ originalname: "a.csv", mimetype: "text/csv", size: 10 })).toBe(V.IMPORT_EXTENSION_NOT_ALLOWED);
    expect(code({ originalname: "a.xlsm", mimetype: fx.XLSX_MIME, size: 10 })).toBe(V.IMPORT_EXTENSION_NOT_ALLOWED);
    expect(code({ originalname: "a.ods", mimetype: fx.XLSX_MIME, size: 10 })).toBe(V.IMPORT_EXTENSION_NOT_ALLOWED);
  });

  it("отклоняет двойные расширения и управляющие символы в имени", () => {
    expect(code({ originalname: "a.xlsx.exe", mimetype: fx.XLSX_MIME, size: 10 })).toBe(V.IMPORT_EXTENSION_NOT_ALLOWED);
    const nul = String.fromCharCode(0);
    expect(code({ originalname: `a.xlsx${nul}.exe`, mimetype: fx.XLSX_MIME, size: 10 })).toBe(V.IMPORT_EXTENSION_NOT_ALLOWED);
  });

  it("превышение размера — 413 IMPORT_FILE_TOO_LARGE", () => {
    let err;
    try {
      V.validateSpreadsheetUploadMetadata({
        originalname: "a.xlsx", mimetype: fx.XLSX_MIME,
        size: V.SPREADSHEET_LIMITS.maxUploadBytes + 1,
      });
    } catch (e) { err = e; }
    expect(err.code).toBe(V.IMPORT_FILE_TOO_LARGE);
    expect(err.status).toBe(413);
  });
});

// ---------------------------------------------------------------------------
// Имена entry
// ---------------------------------------------------------------------------
describe("isUnsafeZipEntryName", () => {
  const BS = String.fromCharCode(92);
  it("отклоняет traversal, абсолютные пути и буквы дисков", () => {
    for (const n of ["../x", "a/../../x", "/abs.txt", "C:/x", `xl${BS}..${BS}x`, "%2e%2e/x", "%2E%2E%2Fx"]) {
      expect(V.isUnsafeZipEntryName(n), n).toBe(true);
    }
    expect(V.isUnsafeZipEntryName(`xl/a${String.fromCharCode(0)}.png`)).toBe(true);
  });
  it("пропускает нормальные части OOXML", () => {
    for (const n of ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/media/image1.png", "xl/worksheets/sheet1.xml"]) {
      expect(V.isUnsafeZipEntryName(n), n).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// Контейнер
// ---------------------------------------------------------------------------
describe("inspectOoxmlContainer", () => {
  const codeOf = (buf) => {
    try { V.inspectOoxmlContainer(buf); return "ACCEPT"; }
    catch (e) { return e.code; }
  };

  it("принимает настоящий .xlsx и считает его структуру", () => {
    const r = V.inspectOoxmlContainer(fx.validXlsx());
    expect(r.sheetCount).toBeGreaterThan(0);
    expect(r.entryCount).toBeGreaterThan(0);
    expect(r.totalUncompressed).toBeGreaterThan(0);
  });

  it("отклоняет HTML/CSV/текст под именем .xlsx по magic", () => {
    expect(codeOf(fx.fakeHtmlXlsx())).toBe(V.IMPORT_FILE_MAGIC_INVALID);
    expect(codeOf(fx.fakeCsvXlsx())).toBe(V.IMPORT_FILE_MAGIC_INVALID);
    expect(codeOf(fx.fakeTextXlsx())).toBe(V.IMPORT_FILE_MAGIC_INVALID);
  });

  it("ZIP-magic сам по себе недостаточен", async () => {
    expect(codeOf(await fx.zipNotOoxml())).toBe(V.IMPORT_CONTAINER_INVALID);
    expect(codeOf(await fx.missingContentTypes())).toBe(V.IMPORT_CONTAINER_INVALID);
    expect(codeOf(await fx.missingWorkbook())).toBe(V.IMPORT_CONTAINER_INVALID);
  });

  it("отклоняет повреждённый central directory", () => {
    expect(codeOf(fx.malformedZip())).toBe(V.IMPORT_CONTAINER_INVALID);
  });

  it("отклоняет traversal и абсолютные entry", async () => {
    expect(codeOf(await fx.traversalEntry())).toBe(V.IMPORT_CONTAINER_INVALID);
    expect(codeOf(await fx.absoluteEntry())).toBe(V.IMPORT_CONTAINER_INVALID);
  });

  it("отклоняет zip-бомбу по метаданным, не распаковывая", async () => {
    const buf = await fx.highCompressionXlsx();
    const before = process.memoryUsage().rss;
    expect(codeOf(buf)).toBe(V.IMPORT_CONTAINER_TOO_LARGE);
    const grew = process.memoryUsage().rss - before;
    // 40 МБ объявленных — но проверка читает только каталог.
    expect(grew).toBeLessThan(16 * 1024 * 1024);
  });

  it("отклоняет контейнер со слишком большим числом entry", async () => {
    expect(codeOf(await fx.manyEntryXlsx(V.SPREADSHEET_LIMITS.maxEntries + 50))).toBe(V.IMPORT_TOO_MANY_ENTRIES);
  });
});

describe("inspectLegacyXlsContainer", () => {
  it("принимает настоящий BIFF/OLE .xls", () => {
    expect(V.inspectLegacyXlsContainer(fx.validXls()).format).toBe("xls");
  });
  it("отклоняет HTML/CSV/произвольный бинарник под именем .xls", () => {
    for (const buf of [fx.fakeHtmlXlsx(), fx.fakeCsvXlsx(), fx.fakeTextXlsx(), fx.validXlsx()]) {
      let code = "ACCEPT";
      try { V.inspectLegacyXlsContainer(buf); } catch (e) { code = e.code; }
      expect(code).toBe(V.IMPORT_FILE_MAGIC_INVALID);
    }
  });
});

describe("assertImportRowLimit", () => {
  it("пропускает до лимита и отклоняет сверх него", () => {
    expect(() => V.assertImportRowLimit(V.SPREADSHEET_LIMITS.maxImportRows)).not.toThrow();
    try {
      V.assertImportRowLimit(V.SPREADSHEET_LIMITS.maxImportRows + 1);
      throw new Error("should have thrown");
    } catch (e) {
      expect(e.code).toBe(V.IMPORT_TOO_MANY_ROWS);
    }
  });
});

// ---------------------------------------------------------------------------
// Реальный роут: parser не должен быть достигнут
// ---------------------------------------------------------------------------
describe("POST /api/materials/import/excel — отклонение до парсера", () => {
  it("без admin-ключа: 401 и парсер не вызван", async () => {
    const r = await postFile("/api/materials/import/excel", {
      bytes: fx.validXlsx(), filename: "valid.xlsx", mime: fx.XLSX_MIME, key: null,
    });
    expect(r.status).toBe(401);
    expect(parserCalls.read).toBe(0);
    expect(materialsCount()).toBe(0);
  });

  it("неверный admin-ключ: 401 и парсер не вызван", async () => {
    const r = await postFile("/api/materials/import/excel", {
      bytes: fx.validXlsx(), filename: "valid.xlsx", mime: fx.XLSX_MIME, key: "nope",
    });
    expect(r.status).toBe(401);
    expect(parserCalls.read).toBe(0);
  });

  const rejectionCases = [
    ["HTML под именем .xlsx", () => fx.fakeHtmlXlsx(), "fake.xlsx", fx.XLSX_MIME, V.IMPORT_FILE_MAGIC_INVALID],
    ["CSV под именем .xlsx", () => fx.fakeCsvXlsx(), "fake.xlsx", fx.XLSX_MIME, V.IMPORT_FILE_MAGIC_INVALID],
    ["текст под именем .xlsx", () => fx.fakeTextXlsx(), "fake.xlsx", fx.XLSX_MIME, V.IMPORT_FILE_MAGIC_INVALID],
    ["произвольный ZIP", () => fx.zipNotOoxml(), "z.xlsx", fx.XLSX_MIME, V.IMPORT_CONTAINER_INVALID],
    ["нет [Content_Types].xml", () => fx.missingContentTypes(), "a.xlsx", fx.XLSX_MIME, V.IMPORT_CONTAINER_INVALID],
    ["нет xl/workbook.xml", () => fx.missingWorkbook(), "a.xlsx", fx.XLSX_MIME, V.IMPORT_CONTAINER_INVALID],
    ["повреждённый ZIP", () => fx.malformedZip(), "a.xlsx", fx.XLSX_MIME, V.IMPORT_CONTAINER_INVALID],
    ["traversal entry", () => fx.traversalEntry(), "a.xlsx", fx.XLSX_MIME, V.IMPORT_CONTAINER_INVALID],
    ["zip-бомба", () => fx.highCompressionXlsx(), "a.xlsx", fx.XLSX_MIME, V.IMPORT_CONTAINER_TOO_LARGE],
    ["слишком много entry", () => fx.manyEntryXlsx(V.SPREADSHEET_LIMITS.maxEntries + 50), "a.xlsx", fx.XLSX_MIME, V.IMPORT_TOO_MANY_ENTRIES],
    ["MIME не совпадает с расширением", () => fx.validXlsx(), "a.xlsx", "text/html", V.IMPORT_MIME_MISMATCH],
    ["расширение вне контракта", () => fx.validXlsx(), "evil.exe", "text/csv", V.IMPORT_EXTENSION_NOT_ALLOWED],
    [".csv больше не принимается", () => fx.fakeCsvXlsx(), "a.csv", "text/csv", V.IMPORT_EXTENSION_NOT_ALLOWED],
    [".xlsm отклоняется", () => fx.validXlsx(), "a.xlsm", fx.XLSX_MIME, V.IMPORT_EXTENSION_NOT_ALLOWED],
    ["HTML под именем .xls", () => fx.fakeHtmlXlsx(), "a.xls", fx.XLS_MIME, V.IMPORT_FILE_MAGIC_INVALID],
    [".xlsx под именем .xls", () => fx.validXlsx(), "a.xls", fx.XLS_MIME, V.IMPORT_FILE_MAGIC_INVALID],
  ];

  for (const [label, make, filename, mime, expectedCode] of rejectionCases) {
    it(`${label}: 4xx, парсер не вызван, БД не изменена`, async () => {
      const bytes = await make();
      const r = await postFile("/api/materials/import/excel", { bytes, filename, mime });
      expect(r.status, r.text).toBeGreaterThanOrEqual(400);
      expect(r.status).toBeLessThan(500);
      expect(r.json?.code).toBe(expectedCode);
      expect(parserCalls.read, "parser must not be reached").toBe(0);
      expect(materialsCount()).toBe(0);
      expect(uploadedFiles()).toHaveLength(0);
      expectNoLeak(r.text);
    });
  }

  it("превышение размера: 413 IMPORT_FILE_TOO_LARGE, без 500", async () => {
    const big = Buffer.alloc(V.SPREADSHEET_LIMITS.maxUploadBytes + 1024, 0x41);
    const r = await postFile("/api/materials/import/excel", {
      bytes: big, filename: "big.xlsx", mime: fx.XLSX_MIME,
    });
    expect(r.status).toBe(413);
    expect(r.json?.code).toBe(V.IMPORT_FILE_TOO_LARGE);
    expect(parserCalls.read).toBe(0);
    expectNoLeak(r.text);
  });

  it("превышение лимита строк: 4xx и ни одной записи в БД", async () => {
    const bytes = fx.rowsWorkbook(V.SPREADSHEET_LIMITS.maxImportRows + 10);
    const r = await postFile("/api/materials/import/excel", {
      bytes, filename: "big.xlsx", mime: fx.XLSX_MIME, fields: { photos: "false" },
    });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.json?.code).toBe(V.IMPORT_TOO_MANY_ROWS);
    expect(materialsCount(), "частичного импорта быть не должно").toBe(0);
  }, 120000);
});

// ---------------------------------------------------------------------------
// Легитимный импорт не сломан
// ---------------------------------------------------------------------------
describe("POST /api/materials/import/excel — валидные файлы", () => {
  it("валидный .xlsx импортируется", async () => {
    const r = await postFile("/api/materials/import/excel", {
      bytes: fx.validXlsx(), filename: "valid.xlsx", mime: fx.XLSX_MIME,
      fields: { module: "AUDIT", mode: "merge", photos: "false" },
    });
    expect(r.status, r.text).toBe(200);
    expect(r.json.imported).toBe(3);
    expect(materialsCount()).toBe(3);
    expect(parserCalls.read).toBeGreaterThan(0);
  });

  it("валидный .xls импортируется (legacy support сохранён)", async () => {
    const r = await postFile("/api/materials/import/excel", {
      bytes: fx.validXls(), filename: "valid.xls", mime: fx.XLS_MIME,
      fields: { module: "AUDIT", mode: "merge", photos: "false" },
    });
    expect(r.status, r.text).toBe(200);
    expect(r.json.imported).toBe(3);
    expect(materialsCount()).toBe(3);
  });

  it("octet-stream от браузера принимается, потому что контейнер валиден", async () => {
    const r = await postFile("/api/materials/import/excel", {
      bytes: fx.validXlsx(), filename: "valid.xlsx", mime: "application/octet-stream",
      fields: { module: "AUDIT", photos: "false" },
    });
    expect(r.status, r.text).toBe(200);
    expect(r.json.imported).toBe(3);
  });

  it("книга с картинкой проходит путь photos", async () => {
    const bytes = await fx.xlsxWithSmallImage();
    const r = await postFile("/api/materials/import/excel", {
      bytes, filename: "img.xlsx", mime: fx.XLSX_MIME, fields: { module: "AUDIT" },
    });
    expect(r.status, r.text).toBe(200);
    expect(r.json.imported).toBe(3);
  });

  it("1000 строк остаются практичными", async () => {
    const r = await postFile("/api/materials/import/excel", {
      bytes: fx.rowsWorkbook(1000), filename: "rows.xlsx", mime: fx.XLSX_MIME,
      fields: { module: "AUDIT", photos: "false" },
    });
    expect(r.status, r.text).toBe(200);
    expect(r.json.imported).toBe(1000);
  }, 120000);

  it("нестандартные шапки не ломают импорт", async () => {
    const dup = [["Наименование", "Цена", "Наименование", "Цена"], ["Первый", 10, "Второй", 20]];
    const r1 = await postFile("/api/materials/import/excel", {
      bytes: fx.validXlsx(dup), filename: "dup.xlsx", mime: fx.XLSX_MIME, fields: { photos: "false" },
    });
    expect(r1.status).toBe(200);

    const noName = [["Колонка1", "Колонка2"], ["значение", 5]];
    const r2 = await postFile("/api/materials/import/excel", {
      bytes: fx.validXlsx(noName), filename: "nh.xlsx", mime: fx.XLSX_MIME, fields: { photos: "false" },
    });
    expect(r2.status).toBe(200);
    expect(r2.json.errors.length).toBeGreaterThan(0);
    expect(r2.json.imported).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Второй роут импорта
// ---------------------------------------------------------------------------
describe("POST /api/materials/import/excel-photos", () => {
  it("без ключа: 401 до парсера", async () => {
    const r = await postFile("/api/materials/import/excel-photos", {
      bytes: fx.validXlsx(), filename: "a.xlsx", mime: fx.XLSX_MIME, key: null,
    });
    expect(r.status).toBe(401);
    expect(parserCalls.read).toBe(0);
  });

  it("HTML под именем .xlsx отклоняется до парсера", async () => {
    const r = await postFile("/api/materials/import/excel-photos", {
      bytes: fx.fakeHtmlXlsx(), filename: "a.xlsx", mime: fx.XLSX_MIME,
    });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.json?.code).toBe(V.IMPORT_FILE_MAGIC_INVALID);
    expect(parserCalls.read).toBe(0);
    expectNoLeak(r.text);
  });

  it("zip-бомба отклоняется до извлечения картинок", async () => {
    const r = await postFile("/api/materials/import/excel-photos", {
      bytes: await fx.oversizedMediaXlsx(), filename: "a.xlsx", mime: fx.XLSX_MIME,
    });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.json?.code).toBe(V.IMPORT_CONTAINER_TOO_LARGE);
    expect(parserCalls.read).toBe(0);
    expect(uploadedFiles()).toHaveLength(0);
  });

  it("корректный .xlsx принимается (раньше отклонялся image-only фильтром)", async () => {
    const r = await postFile("/api/materials/import/excel-photos", {
      bytes: await fx.xlsxWithSmallImage(), filename: "a.xlsx", mime: fx.XLSX_MIME,
    });
    expect(r.status, r.text).toBe(200);
    expect(parserCalls.read).toBeGreaterThan(0);
  });
});

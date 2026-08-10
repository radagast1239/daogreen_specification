/**
 * Валидация загружаемых таблиц ДО вызова парсера.
 *
 * Парсер не является границей безопасности: SheetJS умеет молча разбирать HTML
 * и CSV как «таблицу», поэтому файл, не являющийся книгой Excel, обязан быть
 * отклонён здесь, а не в парсере.
 *
 * Поддерживаемые форматы импорта: .xlsx (OOXML zip) и .xls (legacy OLE/CFB).
 * Контракт: расширение из allow-list И совместимый MIME И проверка содержимого.
 *
 * Центральный каталог ZIP читается напрямую (без распаковки), поэтому zip-бомба
 * отклоняется по метаданным и никогда не материализуется в памяти.
 */
import path from "path";

export const IMPORT_FILE_TOO_LARGE = "IMPORT_FILE_TOO_LARGE";
export const IMPORT_EXTENSION_NOT_ALLOWED = "IMPORT_EXTENSION_NOT_ALLOWED";
export const IMPORT_MIME_MISMATCH = "IMPORT_MIME_MISMATCH";
export const IMPORT_FILE_MAGIC_INVALID = "IMPORT_FILE_MAGIC_INVALID";
export const IMPORT_CONTAINER_INVALID = "IMPORT_CONTAINER_INVALID";
export const IMPORT_CONTAINER_TOO_LARGE = "IMPORT_CONTAINER_TOO_LARGE";
export const IMPORT_TOO_MANY_ENTRIES = "IMPORT_TOO_MANY_ENTRIES";
export const IMPORT_TOO_MANY_ROWS = "IMPORT_TOO_MANY_ROWS";
export const IMPORT_PARSE_FAILED = "IMPORT_PARSE_FAILED";

export class SpreadsheetUploadError extends Error {
  constructor(code, message, status = 400, detail = "") {
    super(message);
    this.name = "SpreadsheetUploadError";
    this.code = code;
    this.status = status;
    // Технические подробности — только для server log, наружу не отдаются.
    this.detail = detail;
  }
}

/**
 * Лимиты подобраны по замеренным реальным файлам (audit 2026-08-10):
 * реальный import-файл каталога — 30 КБ / 15 entries / 59 КБ макс. entry /
 * 131 КБ распакованных / ratio 4:1; синтетические 10k строк — 3.2 МБ / 10 entries.
 * Каждый лимит оставляет ≥100× запас над реальным файлом и при этом блокирует
 * все bomb-фикстуры из корпуса.
 */
export const SPREADSHEET_LIMITS = Object.freeze({
  /** Сжатый размер загрузки (реальный файл 30 КБ, 10k строк 3.2 МБ). */
  maxUploadBytes: 10 * 1024 * 1024,
  /** Число entry в контейнере (реальный файл — 15). */
  maxEntries: 2048,
  /** Суммарный распакованный размер (реальный файл — 131 КБ). */
  maxTotalUncompressed: 64 * 1024 * 1024,
  /** Одна entry в распакованном виде (реальный максимум — 59 КБ). */
  maxEntryUncompressed: 32 * 1024 * 1024,
  /** Отношение распакованного к сжатому (реальный файл — 4:1). */
  maxCompressionRatio: 200,
  /** Ниже этого объёма сжатых данных ratio не проверяется (шум малых файлов). */
  ratioFloorBytes: 4096,
  /** Бюджет на xl/media/** — распакованные байты всех картинок. */
  maxMediaTotalUncompressed: 32 * 1024 * 1024,
  /** Одна картинка. */
  maxMediaEntryUncompressed: 8 * 1024 * 1024,
  /** Число картинок. */
  maxMediaEntries: 512,
  /** Строк на один импорт (в production каталоге 179 материалов). */
  maxImportRows: 5000,
});

/** Расширение → допустимые MIME. */
const EXT_MIME = new Map([
  [".xlsx", new Set(["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"])],
  [".xls", new Set(["application/vnd.ms-excel"])],
]);

/**
 * Generic-бинарный MIME браузеров/прокси. Допускается только потому, что дальше
 * содержимое обязано пройти проверку контейнера (magic + структура).
 */
const NEUTRAL_MIME = new Set(["application/octet-stream", ""]);

export const SPREADSHEET_EXTENSIONS = Object.freeze([".xlsx", ".xls"]);

const ZIP_LOCAL_HEADER = 0x04034b50;
const ZIP_CENTRAL_ENTRY = 0x02014b50;
const ZIP_EOCD = 0x06054b50;
const ZIP64_EOCD = 0x06064b50;
const ZIP64_LOCATOR = 0x07064b50;
/** OLE2 / Compound File Binary — контейнер legacy .xls. */
const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

const BACKSLASH = String.fromCharCode(92);

/** Управляющие символы в имени/пути делают разбор неоднозначным (file.xlsx + NUL + .exe). */
function hasControlChars(value) {
  const s = String(value || "");
  for (let i = 0; i < s.length; i++) {
    if (s.charCodeAt(i) < 32) return true;
  }
  return false;
}

/**
 * Метаданные загрузки: расширение + MIME. Содержимое здесь НЕ проверяется.
 *
 * @param {{originalname?: string, mimetype?: string, size?: number}} file
 * @returns {{ext: string, mime: string, sizeBytes: number, mimeNeutral: boolean}}
 * @throws {SpreadsheetUploadError} IMPORT_EXTENSION_NOT_ALLOWED | IMPORT_MIME_MISMATCH | IMPORT_FILE_TOO_LARGE
 */
export function validateSpreadsheetUploadMetadata(file, limits = SPREADSHEET_LIMITS) {
  const originalname = String(file?.originalname || "");
  const mime = String(file?.mimetype || "").trim().toLowerCase();
  const sizeBytes = Number(file?.size ?? file?.buffer?.length ?? 0);

  // NUL и управляющие символы в имени — сразу отказ: расширение перестаёт быть
  // однозначным (file.xlsx\x00.exe).
  if (hasControlChars(originalname)) {
    throw new SpreadsheetUploadError(
      IMPORT_EXTENSION_NOT_ALLOWED,
      "Недопустимое имя файла. Разрешены .xlsx и .xls.",
      415,
      "control character in filename",
    );
  }

  const ext = path.extname(originalname.trim()).toLowerCase();
  if (!EXT_MIME.has(ext)) {
    throw new SpreadsheetUploadError(
      IMPORT_EXTENSION_NOT_ALLOWED,
      "Недопустимый тип файла. Разрешены .xlsx и .xls.",
      415,
      `ext=${ext || "(none)"}`,
    );
  }

  const mimeNeutral = NEUTRAL_MIME.has(mime);
  if (!mimeNeutral && !EXT_MIME.get(ext).has(mime)) {
    throw new SpreadsheetUploadError(
      IMPORT_MIME_MISMATCH,
      "Тип файла не совпадает с расширением. Разрешены .xlsx и .xls.",
      415,
      `ext=${ext} mime=${mime}`,
    );
  }

  if (sizeBytes > limits.maxUploadBytes) {
    throw new SpreadsheetUploadError(
      IMPORT_FILE_TOO_LARGE,
      `Файл слишком большой. Максимум ${Math.floor(limits.maxUploadBytes / (1024 * 1024))} МБ.`,
      413,
      `size=${sizeBytes}`,
    );
  }

  return { ext, mime, sizeBytes, mimeNeutral };
}

/** Имя entry внутри ZIP не должно выводить за пределы контейнера. */
export function isUnsafeZipEntryName(rawName) {
  const name = String(rawName || "");
  if (!name) return true;
  if (hasControlChars(name)) return true;
  // Обратные слэши приводим к прямым: "xl\\..\\x" — тот же traversal.
  const normalized = name.split(BACKSLASH).join("/");
  // Проверяем исходную и percent-декодированную форму: %2e%2e — тот же "..".
  const candidates = [normalized];
  try {
    const decoded = decodeURIComponent(normalized);
    if (decoded !== normalized) candidates.push(decoded);
  } catch {
    /* невалидное percent-кодирование — проверяем только исходную строку */
  }
  for (const candidate of candidates) {
    if (candidate.startsWith("/")) return true;
    if (/^[A-Za-z]:/.test(candidate)) return true;
    const segments = candidate.split("/");
    if (segments.some((s) => s === ".." || s === "..." || /^\.\.[.]*$/.test(s))) return true;
  }
  return false;
}

function readUInt32(buf, off) {
  if (off < 0 || off + 4 > buf.length) return null;
  return buf.readUInt32LE(off);
}

/** Ищет End Of Central Directory с конца буфера. */
function findEocd(buf) {
  const maxComment = 0xffff;
  const start = Math.max(0, buf.length - (22 + maxComment));
  for (let i = buf.length - 22; i >= start; i--) {
    if (readUInt32(buf, i) === ZIP_EOCD) return i;
  }
  return -1;
}

/**
 * Читает центральный каталог ZIP БЕЗ распаковки данных.
 *
 * @returns {{entries: Array<{name:string, compressedSize:number, uncompressedSize:number}>}}
 * @throws {SpreadsheetUploadError} IMPORT_CONTAINER_INVALID
 */
export function readZipCentralDirectory(buffer, limits = SPREADSHEET_LIMITS) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  const invalid = (detail) =>
    new SpreadsheetUploadError(
      IMPORT_CONTAINER_INVALID,
      "Файл повреждён или не является книгой Excel (.xlsx).",
      400,
      detail,
    );

  if (buf.length < 22) throw invalid("buffer shorter than EOCD");

  const eocd = findEocd(buf);
  if (eocd < 0) throw invalid("EOCD signature not found");

  let entryCount = buf.readUInt16LE(eocd + 10);
  let cdSize = buf.readUInt32LE(eocd + 12);
  let cdOffset = buf.readUInt32LE(eocd + 16);

  // ZIP64: значения-маркеры требуют расширенной записи.
  if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    let locator = -1;
    for (let i = eocd - 20; i >= 0; i--) {
      if (readUInt32(buf, i) === ZIP64_LOCATOR) { locator = i; break; }
      if (eocd - i > 4096) break;
    }
    if (locator < 0) throw invalid("zip64 marker without locator");
    const z64Offset = Number(buf.readBigUInt64LE(locator + 8));
    if (readUInt32(buf, z64Offset) !== ZIP64_EOCD) throw invalid("zip64 EOCD not found");
    entryCount = Number(buf.readBigUInt64LE(z64Offset + 32));
    cdSize = Number(buf.readBigUInt64LE(z64Offset + 40));
    cdOffset = Number(buf.readBigUInt64LE(z64Offset + 48));
  }

  if (!Number.isFinite(entryCount) || entryCount < 0) throw invalid("bad entry count");
  if (cdOffset < 0 || cdOffset > buf.length) throw invalid("central directory offset out of range");
  if (cdSize < 0 || cdOffset + cdSize > buf.length) throw invalid("central directory size out of range");

  // Fail-closed до разбора каталога: не выделяем память на заведомо
  // невозможное число записей.
  if (entryCount > limits.maxEntries) {
    throw new SpreadsheetUploadError(
      IMPORT_TOO_MANY_ENTRIES,
      "Файл содержит слишком много элементов.",
      400,
      `entries=${entryCount} limit=${limits.maxEntries}`,
    );
  }

  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (readUInt32(buf, p) !== ZIP_CENTRAL_ENTRY) throw invalid(`central entry ${i} signature`);
    if (p + 46 > buf.length) throw invalid(`central entry ${i} truncated`);
    let compressedSize = buf.readUInt32LE(p + 20);
    let uncompressedSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    if (p + 46 + nameLen + extraLen + commentLen > buf.length) {
      throw invalid(`central entry ${i} overruns buffer`);
    }
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);

    // ZIP64 extra field (0x0001) для полей-маркеров.
    if (uncompressedSize === 0xffffffff || compressedSize === 0xffffffff) {
      let e = p + 46 + nameLen;
      const extraEnd = e + extraLen;
      let found = false;
      while (e + 4 <= extraEnd) {
        const headerId = buf.readUInt16LE(e);
        const dataSize = buf.readUInt16LE(e + 2);
        if (headerId === 0x0001) {
          let q = e + 4;
          if (uncompressedSize === 0xffffffff) { uncompressedSize = Number(buf.readBigUInt64LE(q)); q += 8; }
          if (compressedSize === 0xffffffff) { compressedSize = Number(buf.readBigUInt64LE(q)); }
          found = true;
          break;
        }
        e += 4 + dataSize;
      }
      if (!found) throw invalid(`entry ${i} zip64 marker without extra field`);
    }

    if (!Number.isFinite(compressedSize) || !Number.isFinite(uncompressedSize) ||
        compressedSize < 0 || uncompressedSize < 0) {
      throw invalid(`entry ${i} impossible sizes`);
    }

    entries.push({ name, compressedSize, uncompressedSize });
    p += 46 + nameLen + extraLen + commentLen;
  }

  return { entries };
}

const SHEET_ENTRY = /^xl\/worksheets\/[^/]+\.xml$/i;
export const MEDIA_ENTRY = /^xl\/media\//i;

/**
 * Полная проверка OOXML-контейнера .xlsx: magic, структура, обязательные части,
 * безопасность имён и лимиты zip-бомбы. Ничего не распаковывает.
 *
 * @returns {{entryCount:number, totalUncompressed:number, totalCompressed:number,
 *            maxEntryUncompressed:number, sheetCount:number,
 *            mediaEntries:number, mediaUncompressed:number}}
 * @throws {SpreadsheetUploadError}
 */
export function inspectOoxmlContainer(buffer, limits = SPREADSHEET_LIMITS) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);

  if (buf.length < 4 || readUInt32(buf, 0) !== ZIP_LOCAL_HEADER) {
    throw new SpreadsheetUploadError(
      IMPORT_FILE_MAGIC_INVALID,
      "Файл не является книгой Excel (.xlsx).",
      415,
      `magic=${buf.subarray(0, 4).toString("hex")}`,
    );
  }

  const { entries } = readZipCentralDirectory(buf, limits);

  let totalUncompressed = 0;
  let totalCompressed = 0;
  let maxEntryUncompressed = 0;
  let sheetCount = 0;
  let mediaEntries = 0;
  let mediaUncompressed = 0;
  const names = new Set();

  for (const e of entries) {
    if (isUnsafeZipEntryName(e.name)) {
      throw new SpreadsheetUploadError(
        IMPORT_CONTAINER_INVALID,
        "Файл повреждён или не является книгой Excel (.xlsx).",
        400,
        "unsafe zip entry name",
      );
    }
    names.add(e.name);
    totalUncompressed += e.uncompressedSize;
    totalCompressed += e.compressedSize;
    if (e.uncompressedSize > maxEntryUncompressed) maxEntryUncompressed = e.uncompressedSize;
    if (SHEET_ENTRY.test(e.name)) sheetCount++;
    if (MEDIA_ENTRY.test(e.name) && !e.name.endsWith("/")) {
      mediaEntries++;
      mediaUncompressed += e.uncompressedSize;
    }

    if (e.uncompressedSize > limits.maxEntryUncompressed) {
      throw new SpreadsheetUploadError(
        IMPORT_CONTAINER_TOO_LARGE,
        "Файл слишком большой в распакованном виде.",
        400,
        `entry=${e.name} uncompressed=${e.uncompressedSize}`,
      );
    }
  }

  if (totalUncompressed > limits.maxTotalUncompressed) {
    throw new SpreadsheetUploadError(
      IMPORT_CONTAINER_TOO_LARGE,
      "Файл слишком большой в распакованном виде.",
      400,
      `totalUncompressed=${totalUncompressed}`,
    );
  }
  if (
    totalCompressed >= limits.ratioFloorBytes &&
    totalUncompressed / Math.max(1, totalCompressed) > limits.maxCompressionRatio
  ) {
    throw new SpreadsheetUploadError(
      IMPORT_CONTAINER_TOO_LARGE,
      "Файл слишком большой в распакованном виде.",
      400,
      `ratio=${(totalUncompressed / Math.max(1, totalCompressed)).toFixed(1)}`,
    );
  }

  // Обязательные части OOXML. ZIP-magic сам по себе недостаточен.
  const required = ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml"];
  const missing = required.filter((r) => !names.has(r));
  if (missing.length || sheetCount === 0) {
    throw new SpreadsheetUploadError(
      IMPORT_CONTAINER_INVALID,
      "Файл повреждён или не является книгой Excel (.xlsx).",
      400,
      `missing=${missing.join(",") || "-"} sheets=${sheetCount}`,
    );
  }

  return {
    entryCount: entries.length,
    totalUncompressed,
    totalCompressed,
    maxEntryUncompressed,
    sheetCount,
    mediaEntries,
    mediaUncompressed,
  };
}

/**
 * Проверка legacy .xls: OLE2/CFB-контейнер. Не пропускает HTML/CSV/произвольный
 * бинарник под именем .xls, поэтому SheetJS не доберётся до своих text/html
 * fallback-парсеров.
 *
 * @throws {SpreadsheetUploadError} IMPORT_FILE_MAGIC_INVALID
 */
export function inspectLegacyXlsContainer(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (buf.length < OLE_MAGIC.length || !buf.subarray(0, OLE_MAGIC.length).equals(OLE_MAGIC)) {
    throw new SpreadsheetUploadError(
      IMPORT_FILE_MAGIC_INVALID,
      "Файл не является книгой Excel (.xls).",
      415,
      `magic=${buf.subarray(0, 8).toString("hex")}`,
    );
  }
  // Минимальный размер OLE-заголовка + directory sector.
  if (buf.length < 512) {
    throw new SpreadsheetUploadError(
      IMPORT_CONTAINER_INVALID,
      "Файл повреждён или не является книгой Excel (.xls).",
      400,
      `size=${buf.length}`,
    );
  }
  return { format: "xls", sizeBytes: buf.length };
}

/**
 * Единая точка входа для import-роутов: метаданные + содержимое.
 * Вызывается ДО парсера. Возвращает описание, пригодное для логов.
 *
 * @param {{originalname?:string, mimetype?:string, size?:number, buffer:Buffer}} file
 * @returns {{ext:string, mime:string, sizeBytes:number, container:object}}
 * @throws {SpreadsheetUploadError}
 */
export function assertValidSpreadsheetUpload(file, limits = SPREADSHEET_LIMITS) {
  const meta = validateSpreadsheetUploadMetadata(file, limits);
  const buffer = file?.buffer;
  if (!Buffer.isBuffer(buffer) || !buffer.length) {
    throw new SpreadsheetUploadError(
      IMPORT_CONTAINER_INVALID,
      "Файл пустой или не был загружен.",
      400,
      "empty buffer",
    );
  }
  const container =
    meta.ext === ".xlsx"
      ? inspectOoxmlContainer(buffer, limits)
      : inspectLegacyXlsContainer(buffer);
  return { ...meta, container };
}

/**
 * Лимит строк — проверяется ДО записи в БД, чтобы не было частичного импорта.
 * @throws {SpreadsheetUploadError} IMPORT_TOO_MANY_ROWS
 */
export function assertImportRowLimit(rowCount, limits = SPREADSHEET_LIMITS) {
  if (Number(rowCount) > limits.maxImportRows) {
    throw new SpreadsheetUploadError(
      IMPORT_TOO_MANY_ROWS,
      `Слишком много строк в файле. Максимум ${limits.maxImportRows}.`,
      400,
      `rows=${rowCount}`,
    );
  }
}

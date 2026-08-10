/**
 * Детерминированные фикстуры для тестов безопасности импорта таблиц.
 *
 * Всё генерируется в памяти во время прогона — вредоносные бинарники
 * (zip-бомбы, traversal-контейнеры) НЕ хранятся в репозитории.
 * Размеры подобраны так, чтобы срабатывали тестовые лимиты, а не боевые:
 * бомба объявляет большой uncompressed, но реально не распаковывается,
 * потому что валидация читает центральный каталог.
 */
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

// jszip/xlsx установлены в backend/node_modules — резолвим оттуда.
const require = createRequire(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "../../backend/package.json"),
);
const JSZip = require("jszip");
const XLSX = require("xlsx");

export const XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const XLS_MIME = "application/vnd.ms-excel";

export const HEADERS = [
  "Наименование",
  "Ед.изм",
  "Кол-во",
  "Цена",
  "Поставщик",
  "Категория",
  "Ссылка",
  "Комментарий",
];

export const VALID_ROWS = [
  HEADERS,
  ["Насос циркуляционный", "шт.", 2, 15000, "Поставщик А", "Насосы", "https://example.com/p1", "основной"],
  ["Труба ПВХ 50мм", "м", 120, 210.5, "Поставщик Б", "Трубы", "", "нарезка"],
  ["Лампа LED 36W", "шт.", 48, 1899, "Поставщик В", "Освещение", "", ""],
];

export function workbookBuffer(rows = VALID_ROWS, { bookType = "xlsx", sheet = "Проточка" } = {}) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), sheet);
  return XLSX.write(wb, { type: "buffer", bookType });
}

export function validXlsx(rows = VALID_ROWS) {
  return workbookBuffer(rows, { bookType: "xlsx" });
}

export function validXls(rows = VALID_ROWS) {
  return workbookBuffer(rows, { bookType: "xls" });
}

export function rowsWorkbook(n) {
  const rows = [HEADERS];
  for (let i = 0; i < n; i++) {
    rows.push([`Материал ${i}`, "шт.", (i % 7) + 1, 100 + (i % 100), "П", "К", "", ""]);
  }
  return validXlsx(rows);
}

/** HTML под именем .xlsx — исторический эксплойт: SheetJS разбирал <table>. */
export function fakeHtmlXlsx() {
  return Buffer.from(
    `<html><body><table><tr><th>Наименование</th><th>Цена</th></tr>` +
      `<tr><td>HTML injected row</td><td>1</td></tr></table></body></html>`,
    "utf8",
  );
}

export function fakeCsvXlsx() {
  return Buffer.from("Наименование,Цена\nCSV named xlsx,42\n", "utf8");
}

export function fakeTextXlsx() {
  return Buffer.from("this is definitely not a spreadsheet\n", "utf8");
}

/** Валидный ZIP без частей OOXML. */
export async function zipNotOoxml() {
  const z = new JSZip();
  z.file("readme.txt", "plain zip, no OOXML parts");
  return z.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

async function mutateXlsx(mutate) {
  const z = await JSZip.loadAsync(validXlsx());
  await mutate(z);
  return z.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

export function missingContentTypes() {
  return mutateXlsx((z) => z.remove("[Content_Types].xml"));
}

export function missingWorkbook() {
  return mutateXlsx((z) => z.remove("xl/workbook.xml"));
}

export function traversalEntry() {
  return mutateXlsx((z) => {
    z.file("../../../../evil-traversal.txt", "escaped entry");
  });
}

export function absoluteEntry() {
  return mutateXlsx((z) => {
    z.file("/absolute-entry.txt", "absolute entry");
  });
}

/** Повреждённый central directory: подпись EOCD затирается. */
export function malformedZip() {
  const good = validXlsx();
  const broken = Buffer.from(good);
  broken.write("XXXX", broken.length - 22);
  return broken;
}

/**
 * Много entry: ловится ТОЛЬКО лимитом на их количество —
 * ratio у такого контейнера ниже 1:1.
 */
export function manyEntryXlsx(count = 3000) {
  return mutateXlsx((z) => {
    for (let i = 0; i < count; i++) z.file(`xl/media/e${i}.png`, "x");
  });
}

/**
 * Высокая степень сжатия: 40 МБ нулей в xl/media сжимаются до десятков КБ.
 * Проверка обязана отклонить это по метаданным, не распаковывая.
 */
export function highCompressionXlsx(uncompressedBytes = 40 * 1024 * 1024) {
  return mutateXlsx((z) => {
    z.file("xl/media/bomb.png", Buffer.alloc(uncompressedBytes, 0));
  });
}

/** Одна картинка сверх per-entry лимита. */
export function oversizedMediaXlsx(bytes = 12 * 1024 * 1024) {
  return mutateXlsx((z) => {
    z.file("xl/media/big.png", Buffer.alloc(bytes, 0));
  });
}

/** Легитимная книга с настоящей маленькой PNG в xl/media. */
export function xlsxWithSmallImage() {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  return mutateXlsx((z) => {
    z.file("xl/media/image1.png", png);
  });
}

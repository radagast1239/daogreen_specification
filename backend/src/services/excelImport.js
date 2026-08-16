import XLSX from "xlsx";
import { uid } from "./buildItems.js";

const COL_MAP = {
  name: ["наименование", "название", "позиция", "name"],
  unit: ["ед", "ед.", "единица", "ед.изм", "unit"],
  qty: ["кол", "кол.", "количество", "кол-во", "qty"],
  price: ["цена", "price", "стоимость"],
  link: ["ссылка", "link", "url"],
  comment: ["пояснение", "комментарий", "comment", "примечание"],
  supplier: ["поставщик", "supplier", "магазин"],
  category: ["категория", "category", "раздел"],
};

function norm(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function findCol(headers, keys) {
  for (let i = 0; i < headers.length; i++) {
    const h = norm(headers[i]);
    if (keys.some((k) => h.includes(k))) return i;
  }
  return -1;
}

function cellStr(v) {
  if (v == null) return "";
  if (typeof v === "object" && v.h) return String(v.h);
  return String(v).trim();
}

/** Literal supplier cell text for identity. Do not trim/casefold. */
function cellRawStr(v) {
  if (v == null) return "";
  if (typeof v === "object" && !Array.isArray(v)) {
    if (v.v != null) return String(v.v);
    if (v.h != null) return String(v.h);
  }
  return String(v);
}

/** Сколько проблемных строк перечислять поимённо в ответе. */
const REPORT_DETAIL_LIMIT = 50;
/** Обрезка значения ячейки для отчёта — ответ не должен раздуваться. */
const VALUE_PREVIEW_LIMIT = 40;

function previewCellValue(v) {
  const s = v instanceof Date ? v.toISOString() : String(v ?? "");
  return s.length > VALUE_PREVIEW_LIMIT ? `${s.slice(0, VALUE_PREVIEW_LIMIT)}…` : s;
}

/**
 * Числовая ячейка: число, "1234,56" и "00123" читаются; дата, текст и прочее
 * помечаются как нечитаемые, а не превращаются молча в 0.
 *
 * @returns {{value:number, unreadable:boolean, raw:unknown}}
 */
function readNumericCell(row, colIndex) {
  if (colIndex < 0) return { value: 0, unreadable: false, raw: "" };
  const raw = row[colIndex];
  if (raw == null || String(raw).trim() === "") return { value: 0, unreadable: false, raw };
  const parsed = Number(String(raw).replace(",", "."));
  if (!Number.isFinite(parsed)) return { value: 0, unreadable: true, raw };
  return { value: parsed, unreadable: false, raw };
}

/**
 * @param {Buffer} buffer
 * @param {string} moduleName — имя модуля (лист или переданное)
 */
export function parseExcelBuffer(buffer, moduleName = "Импорт") {
  const wb = XLSX.read(buffer, { type: "buffer", cellStyles: true });
  const results = [];
  const errors = [];
  // Строки, у которых есть данные, но нет наименования: раньше они молча
  // терялись, а ответ содержал errors: [] и вид полного успеха.
  const skippedRows = [];
  // Ячейки, которые не удалось прочитать как число (дата/текст в колонке цены).
  const invalidValues = [];

  for (const sheetName of wb.SheetNames) {
    const sheet = wb.Sheets[sheetName];
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" });
    if (rows.length < 2) continue;

    let headerIdx = 0;
    for (let i = 0; i < Math.min(5, rows.length); i++) {
      const row = rows[i].map(cellStr);
      if (findCol(row, COL_MAP.name) >= 0) {
        headerIdx = i;
        break;
      }
    }

    const headers = rows[headerIdx].map(cellStr);
    const ci = {
      name: findCol(headers, COL_MAP.name),
      unit: findCol(headers, COL_MAP.unit),
      qty: findCol(headers, COL_MAP.qty),
      price: findCol(headers, COL_MAP.price),
      link: findCol(headers, COL_MAP.link),
      comment: findCol(headers, COL_MAP.comment),
      supplier: findCol(headers, COL_MAP.supplier),
      category: findCol(headers, COL_MAP.category),
    };

    if (ci.name < 0) {
      errors.push(`Лист «${sheetName}»: не найдена колонка наименования`);
      continue;
    }

    const mod = moduleName === "Импорт" ? sheetName : moduleName;

    for (let r = headerIdx + 1; r < rows.length; r++) {
      const row = rows[r];
      const name = cellStr(row[ci.name]);
      if (!name) {
        // Полностью пустая строка — обычный разделитель, это не потеря данных.
        if (row.some((cell) => cellStr(cell) !== "")) {
          skippedRows.push({ sheet: sheetName, row: r + 1, reason: "no_name" });
        }
        continue;
      }

      const qty = ci.qty >= 0 ? Number(String(row[ci.qty]).replace(",", ".")) || 0 : 0;
      const price = readNumericCell(row, ci.price);
      if (price.unreadable) {
        // Цена есть, но числом не является: ячейка-дата, «договорная», текст.
        // Раньше такая строка импортировалась с ценой 0 и без единого признака
        // проблемы — после обновления SheetJS дата-ячейка стала давать именно 0,
        // что выглядит как настоящая цена. Отчёт обязателен.
        invalidValues.push({
          sheet: sheetName,
          row: r + 1,
          column: "price",
          reason: "not_a_number",
          value: previewCellValue(price.raw),
        });
      }

      results.push({
        id: uid("m"),
        name,
        unit: ci.unit >= 0 ? cellStr(row[ci.unit]) || "шт." : "шт.",
        basePrice: price.value,
        defaultQty: 0,
        module: mod,
        modules: mod ? [mod] : [],
        category: ci.category >= 0 ? cellStr(row[ci.category]) || "Прочее" : "Прочее",
        subcategory: "",
        itemType: "material",
        supplier: ci.supplier >= 0 ? cellRawStr(row[ci.supplier]) : "",
        link: ci.link >= 0 ? cellStr(row[ci.link]) : "",
        linkAlt: "",
        photoUrl: "",
        imageUrl: "",
        vatRate: 0,
        vatIncluded: false,
        clientNote: ci.comment >= 0 ? cellStr(row[ci.comment]) : "",
        techNote: "",
        internalNote: "",
        status: "active",
        needsApproval: false,
        isConsumable: false,
        isSparePart: false,
        clientVisibleDefault: true,
        _sheet: sheetName,
        _row: r,
      });
    }
  }

  if (skippedRows.length) {
    errors.push(
      `Пропущено строк без наименования: ${skippedRows.length}` +
        ` (${skippedRows.slice(0, 5).map((s) => `${s.sheet}:${s.row}`).join(", ")}` +
        `${skippedRows.length > 5 ? ", …" : ""})`,
    );
  }
  if (invalidValues.length) {
    errors.push(
      `Строк с нечитаемой ценой: ${invalidValues.length} — импортированы с ценой 0` +
        ` (${invalidValues.slice(0, 5).map((s) => `${s.sheet}:${s.row}`).join(", ")}` +
        `${invalidValues.length > 5 ? ", …" : ""})`,
    );
  }
  return {
    materials: results,
    errors,
    count: results.length,
    // Списки обрезаются: счётчики точные, детализация ограничена, чтобы ответ
    // не рос линейно с числом плохих строк.
    skippedRows: skippedRows.slice(0, REPORT_DETAIL_LIMIT),
    skippedCount: skippedRows.length,
    invalidValues: invalidValues.slice(0, REPORT_DETAIL_LIMIT),
    invalidValueCount: invalidValues.length,
    reportTruncated:
      skippedRows.length > REPORT_DETAIL_LIMIT || invalidValues.length > REPORT_DETAIL_LIMIT,
  };
}

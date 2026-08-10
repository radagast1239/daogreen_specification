export function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Пробельные символы, которыми Excel «прикрывает» формулу в начале ячейки. */
const CSV_LEADING_WHITESPACE = new Set([" ", "\t", "\r", "\n"]);
const CSV_FORMULA_STARTERS = new Set(["=", "+", "-", "@"]);
/** Обычное отрицательное/дробное число — не формула, апостроф ему не нужен. */
const PLAIN_NUMBER = /^-?\d+([.,]\d+)?$/;

/**
 * Защита от formula injection при открытии CSV в Excel/LibreOffice.
 *
 * Значение, первый значащий символ которого = + - @, получает префикс-апостроф.
 * Ведущие tab/CR НЕ срезаются: именно они делают ячейку безопасной, и их
 * удаление превратило бы «\t=CMD()» обратно в активную формулу.
 *
 * Числа и числовые строки не трогаем, иначе цены уедут в текст.
 *
 * @param {unknown} value
 * @returns {unknown} исходное значение либо строка с префиксом
 */
export function neutralizeSpreadsheetFormulaCell(value) {
  if (typeof value !== "string" || !value) return value;
  let i = 0;
  while (i < value.length && CSV_LEADING_WHITESPACE.has(value[i])) i++;
  if (i >= value.length) return value;
  if (!CSV_FORMULA_STARTERS.has(value[i])) return value;
  if (PLAIN_NUMBER.test(value.trim())) return value;
  return "'" + value;
}

export function downloadCSV(filename, rows) {
  if (!rows.length) return;
  const headers = Object.keys(rows[0]);
  const esc = (v) => {
    const safe = neutralizeSpreadsheetFormulaCell(v);
    const s = safe == null ? "" : String(safe);
    return /[",;\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines = [headers.join(";")];
  for (const r of rows) lines.push(headers.map((h) => esc(r[h])).join(";"));
  const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  triggerDownload(blob, filename.endsWith(".csv") ? filename : filename + ".csv");
}

export function printPDF() {
  window.print();
}

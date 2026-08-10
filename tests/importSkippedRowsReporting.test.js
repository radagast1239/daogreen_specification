/**
 * Аудит нашёл «тихий частичный успех»: строка с данными, но без наименования,
 * молча выбрасывалась, а ответ содержал errors: [] и imported = N.
 *
 * Здесь проверяется, что такие строки теперь честно отражаются в ответе.
 * Полностью пустые строки — обычный разделитель и в отчёт не попадают.
 */
import { describe, it, expect } from "vitest";
import { parseExcelBuffer } from "../backend/src/services/excelImport.js";
import { HEADERS, validXlsx } from "./helpers/spreadsheetFixtures.js";

describe("отчёт о пропущенных строках", () => {
  it("строка с данными, но без наименования, попадает в отчёт", () => {
    const rows = [HEADERS];
    for (let i = 1; i <= 100; i++) {
      rows.push([`Валидный ${i}`, "шт.", 1, 100 + i, "П", "К", "", ""]);
      if (i === 50) rows.push(["", "шт.", "не-число", "не-число", "П", "К", "", ""]);
    }
    const r = parseExcelBuffer(validXlsx(rows), "SKIP");

    expect(r.count).toBe(100);
    expect(r.skippedCount).toBe(1);
    expect(r.skippedRows).toEqual([{ sheet: "Проточка", row: 52, reason: "no_name" }]);
    // Главное: молчаливого errors: [] больше нет.
    expect(r.errors.length).toBeGreaterThan(0);
    expect(r.errors.join(" ")).toContain("Пропущено строк без наименования: 1");
  });

  it("полностью пустые строки не считаются потерянными", () => {
    const rows = [
      HEADERS,
      [],
      ["Первый", "шт.", 1, 10, "", "", "", ""],
      [],
      ["", "", "", "", "", "", "", ""],
      ["Второй", "шт.", 2, 20, "", "", "", ""],
    ];
    const r = parseExcelBuffer(validXlsx(rows), "SKIP");
    expect(r.count).toBe(2);
    expect(r.skippedCount).toBe(0);
    expect(r.errors).toEqual([]);
  });

  it("нормальный файл не получает ложных предупреждений", () => {
    const r = parseExcelBuffer(validXlsx(), "SKIP");
    expect(r.count).toBe(3);
    expect(r.skippedCount).toBe(0);
    expect(r.errors).toEqual([]);
  });

  it("пропуски считаются по каждому листу", async () => {
    // два листа, в каждом по одной «безымянной» строке с данными
    const { createRequire } = await import("module");
    const path = (await import("path")).default;
    const { fileURLToPath } = await import("url");
    const req = createRequire(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "../backend/package.json"),
    );
    const X = req("xlsx");
    const mk = (label) => [
      HEADERS,
      [`${label} ок`, "шт.", 1, 5, "", "", "", ""],
      ["", "шт.", 1, 7, "", "", "", ""],
    ];
    const wb = X.utils.book_new();
    X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet(mk("A")), "Лист A");
    X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet(mk("B")), "Лист B");
    const r = parseExcelBuffer(X.write(wb, { type: "buffer", bookType: "xlsx" }), "SKIP");
    expect(r.count).toBe(2);
    expect(r.skippedCount).toBe(2);
    expect(r.skippedRows.map((s) => s.sheet)).toEqual(["Лист A", "Лист B"]);
  });
});

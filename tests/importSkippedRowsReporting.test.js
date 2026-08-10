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

describe("нечитаемая цена сообщается, а не импортируется молча нулём", () => {
  /**
   * Регрессия обновления SheetJS: 0.18.5 отдавал дата-ячейку как Excel-serial
   * (46037), 0.20.3 — как Date, и текущий маппер превращал её в 0. Цена 0
   * выглядит правдоподобно и утекала бы в каталог и суммы без предупреждения.
   */
  it("дата в колонке цены сообщается в errors и invalidValues", async () => {
    const { createRequire } = await import("module");
    const path = (await import("path")).default;
    const { fileURLToPath } = await import("url");
    const req = createRequire(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "../backend/package.json"),
    );
    const X = req("xlsx");
    const ws = X.utils.aoa_to_sheet([
      HEADERS,
      ["Насос", "шт.", 2, 15000, "Пост А", "Насосы", "", ""],
      ["Труба (цена как дата)", "м", 10, 1, "Пост Б", "Трубы", "", ""],
    ]);
    ws.D3 = { t: "d", v: new Date(Date.UTC(2026, 0, 15)) };
    const wb = X.utils.book_new();
    X.utils.book_append_sheet(wb, ws, "Прайс");
    const r = parseExcelBuffer(X.write(wb, { type: "buffer", bookType: "xlsx" }), "PRICE");

    expect(r.count).toBe(2);
    expect(r.invalidValueCount).toBe(1);
    expect(r.invalidValues[0]).toMatchObject({ sheet: "Прайс", row: 3, column: "price", reason: "not_a_number" });
    expect(r.errors.join(" ")).toContain("нечитаемой ценой");
    // Молчаливого успеха больше нет.
    expect(r.errors.length).toBeGreaterThan(0);
  });

  it("текстовая цена («договорная») тоже сообщается", () => {
    const r = parseExcelBuffer(
      validXlsx([HEADERS, ["Насос", "шт.", 1, "договорная", "", "", "", ""]]),
      "PRICE",
    );
    expect(r.count).toBe(1);
    expect(r.invalidValueCount).toBe(1);
    expect(r.materials[0].basePrice).toBe(0);
  });

  it("нормальные цены и пустая цена НЕ дают ложных предупреждений", () => {
    const r = parseExcelBuffer(
      validXlsx([
        HEADERS,
        ["Целое", "шт.", 1, 42, "", "", "", ""],
        ["Дробное", "шт.", 1, 1234.56, "", "", "", ""],
        ["Локаль", "шт.", 1, "1234,56", "", "", "", ""],
        ["SKU-строка", "шт.", 1, "00123", "", "", "", ""],
        ["Пустая цена", "шт.", 1, "", "", "", "", ""],
        ["Ноль", "шт.", 1, 0, "", "", "", ""],
      ]),
      "PRICE",
    );
    expect(r.count).toBe(6);
    expect(r.invalidValueCount).toBe(0);
    expect(r.errors).toEqual([]);
    expect(r.materials.map((m) => m.basePrice)).toEqual([42, 1234.56, 1234.56, 123, 0, 0]);
  });

  it("детализация отчёта ограничена, счётчики точные", () => {
    const rows = [HEADERS];
    for (let i = 0; i < 300; i++) rows.push(["", "шт.", 1, 10, "П", "К", "", "x"]);
    for (let i = 0; i < 300; i++) rows.push([`М${i}`, "шт.", 1, "не-число", "П", "К", "", ""]);
    const r = parseExcelBuffer(validXlsx(rows), "BOUND");
    expect(r.skippedCount).toBe(300);
    expect(r.invalidValueCount).toBe(300);
    expect(r.skippedRows.length).toBeLessThanOrEqual(50);
    expect(r.invalidValues.length).toBeLessThanOrEqual(50);
    expect(r.reportTruncated).toBe(true);
    const size = JSON.stringify({ errors: r.errors, skippedRows: r.skippedRows, invalidValues: r.invalidValues }).length;
    expect(size).toBeLessThan(20000);
  });

  it("значение в отчёте обрезается и не тянет за собой всю ячейку", () => {
    const r = parseExcelBuffer(
      validXlsx([HEADERS, ["М", "шт.", 1, "ц".repeat(5000), "", "", "", ""]]),
      "BOUND",
    );
    expect(r.invalidValueCount).toBe(1);
    expect(r.invalidValues[0].value.length).toBeLessThanOrEqual(41);
  });
});

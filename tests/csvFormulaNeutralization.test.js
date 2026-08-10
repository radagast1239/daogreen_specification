/**
 * Formula injection на границе CSV-экспорта.
 *
 * Импортёр хранит значения как есть (это не меняется), но CSV, открытый
 * в Excel/LibreOffice, выполняет ячейку, начинающуюся с = + - @.
 * Нейтрализация выполняется именно на экспорте.
 */
import { describe, it, expect } from "vitest";
import { neutralizeSpreadsheetFormulaCell } from "../src/lib/exportDownload.js";

const TAB = String.fromCharCode(9);
const CR = String.fromCharCode(13);
const LF = String.fromCharCode(10);

describe("neutralizeSpreadsheetFormulaCell", () => {
  it("экранирует классические payload-ы", () => {
    for (const v of [
      '=CMD("calc")|',
      "=1+1",
      "+SUM(1+1)",
      "-1+1",
      "@SUM(A1)",
      '=HYPERLINK("http://attacker.example","x")',
      '=WEBSERVICE("http://attacker.example")',
    ]) {
      expect(neutralizeSpreadsheetFormulaCell(v), v).toBe("'" + v);
    }
  });

  it("защитные tab/CR не срезаются и не реактивируют формулу", () => {
    // Ведущий tab/CR сам по себе делает ячейку безопасной; если его удалить,
    // строка снова начнётся с '=' — поэтому префикс добавляется, а символ остаётся.
    for (const prefix of [TAB, CR, LF, " "]) {
      const v = prefix + '=CMD("calc")';
      const out = neutralizeSpreadsheetFormulaCell(v);
      expect(out).toBe("'" + v);
      expect(out.startsWith("'")).toBe(true);
      expect(out).toContain(prefix + "=");
    }
  });

  it("обычные значения не меняются", () => {
    for (const v of [
      "Насос циркуляционный",
      "шт.",
      "https://example.com/x",
      "Труба ПВХ 50мм",
      "",
    ]) {
      expect(neutralizeSpreadsheetFormulaCell(v)).toBe(v);
    }
  });

  it("числа и числовые строки не превращаются в текст", () => {
    expect(neutralizeSpreadsheetFormulaCell(-5)).toBe(-5);
    expect(neutralizeSpreadsheetFormulaCell(1234.56)).toBe(1234.56);
    expect(neutralizeSpreadsheetFormulaCell("-5")).toBe("-5");
    expect(neutralizeSpreadsheetFormulaCell("-1234.56")).toBe("-1234.56");
    expect(neutralizeSpreadsheetFormulaCell("-1234,56")).toBe("-1234,56");
  });

  it("не трогает null/undefined/объекты", () => {
    expect(neutralizeSpreadsheetFormulaCell(null)).toBe(null);
    expect(neutralizeSpreadsheetFormulaCell(undefined)).toBe(undefined);
    expect(neutralizeSpreadsheetFormulaCell(true)).toBe(true);
  });

  it("идемпотентна: повторный экспорт не накапливает апострофы", () => {
    const once = neutralizeSpreadsheetFormulaCell("=1+1");
    expect(neutralizeSpreadsheetFormulaCell(once)).toBe(once);
  });
});

describe("XLSX export не регрессирует", () => {
  it("aoa_to_sheet по-прежнему пишет строковую ячейку, а не формулу", async () => {
    const { createRequire } = await import("module");
    const { fileURLToPath } = await import("url");
    const path = (await import("path")).default;
    const require = createRequire(
      path.join(path.dirname(fileURLToPath(import.meta.url)), "../backend/package.json"),
    );
    const XLSX = require("xlsx");
    const ws = XLSX.utils.aoa_to_sheet([["Наименование"], ['=CMD("calc")|'], ["+SUM(1+1)"]]);
    // t:"s" — строка. Excel не вычисляет строковые ячейки, поэтому
    // значения в .xlsx намеренно не экранируются апострофом.
    expect(ws.A2.t).toBe("s");
    expect(ws.A2.v).toBe('=CMD("calc")|');
    expect(ws.A2.f).toBeUndefined();
    expect(ws.A3.t).toBe("s");
    expect(ws.A3.f).toBeUndefined();
  });
});

/**
 * M0.5: единицы измерения из реального каталога не должны попадать
 * в англоязычные документы по-русски.
 *
 * Инварианты:
 *   1. RU-вывод для каждой существующей единицы остаётся байт в байт прежним —
 *      документы существующих российских проектов не меняются.
 *   2. EN-вывод не содержит кириллицы.
 *   3. Английские обозначения совпадают с уже согласованными переводчиками
 *      значениями material_translations.unit (шт.→pcs, м.п.→lm, компл.→set,
 *      упаковка→pack).
 *   4. Сохранённые единицы и количества не меняются.
 */
import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { clientI18nKeys, tUnit } from "../shared/clientI18n.js";
import { buildMergedPdfTableBody, buildShortPdfTableBody } from "../src/lib/clientPdfExport.js";
import { buildClientWorkbook } from "../src/lib/clientExcelExport.js";
import { PURCHASE_STATUSES } from "../src/data/modules.js";

/**
 * Снято с WAL-safe копии production DB (SHA bd89d35, 2026-08-11):
 * materials + project_items. `ruDisplay` — вывод tUnit("ru", …) на bd89d35 ДО
 * этого изменения; он обязан остаться прежним.
 *
 * Единственная единица, чей RU-вывод отличается от сохранённой строки, — «шт»:
 * она уже была в STANDARD_UNIT_MAP и нормализовалась в «шт.» до M0.5.
 */
const PRODUCTION_UNITS = Object.freeze([
  { ru: "шт.", ruDisplay: "шт.", en: "pcs", materials: 160, items: 735 },
  { ru: "шт", ruDisplay: "шт.", en: "pcs", materials: 0, items: 163 },
  { ru: "м.п.", ruDisplay: "м.п.", en: "lm", materials: 9, items: 93 },
  { ru: "м.п", ruDisplay: "м.п", en: "lm", materials: 1, items: 0 },
  { ru: "компл.", ruDisplay: "компл.", en: "set", materials: 3, items: 13 },
  { ru: "комплект", ruDisplay: "комплект", en: "set", materials: 2, items: 11 },
  { ru: "упаковка", ruDisplay: "упаковка", en: "pack", materials: 1, items: 5 },
  { ru: "м", ruDisplay: "м", en: "m", materials: 1, items: 24 },
  { ru: "кг", ruDisplay: "кг", en: "kg", materials: 1, items: 5 },
  { ru: "услуга", ruDisplay: "услуга", en: "service", materials: 1, items: 0 },
]);

/** settings.refUnits — то, что администратор может выбрать в справочнике. */
const REFERENCE_UNITS = Object.freeze([
  "шт.", "м", "м²", "м³", "кг", "л", "компл.", "уп.", "м.п.", "услуга",
]);

/** Вывод tUnit("ru", …) на bd89d35 для справочных единиц. */
const REFERENCE_UNITS_RU_DISPLAY = Object.freeze({
  "шт.": "шт.", м: "м", "м²": "м²", "м³": "м³", кг: "кг", л: "л",
  "компл.": "компл.", "уп.": "уп.", "м.п.": "м.п.", услуга: "услуга",
});

const CYRILLIC = /[А-Яа-яЁё]/;

const englishProject = {
  id: "p_en",
  name: "Foreign farm",
  client: "Client",
  currency: "AED",
  manualParams: { clientLanguage: "en" },
};
const russianProject = {
  id: "p_ru",
  name: "Ферма",
  client: "Клиент",
  currency: "₽",
  manualParams: { clientLanguage: "ru" },
};

function itemWithUnit(unit, overrides = {}) {
  return {
    id: `it_${unit}`,
    materialId: `m_${unit}`,
    name: "Труба ПП д25",
    unit,
    qty: 86,
    price: 100,
    supplier: "Лемана про",
    clientSection: "irrigation",
    responsible: "plumber",
    itemRole: "purchase",
    itemType: "material",
    category: "Полив — подача раствора",
    status: "not_bought",
    includedInProject: true,
    visibleToClient: true,
    approved: true,
    ...overrides,
  };
}

describe("unit localization coverage for the existing catalogue", () => {
  it("keeps RU/EN dictionaries in parity", () => {
    expect(clientI18nKeys("ru")).toEqual(clientI18nKeys("en"));
  });

  it("leaves every RU unit rendering exactly as it was before M0.5", () => {
    for (const { ru, ruDisplay } of PRODUCTION_UNITS) {
      expect(tUnit("ru", ru), `RU rendering of ${JSON.stringify(ru)}`).toBe(ruDisplay);
    }
    for (const ru of REFERENCE_UNITS) {
      expect(tUnit("ru", ru), `RU rendering of ${JSON.stringify(ru)}`)
        .toBe(REFERENCE_UNITS_RU_DISPLAY[ru]);
    }
  });

  it("adds no new RU normalisation: only «шт» was already normalised", () => {
    const normalised = PRODUCTION_UNITS.filter((u) => u.ruDisplay !== u.ru).map((u) => u.ru);
    expect(normalised).toEqual(["шт"]);
  });

  it("renders every production unit in English without Cyrillic", () => {
    for (const { ru, en } of PRODUCTION_UNITS) {
      const rendered = tUnit("en", ru);
      expect(rendered, `EN rendering of ${JSON.stringify(ru)}`).toBe(en);
      expect(CYRILLIC.test(rendered), `Cyrillic leaked for ${JSON.stringify(ru)}`).toBe(false);
    }
  });

  it("covers every unit offered by the settings reference list", () => {
    const unmapped = REFERENCE_UNITS.filter((u) => CYRILLIC.test(tUnit("en", u)));
    expect(unmapped).toEqual([]);
  });

  it("is case- and whitespace-tolerant like before", () => {
    expect(tUnit("en", " М.П. ")).toBe("lm");
    expect(tUnit("en", "Компл.")).toBe("set");
  });

  it("still passes unknown units through unchanged", () => {
    expect(tUnit("en", "ящик")).toBe("ящик");
    expect(tUnit("ru", "ящик")).toBe("ящик");
    expect(tUnit("en", "")).toBe("");
    expect(tUnit("en", null)).toBe("");
  });
});

describe("unit localization in generated documents", () => {
  const linear = itemWithUnit("м.п.");
  const kit = itemWithUnit("компл.", { id: "it_kit", qty: 2, name: "Аптечка" });

  it("uses English units in the short PDF table and keeps qty unchanged", () => {
    const [enRow] = buildShortPdfTableBody([linear], englishProject, "en");
    const [ruRow] = buildShortPdfTableBody([linear], russianProject, "ru");

    expect(enRow[3]).toBe("lm");
    expect(ruRow[3]).toBe("м.п.");
    expect(enRow[2]).toBe(ruRow[2]); // qty cell identical in both languages
  });

  it("uses English units in the merged PDF table", () => {
    const [enRow] = buildMergedPdfTableBody([kit], englishProject, { compact: true, language: "en" });
    const [ruRow] = buildMergedPdfTableBody([kit], russianProject, { compact: true, language: "ru" });

    expect(enRow[4]).toBe("set");
    expect(ruRow[4]).toBe("компл.");
    expect(enRow[3]).toBe(ruRow[3]); // qty cell identical
  });

  it("uses English units in the client Excel workbook", () => {
    const workbook = buildClientWorkbook(englishProject, [linear, kit], {
      purchaseStatuses: PURCHASE_STATUSES,
    });
    const rows = XLSX.utils.sheet_to_json(workbook.Sheets["04 By section"], { defval: "" });
    const units = rows.map((r) => r.Unit);

    expect(units).toContain("lm");
    expect(units).toContain("set");
    for (const unit of units) {
      expect(CYRILLIC.test(String(unit)), `Excel unit ${unit}`).toBe(false);
    }
  });

  it("does not change the persisted unit strings on the items themselves", () => {
    buildShortPdfTableBody([linear, kit], englishProject, "en");
    buildClientWorkbook(englishProject, [linear, kit], { purchaseStatuses: PURCHASE_STATUSES });

    expect(linear.unit).toBe("м.п.");
    expect(kit.unit).toBe("компл.");
    expect(linear.qty).toBe(86);
    expect(kit.qty).toBe(2);
  });
});

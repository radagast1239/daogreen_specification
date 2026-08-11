import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  freezeItemDisplayFields,
  isMaterialTranslationStale,
  materialSourcePayloadFromMaterial,
  resolveItemDisplayFields,
} from "../shared/materialTranslations.js";

/**
 * Тот же хэш, что считает backend/src/services/materialTranslationService.js:
 *   createHash("sha256").update(String(value || ""), "utf8").digest("hex")
 * Дублируется здесь, чтобы тест не тянул за собой подключение к БД.
 */
const sha256Utf8 = (value) => createHash("sha256").update(String(value || ""), "utf8").digest("hex");
const sourceHashOf = (material) => sha256Utf8(materialSourcePayloadFromMaterial(material));

/** Каталожный материал в том виде, в каком его отдаёт rowToMaterial(). */
function ruMaterial(overrides = {}) {
  return {
    id: "m_sewer_50_1000",
    name: "Труба канализационная д50, L=1000 мм, серая",
    clientNote: "",
    unit: "шт.",
    category: "Дренаж и слив",
    subcategory: "",
    ...overrides,
  };
}

function translationFor(material, overrides = {}) {
  return {
    materialId: material.id,
    locale: "en",
    name: "Sewer pipe Ø50, L=1000 mm, grey",
    description: "",
    unit: "pcs",
    category: "Drainage and discharge",
    subcategory: "",
    translationStatus: "translated",
    sourceHash: sourceHashOf(material),
    translatorNote: "",
    ...overrides,
  };
}

function itemFor(material, overrides = {}) {
  return {
    id: "it_1",
    materialId: material.id,
    name: material.name,
    unit: material.unit,
    category: material.category,
    clientNote: material.clientNote,
    qty: 4,
    price: 100,
    ...overrides,
  };
}

describe("material translation source hash contract", () => {
  it("keeps a freshly written translation non-stale and renders EN", () => {
    const material = ruMaterial();
    const translation = translationFor(material);

    expect(isMaterialTranslationStale(material, translation, sha256Utf8)).toBe(false);

    const frozen = freezeItemDisplayFields(itemFor(material), {
      language: "en",
      translation,
      material,
      sourceHashFn: sha256Utf8,
    });
    expect(frozen.displayName).toBe("Sewer pipe Ø50, L=1000 mm, grey");
    expect(frozen.displayUnit).toBe("pcs");
    expect(frozen.translationStatus).toBe("translated");
  });

  it("marks the translation stale when any hashed RU source field changes", () => {
    const original = ruMaterial();
    const translation = translationFor(original);

    const edits = [
      ["name", { name: "Труба канализационная д50, L=1000 мм, чёрная" }],
      ["description", { clientNote: "Новое описание" }],
      ["unit", { unit: "м.п." }],
      ["category", { category: "Полив — подача раствора" }],
      ["subcategory", { subcategory: "Магистраль слива" }],
    ];

    for (const [label, patch] of edits) {
      const edited = ruMaterial(patch);
      expect(isMaterialTranslationStale(edited, translation, sha256Utf8), label).toBe(true);
    }
  });

  it("falls back to the RU name when the translation is stale", () => {
    const original = ruMaterial();
    const translation = translationFor(original);
    const edited = ruMaterial({ name: "Труба канализационная д50, L=1000 мм, чёрная" });

    const frozen = freezeItemDisplayFields(itemFor(edited, { name: edited.name }), {
      language: "en",
      translation,
      material: edited,
      sourceHashFn: sha256Utf8,
    });

    expect(frozen.displayName).toBe("Труба канализационная д50, L=1000 мм, чёрная");
    expect(frozen.translationStatus).toBe("fallback_original");
  });

  it("falls back to the RU name when the EN name is blank", () => {
    const material = ruMaterial();
    const translation = translationFor(material, {
      name: "",
      unit: "",
      category: "",
      translationStatus: "fallback_original",
    });

    const frozen = freezeItemDisplayFields(itemFor(material), {
      language: "en",
      translation,
      material,
      sourceHashFn: sha256Utf8,
    });

    expect(frozen.displayName).toBe(material.name);
    expect(frozen.translationStatus).toBe("fallback_original");
  });

  it("renders needs_review translations but keeps the status visible", () => {
    const material = ruMaterial({
      id: "m_r1oVb3LqhT",
      name: "Аптечка",
      unit: "комплект",
      category: "Инструмент и инвентарь",
    });
    const translation = translationFor(material, {
      name: "Plant protection kit (farm pharmacy)",
      unit: "set",
      category: "Tools and equipment",
      translationStatus: "needs_review",
    });

    const frozen = freezeItemDisplayFields(itemFor(material), {
      language: "en",
      translation,
      material,
      sourceHashFn: sha256Utf8,
    });

    expect(frozen.displayName).toBe("Plant protection kit (farm pharmacy)");
    expect(frozen.translationStatus).toBe("needs_review");
  });
});

describe("English-first material contract (foreign catalogue prerequisite)", () => {
  /**
   * Материал, у которого canonical materials.name уже английский, а translation-строка
   * повторяет то же значение. Пользователь вводит название один раз.
   * Проверяет вариант A из M0 §28 — БЕЗ market_scope / catalog_scope.
   */
  const enFirst = {
    id: "m_ppr_pn20_25",
    name: "PPR Pipe PN20 25 mm",
    clientNote: "",
    unit: "м.п.",
    category: "Полив — подача раствора",
    subcategory: "",
  };
  const enTranslation = {
    materialId: enFirst.id,
    locale: "en",
    name: "PPR Pipe PN20 25 mm",
    description: "",
    unit: "lm",
    category: "Irrigation — nutrient supply",
    subcategory: "",
    translationStatus: "translated",
    sourceHash: sourceHashOf(enFirst),
    translatorNote: "",
  };
  const enItem = {
    id: "it_en_first",
    materialId: enFirst.id,
    name: enFirst.name,
    unit: enFirst.unit,
    category: enFirst.category,
    clientNote: "",
    qty: 12,
    price: 10,
  };

  it("is not stale when name and translation carry the same English value", () => {
    expect(isMaterialTranslationStale(enFirst, enTranslation, sha256Utf8)).toBe(false);
  });

  it("publishes the English name for an EN project", () => {
    const frozen = freezeItemDisplayFields(enItem, {
      language: "en",
      translation: enTranslation,
      material: enFirst,
      sourceHashFn: sha256Utf8,
    });
    expect(frozen.displayName).toBe("PPR Pipe PN20 25 mm");
    expect(frozen.displayUnit).toBe("lm");
    expect(resolveItemDisplayFields(frozen, { language: "en" }).displayName)
      .toBe("PPR Pipe PN20 25 mm");
  });

  it("publishes the same canonical name for a RU project", () => {
    const frozen = freezeItemDisplayFields(enItem, {
      language: "ru",
      translation: enTranslation,
      material: enFirst,
      sourceHashFn: sha256Utf8,
    });
    expect(frozen.displayName).toBe("PPR Pipe PN20 25 mm");
    expect(frozen.translationStatus).toBe("original_ru");
    expect(resolveItemDisplayFields(frozen, { language: "ru" }).displayName)
      .toBe("PPR Pipe PN20 25 mm");
  });

  it("keeps qty and price untouched by language resolution", () => {
    for (const language of ["ru", "en"]) {
      const frozen = freezeItemDisplayFields(enItem, {
        language,
        translation: enTranslation,
        material: enFirst,
        sourceHashFn: sha256Utf8,
      });
      expect(frozen.qty).toBe(12);
      expect(frozen.price).toBe(10);
    }
  });
});

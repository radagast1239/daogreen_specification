import {
  MARKET_SCOPE_DOMESTIC,
  MARKET_SCOPE_FOREIGN,
  isValidMarketScope,
  materialCatalogScope,
} from "../../shared/marketScope.js";

/** Admin-only catalogue labels. Internal values stay domestic/foreign. */
export const CATALOG_SCOPE_LABELS = {
  [MARKET_SCOPE_DOMESTIC]: "Россия",
  [MARKET_SCOPE_FOREIGN]: "За рубежом",
};

export const CATALOG_SCOPE_FILTERS = [
  { id: "all", label: "Все" },
  { id: MARKET_SCOPE_DOMESTIC, label: CATALOG_SCOPE_LABELS[MARKET_SCOPE_DOMESTIC] },
  { id: MARKET_SCOPE_FOREIGN, label: CATALOG_SCOPE_LABELS[MARKET_SCOPE_FOREIGN] },
];

export const CATALOG_SCOPE_OPTIONS = CATALOG_SCOPE_FILTERS.filter((f) => f.id !== "all");

/** Literal supplier string. Never a suppliers-table row (M3 §13). */
export const FOREIGN_DEFAULT_SUPPLIER = "Local supplier";

export function catalogScopeLabel(scope) {
  return CATALOG_SCOPE_LABELS[materialCatalogScope({ catalogScope: scope })];
}

export function materialScopeLabel(material) {
  return CATALOG_SCOPE_LABELS[materialCatalogScope(material)];
}

/** "all" and any unknown id mean "do not filter". */
export function matchesCatalogScopeFilter(material, filterId) {
  if (!isValidMarketScope(filterId)) return true;
  return materialCatalogScope(material) === filterId;
}

/**
 * English-first applies to NEW foreign materials and to materials that were
 * already foreign when the editor opened.
 *
 * A legacy domestic record being flipped to foreign keeps the separate RU/EN
 * workflow: its canonical RU name must not be pushed into the EN translation
 * (M3 §8).
 */
export function isEnglishFirstMaterial(editing) {
  if (materialCatalogScope(editing) !== MARKET_SCOPE_FOREIGN) return false;
  if (!editing?.id) return true;
  return materialCatalogScope({ catalogScope: editing.originalCatalogScope }) === MARKET_SCOPE_FOREIGN
    && isValidMarketScope(editing.originalCatalogScope);
}

/**
 * Selecting a catalogue in the editor. Supplier defaulting is limited to the
 * NEW-material creation context and never overwrites an entered supplier.
 */
export function applyCatalogScopeSelection(editing, nextScope) {
  const scope = materialCatalogScope({ catalogScope: nextScope });
  const next = { ...editing, catalogScope: scope };
  const isNew = !editing?.id;
  const supplierEmpty = !String(editing?.supplier || "").trim();
  if (isNew && scope === MARKET_SCOPE_FOREIGN && supplierEmpty) {
    next.supplier = FOREIGN_DEFAULT_SUPPLIER;
  }
  return next;
}

/** Editor draft for an existing material; remembers the persisted scope. */
export function toMaterialEditDraft(material) {
  const scope = materialCatalogScope(material);
  return { ...material, catalogScope: scope, originalCatalogScope: scope };
}

function trimmed(value) {
  return String(value || "").trim();
}

/**
 * Single source of truth for what a material save sends.
 *
 * Returns the material payload plus the EN translation body (or null when the
 * existing "only upsert if the admin typed something" rule applies).
 */
export function buildMaterialSavePayload(editing) {
  const englishFirst = isEnglishFirstMaterial(editing);
  const { originalCatalogScope: _ignored, ...rest } = editing || {};
  const payload = { ...rest, catalogScope: materialCatalogScope(rest) };

  if (!englishFirst) {
    const hasTranslationInput =
      rest.nameEn || rest.descriptionEn || rest.unitEn || rest.translationStatus;
    return {
      englishFirst,
      payload,
      translation: hasTranslationInput
        ? {
            locale: "en",
            name: rest.nameEn || "",
            description: rest.descriptionEn || "",
            unit: rest.unitEn || "",
            translationStatus: rest.translationStatus || "translated",
            translatorNote: rest.translatorNote || "",
          }
        : null,
    };
  }

  // English-first: the primary name/description are already English, so the EN
  // translation mirrors them. sourceHash is left to the server, which derives it
  // from the material row saved immediately before this upsert (M3 §19).
  const name = trimmed(rest.name);
  const description = trimmed(rest.clientNote);
  return {
    englishFirst,
    payload: { ...payload, nameEn: name, descriptionEn: description, translationStatus: "translated" },
    translation: {
      locale: "en",
      name,
      description,
      unit: trimmed(rest.unitEn),
      translationStatus: "translated",
      translatorNote: rest.translatorNote || "",
    },
  };
}

/**
 * The server rejected the catalogue change, so the whole material row was left
 * untouched. Drop the optimistic choice back to the stored scope so the editor
 * cannot sit in a state the database never accepted (M3 §28).
 */
export function reconcileDraftAfterScopeConflict(editing) {
  if (!editing) return editing;
  return {
    ...editing,
    catalogScope: materialCatalogScope({ catalogScope: editing.originalCatalogScope }),
  };
}

export const CATALOG_SCOPE_ERROR_MESSAGES = {
  FOREIGN_MATERIAL_CANONICAL_CATALOG_CONFLICT:
    "Материал используется в общем каталоге модулей и пока не может быть переведён в каталог «За рубежом».",
  MATERIAL_MERGE_SCOPE_CONFLICT:
    "Нельзя объединить материалы из разных каталогов: «Россия» и «За рубежом».",
  MATERIAL_NOT_AVAILABLE_FOR_PROJECT_MARKET:
    "Материал из каталога «За рубежом» недоступен для проекта с рынком «Россия».",
};

export function catalogScopeErrorMessage(error) {
  return CATALOG_SCOPE_ERROR_MESSAGES[error?.code] || "";
}

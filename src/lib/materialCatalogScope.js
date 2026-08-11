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

/** Selecting a catalogue in the editor. */
export function applyCatalogScopeSelection(editing, nextScope) {
  return { ...editing, catalogScope: materialCatalogScope({ catalogScope: nextScope }) };
}

/** Editor draft for an existing material; remembers the persisted scope. */
export function toMaterialEditDraft(material) {
  const scope = materialCatalogScope(material);
  return { ...material, catalogScope: scope, originalCatalogScope: scope };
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

import {
  MARKET_SCOPE_DOMESTIC,
  MARKET_SCOPE_FOREIGN,
  isValidMarketScope,
  isMaterialAvailableForProject,
  materialCatalogScope,
  projectMarketScope,
} from "../../shared/marketScope.js";

/** Admin-only market labels. Internal values stay domestic/foreign. */
export const PROJECT_MARKET_LABELS = {
  [MARKET_SCOPE_DOMESTIC]: "Россия",
  [MARKET_SCOPE_FOREIGN]: "За рубежом",
};

export const PROJECT_MARKET_OPTIONS = [
  { id: MARKET_SCOPE_DOMESTIC, label: PROJECT_MARKET_LABELS[MARKET_SCOPE_DOMESTIC] },
  { id: MARKET_SCOPE_FOREIGN, label: PROJECT_MARKET_LABELS[MARKET_SCOPE_FOREIGN] },
];

export const PROJECT_MARKET_HINT =
  "Россия — только российский каталог. За рубежом — российский и зарубежный каталоги.";

export function projectMarketLabel(project) {
  return PROJECT_MARKET_LABELS[projectMarketScope(project)];
}

export function normalizeProjectMarket(value) {
  return isValidMarketScope(value) ? value : MARKET_SCOPE_DOMESTIC;
}

/**
 * Candidate catalogue for a project that has not been persisted yet.
 *
 * This is intentionally frontend-only UX scoping. Once a project has an id,
 * the M2 project-scoped endpoint remains authoritative. The shared M1 helper
 * supplies the canonical domestic/foreign semantics, including domestic
 * defaults for malformed project scope and legacy materials with no scope.
 */
export function filterMaterialsForDraftMarket(materials, marketScope) {
  const draftProject = { marketScope: normalizeProjectMarket(marketScope) };
  return (Array.isArray(materials) ? materials : [])
    .filter((material) => isMaterialAvailableForProject(material, draftProject));
}

/**
 * Existing foreign-linked rows in a project.
 *
 * A row only counts when its material is actually resolvable and actually
 * foreign. An item whose material is missing or deleted is unknown, not
 * foreign — normalisation would otherwise read a missing row as domestic and,
 * worse, a bad lookup could inflate the warning the admin is asked to act on.
 */
export function foreignLinkedItems(items = [], materials = []) {
  const byId = new Map((materials || []).map((m) => [String(m.id), m]));
  return (items || []).filter((item) => {
    const materialId = String(item?.materialId || "");
    if (!materialId) return false;
    const material = byId.get(materialId);
    if (!material) return false;
    return materialCatalogScope(material) === MARKET_SCOPE_FOREIGN;
  });
}

export function countForeignLinkedItems(items, materials) {
  return foreignLinkedItems(items, materials).length;
}

/** Plural-correct Russian count for the switch warning. */
export function foreignItemsWarning(count) {
  if (!count) return "";
  const mod10 = count % 10;
  const mod100 = count % 100;
  let noun = "зарубежных позиций";
  if (mod10 === 1 && mod100 !== 11) noun = "зарубежная позиция";
  else if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) noun = "зарубежные позиции";
  return `В проекте ${count} ${noun}. Они останутся в проекте, но новые зарубежные материалы добавить будет нельзя.`;
}

/**
 * Switching to «Россия» is only a confirmation-worthy decision when the project
 * actually holds foreign rows that will become unaddable.
 */
export function requiresForeignSwitchConfirmation(nextScope, foreignCount) {
  return nextScope === MARKET_SCOPE_DOMESTIC && Number(foreignCount) > 0;
}

export const PROJECT_MARKET_ERROR_MESSAGES = {
  MATERIAL_NOT_AVAILABLE_FOR_PROJECT_MARKET:
    "Этот материал недоступен для проекта с рынком «Россия». Смените рынок проекта на «За рубежом» или выберите материал из российского каталога.",
};

/** Known market conflicts get a readable message; everything else falls through. */
export function projectMarketErrorMessage(error) {
  return PROJECT_MARKET_ERROR_MESSAGES[error?.code] || "";
}

/**
 * Run a user-triggered project mutation without leaking a rejected promise to
 * React's event loop. Market conflicts additionally refresh server authority
 * so stale picker candidates disappear; unrelated failures retain their
 * existing message and do not cause an availability refetch.
 */
export async function runProjectMarketMutation({
  mutate,
  refreshAuthority,
  showError,
  fallbackMessage = "Не удалось выполнить действие",
  // Extra readable messages by error code for callers with their own conflicts.
  // Deliberately does not trigger an availability refetch: only a market
  // conflict means the picker's candidates went stale.
  extraMessages = null,
  // Codes intentionally handled by the caller's UI (for example a factual
  // confirmation dialog). They are returned without a duplicate toast.
  handledCodes = [],
}) {
  try {
    return { ok: true, value: await mutate() };
  } catch (error) {
    const friendly = projectMarketErrorMessage(error);
    if (handledCodes.includes(error?.code)) {
      return { ok: false, error };
    }
    const extra = (!friendly && extraMessages) ? extraMessages[error?.code] || "" : "";
    if (extra) {
      showError?.(extra);
      return { ok: false, error };
    }
    if (friendly && refreshAuthority) {
      try {
        await refreshAuthority();
      } catch {
        /* keep the original actionable market error */
      }
    }
    showError?.(friendly || error?.message || fallbackMessage);
    return { ok: false, error };
  }
}

export { MARKET_SCOPE_DOMESTIC, MARKET_SCOPE_FOREIGN };

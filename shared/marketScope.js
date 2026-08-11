export const MARKET_SCOPE_DOMESTIC = "domestic";
export const MARKET_SCOPE_FOREIGN = "foreign";

export function isValidMarketScope(value) {
  return value === MARKET_SCOPE_DOMESTIC || value === MARKET_SCOPE_FOREIGN;
}

export function normalizeMarketScope(value) {
  return value === MARKET_SCOPE_FOREIGN
    ? MARKET_SCOPE_FOREIGN
    : MARKET_SCOPE_DOMESTIC;
}

export function projectMarketScope(project) {
  return normalizeMarketScope(
    project?.marketScope
    ?? project?.market_scope
    ?? project?.manualParams?.marketScope,
  );
}

export function materialCatalogScope(material) {
  return normalizeMarketScope(
    material?.catalogScope
    ?? material?.catalog_scope,
  );
}

export function allowedCatalogScopes(project) {
  return projectMarketScope(project) === MARKET_SCOPE_FOREIGN
    ? [MARKET_SCOPE_DOMESTIC, MARKET_SCOPE_FOREIGN]
    : [MARKET_SCOPE_DOMESTIC];
}

export function isMaterialAvailableForProject(material, project) {
  return allowedCatalogScopes(project).includes(materialCatalogScope(material));
}

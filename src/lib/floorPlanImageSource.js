function cleanSource(value) {
  const source = typeof value === "string" ? value.trim() : "";
  return source && !/[\u0000-\u001f\u007f]/.test(source) ? source : "";
}

function isScopedAccessUrl(value) {
  const source = cleanSource(value);
  return source.startsWith("/api/") && !source.includes("\\") && !source.split(/[?#]/, 1)[0].split("/").includes("..");
}

function isSafeLocalAdminMediaUrl(value) {
  const source = cleanSource(value);
  if (!source.startsWith("/") || source.startsWith("//") || source.includes("\\")) return false;
  return !source.split(/[?#]/, 1)[0].split("/").includes("..");
}

/**
 * Published images are scoped-route-only by default. Legacy project media is
 * available solely to authenticated editor call-sites through an explicit prop.
 */
export function resolveFloorPlanImageSource(image, {
  allowAuthenticatedLegacyUrl = false,
} = {}) {
  if (isScopedAccessUrl(image?.accessUrl)) return cleanSource(image.accessUrl);
  if (allowAuthenticatedLegacyUrl && isSafeLocalAdminMediaUrl(image?.url)) {
    return cleanSource(image.url);
  }
  return "";
}

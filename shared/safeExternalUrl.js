/**
 * Shared safe external URL gate for supplier sites (admin write + client render).
 * Allowed: http: and https: only.
 */

const ALLOWED = new Set(["http:", "https:"]);

export function normalizeSafeExternalUrl(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return "";
  }
  if (!ALLOWED.has(parsed.protocol)) return "";
  return parsed.href;
}

export function isSafeExternalUrl(value) {
  return !!normalizeSafeExternalUrl(value);
}

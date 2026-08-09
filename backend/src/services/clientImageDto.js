const MIME_BY_EXTENSION = Object.freeze({
  ".avif": "image/avif",
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".webp": "image/webp",
});

const SAFE_MIME_TYPES = new Set(Object.values(MIME_BY_EXTENSION));

/** Route-safe, opaque image identity. Allows legacy unicode ids, never path syntax. */
export function isSafeClientImageId(value) {
  const id = String(value || "").trim();
  return !!id
    && id.length <= 256
    && !id.includes("..")
    && !/[\\/\u0000-\u001f\u007f]/.test(id);
}

export function normalizeClientImageMimeType(entry = {}) {
  const explicit = String(entry?.mimeType || "")
    .split(";", 1)[0]
    .trim()
    .toLowerCase();
  if (SAFE_MIME_TYPES.has(explicit)) return explicit;

  // Storage fields are inspected only server-side and are never copied to the DTO.
  for (const value of [entry?.url, entry?.assetPath, entry?.filename]) {
    const pathname = String(value || "").split(/[?#]/, 1)[0].toLowerCase();
    const match = pathname.match(/(\.[a-z0-9]+)$/);
    const inferred = match ? MIME_BY_EXTENSION[match[1]] : null;
    if (inferred) return inferred;
  }

  return explicit.startsWith("image/") ? "image/*" : "application/octet-stream";
}

export function safeClientImageFilename(entry = {}) {
  const mimeType = normalizeClientImageMimeType(entry);
  const extension = Object.entries(MIME_BY_EXTENSION)
    .find(([, mime]) => mime === mimeType)?.[0] || ".bin";
  return `client-image${extension}`;
}

function safeText(value, fallback) {
  const text = String(value || "").trim();
  return text && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)
    ? text
    : fallback;
}

function mapImage(entry, { accessBaseUrl, rack, seenIds }) {
  const id = String(entry?.id || "").trim();
  if (!isSafeClientImageId(id) || seenIds.has(id)) return null;

  if (rack) {
    const rackId = String(entry?.rackId || "").trim();
    if (!isSafeClientImageId(rackId)) return null;
  }

  seenIds.add(id);
  const dto = {
    id,
    accessUrl: `${accessBaseUrl}/${encodeURIComponent(id)}`,
    title: safeText(entry?.title, rack ? "Изображение стеллажа" : "Схема"),
    mimeType: normalizeClientImageMimeType(entry),
  };
  if (rack) {
    dto.rackId = String(entry.rackId).trim();
    dto.rackTitle = safeText(entry?.rackTitle, "Стеллаж");
  }
  return dto;
}

/**
 * Explicit public projection for frozen client images.
 * Never spread manifest entries here: storage metadata belongs to the server.
 */
export function buildClientImageDtoManifest(manifest, { accessBaseUrl } = {}) {
  const base = String(accessBaseUrl || "").replace(/\/$/, "");
  if (!base.startsWith("/api/") || /[?#\u0000-\u001f\u007f]/.test(base)) {
    throw new TypeError("Invalid client image access base URL");
  }

  const seenIds = new Set();
  const projectSchemes = (Array.isArray(manifest?.projectSchemes) ? manifest.projectSchemes : [])
    .map((entry) => mapImage(entry, { accessBaseUrl: base, rack: false, seenIds }))
    .filter(Boolean);
  const rackImages = (Array.isArray(manifest?.rackImages) ? manifest.rackImages : [])
    .map((entry) => mapImage(entry, { accessBaseUrl: base, rack: true, seenIds }))
    .filter(Boolean);

  return { projectSchemes, rackImages };
}

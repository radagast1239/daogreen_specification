import { lineVisibleToClient, isPurchasableLineType, resolveItemType, isCoolingSpecItem } from "./itemTypes.js";
import { enrichProjectItemFromMaterial, isFrameBomLine } from "./frameBomProjectItems.js";
import { structuredClientNote } from "./structuredClientNote.js";
import { isProfilePipeName, resolvePipeCuts, pipeCutsClientNote, normalizePipeCuts, resolveStellageCountForProjectItem, scalePipeCuts } from "./profilePipeCuts.js";
import {
  formatClientPurchaseStatusLine,
  getPurchaseStatusLabel,
  normalizePurchaseStatus,
} from "./purchaseStatusRules.js";
import { purchaseMergeKey as computePurchaseMergeKey } from "./purchaseMerge.js";
import { computeLineMoney, roundMoney } from "./moneyCalc.js";
import { resolveEffectiveSpecComment } from "./specComment.js";

export const NFT_CHANNEL_CLIENT_NOTE = "Используется как NFT-канал в схеме стеллажа.";
export const CLIENT_PRICE_TBD = "цена уточняется";
export const CLIENT_PRICE_MISSING = "Без цены";

/** Поля, которые не должны попадать в клиентскую ссылку / PDF / Excel. */
export const CLIENT_ITEM_TECH_FIELDS = [
  "source",
  "sourceType",
  "source_type",
  "sourceKey",
  "source_key",
  "sourceObjectIds",
  "source_object_ids",
  "internalNote",
  "techNote",
  "materialId",
  "purchaseMergeKey",
  "drawingId",
  "moduleRackKey",
  "sourceRackKey",
  "source_rack_key",
  "sourceFrameDrawingId",
  "supplierId",
  "supplier_id",
  "specComment",
  "spec_comment",
];

function hasNftChannelNote(text) {
  return /nft-канал/i.test(String(text || ""));
}

/** Клиентская заметка: spec override, pipeCuts, NFT-канал, structuredClientNote. */
export function resolveClientItemNote(item) {
  const rawOverride = item?.specComment ?? item?.spec_comment ?? "";
  if (String(rawOverride).trim()) return String(rawOverride);

  const structured = structuredClientNote(item);
  if (structured) return structured;

  const client = String(item?.clientNote || "").trim();
  if (client) return client;

  const tech = String(item?.techNote || "").trim();
  if (hasNftChannelNote(tech)) {
    return tech.includes(NFT_CHANNEL_CLIENT_NOTE) ? NFT_CHANNEL_CLIENT_NOTE : tech;
  }
  return "";
}

/** Подтянуть snapshot материала и заполнить clientNote для клиента. */
export function enrichClientPurchaseItem(item, materials = []) {
  const base = materials?.length ? enrichProjectItemFromMaterial(item, materials) : { ...item };
  const note = resolveClientItemNote(base);
  if (!note) return base;
  return {
    ...base,
    clientNote: note,
    comment: note,
  };
}

export function stripClientTechnicalFields(item) {
  const out = { ...item };
  for (const key of CLIENT_ITEM_TECH_FIELDS) {
    delete out[key];
  }
  return out;
}

export function prepareClientPurchaseItem(item, materials = []) {
  const frameBom = isFrameBomLine(item);
  const enriched = enrichClientPurchaseItem(item, materials);
  const mergeKey = computePurchaseMergeKey(enriched);
  const base = stripClientTechnicalFields(enriched);
  const status = normalizePurchaseStatus(base);
  return {
    ...base,
    purchaseMergeKey: mergeKey,
    frameBom,
    status,
    purchaseStatus: status,
    statusLabel: getPurchaseStatusLabel(status),
  };
}

export function filterClientPurchaseItems(items) {
  return (items || []).filter((it) => {
    if (!lineVisibleToClient(it)) return false;
    return isPurchasableLineType(resolveItemType(it));
  });
}

export function prepareClientPurchaseItems(items, materials = []) {
  return filterClientPurchaseItems(items).map((it) => prepareClientPurchaseItem(it, materials));
}

/** Человекочитаемый статус для merged row / Excel / UI. */
export function resolveClientPurchaseStatusLabel(rowOrItem) {
  const sum = rowOrItem?.statusSummary;
  if (sum && typeof sum === "object") {
    if (sum.mixed && sum.statusSummary) return sum.statusSummary;
    if (sum.statusLabel) return sum.statusLabel;
  }
  return getPurchaseStatusLabel(rowOrItem?.status ?? rowOrItem);
}

/** Строка «Наименование» для клиентского PDF (имя + примечание + статус, без техполей). */
export function buildClientPdfRowLabel(row) {
  const rep = row?.sourceItems?.[0] || row;
  const name = String(row?.name || rep?.name || "").trim();
  const note = String(row?.clientNote || resolveClientItemNote(rep) || "").trim();
  const statusLine = formatClientPurchaseStatusLine(row);
  const parts = [name];
  if (note && !name.includes(note)) parts.push(note);
  if (statusLine) parts.push(statusLine);
  if (!parts.filter(Boolean).length) return "—";
  return parts.join("\n");
}

export function clientPdfRowHasTechnicalFields(row) {
  const blob = JSON.stringify(row || {});
  return /frame_bom|sourceKey|source_key|drawingId|moduleRackKey/i.test(blob);
}

export function clientRowHasTechnicalFields(row) {
  return clientPdfRowHasTechnicalFields(row);
}

/** Explicit unit price present (including finite 0). null/undefined/'' = missing. */
export function hasExplicitClientUnitPrice(row) {
  const raw = row?.price;
  if (raw == null || raw === "") return false;
  return Number.isFinite(Number(raw));
}

/** Сплит-система без заполненной цены. Explicit price 0 is not TBD. */
export function isClientCoolingPriceUnset(row) {
  const rep = row?.sourceItems?.[0] || row;
  if (!isCoolingSpecItem(rep)) return false;
  if (hasExplicitClientUnitPrice(row)) return false;
  return !(Number(row?.sumVat) > 0);
}

/** Есть ли у строки цена за единицу (включая явную цену 0). */
export function hasClientUnitPrice(row) {
  return hasExplicitClientUnitPrice(row);
}

/**
 * Цена за единицу для клиентской выдачи.
 * @returns {number|string} число или «Без цены» / «цена уточняется»
 */
export function formatClientUnitPrice(row) {
  if (isClientCoolingPriceUnset(row)) return CLIENT_PRICE_TBD;
  if (!hasClientUnitPrice(row)) return CLIENT_PRICE_MISSING;
  return Number(row.price);
}

/**
 * Сумма строки для клиентской выдачи.
 * @returns {number|string} округлённая сумма, пустая строка или «цена уточняется»
 */
export function formatClientLineTotal(row) {
  if (isClientCoolingPriceUnset(row)) return CLIENT_PRICE_TBD;
  if (!hasClientUnitPrice(row)) return "";
  const sumVat = Number(row.sumVat);
  if (Number.isFinite(sumVat) && sumVat > 0) return roundMoney(sumVat);
  const money = computeLineMoney(row, { priceMode: "planned", contributeCheck: false });
  return roundMoney(money.gross);
}

export function formatPipeCutsNote(pipeCuts) {
  return pipeCutsClientNote(normalizePipeCuts(pipeCuts));
}

/**
 * Для карточек без склейки: умножить сегменты профильной трубы на count стеллажа.
 * Frame BOM не трогаем — сегменты уже с учётом count.
 */
export function scaleClientItemPipeCutsForDisplay(item, stellageConfigs = []) {
  if (!item || !isProfilePipeName(item.name) || isFrameBomLine(item)) return item;
  const configs = Array.isArray(stellageConfigs) ? stellageConfigs : [];
  if (!configs.length) return item;
  const count = resolveStellageCountForProjectItem(item, configs);
  if (count <= 1) return item;
  const cuts = scalePipeCuts(resolvePipeCuts(item), count);
  if (!cuts.length) return item;
  const note = pipeCutsClientNote(cuts);
  return {
    ...item,
    pipeCuts: cuts,
    clientNote: note || item.clientNote,
    comment: note || item.comment,
  };
}

/** Объединить уникальные клиентские примечания из нескольких sourceItems. */
export function mergeClientItemNotes(sourceItems = []) {
  const notes = [];
  const seen = new Set();
  for (const it of sourceItems) {
    const n = String(resolveEffectiveSpecComment(it) || "").trim();
    if (!n || seen.has(n)) continue;
    seen.add(n);
    notes.push(n);
  }
  return notes.join("; ");
}

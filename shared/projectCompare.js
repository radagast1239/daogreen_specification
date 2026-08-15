/** Сравнение двух проектов по materialId и purchaseKey */

import { projectItemCompareKey, projectItemCrossProjectKey } from "./projectItemKey.js";

const TRACK_FIELDS = [
  { key: "qty", label: "Количество", type: "number" },
  { key: "price", label: "Цена", type: "number" },
  { key: "link", label: "Ссылка", type: "string" },
  { key: "supplier", label: "Поставщик", type: "string" },
  { key: "clientSection", label: "Раздел клиента", type: "string", alt: "category" },
  { key: "clientSubsection", label: "Подраздел клиента", type: "string", alt: "subcategory" },
];

function fieldValue(it, field) {
  if (field.alt && it[field.key] == null && it[field.alt] != null) return it[field.alt];
  return it[field.key];
}

function valuesEqual(a, b, type) {
  if (type === "number") return (Number(a) || 0) === (Number(b) || 0);
  return String(a ?? "").trim() === String(b ?? "").trim();
}

function itemSummary(it) {
  return {
    id: it.id,
    name: it.name,
    module: it.module,
    materialId: it.materialId || "",
    purchaseKey: it.purchaseKey || it.purchase_key || "",
    // Контракт UI: стабильный идентификатор строки (id-first), а не ключ сопоставления.
    matchKey: projectItemCompareKey(it),
  };
}

/**
 * Корзины строк по логическому ключу — по одной корзине на ключ, но со всеми строками.
 * Схлопывать кратность нельзя: внутри одного проекта законно существуют несколько
 * одинаковых по смыслу строк с разными физическими id.
 */
function bucketByLogicalKey(items) {
  const buckets = new Map();
  for (const it of items || []) {
    const key = projectItemCrossProjectKey(it);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(it);
  }
  return buckets;
}

function diffFields(it, prev) {
  const diffs = [];
  for (const field of TRACK_FIELDS) {
    const a = fieldValue(it, field);
    const b = fieldValue(prev, field);
    if (!valuesEqual(a, b, field.type)) {
      diffs.push({
        field: field.key,
        label: field.label,
        before: b,
        after: a,
      });
    }
  }
  return diffs;
}

/**
 * @param baseItems — текущий проект
 * @param otherItems — прошлый проект для сравнения
 */
export function compareProjectItems(baseItems, otherItems) {
  const base = baseItems || [];
  const other = otherItems || [];
  const baseBuckets = bucketByLogicalKey(base);
  const otherBuckets = bucketByLogicalKey(other);

  const added = [];
  const removed = [];
  const changed = [];

  for (const [key, baseRows] of baseBuckets) {
    const otherRows = otherBuckets.get(key) || [];
    // Детерминированное сопоставление по позиции: строки приходят из loadProjectItems,
    // упорядоченные по sort_order/module/name.
    const paired = Math.min(baseRows.length, otherRows.length);
    for (let i = 0; i < paired; i += 1) {
      const it = baseRows[i];
      const prev = otherRows[i];
      const diffs = diffFields(it, prev);
      if (diffs.length) {
        changed.push({
          ...itemSummary(it),
          otherId: prev.id,
          otherName: prev.name,
          diffs,
        });
      }
    }
    for (let i = paired; i < baseRows.length; i += 1) added.push(itemSummary(baseRows[i]));
  }

  for (const [key, otherRows] of otherBuckets) {
    const baseRows = baseBuckets.get(key) || [];
    for (let i = baseRows.length; i < otherRows.length; i += 1) {
      removed.push(itemSummary(otherRows[i]));
    }
  }

  return {
    added,
    removed,
    changed,
    counts: {
      added: added.length,
      removed: removed.length,
      changed: changed.length,
      baseTotal: base.length,
      otherTotal: other.length,
    },
  };
}

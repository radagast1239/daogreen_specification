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

function comparisonValueKey(it) {
  return JSON.stringify(
    TRACK_FIELDS.map((field) => {
      const value = fieldValue(it, field);
      return field.type === "number"
        ? Number(value) || 0
        : String(value ?? "").trim();
    }),
  );
}

function groupByComparisonValue(rows) {
  const groups = new Map();
  for (const row of rows || []) {
    const key = comparisonValueKey(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  for (const group of groups.values()) {
    // Physical id is deliberately NOT part of logical identity or the value
    // signature. It is used only after both are already exact semantic ties,
    // so surplus presentation cannot inherit SQLite/input order.
    group.sort((a, b) => {
      const aid = String(a?.id || "");
      const bid = String(b?.id || "");
      return aid < bid ? -1 : aid > bid ? 1 : 0;
    });
  }
  return groups;
}

/** Pair one logical bucket without using DB order, sortOrder or physical ids. */
function pairLogicalBucket(baseRows, otherRows) {
  const baseGroups = groupByComparisonValue(baseRows);
  const otherGroups = groupByComparisonValue(otherRows);
  const valueKeys = [...new Set([...baseGroups.keys(), ...otherGroups.keys()])].sort();
  const remainingBase = [];
  const remainingOther = [];

  // Cancel all rows that are already equal under the existing comparison contract.
  for (const key of valueKeys) {
    const baseGroup = baseGroups.get(key) || [];
    const otherGroup = otherGroups.get(key) || [];
    const unchanged = Math.min(baseGroup.length, otherGroup.length);
    remainingBase.push(...baseGroup.slice(unchanged));
    remainingOther.push(...otherGroup.slice(unchanged));
  }

  // valueKeys are canonical TRACK_FIELDS representations, so the remaining
  // sequences are deterministic without persistence order or physical ids.
  const paired = Math.min(remainingBase.length, remainingOther.length);
  return {
    pairs: Array.from({ length: paired }, (_, index) => [
      remainingBase[index],
      remainingOther[index],
    ]),
    unpairedBase: remainingBase.slice(paired),
    unpairedOther: remainingOther.slice(paired),
  };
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
    const pairing = pairLogicalBucket(baseRows, otherRows);
    for (const [it, prev] of pairing.pairs) {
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
    for (const it of pairing.unpairedBase) added.push(itemSummary(it));
    for (const it of pairing.unpairedOther) removed.push(itemSummary(it));
  }

  for (const [key, otherRows] of otherBuckets) {
    if (baseBuckets.has(key)) continue;
    for (const it of otherRows) removed.push(itemSummary(it));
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

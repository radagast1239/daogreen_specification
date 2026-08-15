/** Ключи сопоставления позиций между проектами */

import { purchaseMergeKey } from "./purchaseMerge.js";
import {
  isFrameBomLine,
  resolveFrameBomItemBomKey,
  resolveFrameBomItemModuleRackKey,
} from "./frameBomProjectItems.js";

/**
 * Exact persistent identity for a project line.
 * Prefer immutable project_items.id; otherwise a deterministic composite.
 */
export function projectItemIdentityKey(it) {
  const id = String(it?.id || "").trim();
  if (id) return `id:${id}`;

  const rack =
    String(it?.moduleRackKey || it?.module_rack_key || "").trim() ||
    String(it?.stellageId || it?.rackId || "").trim();
  const section = String(it?.section || it?.module || "").trim();
  const subsection = String(it?.clientSubsection || it?.subcategory || "").trim();
  const source = String(it?.source || it?.sourceType || "").trim();
  const sourceKey = String(it?.sourceKey || it?.source_key || "").trim();
  const materialId = String(it?.materialId || it?.material_id || "").trim();
  const name = String(it?.name || "").trim();
  return [
    "cmp",
    rack || "-",
    section || "-",
    subsection || "-",
    source || "-",
    sourceKey || "-",
    materialId || name || "-",
  ].join("::");
}

/**
 * Semantic material match — intentionally material-centric (not row identity).
 * Prefer when comparing catalog/material equality across projects.
 */
export function projectItemMaterialMatchKey(it) {
  const materialId = (it?.materialId || it?.material_id || "").trim();
  const purchaseKey = (it?.purchaseKey || it?.purchase_key || "").trim();
  if (materialId && purchaseKey) return `mat:${materialId}|pk:${purchaseKey}`;
  if (materialId) return `mat:${materialId}`;
  return `merge:${purchaseMergeKey(it)}`;
}

/**
 * @deprecated Prefer projectItemIdentityKey (row) or projectItemMaterialMatchKey (material).
 * Kept as alias of material match for legacy callers; new code should choose explicitly.
 */
export function projectItemMatchKey(it) {
  return projectItemMaterialMatchKey(it);
}

/**
 * Логическая часть строки: размещение + источник + материал.
 * Никогда не содержит физический project_items.id, qty и цену — они изменяемы.
 *
 * @param {object} it
 * @param {string} [sourceKeyOverride] подставить вместо сырого sourceKey (null/undefined — не подставлять)
 */
function projectItemCompositeParts(it, sourceKeyOverride) {
  const rack =
    String(it?.moduleRackKey || it?.module_rack_key || "").trim() ||
    String(it?.stellageId || it?.rackId || "").trim();
  const section = String(it?.section || it?.module || "").trim();
  const subsection = String(it?.clientSubsection || it?.subcategory || "").trim();
  const source = String(it?.source || it?.sourceType || "").trim();
  const sourceKey =
    sourceKeyOverride != null
      ? String(sourceKeyOverride).trim()
      : String(it?.sourceKey || it?.source_key || "").trim();
  const materialId = String(it?.materialId || it?.material_id || "").trim();
  const purchaseKey = String(it?.purchaseKey || it?.purchase_key || "").trim();
  const name = String(it?.name || "").trim();
  return [
    rack || "-",
    section || "-",
    subsection || "-",
    source || "-",
    sourceKey || "-",
    materialId || name || "-",
    purchaseKey || "-",
  ];
}

/**
 * Row-aware compare/import key: id first, else rack/section/source/sourceKey/material.
 * Distinguishes two lines with the same materialId in different racks/sections/sources.
 *
 * IN-PROJECT identity: внутри одного проекта две одинаковые по материалу строки с
 * разными физическими id — законно разные строки, поэтому id идёт первым.
 * Для переноса между проектами используйте projectItemCrossProjectKey.
 */
export function projectItemCompareKey(it) {
  const id = String(it?.id || "").trim();
  if (id) return `id:${id}`;
  return ["row", ...projectItemCompositeParts(it)].join("::");
}

/**
 * Логическое владение Frame BOM строкой после переноса в другой проект.
 * Совпадает с контрактом rebindFrameBomProjectItemForClone: владение — это
 * rack + bomKey; чертёж-источник (drawingId) в идентичность не входит, потому что
 * при клонировании он очищается, а sourceKey становится frame_bom:unsaved:<rack>:<bom>.
 *
 * @returns {{ moduleRackKey: string, bomKey: string } | null}
 */
function frameBomTransferOwnership(it) {
  if (!isFrameBomLine(it)) return null;
  return {
    moduleRackKey: resolveFrameBomItemModuleRackKey(it),
    bomKey: resolveFrameBomItemBomKey(it),
  };
}

/**
 * CROSS-PROJECT logical transfer key — для импорта из проекта, шаблонов разделов и
 * сравнения проектов. Никогда не предпочитает физический id: он глобально уникален,
 * поэтому одинаковые по смыслу строки в разных проектах им не сопоставляются.
 *
 * Сохраняет законные различия: раздел, подраздел клиента, источник (ручная строка vs
 * каталог), materialId при одинаковом названии, происхождение Frame BOM.
 * qty/price/actualPrice/статус закупки — изменяемые значения, в ключ не входят.
 */
export function projectItemCrossProjectKey(it) {
  const frame = frameBomTransferOwnership(it);
  if (frame?.moduleRackKey && frame?.bomKey) {
    return `frame::${frame.moduleRackKey}::${frame.bomKey}`;
  }
  // Frame-строка без разрешимых rack/bomKey теряет sourceKey при rebind — нормализуем так же.
  return ["xrow", ...projectItemCompositeParts(it, frame ? "" : undefined)].join("::");
}

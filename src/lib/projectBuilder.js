import { uid } from "./ids.js";
import { defaultResponsible } from "./responsibleDefaults.js";
import { hydrateLinePhoto } from "./photoHelpers.js";
import { groupLabel, materialCompositionGroup } from "../../shared/stellageComposition.js";
import { projectStellageLinesFromCatalog, stellageModulePhoto, resolveStellagePhoto } from "./stellageCatalogConfig.js";
import { syncFastenersFromCrabs } from "../../shared/fastenerRules.js";
import { blankLine, lineFromMaterial, applyMaterialCatalogFields } from "./specLineCore.js";
import { copyCatalogSnapshotFromMaterial } from "../../shared/materialCatalogSnapshot.js";
import { resolvePipeCuts, normalizePipeCuts } from "../../shared/profilePipeCuts.js";
import { resolveBreakerSpecs, normalizeBreakerSpecs } from "../../shared/breakerSpecs.js";
import {
  resolveFlowSpecs,
  normalizeFlowSpecs,
  resolveBuilderLineQty,
} from "../../shared/flowSpecs.js";
import { resolveSplitSpecs, normalizeSplitSpecs } from "../../shared/splitSpecs.js";
import { patchMaterialModules, normalizeMaterialModules, primaryMaterialModule, materialInModule } from "../../shared/materialModules.js";
import {
  materialInFarmSection,
  normalizeMaterialFarmSections,
  patchMaterialFarmSections,
  resolveMaterialFarmSections,
} from "../../shared/materialFarmSections.js";
import { farmSectionModuleAlias } from "../data/farmSections.js";
import {
  NASOSNAYA_SECTION_ID,
  materialBelongsToNasosnaya,
} from "../../shared/nasosnayaFarmSection.js";
import { resolveItemType } from "../../shared/itemTypes.js";
import { isSplitSystemName } from "../../shared/splitSpecs.js";
import { buildAcLineFromRoom, AC_ITEM_SECTION } from "../../shared/roomAcSpec.js";
import {
  FRAME_BOM_SOURCE,
} from "../../shared/frameBomProjectItems.js";
import {
  isFrameBomBuilderLine,
  resolveProvenRackCount,
} from "../../shared/frameBomRackBasis.js";
import { parseFrameBomDecimal, roundFrameBomQty } from "../../shared/frameBomUnits.js";

export { blankLine, lineFromMaterial, applyMaterialCatalogFields };

export function lineToMaterialPayload(line, moduleName = "", farmSectionId = "") {
  const mods = moduleName ? normalizeMaterialModules([moduleName]) : [];
  const sid = farmSectionId || line.farmSectionId || "";
  const farmSections = sid
    ? normalizeMaterialFarmSections([...resolveMaterialFarmSections(line), sid])
    : resolveMaterialFarmSections(line);
  return patchMaterialFarmSections(
    {
      name: line.name.trim(),
      unit: line.unit || "шт.",
      module: mods[0] || "",
      modules: mods,
      category: line.category || "Прочее",
      subcategory: line.subcategory || "",
      defaultQty: 0,
      basePrice: Number(line.price) || 0,
      link: line.link || "",
      linkAlt: line.linkAlt || "",
      vatRate: Number(line.vatRate) || 0,
      techNote: line.techNote || "",
      clientNote: line.clientNote || "",
      pipeCuts: normalizePipeCuts(line.pipeCuts ?? resolvePipeCuts(line)),
      breakerSpecs: normalizeBreakerSpecs(line.breakerSpecs ?? resolveBreakerSpecs(line)),
      flowSpecs: normalizeFlowSpecs(line.flowSpecs ?? resolveFlowSpecs(line)),
      splitSpecs: normalizeSplitSpecs(line.splitSpecs ?? resolveSplitSpecs(line)),
      supplier: line.supplier || "",
      coolingKw: Number(line.coolingKw) || 0,
      coolingBtu: Number(line.coolingBtu) || 0,
      exhaustM3: Number(line.exhaustM3) || 0,
      status: "active",
    },
    farmSections
  );
}

/** Снимок полей материала в строку — без повторного чтения из базы после сохранения */
export function syncLineFromMaterial(line, mat) {
  const img = mat.imageUrl || mat.photoUrl || "";
  return {
    ...line,
    materialId: mat.id,
    name: mat.name,
    unit: mat.unit,
    category: mat.category,
    subcategory: mat.subcategory || line.subcategory,
    supplier: mat.supplier || "",
    link: mat.link || "",
    linkAlt: mat.linkAlt || "",
    imageUrl: img,
    photoUrl: img,
    price: Number(mat.basePrice) || line.price,
    vatRate: Number(mat.vatRate) || 0,
    coolingKw: Number(mat.coolingKw) || 0,
    coolingBtu: Number(mat.coolingBtu) || 0,
    exhaustM3: Number(mat.exhaustM3) || 0,
    pipeCuts: resolvePipeCuts(mat),
    breakerSpecs: resolveBreakerSpecs(mat),
    flowSpecs: resolveFlowSpecs(mat),
    splitSpecs: resolveSplitSpecs(mat),
    clientNote: mat.clientNote || mat.comment || "",
    clientSection: mat.clientSection || "",
    clientSubsection: mat.clientSubsection || "",
    purchaseKey: mat.purchaseKey || "",
    itemType: resolveItemType({ itemType: mat.itemType }),
  };
}

/** Строки каталога для раздела «Ферма целиком» */
export function catalogLinesForFarmSection(materials, sectionId, options = {}) {
  const moduleAlias = farmSectionModuleAlias(sectionId);
  const legacyFarmSectionIds = options.legacyFarmSectionIds || [];
  return materials
    .filter((m) => {
      if (m.status !== "active") return false;
      if (materialInFarmSection(m, sectionId)) return true;
      if (
        sectionId === NASOSNAYA_SECTION_ID &&
        materialBelongsToNasosnaya(m, { legacyFarmSectionIds })
      ) {
        return true;
      }
      // Fallback: materials tagged by module name for this section
      if (moduleAlias && materialInModule(m, moduleAlias)) return true;
      return false;
    })
    .map((m) => lineFromMaterial(m, { included: false }));
}

/** Строки каталога для сборки — все видны, по умолчанию не отмечены */
export function catalogLinesForModule(materials, moduleName) {
  return materials
    .filter((m) => materialInModule(m, moduleName) && m.status === "active")
    .map((m) => lineFromMaterial(m, { included: false }));
}

export function activeLines(lines) {
  return (lines || []).filter((ln) => ln.included && ln.name?.trim());
}

/** Опциональный шаблон — только по кнопке, не по умолчанию */
export function templateLinesForModule(materials, moduleName) {
  return materials
    .filter((m) => materialInModule(m, moduleName) && m.status === "active")
    .map((m) => lineFromMaterial(m));
}

/**
 * stellageConfigs[].groups[].qty is a PER-RACK snapshot for every kind of line.
 * A canonical Frame BOM project total must never land here: the next save would
 * multiply it by the rack count again. Ordinary/manual lines keep editor qty.
 * @param {object} line
 */
function stellageGroupPerRackQty(line) {
  if (!isFrameBomBuilderLine(line)) return line?.qty;
  return roundFrameBomQty(parseFrameBomDecimal(line?.qty, 0));
}

export function lineToProjectItem(line, section, sortOrder, opts = {}) {
  const qty = Number(line.qty) || 0;
  const on = line.included !== false;
  const img = line.imageUrl || line.photoUrl || "";
  const itemType = resolveItemType(line);
  const includedInProject = line.includedInProject != null ? !!line.includedInProject : on;
  const visibleToClient =
    line.visibleToClient != null ? !!line.visibleToClient : includedInProject;
  const instanceId = opts.instanceId || "";
  const id =
    instanceId && line.id ? `${instanceId}__${line.id}` : line.id || uid("it");
  return {
    id,
    materialId: line.materialId || null,
    module: section,
    section,
    name: line.name,
    unit: line.unit || "шт.",
    category: line.category || "Прочее",
    supplier: line.supplier || "",
    link: line.link || "",
    linkAlt: line.linkAlt || "",
    imageUrl: img,
    photoUrl: img,
    clientNote: line.clientNote || "",
    specComment: line.specComment || "",
    techNote: line.techNote || "",
    comment: line.clientNote || line.techNote || "",
    clientSection: line.clientSection || "",
    clientSubsection: line.clientSubsection || "",
    farmSectionId: line.farmSectionId || opts.farmSectionId || "",
    purchaseKey: line.purchaseKey || "",
    subcategory: line.subcategory || line.farmGroup || "",
    itemType,
    pipeCuts: normalizePipeCuts(line.pipeCuts ?? resolvePipeCuts(line)),
    breakerSpecs: normalizeBreakerSpecs(line.breakerSpecs ?? resolveBreakerSpecs(line)),
    flowSpecs: normalizeFlowSpecs(line.flowSpecs ?? resolveFlowSpecs(line)),
    splitSpecs: normalizeSplitSpecs(line.splitSpecs ?? resolveSplitSpecs(line)),
    qty,
    price: Number(line.price) || 0,
    priceOverridden: !!line.priceOverridden,
    linkOverridden: !!line.linkOverridden,
    linkAltOverridden: !!line.linkAltOverridden,
    vatRate: Number(line.vatRate) || 0,
    coolingKw: Number(line.coolingKw) || 0,
    coolingBtu: Number(line.coolingBtu) || 0,
    exhaustM3: Number(line.exhaustM3) || 0,
    roomId: line.roomId || "",
    responsible: line.responsible || defaultResponsible(line.category, line),
    includedInProject,
    visibleToClient,
    visible: visibleToClient,
    approved: visibleToClient,
    enabled: includedInProject,
    needsApproval: false,
    status: "not_bought",
    actualPrice: null,
    clientComment: "",
    sortOrder,
    ...(Number(line.stellageCount) >= 1 ? { stellageCount: Math.max(1, Number(line.stellageCount)) } : {}),
  };
}

export function buildProjectFromBuilder({
  form,
  stellages,
  farmSections,
  generalLines,
  materials = [],
  rooms = [],
  stellageModuleMeta = {},
  existingItems = [],
}) {
  const items = [];
  const stellageConfigs = [];
  let order = 0;

  const pushLine = (line, section, opts = {}) => {
    // Snapshot overwrites catalog fields; keep project-local price/links from the
    // editor line even when override flags were lost (flags are not stored in DB).
    const fromCatalog = line.materialId
      ? copyCatalogSnapshotFromMaterial(line, materials)
      : applyMaterialCatalogFields(line, materials, { isNewLine: true });
    const catalogPrice = Number(fromCatalog.price) || 0;
    const catalogLink = String(fromCatalog.link || "").trim();
    const catalogLinkAlt = String(fromCatalog.linkAlt || "").trim();
    // Price never leaks NaN/Infinity: a malformed explicit value is treated as absent
    // unless priceOverridden was already set, in which case it normalizes to 0.
    const hasExplicitPriceValue = line.price !== undefined && line.price !== null;
    const rawLinePrice = hasExplicitPriceValue ? Number(line.price) : null;
    const hasFiniteLinePrice = rawLinePrice != null && Number.isFinite(rawLinePrice);
    const explicitPriceOverride = !!line.priceOverridden;
    let normalizedLinePrice = null;
    let priceOverridden = false;
    if (hasFiniteLinePrice) {
      normalizedLinePrice = rawLinePrice;
      priceOverridden = explicitPriceOverride || normalizedLinePrice !== catalogPrice;
    } else if (explicitPriceOverride) {
      normalizedLinePrice = 0;
      priceOverridden = true;
    }
    const normalizedLineLink = line.link == null ? null : String(line.link).trim();
    const normalizedLineLinkAlt = line.linkAlt == null ? null : String(line.linkAlt).trim();
    const linkOverridden =
      !!line.linkOverridden || (normalizedLineLink != null && normalizedLineLink !== catalogLink);
    const linkAltOverridden =
      !!line.linkAltOverridden || (normalizedLineLinkAlt != null && normalizedLineLinkAlt !== catalogLinkAlt);
    const projectOverrides = {
      ...(priceOverridden ? { price: normalizedLinePrice, priceOverridden: true } : {}),
      ...(linkOverridden ? { link: line.link || "", linkOverridden: true } : {}),
      ...(linkAltOverridden ? { linkAlt: line.linkAlt || "", linkAltOverridden: true } : {}),
      specComment: String(line.specComment || ""),
    };
    const hydrated = hydrateLinePhoto({ ...fromCatalog, ...projectOverrides }, materials);
    items.push(lineToProjectItem(hydrated, section, order++, opts));
  };

  for (const st of stellages) {
    const section = st.name?.trim() || st.moduleName;
    const stCount = resolveProvenRackCount(st.count).count;
    stellageConfigs.push({
      id: st.id,
      name: section,
      count: stCount,
      moduleId: st.moduleId,
      moduleName: st.moduleName,
      tech: st.tech || "",
      presetId: st.presetId || null,
      photoUrl: resolveStellagePhoto(stellageModuleMeta, st.moduleId, st.photoUrl || st.params?.photoUrl),
      params: st.params || {},
      extraImages: st.extraImages || [],
      groups: activeLines(st.items).map((ln) => ({
        name: ln.name,
        qty: stellageGroupPerRackQty(ln),
        subcategory: ln.subcategory,
        group: groupLabel(ln.subcategory),
      })),
    });
    for (const line of activeLines(syncFastenersFromCrabs(st.items, materials))) {
      if ((line.source || line.sourceType) === FRAME_BOM_SOURCE) continue;
      const baseQty = resolveBuilderLineQty(line);
      if (baseQty <= 0) continue;
      pushLine(
        { ...line, qty: Math.round(baseQty * stCount * 100) / 100, stellageCount: stCount },
        section,
        { instanceId: st.id }
      );
    }
  }

  if (farmSections?.length) {
    for (const sec of farmSections) {
      const sectionName = sec.sectionName || sec.name;
      const defaultResp = sec.defaultResponsible || "";
      for (const line of activeLines(syncFastenersFromCrabs(sec.items, materials))) {
        if (resolveBuilderLineQty(line) <= 0) continue;
        pushLine(
          {
            ...line,
            responsible: line.responsible || defaultResp || undefined,
            farmSectionId: line.farmSectionId || sec.sectionId || sec.id || "",
          },
          sectionName,
          { farmSectionId: line.farmSectionId || sec.sectionId || sec.id || "" },
        );
      }
    }
  } else if (generalLines?.length) {
    const generalSection = "Общая закупка на ферму";
    for (const line of activeLines(generalLines)) {
      if ((Number(line.qty) || 0) <= 0) continue;
      pushLine(line, generalSection);
    }
  }

  for (const room of rooms || []) {
    if (!room?.selectedItemId) continue;
    const it = items.find((i) => i.id === room.selectedItemId);
    if (it && !it.roomId) it.roomId = room.id;
  }

  const roomIdsWithAcItem = new Set(
    items.filter((it) => isSplitSystemName(it.name) && it.roomId).map((it) => it.roomId)
  );
  for (const room of rooms || []) {
    if (roomIdsWithAcItem.has(room.id)) continue;
    const acLine = buildAcLineFromRoom(room);
    if (!acLine) continue;
    pushLine(
      {
        ...acLine,
        included: true,
        includedInProject: true,
        visibleToClient: true,
      },
      AC_ITEM_SECTION,
      { instanceId: room.id }
    );
  }

  return {
    ...form,
    area: Number(form.area) || 0,
    height: Number(form.height) || 0,
    sowingArea: Number(form.sowingArea) || 0,
    selectedModules: [],
    stellageConfigs,
    zones: [],
    manualParams: form.manualParams || {},
    rooms: rooms || [],
    items,
  };
}

export function newStellageDraft(modules, materials, index, stellageCatalogs = {}, stellageModuleMeta = {}) {
  const stellageMods = modules.filter((m) => m.type === "stellage");
  const mod = stellageMods[0] || modules[0];
  return {
    id: uid("st"),
    moduleId: mod?.id || "",
    moduleName: mod?.name || "Стеллаж",
    tech: mod?.tech || "",
    name: `Стеллаж ${index}`,
    count: 1,
    photoUrl: mod?.id ? stellageModulePhoto(stellageModuleMeta, mod.id) : "",
    items: mod?.id
      ? projectStellageLinesFromCatalog(stellageCatalogs, mod.id, materials, mod.name)
      : [],
  };
}

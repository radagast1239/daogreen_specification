/**
 * Farm-section identity resolution — safe for backend Node workers.
 * Do not import projectBuilder / photoHelpers / api from this module.
 */
import { FARM_SECTIONS } from "../src/data/farmSections.js";
import { DEFAULT_FARM_SECTION_GROUPS } from "../src/lib/farmSectionGroupsRef.js";
import {
  NASOSNAYA_SECTION_ID,
  canonicalizeNasosnayaSection,
  isNasosnayaSectionName,
  normalizeFarmSectionLabel,
} from "./nasosnayaFarmSection.js";

function parseJson(raw, fallback) {
  try {
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function inferGroupFromName(name) {
  const n = (name || "").toLowerCase();
  if (/полив|дренаж|насос|обвязк/.test(n)) return "irrigation";
  if (/климат|вентил|охлаж|отоп|влаж/.test(n)) return "climate";
  if (/электр|кабель|автомат|свет/.test(n)) return "electrics";
  if (/склад|манип|ёмк/.test(n)) return "storage";
  return "other";
}

function defaultGroupMeta(groupId, groups = DEFAULT_FARM_SECTION_GROUPS) {
  return groups.find((g) => g.id === groupId) || groups[groups.length - 1] || DEFAULT_FARM_SECTION_GROUPS[DEFAULT_FARM_SECTION_GROUPS.length - 1];
}

export function normalizeSection(raw) {
  const group = raw.group || inferGroupFromName(raw.name);
  const meta = defaultGroupMeta(group);
  return {
    id: raw.id,
    name: String(raw.name || "").trim() || raw.id,
    group,
    icon: raw.icon || meta.icon,
    color: raw.color || meta.color,
    defaultResponsible: raw.defaultResponsible || "",
    hiddenForFarmTypes: Array.isArray(raw.hiddenForFarmTypes) ? raw.hiddenForFarmTypes : [],
    catalogAliasIds: Array.isArray(raw.catalogAliasIds)
      ? [...new Set(raw.catalogAliasIds.map((x) => String(x || "").trim()).filter(Boolean))]
      : [],
  };
}

export function dedupeAndCanonicalizeFarmSections(sections) {
  const list = (Array.isArray(sections) ? sections : []).map(normalizeSection);
  const out = [];
  const seenIds = new Set();
  const seenNames = new Set();

  for (const raw of list) {
    const originalId = String(raw.id || "").trim();
    const s = normalizeSection(canonicalizeNasosnayaSection(raw));
    const nameKey = normalizeFarmSectionLabel(s.name);

    if (seenIds.has(s.id)) {
      if (s.id === NASOSNAYA_SECTION_ID) {
        const existing = out.find((x) => x.id === NASOSNAYA_SECTION_ID);
        if (existing) {
          const aliases = new Set([...(existing.catalogAliasIds || []), ...(s.catalogAliasIds || [])]);
          if (originalId && originalId !== NASOSNAYA_SECTION_ID) aliases.add(originalId);
          existing.catalogAliasIds = [...aliases];
          existing.hiddenForFarmTypes = [];
        }
      }
      continue;
    }
    if (seenNames.has(nameKey)) {
      if (s.id === NASOSNAYA_SECTION_ID) {
        const existing = out.find((x) => normalizeFarmSectionLabel(x.name) === nameKey);
        if (existing && existing.id !== NASOSNAYA_SECTION_ID) {
          const idx = out.indexOf(existing);
          const aliases = new Set([
            ...(existing.catalogAliasIds || []),
            ...(s.catalogAliasIds || []),
            existing.id,
          ]);
          out[idx] = normalizeSection({
            ...s,
            catalogAliasIds: [...aliases],
            hiddenForFarmTypes: [],
          });
          seenIds.delete(existing.id);
          seenIds.add(NASOSNAYA_SECTION_ID);
        }
      }
      continue;
    }
    seenIds.add(s.id);
    seenNames.add(nameKey);
    out.push(s);
  }
  return out;
}

export function mergeMissingDefaultFarmSections(sections) {
  const out = dedupeAndCanonicalizeFarmSections(sections);
  const haveIds = new Set(out.map((s) => s.id));
  const haveNasosnaya =
    haveIds.has(NASOSNAYA_SECTION_ID) || out.some((s) => isNasosnayaSectionName(s.name));

  for (const s of FARM_SECTIONS) {
    if (haveIds.has(s.id)) continue;
    if (s.id === NASOSNAYA_SECTION_ID && haveNasosnaya) continue;
    out.push(
      normalizeSection({
        id: s.id,
        name: s.name,
        group: inferGroupFromName(s.name),
      }),
    );
    haveIds.add(s.id);
  }
  return dedupeAndCanonicalizeFarmSections(out);
}

export function resolveFarmSections(settings = {}) {
  const direct = parseJson(settings.farmSections, null);
  if (Array.isArray(direct) && direct.length) {
    return mergeMissingDefaultFarmSections(direct.map(normalizeSection));
  }

  let order = [];
  const names = parseJson(settings.farmSectionNames, {});
  try {
    if (settings.farmSectionOrder) order = JSON.parse(settings.farmSectionOrder);
  } catch {
    order = [];
  }

  const map = new Map(FARM_SECTIONS.map((s) => [s.id, s]));
  const out = [];
  for (const id of order) {
    if (map.has(id)) {
      const base = map.get(id);
      out.push(normalizeSection({ id, name: names[id] || base.name, group: inferGroupFromName(names[id] || base.name) }));
    }
  }
  for (const s of FARM_SECTIONS) {
    if (!out.some((x) => x.id === s.id)) {
      out.push(normalizeSection({ id: s.id, name: names[s.id] || s.name }));
    }
  }
  return dedupeAndCanonicalizeFarmSections(out);
}

export function filterSectionsForFarmType(sections, farmType) {
  if (!farmType) return sections;
  return sections.filter((sec) => {
    const hidden = sec.hiddenForFarmTypes || [];
    return !hidden.length || !hidden.includes(farmType);
  });
}

export function resolveVisibleFarmSections(settings, farmType) {
  return filterSectionsForFarmType(resolveFarmSections(settings || {}), farmType);
}

/**
 * Comment column on accepted foundation 9d5bf07.
 * Foundation hydration/save authority stays authoritative; specComment is overlay only.
 */
import { describe, expect, it } from "vitest";
import { hydrateCatalogEditorLine } from "../src/lib/specLineCore.js";
import {
  activeLines,
  buildProjectFromBuilder,
  lineToProjectItem,
} from "../src/lib/projectBuilder.js";
import { projectLinesFromCatalog } from "../src/lib/farmSectionsConfig.js";
import {
  projectItemToBuilderLine,
  reconcileFarmBuilderHydration,
} from "../src/lib/projectBuilderHydrate.js";
import {
  BUILDER_FARM_HYDRATION_INCOMPLETE,
  assertBuilderFarmHydrationPayload,
  buildBuilderFarmHydration,
  classifyLegacyFarmSectionName,
  enrichEmptyCatalogDisplayFields,
  formatFarmSectionBadge,
  isFarmDeleteAuthorized,
  isFarmSectionMapComplete,
  LEGACY_SECTION_MATCH,
  mustAssertFarmHydration,
} from "../shared/farmBuilderHydration.js";
import { buildProjectItemsAfterBuilderSave } from "../shared/buildProjectItemsAfterBuilderSave.js";
import { flowSpecsClientNote } from "../shared/flowSpecs.js";
import { patchLine } from "../shared/specLineFilters.js";
import { resolveEffectiveSpecComment } from "../shared/specComment.js";

const CUSTOM_34 = "sec_mqnrjevoniobq";
const SEC_B = "sec_custom_b";
const customSections = [
  { id: CUSTOM_34, name: "Климат кастом 34" },
  { id: SEC_B, name: "Склад кастом" },
];

function materialsFor(n, prefix = "c") {
  return Array.from({ length: n }, (_, i) => ({
    id: `${prefix}_${i}`,
    name: `Материал ${prefix} ${i}`,
    unit: "шт.",
    imageUrl: `https://img.test/${prefix}_${i}.jpg`,
    photoUrl: `https://img.test/${prefix}_${i}.jpg`,
    basePrice: 10 + i,
    link: `https://cat.test/${prefix}_${i}`,
    clientNote: `CATALOG ${prefix} ${i}`,
    status: "active",
  }));
}

function catalogLines(n, prefix = "c") {
  return Array.from({ length: n }, (_, i) => ({
    id: `ln_${prefix}_${i}`,
    materialId: `${prefix}_${i}`,
    name: "",
    qty: 1,
    included: false,
  }));
}

function readyState(over = {}) {
  const catalogs = { [CUSTOM_34]: catalogLines(5, "c"), [SEC_B]: catalogLines(2, "b") };
  const materials = [...materialsFor(5, "c"), ...materialsFor(2, "b")];
  return reconcileFarmBuilderHydration({
    settings: { farmSections: JSON.stringify(customSections) },
    catalogs,
    materials,
    materialsLoaded: true,
    farmType: "проточка",
    farmSectionLines: {},
    ...over,
  });
}

describe("no premature project_item from comment typing", () => {
  it("unselected candidate with specComment is not created", () => {
    const materials = materialsFor(1, "c");
    const line = hydrateCatalogEditorLine({
      id: "ln_c_0",
      materialId: "c_0",
      included: false,
      qty: 1,
      specComment: "PROJECT DRAFT",
    }, materials);
    expect(line.specComment).toBe("PROJECT DRAFT");
    expect(activeLines([line])).toEqual([]);
    const built = buildProjectFromBuilder({
      form: { name: "P", client: "C", manualParams: {} },
      stellages: [],
      farmSections: [{ sectionId: CUSTOM_34, sectionName: "Климат кастом 34", items: [line] }],
      materials,
    });
    expect(built.items).toHaveLength(0);
  });
});

describe("explicit reset vs ordinary hydrate", () => {
  it("ordinary hydrate keeps PROJECT DRAFT; catalog rebuild clears it", () => {
    const materials = materialsFor(2, "c");
    const catalogs = { [CUSTOM_34]: catalogLines(2, "c") };
    let line = hydrateCatalogEditorLine({
      id: "ln_c_0",
      materialId: "c_0",
      included: false,
      qty: 4,
      specComment: "PROJECT DRAFT",
      farmSectionId: CUSTOM_34,
    }, materials);
    line = hydrateCatalogEditorLine({ ...line, qty: 5, price: 99, priceOverridden: true }, materials);
    expect(line.specComment).toBe("PROJECT DRAFT");

    const rebuilt = projectLinesFromCatalog(catalogs, CUSTOM_34, materials, customSections[0]);
    const rebuilt0 = rebuilt.find((ln) => ln.materialId === "c_0");
    expect(rebuilt0.specComment || "").toBe("");
    expect(rebuilt0.included).toBe(false);
  });
});

describe("foundation hydration keeps specComment overlay", () => {
  it("draft survives delayed materials, enrich, refresh, section switch, 100 cycles", () => {
    const catalogs = { [CUSTOM_34]: catalogLines(5, "c") };
    const materials = materialsFor(5, "c");
    let state = reconcileFarmBuilderHydration({
      settings: { farmSections: JSON.stringify(customSections) },
      catalogs,
      materials: [],
      materialsLoaded: true,
      farmType: "проточка",
      farmSectionLines: {},
    });
    expect(state.farmReady).toBe(true);
    expect(formatFarmSectionBadge({}, CUSTOM_34)).toBe("…");
    expect(formatFarmSectionBadge(state.farmSectionLines, CUSTOM_34)).toBe("5 поз.");

    const lines = state.farmSectionLines[CUSTOM_34].map((ln, i) => {
      if (i === 0) return { ...ln, specComment: "AAA", included: false };
      if (i === 1) return { ...ln, specComment: "BBB", included: false };
      if (i === 2) return { ...ln, qty: 333, specComment: "", included: false };
      if (i === 3) return { ...ln, price: 444, priceOverridden: true, specComment: "", included: false };
      return { ...ln, link: "https://sentinel.test/e", linkOverridden: true, specComment: "", included: false };
    });
    state = { ...state, farmSectionLines: { ...state.farmSectionLines, [CUSTOM_34]: lines } };

    state = reconcileFarmBuilderHydration({ ...state, materials });
    const rec = state.farmSectionLines[CUSTOM_34];
    expect(rec[0].name).toBe("Материал c 0");
    expect(rec[0].imageUrl).toContain("c_0");
    expect(rec[0].specComment).toBe("AAA");
    expect(rec[1].specComment).toBe("BBB");
    expect(rec[2].qty).toBe(333);
    expect(rec[3].price).toBe(444);
    expect(rec[4].link).toBe("https://sentinel.test/e");

    const afterQty = patchLine(rec, rec[0].id, { qty: 8 });
    expect(afterQty.find((ln) => ln.id === rec[0].id).specComment).toBe("AAA");

    for (let i = 0; i < 100; i++) {
      state = reconcileFarmBuilderHydration({
        ...state,
        materials: materials.map((m) => ({ ...m })),
        activeSectionId: i % 2 ? CUSTOM_34 : SEC_B,
      });
    }
    const cyc = state.farmSectionLines[CUSTOM_34];
    expect(cyc.map((ln) => ln.id)).toEqual(rec.map((ln) => ln.id));
    expect(cyc[0].specComment).toBe("AAA");
    expect(cyc[1].specComment).toBe("BBB");
    expect(cyc[2].qty).toBe(333);
    expect(cyc[3].price).toBe(444);
    expect(cyc[4].link).toBe("https://sentinel.test/e");
    expect(cyc[2].specComment).toBe("");
    expect(isFarmSectionMapComplete(state.farmSectionLines, state.sections)).toBe(true);
  });

  it("comment draft does not complete an incomplete farm map", () => {
    const hyd = buildBuilderFarmHydration(customSections, {
      [CUSTOM_34]: [{ id: "ln1", specComment: "PROJECT DRAFT" }],
    });
    expect(hyd.ready).toBe(false);
    expect(hyd.sectionIds).toEqual([CUSTOM_34]);
    expect(() =>
      assertBuilderFarmHydrationPayload(
        { builderFarmHydration: { ready: true, sectionIds: [CUSTOM_34] } },
        { resolvedSections: customSections },
      ),
    ).toThrowError();
  });
});

describe("fail-closed save is not weakened by specComment", () => {
  const farmRow = {
    id: "ln_farm",
    materialId: "c_0",
    name: "Позиция",
    section: "Климат кастом 34",
    module: "Климат кастом 34",
    qty: 2,
    specComment: "AAA",
    includedInProject: true,
    enabled: true,
  };

  it("incomplete map still must assert and cannot delete", () => {
    expect(mustAssertFarmHydration(
      { builderSave: true, builderSaveMode: "full", items: [{ ...farmRow, specComment: "BBB" }] },
      { existingItems: [farmRow], resolvedSections: customSections },
    )).toBe(true);
    try {
      assertBuilderFarmHydrationPayload(
        { builderFarmHydration: { ready: true, sectionIds: [] } },
        { resolvedSections: customSections },
      );
      throw new Error("should reject");
    } catch (e) {
      expect(e.code).toBe(BUILDER_FARM_HYDRATION_INCOMPLETE);
    }
    const res = buildProjectItemsAfterBuilderSave({
      existingItems: [farmRow],
      generatedBuilderItems: [],
      builderContext: { farmSectionNames: new Set(["Климат кастом 34"]) },
    });
    expect(res.removedBuilderIds).not.toContain("ln_farm");
    expect(res.items.find((it) => it.id === "ln_farm").specComment).toBe("AAA");
  });

  it("legacy unmatched/ambiguous stay undeletable; modern id still maps", () => {
    expect(classifyLegacyFarmSectionName("GONE", customSections).status).toBe(LEGACY_SECTION_MATCH.UNMATCHED);
    expect(classifyLegacyFarmSectionName("Климат кастом 34", customSections).status).toBe(
      LEGACY_SECTION_MATCH.SAFE_EXACT_UNIQUE,
    );
    expect(classifyLegacyFarmSectionName("Климат кастом 34", [
      ...customSections,
      { id: "dup", name: "Климат кастом 34" },
    ]).status).toBe(LEGACY_SECTION_MATCH.AMBIGUOUS);
    expect(isFarmDeleteAuthorized(
      { section: "GONE", specComment: "X" },
      { farmSectionAuthority: new Set([CUSTOM_34, SEC_B]), resolvedFarmSections: customSections },
    )).toBe(false);
    const modern = lineToProjectItem({
      id: "ln_mod",
      name: "X",
      qty: 1,
      included: true,
      specComment: "P",
      farmSectionId: CUSTOM_34,
    }, "Климат кастом 34", 0);
    expect(modern.farmSectionId).toBe(CUSTOM_34);
    expect(modern.specComment).toBe("P");
  });
});

describe("F5 round-trip and flow note isolation", () => {
  it("projectItemToBuilderLine keeps specComment independent of clientNote", () => {
    const line = projectItemToBuilderLine({
      id: "it1",
      name: "Позиция",
      qty: 1,
      clientNote: "CATALOG",
      specComment: "PROJECT",
      farmSectionId: CUSTOM_34,
    });
    expect(line.specComment).toBe("PROJECT");
    expect(line.clientNote).toBe("CATALOG");
    expect(resolveEffectiveSpecComment(line)).toBe("PROJECT");
    const note = flowSpecsClientNote([{ qty: 1, m3h: 0, link: "" }], "Вытяжной вентилятор");
    expect(note).toMatch(/Вытяжка: 1 шт/);
    const flow = projectItemToBuilderLine({
      id: "it-flow",
      name: "Вытяжной вентилятор",
      qty: 1,
      clientNote: note,
      specComment: "",
    });
    expect(flow.specComment).toBe("");
    expect(flow.clientNote).toBe(note);
  });
});

describe("mutation proofs", () => {
  it("fails closed if specComment is dropped from hydrate/enrich", () => {
    const mat = materialsFor(1, "c")[0];
    const hydrated = hydrateCatalogEditorLine({
      id: "ln_c_0",
      materialId: "c_0",
      included: false,
      qty: 2,
      specComment: "KEEP",
      farmSectionId: CUSTOM_34,
    }, [mat]);
    expect(hydrated.specComment).toBe("KEEP");
    expect(hydrated.farmSectionId).toBe(CUSTOM_34);
    const enriched = enrichEmptyCatalogDisplayFields({
      materialId: "c_0",
      name: "",
      specComment: "KEEP",
      qty: 9,
      included: false,
    }, [mat]);
    expect(enriched.specComment).toBe("KEEP");
    expect(enriched.qty).toBe(9);
    expect(enriched.name).toBe(mat.name);
  });

  it("fails closed if fallback is copied into specComment", () => {
    const mat = { ...materialsFor(1, "c")[0], clientNote: "CATALOG COMMENT" };
    const line = hydrateCatalogEditorLine({
      id: "ln_c_0",
      materialId: "c_0",
      included: true,
      qty: 3,
      specComment: "",
    }, [mat]);
    expect(line.specComment).toBe("");
    expect(line.clientNote).toBe("CATALOG COMMENT");
    const item = lineToProjectItem(line, "general", 0);
    expect(item.specComment).toBe("");
    expect(item.clientNote).toBe("CATALOG COMMENT");
  });

  it("fails closed if materials refresh replaces the map", () => {
    const state = readyState();
    const withDraft = {
      ...state,
      farmSectionLines: {
        ...state.farmSectionLines,
        [CUSTOM_34]: state.farmSectionLines[CUSTOM_34].map((ln, i) => (
          i === 0 ? { ...ln, specComment: "AAA", qty: 7 } : ln
        )),
      },
    };
    const next = reconcileFarmBuilderHydration({
      ...withDraft,
      materials: materialsFor(5, "c").map((m) => ({ ...m })),
    });
    expect(next.farmSectionLines[CUSTOM_34][0].id).toBe(withDraft.farmSectionLines[CUSTOM_34][0].id);
    expect(next.farmSectionLines[CUSTOM_34][0].specComment).toBe("AAA");
    expect(next.farmSectionLines[CUSTOM_34][0].qty).toBe(7);
  });
});

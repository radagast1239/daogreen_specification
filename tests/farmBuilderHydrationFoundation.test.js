/**
 * Spec builder hydration / data-loss hardening — characterization + regression.
 * Planner/CAD is out of scope. F-FLOW generation is characterized, not changed.
 */
import { describe, expect, it } from "vitest";
import {
  BUILDER_FARM_HYDRATION_INCOMPLETE,
  BUILDER_FARM_HYDRATION_MESSAGE,
  LEGACY_SECTION_MATCH,
  assertBuilderFarmHydrationPayload,
  assertFarmSectionMapComplete,
  buildBuilderFarmHydration,
  classifyLegacyFarmSectionName,
  farmDomainSectionIdForItem,
  isFarmDeleteAuthorized,
  resolveServerFarmSectionAuthority,
  enrichEmptyCatalogDisplayFields,
  farmBuilderHydrationError,
  farmBuilderSourcesReady,
  farmItemBelongsToSection,
  formatFarmSectionBadge,
  isFarmSectionMapComplete,
  mergeMissingFarmSectionLines,
  missingFarmSectionIds,
  mustAssertFarmHydration,
  farmSectionDraftRowCount,
} from "../shared/farmBuilderHydration.js";
import { emptyFarmSectionsState, resolveFarmSections } from "../src/lib/farmSectionsConfig.js";
import {
  farmSectionLinesFromProject,
  projectItemToBuilderLine,
  reconcileFarmBuilderHydration,
} from "../src/lib/projectBuilderHydrate.js";
import { buildProjectFromBuilder, lineToProjectItem } from "../src/lib/projectBuilder.js";
import { buildProjectItemsAfterBuilderSave } from "../shared/buildProjectItemsAfterBuilderSave.js";
import { flowSpecsClientNote } from "../shared/flowSpecs.js";
import { FARM_SECTIONS } from "../src/data/farmSections.js";

function catalogLines(count, prefix = "m") {
  return Array.from({ length: count }, (_, i) => ({
    id: `ln_${prefix}_${i}`,
    materialId: `${prefix}_${i}`,
    name: "",
    qty: 1,
    included: false,
  }));
}

function materialsFor(count, prefix = "m") {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}_${i}`,
    name: `Материал ${prefix} ${i}`,
    unit: "шт.",
    imageUrl: `https://img.test/${prefix}_${i}.jpg`,
    photoUrl: `https://img.test/${prefix}_${i}.jpg`,
    basePrice: 10 + i,
    status: "active",
  }));
}

const CUSTOM_34 = "sec_mqnrjevoniobq";
const ORPHAN_KEY = "sec_mqnle91vjkr2l";
const customSections = [
  { id: CUSTOM_34, name: "Климат кастом 34" },
  { id: "sec_custom_b", name: "Склад кастом" },
];

function customSettings() {
  return { farmSections: JSON.stringify(customSections) };
}

function simulateLegacyLatch({ step, farmLoaded, sections, catalogs, materials }) {
  if (step === "general" && !farmLoaded && sections.length) {
    return {
      farmSectionLines: emptyFarmSectionsState(sections, catalogs, materials),
      farmLoaded: true,
    };
  }
  return null;
}

describe("F-LATCH / ALL_ZERO_REPRO", () => {
  it("OLD: first general enter without settings freezes builtin ids so custom badges are 0", () => {
    const catalogs = { [CUSTOM_34]: catalogLines(34, "c") };
    const materials = materialsFor(34, "c");
    const builtin = resolveFarmSections({});
    const latched = simulateLegacyLatch({
      step: "general",
      farmLoaded: false,
      sections: builtin,
      catalogs,
      materials,
    });
    expect(latched.farmLoaded).toBe(true);
    expect((latched.farmSectionLines[CUSTOM_34] || []).length).toBe(0);
    expect(formatFarmSectionBadge(latched.farmSectionLines, CUSTOM_34)).toBe("…");
  });

  it("NEW: missing custom ids hydrate after settings resolve without F5", () => {
    const catalogs = {
      [CUSTOM_34]: catalogLines(34, "c"),
      [ORPHAN_KEY]: catalogLines(3, "orphan"),
    };
    const materials = materialsFor(34, "c");
    const builtin = resolveFarmSections({});
    const latched = emptyFarmSectionsState(builtin, catalogs, materials);
    const next = reconcileFarmBuilderHydration({
      settings: customSettings(),
      catalogs,
      materials,
      materialsLoaded: true,
      farmType: "проточка",
      farmSectionLines: latched,
      hydratedProjectId: null,
    });
    expect(isFarmSectionMapComplete(next.farmSectionLines, next.sections)).toBe(true);
    expect(next.farmSectionLines[CUSTOM_34].length).toBe(34);
    expect(formatFarmSectionBadge(next.farmSectionLines, CUSTOM_34)).toBe("34 поз.");
    expect(next.farmSectionLines[ORPHAN_KEY]).toBeUndefined();
    expect(latched[builtin[0].id]).toEqual(next.farmSectionLines[builtin[0].id]);
  });
});

describe("readiness is not array length", () => {
  it("treats materialsLoaded true + empty list as resolved", () => {
    expect(farmBuilderSourcesReady({
      settingsResolved: true,
      materialsResolved: true,
      projectResolved: true,
    })).toBe(true);
    const next = reconcileFarmBuilderHydration({
      settings: customSettings(),
      catalogs: { [CUSTOM_34]: catalogLines(2, "c") },
      materials: [],
      materialsLoaded: true,
      farmType: "проточка",
      farmSectionLines: {},
    });
    expect(next.farmReady).toBe(true);
    expect(next.farmSectionLines[CUSTOM_34].length).toBe(2);
  });

  it("does not hydrate while materials source is unresolved even if materials array is empty", () => {
    const next = reconcileFarmBuilderHydration({
      settings: customSettings(),
      catalogs: { [CUSTOM_34]: catalogLines(2, "c") },
      materials: [],
      materialsLoaded: false,
      farmType: "проточка",
      farmSectionLines: {},
    });
    expect(next.farmReady).toBe(false);
    expect(next.farmSectionLines?.[CUSTOM_34]).toBeUndefined();
  });
});

describe("section-id completeness", () => {
  it("missing key is NOT hydrated / NOT zero rows", () => {
    const map = { sec_a: [{ id: "ln1" }] };
    expect(farmSectionDraftRowCount(map, "sec_b")).toBeNull();
    expect(missingFarmSectionIds(map, [{ id: "sec_a" }, { id: "sec_b" }])).toEqual(["sec_b"]);
    expect(() => assertFarmSectionMapComplete(map, [{ id: "sec_a" }, { id: "sec_b" }])).toThrow(
      BUILDER_FARM_HYDRATION_MESSAGE,
    );
  });

  it("present section with zero included is hydrated", () => {
    const lines = catalogLines(34, "c").map((ln) => ({ ...ln, included: false }));
    const map = { [CUSTOM_34]: lines };
    expect(isFarmSectionMapComplete(map, [{ id: CUSTOM_34 }])).toBe(true);
    expect(formatFarmSectionBadge(map, CUSTOM_34)).toBe("34 поз.");
  });
});

describe("async ordering A–F", () => {
  const catalogs = { [CUSTOM_34]: catalogLines(4, "c") };
  const materials = materialsFor(4, "c");
  const project = {
    id: "p-async",
    items: [{
      id: "it_c_0",
      materialId: "c_0",
      section: "Климат кастом 34",
      module: "Климат кастом 34",
      farmSectionId: CUSTOM_34,
      qty: 9,
      price: 77,
      priceOverridden: true,
      includedInProject: true,
      specComment: "KEEP",
    }],
  };

  function run(order) {
    let state = {
      settings: null,
      catalogs: {},
      materials: [],
      materialsLoaded: false,
      project: null,
      projectId: "p-async",
      farmType: "проточка",
      farmSectionLines: {},
      hydratedProjectId: null,
    };
    const apply = (event) => {
      if (event === "settings") state = { ...state, settings: customSettings(), catalogs };
      if (event === "catalogs") state = { ...state, catalogs };
      if (event === "materials") state = { ...state, materials, materialsLoaded: true };
      if (event === "project") state = { ...state, project, projectLoading: false };
      state = reconcileFarmBuilderHydration(state);
    };
    for (const event of order) apply(event);
    return state;
  }

  const expected = (state) => {
    const line = state.farmSectionLines[CUSTOM_34].find((ln) => ln.materialId === "c_0");
    expect(state.farmReady).toBe(true);
    expect(state.farmSectionLines[CUSTOM_34].length).toBe(4);
    expect(line.qty).toBe(9);
    expect(line.price).toBe(77);
    expect(line.priceOverridden).toBe(true);
    expect(line.specComment).toBe("KEEP");
    expect(line.included).toBe(true);
  };

  it("A settings → catalogs → materials → project", () => {
    expected(run(["settings", "catalogs", "materials", "project"]));
  });
  it("B project → settings → catalogs → materials", () => {
    expected(run(["project", "settings", "catalogs", "materials"]));
  });
  it("C materials → project → settings/catalogs", () => {
    expected(run(["materials", "project", "settings"]));
  });
  it("D project/settings loaded while materials delayed then arrive", () => {
    let state = run(["project", "settings"]);
    expect(state.farmReady).toBe(false);
    state = reconcileFarmBuilderHydration({ ...state, materials, materialsLoaded: true });
    expected(state);
  });
});

describe("F-REHYDRATE / draft sentinel stability", () => {
  it("materials refresh after local edits does not rebuild the map", () => {
    const catalogs = { [CUSTOM_34]: catalogLines(5, "c") };
    const materials = materialsFor(5, "c");
    let state = reconcileFarmBuilderHydration({
      settings: customSettings(),
      catalogs,
      materials,
      materialsLoaded: true,
      project: { id: "p1", items: [] },
      projectId: "p1",
      farmType: "проточка",
      farmSectionLines: {},
    });
    const edited = state.farmSectionLines[CUSTOM_34].map((ln, i) => i === 0
      ? {
        ...ln,
        included: true,
        qty: 42,
        price: 999,
        priceOverridden: true,
        link: "https://override",
        linkOverridden: true,
        linkAlt: "https://alt",
        linkAltOverridden: true,
        specComment: "SENTINEL-0",
      }
      : ln);
    state = {
      ...state,
      farmSectionLines: { ...state.farmSectionLines, [CUSTOM_34]: edited },
    };
    const refreshed = materials.map((m) => ({ ...m }));
    const next = reconcileFarmBuilderHydration({
      ...state,
      materials: refreshed,
      materialsLoaded: true,
    });
    const line = next.farmSectionLines[CUSTOM_34][0];
    expect(line.qty).toBe(42);
    expect(line.price).toBe(999);
    expect(line.priceOverridden).toBe(true);
    expect(line.linkOverridden).toBe(true);
    expect(line.linkAltOverridden).toBe(true);
    expect(line.specComment).toBe("SENTINEL-0");
    expect(line.included).toBe(true);
    expect(line.id).toBe(edited[0].id);
  });

  it("100 hydrate/enrich/section-switch cycles do not drift sentinels or leak rows", () => {
    const catalogs = { [CUSTOM_34]: catalogLines(5, "c"), sec_custom_b: catalogLines(2, "b") };
    const materials = [...materialsFor(5, "c"), ...materialsFor(2, "b")];
    let state = reconcileFarmBuilderHydration({
      settings: customSettings(),
      catalogs,
      materials,
      materialsLoaded: true,
      farmType: "проточка",
      farmSectionLines: {},
    });
    const sentinels = state.farmSectionLines[CUSTOM_34].map((ln, i) => ({
      id: ln.id,
      included: i === 1,
      qty: 10 + i,
      price: 100 + i,
      priceOverridden: true,
      link: `https://s/${i}`,
      linkOverridden: true,
      specComment: `SPEC-${i}`,
    }));
    state = {
      ...state,
      farmSectionLines: {
        ...state.farmSectionLines,
        [CUSTOM_34]: state.farmSectionLines[CUSTOM_34].map((ln, i) => ({ ...ln, ...sentinels[i] })),
      },
    };
    for (let cycle = 0; cycle < 100; cycle++) {
      state = reconcileFarmBuilderHydration({
        ...state,
        materials: materials.map((m) => ({ ...m })),
        activeSectionId: cycle % 2 ? CUSTOM_34 : "sec_custom_b",
      });
      const lines = state.farmSectionLines[CUSTOM_34];
      expect(lines.map((ln) => ln.id)).toEqual(sentinels.map((s) => s.id));
      for (let i = 0; i < 5; i++) {
        expect(lines[i].included).toBe(sentinels[i].included);
        expect(lines[i].qty).toBe(sentinels[i].qty);
        expect(lines[i].price).toBe(sentinels[i].price);
        expect(lines[i].specComment).toBe(sentinels[i].specComment);
        expect(lines[i].link).toBe(sentinels[i].link);
        expect(lines[i].specComment).not.toBe(sentinels[(i + 1) % 5].specComment);
      }
    }
  });
});

describe("F-MAT photo recovery", () => {
  it("fills only empty catalog display fields when materials arrive", () => {
    const blank = {
      id: "ln1",
      materialId: "m1",
      name: "",
      imageUrl: "",
      photoUrl: "",
      unit: "",
      qty: 7,
      price: 55,
      priceOverridden: true,
      link: "https://keep",
      linkOverridden: true,
      included: true,
      specComment: "NOTE",
    };
    const filled = enrichEmptyCatalogDisplayFields(blank, [{
      id: "m1",
      name: "Насос",
      imageUrl: "https://img/pump.jpg",
      unit: "шт.",
      basePrice: 1,
    }]);
    expect(filled.name).toBe("Насос");
    expect(filled.imageUrl).toBe("https://img/pump.jpg");
    expect(filled.unit).toBe("шт.");
    expect(filled.qty).toBe(7);
    expect(filled.price).toBe(55);
    expect(filled.link).toBe("https://keep");
    expect(filled.included).toBe(true);
    expect(filled.specComment).toBe("NOTE");
  });

  it("materials arrival after hydrate restores photo/name without map reset", () => {
    const catalogs = { [CUSTOM_34]: catalogLines(3, "c") };
    let state = reconcileFarmBuilderHydration({
      settings: customSettings(),
      catalogs,
      materials: [],
      materialsLoaded: true,
      farmType: "проточка",
      farmSectionLines: {},
    });
    const ids = state.farmSectionLines[CUSTOM_34].map((ln) => ln.id);
    state = {
      ...state,
      farmSectionLines: {
        ...state.farmSectionLines,
        [CUSTOM_34]: state.farmSectionLines[CUSTOM_34].map((ln, i) => ({
          ...ln,
          qty: 3 + i,
          specComment: `S${i}`,
          included: i === 0,
        })),
      },
    };
    expect(state.farmSectionLines[CUSTOM_34][0].name).toBe("");
    const next = reconcileFarmBuilderHydration({
      ...state,
      materials: materialsFor(3, "c"),
    });
    expect(next.farmSectionLines[CUSTOM_34].map((ln) => ln.id)).toEqual(ids);
    expect(next.farmSectionLines[CUSTOM_34][0].name).toBe("Материал c 0");
    expect(next.farmSectionLines[CUSTOM_34][0].imageUrl).toContain("c_0");
    expect(next.farmSectionLines[CUSTOM_34][0].qty).toBe(3);
    expect(next.farmSectionLines[CUSTOM_34][0].specComment).toBe("S0");
    expect(next.farmSectionLines[CUSTOM_34][0].included).toBe(true);
  });
});

describe("F-SPEC round-trip", () => {
  it("projectItemToBuilderLine restores specComment and does not copy clientNote", () => {
    const line = projectItemToBuilderLine({
      id: "it1",
      name: "Позиция",
      qty: 1,
      clientNote: "Вытяжка: 1 шт",
      specComment: "PROJECT COMMENT",
      farmSectionId: CUSTOM_34,
    });
    expect(line.specComment).toBe("PROJECT COMMENT");
    expect(line.clientNote).toBe("Вытяжка: 1 шт");
    expect(line.farmSectionId).toBe(CUSTOM_34);
  });

  it("lineToProjectItem persists farmSectionId and specComment", () => {
    const item = lineToProjectItem({
      id: "ln1",
      name: "Позиция",
      qty: 2,
      included: true,
      specComment: "C",
      farmSectionId: CUSTOM_34,
    }, "Климат кастом 34", 0);
    expect(item.specComment).toBe("C");
    expect(item.farmSectionId).toBe(CUSTOM_34);
  });
});

describe("FLOW_NOTE_CHARACTERIZATION", () => {
  it("flowSpecs note stays on clientNote and specComment stays independent", () => {
    const note = flowSpecsClientNote([{ qty: 1, m3h: 0, link: "" }], "Вытяжной вентилятор");
    expect(note).toMatch(/Вытяжка/);
    const line = projectItemToBuilderLine({
      id: "it-flow",
      name: "Вытяжной вентилятор",
      qty: 1,
      clientNote: note,
      specComment: "",
      flowSpecs: [{ qty: 1, m3h: 250, link: "" }],
    });
    expect(line.clientNote).toBe(note);
    expect(line.specComment).toBe("");
  });
});

describe("F-NAME stable identity / legacy preserve", () => {
  it("matches by farmSectionId even when display name drifted", () => {
    const sections = [{ id: CUSTOM_34, name: "Новое имя" }];
    const project = {
      items: [{
        id: "it1",
        materialId: "c_0",
        section: "Старое имя",
        farmSectionId: CUSTOM_34,
        qty: 4,
        includedInProject: true,
      }],
    };
    const lines = farmSectionLinesFromProject(
      project,
      sections,
      { [CUSTOM_34]: catalogLines(2, "c") },
      materialsFor(2, "c"),
    )[CUSTOM_34];
    const hit = lines.find((ln) => ln.materialId === "c_0");
    expect(hit.qty).toBe(4);
    expect(hit.farmSectionId).toBe(CUSTOM_34);
  });

  it("classifies legacy names as SAFE_EXACT_UNIQUE / AMBIGUOUS / UNMATCHED", () => {
    const sections = [
      { id: "a", name: "Климат" },
      { id: "b", name: "Климат" },
      { id: "c", name: "Склад" },
    ];
    expect(classifyLegacyFarmSectionName("Склад", sections)).toMatchObject({
      status: LEGACY_SECTION_MATCH.SAFE_EXACT_UNIQUE,
      sectionId: "c",
    });
    expect(classifyLegacyFarmSectionName("Климат", sections).status).toBe(LEGACY_SECTION_MATCH.AMBIGUOUS);
    expect(classifyLegacyFarmSectionName("Призрачный раздел", sections).status).toBe(
      LEGACY_SECTION_MATCH.UNMATCHED,
    );
  });

  it("unmatched legacy BUILDER-looking rows are preserved on save", () => {
    const existing = [{
      id: "it_legacy",
      materialId: "m_old",
      name: "Старая позиция",
      section: "Раздел которого нет",
      module: "Раздел которого нет",
      qty: 3,
      includedInProject: true,
      enabled: true,
    }];
    const result = buildProjectItemsAfterBuilderSave({
      existingItems: existing,
      generatedBuilderItems: [],
      builderContext: {
        farmSectionNames: new Set(["Климат кастом 34"]),
        farmSectionIds: new Set([CUSTOM_34]),
      },
    });
    expect(result.removedBuilderIds).not.toContain("it_legacy");
    expect(result.items.find((it) => it.id === "it_legacy")).toBeTruthy();
  });
});

describe("F-SAVE fail-closed vs legit zero selection", () => {
  const farmRow = (over = {}) => ({
    id: "ln_farm",
    materialId: "c_0",
    name: "Позиция",
    section: "Климат кастом 34",
    module: "Климат кастом 34",
    qty: 2,
    includedInProject: true,
    enabled: true,
    ...over,
  });

  it("name-only context has no delete authority over farm rows", () => {
    // The old destructive path: display names echoed by the caller were enough
    // to drop a row that was simply absent from the payload.
    const res = buildProjectItemsAfterBuilderSave({
      existingItems: [farmRow()],
      generatedBuilderItems: [],
      builderContext: { farmSectionNames: new Set(["Климат кастом 34"]) },
    });
    expect(res.removedBuilderIds).not.toContain("ln_farm");
    expect(res.unprovenFarmIds).toContain("ln_farm");
    expect(res.items.find((it) => it.id === "ln_farm")).toBeTruthy();
  });

  it("proven authority over the row's section restores the delete", () => {
    const res = buildProjectItemsAfterBuilderSave({
      existingItems: [farmRow({ farmSectionId: CUSTOM_34 })],
      generatedBuilderItems: [],
      builderContext: {
        farmSectionNames: new Set(["Климат кастом 34"]),
        farmSectionAuthority: new Set([CUSTOM_34]),
        resolvedFarmSections: customSections,
      },
    });
    expect(res.removedBuilderIds).toContain("ln_farm");
  });

  /** What the backend passes on a proven save: ownership signal + server domain. */
  const ownedContext = (over = {}) => ({
    farmSectionNames: new Set(customSections.map((s) => s.name)),
    farmSectionIds: new Set(customSections.map((s) => s.id)),
    resolvedFarmSections: customSections,
    ...over,
  });

  it("authority over other sections never reaches this row", () => {
    const res = buildProjectItemsAfterBuilderSave({
      existingItems: [farmRow({ farmSectionId: CUSTOM_34 })],
      generatedBuilderItems: [],
      builderContext: ownedContext({ farmSectionAuthority: new Set(["sec_somewhere_else"]) }),
    });
    expect(res.removedBuilderIds).not.toContain("ln_farm");
    expect(res.unprovenFarmIds).toContain("ln_farm");
    expect(res.items.find((it) => it.id === "ln_farm")).toBeTruthy();
  });

  it("legacy SAFE_EXACT_UNIQUE row participates once its mapped section is authoritative", () => {
    const legacy = farmRow({ id: "ln_legacy_safe", farmSectionId: "" });
    const withAuthority = buildProjectItemsAfterBuilderSave({
      existingItems: [legacy],
      generatedBuilderItems: [],
      builderContext: ownedContext({ farmSectionAuthority: new Set([CUSTOM_34]) }),
    });
    expect(withAuthority.removedBuilderIds).toContain("ln_legacy_safe");
  });

  it("legacy AMBIGUOUS name is never auto-assigned, so never deletable", () => {
    const legacy = farmRow({ id: "ln_legacy_safe", farmSectionId: "" });
    const dupSections = [...customSections, { id: "dup", name: "Климат кастом 34" }];
    const ambiguous = buildProjectItemsAfterBuilderSave({
      existingItems: [legacy],
      generatedBuilderItems: [],
      builderContext: ownedContext({
        farmSectionAuthority: new Set([CUSTOM_34, "dup"]),
        resolvedFarmSections: dupSections,
      }),
    });
    expect(ambiguous.removedBuilderIds).not.toContain("ln_legacy_safe");
    expect(ambiguous.unprovenFarmIds).toContain("ln_legacy_safe");
  });

  it("legacy UNMATCHED name is never deletable even under full authority", () => {
    const ghost = farmRow({ id: "ln_ghost", farmSectionId: "", section: "Раздела нет", module: "Раздела нет" });
    const res = buildProjectItemsAfterBuilderSave({
      existingItems: [ghost],
      generatedBuilderItems: [],
      builderContext: ownedContext({
        farmSectionNames: new Set([...customSections.map((s) => s.name), "Раздела нет"]),
        farmSectionAuthority: new Set(customSections.map((s) => s.id)),
      }),
    });
    expect(res.removedBuilderIds).not.toContain("ln_ghost");
    expect(res.unprovenFarmIds).toContain("ln_ghost");
  });

  it("missing section map never means delete everything", () => {
    expect(mustAssertFarmHydration(
      { builderSave: true, items: [] },
      {
        existingItems: [{ section: "Климат кастом 34", module: "Климат кастом 34" }],
        resolvedSections: customSections,
      },
    )).toBe(true);
    expect(() => assertBuilderFarmHydrationPayload(
      { builderFarmHydration: { ready: true, sectionIds: [] } },
      { resolvedSections: customSections },
    )).toThrow();
    const err = farmBuilderHydrationError();
    expect(err.code).toBe(BUILDER_FARM_HYDRATION_INCOMPLETE);
  });

  it("fully hydrated 34 draft / 0 included is a valid save payload", () => {
    const lines = catalogLines(34, "c").map((ln) => ({ ...ln, included: false, name: "X", qty: 1 }));
    const farmSections = [{
      sectionId: CUSTOM_34,
      sectionName: "Климат кастом 34",
      items: lines,
    }];
    const built = buildProjectFromBuilder({
      form: { name: "P", client: "C", manualParams: {} },
      stellages: [],
      farmSections,
      materials: materialsFor(34, "c"),
      rooms: [],
    });
    expect(built.items.filter((it) => it.farmSectionId === CUSTOM_34)).toHaveLength(0);
    expect(() => assertFarmSectionMapComplete({ [CUSTOM_34]: lines }, [{ id: CUSTOM_34 }])).not.toThrow();
  });
});

describe("price / link override regression", () => {
  it("project overrides survive farmSectionLinesFromProject", () => {
    const materials = materialsFor(1, "c");
    const sections = [{ id: CUSTOM_34, name: "Климат кастом 34" }];
    const [line] = farmSectionLinesFromProject(
      {
        items: [{
          id: "it1",
          materialId: "c_0",
          section: "Климат кастом 34",
          farmSectionId: CUSTOM_34,
          qty: 3,
          price: 125,
          link: "https://project",
          linkAlt: "https://project-alt",
          includedInProject: true,
        }],
      },
      sections,
      { [CUSTOM_34]: catalogLines(1, "c") },
      materials,
    )[CUSTOM_34];
    expect(line).toMatchObject({
      price: 125,
      priceOverridden: true,
      linkOverridden: true,
      linkAltOverridden: true,
    });
  });
});

describe("farm delete authority", () => {
  it("farmDomainSectionIdForItem knows stable ids and unique legacy names only", () => {
    expect(farmDomainSectionIdForItem({ farmSectionId: CUSTOM_34 }, customSections)).toEqual({
      known: true, sectionId: CUSTOM_34,
    });
    expect(farmDomainSectionIdForItem({ section: "Климат кастом 34" }, customSections)).toEqual({
      known: true, sectionId: CUSTOM_34,
    });
    expect(farmDomainSectionIdForItem({ section: "Раздела нет" }, customSections).known).toBe(false);
    expect(farmDomainSectionIdForItem({ section: "" }, customSections).known).toBe(false);
    expect(farmDomainSectionIdForItem(
      { section: "Дубль" },
      [{ id: "a", name: "Дубль" }, { id: "b", name: "Дубль" }],
    ).known).toBe(false);
  });

  it("isFarmDeleteAuthorized fails closed without a declared domain", () => {
    const row = { farmSectionId: CUSTOM_34 };
    expect(isFarmDeleteAuthorized(row, {})).toBe(false);
    expect(isFarmDeleteAuthorized(row, { farmSectionAuthority: new Set() })).toBe(false);
    expect(isFarmDeleteAuthorized(row, { farmSectionAuthority: [] })).toBe(false);
    expect(isFarmDeleteAuthorized(row, { farmSectionAuthority: new Set(["other"]) })).toBe(false);
    expect(isFarmDeleteAuthorized(row, { farmSectionAuthority: new Set([CUSTOM_34]) })).toBe(true);
    expect(isFarmDeleteAuthorized(row, { farmSectionAuthority: [CUSTOM_34] })).toBe(true);
  });

  it("server authority is resolved sections narrowed by the declaration, never widened", () => {
    const resolvedSections = customSections;
    const all = resolvedSections.map((s) => s.id);
    expect(resolveServerFarmSectionAuthority(
      { builderFarmHydration: { ready: true, sectionIds: [...all, "forged_extra"] } },
      { resolvedSections },
    )).toEqual(new Set(all));
    expect(resolveServerFarmSectionAuthority(
      { builderFarmHydration: { ready: true, sectionIds: ["forged_extra"] } },
      { resolvedSections },
    )).toBeUndefined();
    expect(resolveServerFarmSectionAuthority({}, { resolvedSections })).toBeUndefined();
    expect(resolveServerFarmSectionAuthority(
      { builderFarmHydration: { ready: false, sectionIds: all } },
      { resolvedSections },
    )).toBeUndefined();
    expect(resolveServerFarmSectionAuthority(
      { builderFarmHydration: true },
      { resolvedSections },
    )).toBeUndefined();
  });

  it("buildBuilderFarmHydration declares what was actually hydrated", () => {
    const sections = [{ id: "a" }, { id: "b" }];
    expect(buildBuilderFarmHydration(sections, { a: [], b: [] })).toEqual({
      ready: true, sectionIds: ["a", "b"],
    });
    expect(buildBuilderFarmHydration(sections, { a: [] })).toEqual({
      ready: false, sectionIds: ["a"],
    });
    expect(buildBuilderFarmHydration(sections, {})).toEqual({ ready: false, sectionIds: [] });
    expect(buildBuilderFarmHydration([], {})).toEqual({ ready: false, sectionIds: [] });
    // Legacy two-arg-less call still echoes the resolved list.
    expect(buildBuilderFarmHydration(sections)).toEqual({ ready: true, sectionIds: ["a", "b"] });
  });
});

describe("mutation proofs", () => {
  it("fails if a missing sec.id is reported as a complete map", () => {
    const sections = [{ id: "a" }, { id: "b" }];
    expect(isFarmSectionMapComplete({ a: [], b: [] }, sections)).toBe(true);
    expect(isFarmSectionMapComplete({ a: [] }, sections)).toBe(false);
    expect(isFarmSectionMapComplete({ b: [] }, sections)).toBe(false);
    expect(isFarmSectionMapComplete({}, sections)).toBe(false);
    expect(isFarmSectionMapComplete({ a: [], b: null }, sections)).toBe(false);
    expect(isFarmSectionMapComplete({ a: [], b: [], extra: [] }, sections)).toBe(true);
  });

  it("fails if missing sec.id is treated as []", () => {
    expect(farmSectionDraftRowCount({}, CUSTOM_34)).not.toBe(0);
    expect(farmSectionDraftRowCount({}, CUSTOM_34)).toBeNull();
  });

  it("fails if farm hydration may run from builtin sections before settings resolve", () => {
    const builtin = FARM_SECTIONS;
    const next = reconcileFarmBuilderHydration({
      settings: null,
      catalogs: {},
      materials: materialsFor(1, "c"),
      materialsLoaded: true,
      farmSectionLines: {},
      farmType: "проточка",
    });
    expect(next.farmReady).toBe(false);
    for (const sec of builtin) {
      expect(Array.isArray(next.farmSectionLines?.[sec.id])).toBe(false);
    }
  });

  it("fails if matching authority reverts to display-name when farmSectionId exists", () => {
    expect(farmItemBelongsToSection(
      { farmSectionId: CUSTOM_34, section: "Другое имя" },
      { id: CUSTOM_34, name: "Новое" },
      [{ id: CUSTOM_34, name: "Новое" }],
    )).toBe(true);
    expect(farmItemBelongsToSection(
      { section: "Новое" },
      { id: "other", name: "Новое" },
      [{ id: CUSTOM_34, name: "Новое" }, { id: "other", name: "Новое" }],
    )).toBe(false);
  });
});

import fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  PROJECT_MARKET_HINT,
  PROJECT_MARKET_OPTIONS,
  countForeignLinkedItems,
  foreignItemsWarning,
  foreignLinkedItems,
  filterMaterialsForDraftMarket,
  normalizeProjectMarket,
  projectMarketErrorMessage,
  projectMarketLabel,
  requiresForeignSwitchConfirmation,
  runProjectMarketMutation,
} from "../src/lib/projectMarket.js";
import { resolvePickableMaterials } from "../src/components/SpecPickerTable.jsx";
import { buildNewProjectPayload } from "../shared/projectCreation.js";
import { buildProjectFromBuilder } from "../src/lib/projectBuilder.js";

const D1 = { id: "D1", catalogScope: "domestic" };
const F1 = { id: "F1", catalogScope: "foreign" };
const F2 = { id: "F2", catalogScope: "foreign" };
const LEGACY = { id: "L1" };

function item(id, materialId) {
  return { id, materialId };
}

describe("M4 project market labels", () => {
  it("maps internal values to admin labels without exposing the enum", () => {
    expect(projectMarketLabel({ marketScope: "domestic" })).toBe("Россия");
    expect(projectMarketLabel({ marketScope: "foreign" })).toBe("За рубежом");
    expect(projectMarketLabel({})).toBe("Россия");
    expect(PROJECT_MARKET_OPTIONS.map((o) => o.label)).toEqual(["Россия", "За рубежом"]);
  });

  it("normalizes anything unknown to the domestic default", () => {
    expect(normalizeProjectMarket("foreign")).toBe("foreign");
    expect(normalizeProjectMarket("domestic")).toBe("domestic");
    expect(normalizeProjectMarket("nonsense")).toBe("domestic");
    expect(normalizeProjectMarket(undefined)).toBe("domestic");
  });

  it("never mentions a country, a currency or FX in the hint", () => {
    expect(PROJECT_MARKET_HINT).not.toMatch(/UAE|Dubai|Дубай|ОАЭ|AED|₽|курс|конверт/i);
    expect(PROJECT_MARKET_HINT).toContain("Россия");
    expect(PROJECT_MARKET_HINT).toContain("За рубежом");
  });
});

describe("M4.1 unsaved /new picker scope", () => {
  const globalMaterials = [
    { ...D1, name: "Domestic D1", status: "active" },
    { ...F1, name: "Foreign F1", status: "active" },
    { ...LEGACY, name: "Legacy domestic", status: "active" },
  ];
  const ids = (materials) => materials.map((material) => material.id);

  it("offers domestic and legacy-domestic materials only for the default / invalid draft", () => {
    expect(ids(filterMaterialsForDraftMarket(globalMaterials, "domestic"))).toEqual(["D1", "L1"]);
    expect(ids(filterMaterialsForDraftMarket(globalMaterials, undefined))).toEqual(["D1", "L1"]);
    expect(ids(filterMaterialsForDraftMarket(globalMaterials, "malformed"))).toEqual(["D1", "L1"]);
  });

  it("offers both catalogues for an unsaved foreign draft", () => {
    expect(ids(filterMaterialsForDraftMarket(globalMaterials, "foreign"))).toEqual(["D1", "F1", "L1"]);
  });

  it("follows live domestic → foreign → domestic draft toggles without stale candidates", () => {
    expect(ids(filterMaterialsForDraftMarket(globalMaterials, "domestic"))).not.toContain("F1");
    expect(ids(filterMaterialsForDraftMarket(globalMaterials, "foreign"))).toContain("F1");
    expect(ids(filterMaterialsForDraftMarket(globalMaterials, "domestic"))).not.toContain("F1");
  });

  it("does not mutate or narrow the global material store", () => {
    const before = structuredClone(globalMaterials);
    filterMaterialsForDraftMarket(globalMaterials, "domestic");
    filterMaterialsForDraftMarket(globalMaterials, "foreign");
    expect(globalMaterials).toEqual(before);
    expect(ids(globalMaterials)).toContain("F1");
  });

  it("treats an explicit empty candidate list as authoritative", () => {
    expect(resolvePickableMaterials(globalMaterials, [])).toEqual([]);
    const pickerSource = fs.readFileSync("src/components/SpecPickerTable.jsx", "utf8");
    expect(pickerSource).not.toContain("pickableMaterials || materials");
  });

  it("uses the global list only when the separate candidate prop is omitted", () => {
    expect(resolvePickableMaterials(globalMaterials, undefined)).toBe(globalMaterials);
    expect(resolvePickableMaterials(globalMaterials, null)).toEqual([]);
  });
});

describe("M4 foreign-item detection is factual", () => {
  const materials = [D1, F1, F2, LEGACY];

  it("counts only rows whose material actually resolves as foreign", () => {
    const items = [item("a", "D1"), item("b", "F1"), item("c", "F2")];
    expect(countForeignLinkedItems(items, materials)).toBe(2);
    expect(foreignLinkedItems(items, materials).map((i) => i.id)).toEqual(["b", "c"]);
  });

  it("does not count manual rows that have no material at all", () => {
    expect(countForeignLinkedItems([item("m1", null), item("m2", "")], materials)).toBe(0);
  });

  it("does not inflate the count with missing or deleted materials", () => {
    // An unresolvable link is unknown, not foreign. Counting it would make the
    // admin act on a warning that overstates the situation.
    const items = [item("a", "GONE"), item("b", "F1")];
    expect(countForeignLinkedItems(items, materials)).toBe(1);
    expect(countForeignLinkedItems(items, [])).toBe(0);
  });

  it("treats a legacy material with no stored scope as domestic", () => {
    expect(countForeignLinkedItems([item("a", "L1")], materials)).toBe(0);
  });
});

describe("M4 switch warning", () => {
  it("uses grammatically correct Russian counts", () => {
    expect(foreignItemsWarning(1)).toContain("1 зарубежная позиция");
    expect(foreignItemsWarning(3)).toContain("3 зарубежные позиции");
    expect(foreignItemsWarning(5)).toContain("5 зарубежных позиций");
    expect(foreignItemsWarning(11)).toContain("11 зарубежных позиций");
    expect(foreignItemsWarning(21)).toContain("21 зарубежная позиция");
  });

  it("says the rows stay and never implies deletion", () => {
    const text = foreignItemsWarning(3);
    expect(text).toContain("останутся в проекте");
    expect(text).toContain("новые зарубежные материалы добавить будет нельзя");
    expect(text).not.toMatch(/удал|удалены|будут заменены|заменит/i);
  });

  it("returns nothing when there is nothing to warn about", () => {
    expect(foreignItemsWarning(0)).toBe("");
  });

  it("only demands confirmation when switching to Россия with foreign rows present", () => {
    expect(requiresForeignSwitchConfirmation("domestic", 3)).toBe(true);
    expect(requiresForeignSwitchConfirmation("domestic", 0)).toBe(false);
    // going to «За рубежом» only widens what is allowed — nothing to confirm
    expect(requiresForeignSwitchConfirmation("foreign", 3)).toBe(false);
  });
});

describe("M4 market conflict messages", () => {
  it("translates the M2 availability rejection into readable Russian", () => {
    const message = projectMarketErrorMessage({ code: "MATERIAL_NOT_AVAILABLE_FOR_PROJECT_MARKET" });
    expect(message).toContain("недоступен");
    expect(message).toContain("«Россия»");
    expect(message).not.toMatch(/MATERIAL_NOT_AVAILABLE|409|undefined/);
  });

  it("returns empty for unrelated errors so existing handling still applies", () => {
    expect(projectMarketErrorMessage({ code: "REVISION_CONFLICT" })).toBe("");
    expect(projectMarketErrorMessage(new Error("network"))).toBe("");
    expect(projectMarketErrorMessage(null)).toBe("");
  });

  it("absorbs M2 rejection, refreshes authority and reports the friendly error", async () => {
    const refreshAuthority = vi.fn(async () => {});
    const showError = vi.fn();
    const result = await runProjectMarketMutation({
      mutate: async () => {
        throw Object.assign(new Error("raw"), { code: "MATERIAL_NOT_AVAILABLE_FOR_PROJECT_MARKET" });
      },
      refreshAuthority,
      showError,
    });
    expect(result.ok).toBe(false);
    expect(refreshAuthority).toHaveBeenCalledTimes(1);
    expect(showError).toHaveBeenCalledWith(expect.stringContaining("недоступен"));
  });

  it("keeps unrelated failures readable without an availability refetch", async () => {
    const refreshAuthority = vi.fn(async () => {});
    const showError = vi.fn();
    const result = await runProjectMarketMutation({
      mutate: async () => { throw new Error("Сеть недоступна"); },
      refreshAuthority,
      showError,
    });
    expect(result.ok).toBe(false);
    expect(refreshAuthority).not.toHaveBeenCalled();
    expect(showError).toHaveBeenCalledWith("Сеть недоступна");
  });
});

describe("M4 UI wiring contracts", () => {
  const read = (relative) => fs.readFileSync(new URL(relative, import.meta.url), "utf8");
  const editor = read("../src/pages/admin/SpecEditorPage.jsx");
  const builder = read("../src/pages/admin/ProjectBuilderPage.jsx");
  const picker = read("../src/components/SpecPickerTable.jsx");
  const importer = read("../src/components/ImportFromProjectModal.jsx");
  const availabilityHook = read("../src/lib/useProjectAvailableMaterials.js");
  const api = read("../src/lib/api.js");

  it("keeps persisted resolution global and new choices explicitly project-scoped", () => {
    expect(picker).toContain("pickableMaterials");
    expect(picker).toContain("resolvePickableMaterials(materials, pickableMaterials)");
    expect(picker).toContain("pickableMaterials === undefined");
    // Per-surface wiring is asserted individually in
    // "M4 Builder picker surfaces" below — a repo-wide toContain() would be
    // satisfied by one picker while the other silently regressed.
    expect(builder.match(/pickableMaterials=\{builderPickableMaterials\}/g)).toHaveLength(2);
    expect(editor).toContain("materials={availableMaterials}");
    expect(editor).toContain("const materials = state.materials");
  });

  it("uses draft-local filtering only before create and saved M2 authority after create", () => {
    expect(builder).toContain("filterMaterialsForDraftMarket(state.materials, form.marketScope)");
    expect(builder).toMatch(
      /const builderPickableMaterials = loadedProject\?\.id\s*\? \(projectAvailableReady \? projectAvailableMaterials : \[\]\)\s*:\s*draftPickableMaterials/,
    );
    expect(builder).not.toMatch(/loadedProject\?\.id[\s\S]{0,160}: null/);
  });

  it("does not flash the global catalogue while a saved Builder project is loading availability", () => {
    expect(builder).toMatch(/loadedProject\?\.id[\s\S]*projectAvailableReady \? projectAvailableMaterials : \[\]/);
    expect(availabilityHook).toMatch(/setMaterials\(\[\]\)[\s\S]*setReady\(false\)[\s\S]*load\(\)/);
  });

  it("uses only project id as picker network authority", () => {
    expect(api).toContain("getProjectAvailableMaterials: (projectId)");
    const method = api.slice(api.indexOf("getProjectAvailableMaterials:"), api.indexOf("getMaterialTranslationCoverage:"));
    expect(method).toContain("/available-materials");
    expect(method).not.toMatch(/marketScope|catalogScopes|allowedScopes/);
    const unsavedBranch = availabilityHook.slice(
      availabilityHook.indexOf("if (!projectId)"),
      availabilityHook.indexOf("const seq = requestSeq.current + 1"),
    );
    expect(unsavedBranch).toContain("return Promise.resolve([])");
    expect(unsavedBranch).not.toContain("getProjectAvailableMaterials");
  });

  it("wires the market selector into the real /new builder route", () => {
    const app = fs.readFileSync("src/App.jsx", "utf8");
    const projectBuilder = fs.readFileSync("src/lib/projectBuilder.js", "utf8");
    expect(app).toMatch(/path="\/new"[^\n]*ProjectBuilderPage/);
    expect(builder).toContain('aria-label="Рынок проекта"');
    expect(builder).toContain("marketScope: MARKET_SCOPE_DOMESTIC");
    expect(builder).toMatch(/setForm\(\{[\s\S]*marketScope: normalizeProjectMarket\(project\.marketScope\)/);
    expect(projectBuilder).toMatch(/return \{\s*\.\.\.form,/);
  });

  it("funnels adds, duplicate call sites, import and templates through handled async mutations", () => {
    expect(editor.match(/actions\.itemAdd\(/g)).toHaveLength(1);
    expect(editor.match(/onDuplicate=\{[^\n]*addProjectItem/g)).toHaveLength(2);
    expect(editor).toMatch(/actions\.applySectionTemplate[\s\S]*runProjectMarketMutation|runProjectMarketMutation[\s\S]*actions\.applySectionTemplate/);
    expect(importer).toContain("runProjectMarketMutation");
    expect(importer).toContain("actions.importFromProject");
  });
});

/**
 * The Builder renders TWO independent picker surfaces (the draft/stellage
 * picker and the farm-section picker). Both must obey the same two-list
 * contract, so each call site is asserted on its own: a whole-file
 * `toContain("materials={state.materials}")` stays green while one surface
 * regresses, because the other occurrence still satisfies it.
 */
describe("M4 Builder picker surfaces", () => {
  const builder = fs.readFileSync(
    new URL("../src/pages/admin/ProjectBuilderPage.jsx", import.meta.url),
    "utf8",
  );

  /** Each `<SpecPickerTable … />` element in source order. */
  function pickerCallSites(source) {
    const sites = [];
    let from = 0;
    for (;;) {
      const start = source.indexOf("<SpecPickerTable", from);
      if (start === -1) break;
      const end = source.indexOf("/>", start);
      expect(end, "unterminated <SpecPickerTable ...> element").toBeGreaterThan(start);
      sites.push(source.slice(start, end + 2));
      from = end + 2;
    }
    return sites;
  }

  /** Exact JSX expression bound to a prop, e.g. materials={state.materials}. */
  function propExpression(site, prop) {
    const match = site.match(new RegExp(`\\b${prop}=\\{([^}\\n]*)\\}`));
    return match ? match[1].trim() : null;
  }

  const sites = pickerCallSites(builder);

  it("renders exactly the two known Builder picker surfaces", () => {
    expect(sites).toHaveLength(2);
    // Identify them so a failure names the surface that regressed.
    expect(sites[0]).toContain('catalogLabel="позицию"');
    expect(sites[1]).toContain('catalogLabel="материал"');
  });

  const SURFACES = [
    [0, "draft/stellage picker", 'catalogLabel="позицию"'],
    [1, "farm-section picker", 'catalogLabel="материал"'],
  ];

  it.each(SURFACES)(
    "picker #%i (%s) resolves persisted lines from the GLOBAL store",
    (index, _name, marker) => {
      const site = sites[index];
      expect(site).toContain(marker);
      // Resolution must be the global catalogue verbatim — not the scoped list,
      // which would stop a persisted foreign row from rendering at all.
      expect(propExpression(site, "materials")).toBe("state.materials");
    },
  );

  it.each(SURFACES)(
    "picker #%i (%s) offers NEW choices only from the project-scoped list",
    (index, _name, marker) => {
      const site = sites[index];
      expect(site).toContain(marker);
      expect(propExpression(site, "pickableMaterials")).toBe("builderPickableMaterials");
    },
  );

  it("never lets a picker resolve persisted lines from the scoped candidate list", () => {
    for (const site of sites) {
      expect(propExpression(site, "materials")).not.toBe("builderPickableMaterials");
      expect(propExpression(site, "materials")).not.toBe("projectAvailableMaterials");
      expect(propExpression(site, "materials")).not.toBe("draftPickableMaterials");
    }
  });

  it("keeps the two lists distinct at every surface", () => {
    for (const site of sites) {
      const resolution = propExpression(site, "materials");
      const selection = propExpression(site, "pickableMaterials");
      expect(resolution).toBeTruthy();
      expect(selection).toBeTruthy();
      expect(resolution).not.toBe(selection);
    }
  });
});

/**
 * Market is an availability axis only. It must never imply, default or rewrite
 * a currency, and changing one must leave the other byte-identical.
 *
 * Both creation helpers are covered: `buildNewProjectPayload` (shared create
 * helper) and `buildProjectFromBuilder`, which is what the routed `/new`
 * Builder actually sends.
 */
describe("M4 market and currency stay independent", () => {
  const buildFromBuilder = (form) =>
    buildProjectFromBuilder({ form, stellages: [], farmSections: [], materials: [], rooms: [] });

  const HELPERS = [
    ["buildNewProjectPayload", (form) => buildNewProjectPayload({ name: "n", client: "c", ...form })],
    ["buildProjectFromBuilder (/new route)", (form) => buildFromBuilder({ name: "n", client: "c", ...form })],
  ];

  describe.each(HELPERS)("%s", (_label, build) => {
    it("A. foreign + RUB stays foreign + RUB", () => {
      const out = build({ marketScope: "foreign", currency: "RUB", currencyCode: "RUB" });
      expect(out.marketScope).toBe("foreign");
      expect(out.currency).toBe("RUB");
      expect(out.currencyCode).toBe("RUB");
    });

    it("B. foreign + AED stays foreign + AED", () => {
      const out = build({ marketScope: "foreign", currency: "AED", currencyCode: "AED" });
      expect(out.marketScope).toBe("foreign");
      expect(out.currency).toBe("AED");
      expect(out.currencyCode).toBe("AED");
    });

    it("C. domestic + AED stays domestic + AED", () => {
      const out = build({ marketScope: "domestic", currency: "AED", currencyCode: "AED" });
      expect(out.marketScope).toBe("domestic");
      expect(out.currency).toBe("AED");
      expect(out.currencyCode).toBe("AED");
    });

    it("D. switching ONLY the market domestic -> foreign leaves the currency at RUB", () => {
      const form = { currency: "RUB", currencyCode: "RUB" };
      const before = build({ ...form, marketScope: "domestic" });
      const after = build({ ...form, marketScope: "foreign" });
      expect(before.marketScope).toBe("domestic");
      expect(after.marketScope).toBe("foreign");
      expect(after.currency).toBe("RUB");
      expect(after.currencyCode).toBe("RUB");
      // Nothing but the market may move.
      expect({ ...after, marketScope: null }).toEqual({ ...before, marketScope: null });
    });

    it("E. switching ONLY the market foreign -> domestic leaves the currency at RUB", () => {
      const form = { currency: "RUB", currencyCode: "RUB" };
      const before = build({ ...form, marketScope: "foreign" });
      const after = build({ ...form, marketScope: "domestic" });
      expect(before.marketScope).toBe("foreign");
      expect(after.marketScope).toBe("domestic");
      expect(after.currency).toBe("RUB");
      expect(after.currencyCode).toBe("RUB");
      expect({ ...after, marketScope: null }).toEqual({ ...before, marketScope: null });
    });

    it("never derives AED (or any currency) from a foreign market", () => {
      const defaulted = build({ marketScope: "foreign" });
      expect(String(defaulted.currency ?? "")).not.toBe("AED");
      expect(String(defaulted.currencyCode ?? "")).not.toBe("AED");
      // and the default is whatever the domestic default is — market-invariant
      expect(defaulted.currency).toEqual(build({ marketScope: "domestic" }).currency);
      expect(defaulted.currencyCode).toEqual(build({ marketScope: "domestic" }).currencyCode);
    });

    it("never derives a market from the currency", () => {
      // A foreign-looking currency must never promote the project to the
      // foreign catalogue. (Only the shared create helper defaults an absent
      // market to domestic; the Builder spreads the form verbatim, whose
      // marketScope is always seeded, and the server defaults absent->domestic.)
      expect(build({ currency: "AED", currencyCode: "AED" }).marketScope).not.toBe("foreign");
      expect(build({ currency: "RUB", currencyCode: "RUB" }).marketScope).not.toBe("foreign");
    });

    it("performs no FX conversion when the market changes", () => {
      const priced = { currency: "AED", currencyCode: "AED", area: 10, height: 3 };
      const dom = build({ ...priced, marketScope: "domestic" });
      const frn = build({ ...priced, marketScope: "foreign" });
      expect(frn.currency).toBe(dom.currency);
      expect(frn.currencyCode).toBe(dom.currencyCode);
      expect(frn.area).toBe(dom.area);
    });
  });

  it("shared create helper defaults an absent market to domestic, whatever the currency", () => {
    expect(buildNewProjectPayload({ name: "n", client: "c" }).marketScope).toBe("domestic");
    expect(buildNewProjectPayload({ name: "n", client: "c", currency: "AED", currencyCode: "AED" }).marketScope)
      .toBe("domestic");
  });
});

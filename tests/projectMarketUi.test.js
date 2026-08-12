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
    expect(builder).toContain("materials={state.materials}");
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

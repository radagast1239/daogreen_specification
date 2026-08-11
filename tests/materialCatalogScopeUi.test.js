import { describe, expect, it } from "vitest";
import {
  CATALOG_SCOPE_FILTERS,
  FOREIGN_DEFAULT_SUPPLIER,
  applyCatalogScopeSelection,
  buildMaterialSavePayload,
  catalogScopeErrorMessage,
  catalogScopeLabel,
  isEnglishFirstMaterial,
  matchesCatalogScopeFilter,
  materialScopeLabel,
  reconcileDraftAfterScopeConflict,
  toMaterialEditDraft,
} from "../src/lib/materialCatalogScope.js";
import {
  catalogHasActiveFilters,
  filterMaterialsCatalog,
} from "../src/lib/materialsCatalogView.js";

function mat(id, overrides = {}) {
  return {
    id,
    name: id,
    unit: "шт.",
    category: "Прочее",
    basePrice: 10,
    catalogScope: "domestic",
    ...overrides,
  };
}

describe("M3 catalogue labels and filter truth table", () => {
  it("maps internal values to Russian admin labels without exposing the enum", () => {
    expect(catalogScopeLabel("domestic")).toBe("Россия");
    expect(catalogScopeLabel("foreign")).toBe("За рубежом");
    // legacy rows with no stored scope read as Россия
    expect(materialScopeLabel(mat("legacy", { catalogScope: undefined }))).toBe("Россия");
    expect(CATALOG_SCOPE_FILTERS.map((f) => f.label)).toEqual(["Все", "Россия", "За рубежом"]);
  });

  it("filters: Все = both, Россия = domestic, За рубежом = foreign", () => {
    const list = [
      mat("d1"),
      mat("d2"),
      mat("legacy", { catalogScope: undefined }),
      mat("f1", { catalogScope: "foreign" }),
    ];
    const ids = (scope) => filterMaterialsCatalog(list, { scope }).map((m) => m.id);
    expect(ids("all")).toEqual(["d1", "d2", "legacy", "f1"]);
    expect(ids("domestic")).toEqual(["d1", "d2", "legacy"]);
    expect(ids("foreign")).toEqual(["f1"]);
    // an unknown/absent filter must never hide anything
    expect(ids(undefined)).toHaveLength(4);
    expect(matchesCatalogScopeFilter(mat("x"), "nonsense")).toBe(true);
  });

  it("counts Все=182 / Россия=179 / За рубежом=3 on the production-shaped fixture", () => {
    const list = [
      ...Array.from({ length: 179 }, (_, i) => mat(`d_${i}`)),
      ...Array.from({ length: 3 }, (_, i) => mat(`f_${i}`, { catalogScope: "foreign" })),
    ];
    expect(filterMaterialsCatalog(list, { scope: "all" })).toHaveLength(182);
    expect(filterMaterialsCatalog(list, { scope: "domestic" })).toHaveLength(179);
    expect(filterMaterialsCatalog(list, { scope: "foreign" })).toHaveLength(3);
  });

  it("composes with search, category and quality filters without resetting them", () => {
    const list = [
      mat("d_ppr", { name: "Труба PPR 25", category: "Сантехника" }),
      mat("f_ppr", { name: "PPR Pipe PN20 25 mm", catalogScope: "foreign", category: "Сантехника" }),
      mat("f_cpvc", { name: "CPVC Pipe 25 mm", catalogScope: "foreign", category: "Сантехника" }),
      mat("d_other", { name: "PPR fitting", category: "Прочее" }),
    ];
    const search = (scope, q) => filterMaterialsCatalog(list, { scope, q }).map((m) => m.id);
    expect(search("all", "ppr").sort()).toEqual(["d_other", "d_ppr", "f_ppr"]);
    expect(search("foreign", "ppr")).toEqual(["f_ppr"]);
    expect(search("domestic", "ppr").sort()).toEqual(["d_other", "d_ppr"]);
    // clearing the search keeps the scope filter
    expect(search("foreign", "")).toEqual(["f_ppr", "f_cpvc"]);
    // category composes on top of scope
    expect(
      filterMaterialsCatalog(list, { scope: "foreign", category: "Сантехника" }).map((m) => m.id),
    ).toEqual(["f_ppr", "f_cpvc"]);
  });

  it("stays responsive as a pure client-side pass over 1000 loaded materials", () => {
    const list = Array.from({ length: 1000 }, (_, i) =>
      mat(`m_${i}`, {
        name: i % 3 === 0 ? `PPR Pipe ${i}` : `Труба ${i}`,
        catalogScope: i % 2 ? "foreign" : "domestic",
      }));
    const started = performance.now();
    for (const scope of ["all", "domestic", "foreign"]) {
      filterMaterialsCatalog(list, { scope, q: "ppr" });
    }
    expect(performance.now() - started).toBeLessThan(300);
    expect(filterMaterialsCatalog(list, { scope: "foreign" })).toHaveLength(500);
  });

  it("counts the scope filter as an active filter", () => {
    expect(catalogHasActiveFilters({ scope: "all" })).toBe(false);
    expect(catalogHasActiveFilters({ scope: "foreign" })).toBe(true);
    expect(catalogHasActiveFilters({ scope: "domestic" })).toBe(true);
  });
});

describe("M3 English-first classification", () => {
  it("applies to new foreign material only, never to a domestic record being flipped", () => {
    expect(isEnglishFirstMaterial({ catalogScope: "foreign" })).toBe(true);
    expect(isEnglishFirstMaterial({ catalogScope: "domestic" })).toBe(false);
    // already-foreign existing material
    expect(
      isEnglishFirstMaterial({ id: "m1", catalogScope: "foreign", originalCatalogScope: "foreign" }),
    ).toBe(true);
    // legacy domestic being switched to foreign keeps the separate RU/EN workflow
    expect(
      isEnglishFirstMaterial({ id: "m1", catalogScope: "foreign", originalCatalogScope: "domestic" }),
    ).toBe(false);
  });

  it("remembers the persisted scope when opening an existing material", () => {
    expect(toMaterialEditDraft(mat("m1", { catalogScope: "foreign" }))).toMatchObject({
      catalogScope: "foreign",
      originalCatalogScope: "foreign",
    });
    expect(toMaterialEditDraft(mat("m2", { catalogScope: undefined }))).toMatchObject({
      catalogScope: "domestic",
      originalCatalogScope: "domestic",
    });
  });
});

describe("M3 save payload contract", () => {
  it("mirrors the primary English name/description into the EN translation for new foreign", () => {
    const { payload, translation, englishFirst } = buildMaterialSavePayload({
      name: "  PPR Pipe PN20 25 mm  ",
      clientNote: " PN20 polypropylene pipe for hydroponic installations ",
      catalogScope: "foreign",
      unit: "шт.",
      basePrice: 12.5,
    });
    expect(englishFirst).toBe(true);
    expect(payload.catalogScope).toBe("foreign");
    expect(payload.nameEn).toBe("PPR Pipe PN20 25 mm");
    expect(payload.descriptionEn).toBe("PN20 polypropylene pipe for hydroponic installations");
    expect(translation).toMatchObject({
      locale: "en",
      name: "PPR Pipe PN20 25 mm",
      description: "PN20 polypropylene pipe for hydroponic installations",
      translationStatus: "translated",
    });
    // the hash is the server's job — the UI must never invent one
    expect(translation).not.toHaveProperty("sourceHash");
  });

  it("never leaks the UI-only originalCatalogScope field into the API payload", () => {
    const { payload } = buildMaterialSavePayload({
      id: "m1",
      name: "X",
      catalogScope: "foreign",
      originalCatalogScope: "foreign",
    });
    expect(payload).not.toHaveProperty("originalCatalogScope");
  });

  it("keeps the existing separate RU/EN behaviour for domestic materials", () => {
    const { payload, translation, englishFirst } = buildMaterialSavePayload({
      id: "m1",
      name: "Труба PPR 25",
      clientNote: "Русское пояснение",
      catalogScope: "domestic",
      originalCatalogScope: "domestic",
      nameEn: "PPR pipe 25",
      descriptionEn: "English description",
      unitEn: "pcs",
      translationStatus: "needs_review",
    });
    expect(englishFirst).toBe(false);
    expect(payload.name).toBe("Труба PPR 25");
    expect(payload.nameEn).toBe("PPR pipe 25");
    expect(translation).toMatchObject({
      name: "PPR pipe 25",
      description: "English description",
      translationStatus: "needs_review",
    });
  });

  it("does not push the RU canonical name into EN when a domestic record is flipped to foreign", () => {
    const { payload, translation } = buildMaterialSavePayload({
      id: "m1",
      name: "Труба PPR 25",
      clientNote: "Русское пояснение",
      catalogScope: "foreign",
      originalCatalogScope: "domestic",
      nameEn: "PPR pipe 25",
      descriptionEn: "English description",
    });
    expect(payload.catalogScope).toBe("foreign");
    expect(payload.name).toBe("Труба PPR 25");
    expect(payload.nameEn).toBe("PPR pipe 25");
    expect(translation.name).toBe("PPR pipe 25");
  });

  it("omits the translation upsert for a domestic material with no English input", () => {
    const { translation } = buildMaterialSavePayload({
      name: "Труба",
      catalogScope: "domestic",
    });
    expect(translation).toBeNull();
  });
});

describe("M3 foreign supplier default", () => {
  it("defaults to the literal Local supplier for a NEW foreign material with empty supplier", () => {
    const next = applyCatalogScopeSelection({ name: "X", supplier: "" }, "foreign");
    expect(next.supplier).toBe(FOREIGN_DEFAULT_SUPPLIER);
    expect(next.catalogScope).toBe("foreign");
  });

  it("never overwrites a supplier the admin already chose", () => {
    const next = applyCatalogScopeSelection({ name: "X", supplier: "ВентТорг" }, "foreign");
    expect(next.supplier).toBe("ВентТорг");
  });

  it("never auto-fills supplier for an existing material, in either flip direction", () => {
    expect(applyCatalogScopeSelection({ id: "m1", supplier: "" }, "foreign").supplier).toBe("");
    expect(applyCatalogScopeSelection({ id: "m1", supplier: "" }, "domestic").supplier).toBe("");
    expect(
      applyCatalogScopeSelection({ id: "m1", supplier: "Local supplier" }, "domestic").supplier,
    ).toBe("Local supplier");
  });

  it("changes nothing but the scope — no name, price, link or photo drift", () => {
    const draft = {
      id: "m1",
      name: "Труба PPR 25",
      basePrice: 999,
      link: "https://example.invalid/x",
      photoUrl: "/uploads/x.jpg",
      supplier: "ВентТорг",
      catalogScope: "domestic",
      originalCatalogScope: "domestic",
    };
    expect(applyCatalogScopeSelection(draft, "foreign")).toEqual({ ...draft, catalogScope: "foreign" });
  });
});

describe("M3 rejected scope change leaves no optimistic UI state", () => {
  it("returns the draft to the stored catalogue after a canonical conflict", () => {
    const draft = {
      id: "m1",
      name: "Материал в каталоге модулей",
      supplier: "ВентТорг",
      basePrice: 55,
      catalogScope: "foreign",
      originalCatalogScope: "domestic",
    };
    const reconciled = reconcileDraftAfterScopeConflict(draft);
    expect(reconciled.catalogScope).toBe("domestic");
    // every other edited field is preserved so the admin does not lose the draft
    expect(reconciled).toEqual({ ...draft, catalogScope: "domestic" });
  });

  it("falls back to Россия for a new material with no stored scope", () => {
    expect(reconcileDraftAfterScopeConflict({ name: "X", catalogScope: "foreign" }).catalogScope)
      .toBe("domestic");
  });

  it("keeps a legitimately foreign draft foreign", () => {
    expect(
      reconcileDraftAfterScopeConflict({ id: "m1", catalogScope: "foreign", originalCatalogScope: "foreign" })
        .catalogScope,
    ).toBe("foreign");
  });
});

describe("M3 backend conflict messages", () => {
  it("translates the canonical catalogue conflict into an understandable message", () => {
    expect(catalogScopeErrorMessage({ code: "FOREIGN_MATERIAL_CANONICAL_CATALOG_CONFLICT" })).toBe(
      "Материал используется в общем каталоге модулей и пока не может быть переведён в каталог «За рубежом».",
    );
  });

  it("covers cross-scope merge and project-market rejections", () => {
    expect(catalogScopeErrorMessage({ code: "MATERIAL_MERGE_SCOPE_CONFLICT" })).toMatch(/разных каталогов/);
    expect(catalogScopeErrorMessage({ code: "MATERIAL_NOT_AVAILABLE_FOR_PROJECT_MARKET" })).toMatch(/недоступен/);
  });

  it("returns an empty string for unrelated errors so the raw message is used", () => {
    expect(catalogScopeErrorMessage({ code: "SOMETHING_ELSE" })).toBe("");
    expect(catalogScopeErrorMessage(new Error("boom"))).toBe("");
  });

  it("uses no UAE, Dubai or country wording anywhere in the admin vocabulary", () => {
    const vocabulary = JSON.stringify({ CATALOG_SCOPE_FILTERS, FOREIGN_DEFAULT_SUPPLIER });
    expect(vocabulary).not.toMatch(/uae|dubai|эмират|ОАЭ|Дубай/i);
  });
});

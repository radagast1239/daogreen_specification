import { describe, expect, it } from "vitest";
import { hydrateCatalogEditorLine } from "../src/lib/specLineCore.js";

describe("hydrateCatalogEditorLine", () => {
  it("preserves a saved project qty over a catalog defaultQty", () => {
    const materials = [
      { id: "m1", name: "Material", unit: "шт.", basePrice: 10, vatRate: 20, status: "active" },
    ];
    const line = { id: "ln1", materialId: "m1", qty: 5, defaultQty: 2, included: true };

    expect(hydrateCatalogEditorLine(line, materials).qty).toBe(5);
  });

  it("keeps project-local price and links during controlled-input rehydration", () => {
    const materials = [{
      id: "m1",
      name: "Вентилятор",
      unit: "шт.",
      basePrice: 3500,
      link: "https://catalog.example/fan",
      linkAlt: "https://catalog.example/fan-alt",
    }];
    const edited = {
      id: "ln1",
      materialId: "m1",
      included: true,
      qty: 1,
      price: 4200,
      priceOverridden: true,
      link: "https://project.example/fan",
      linkOverridden: true,
      linkAlt: "https://project.example/fan-alt",
      linkAltOverridden: true,
    };

    expect(hydrateCatalogEditorLine(edited, materials)).toMatchObject({
      price: 4200,
      priceOverridden: true,
      link: "https://project.example/fan",
      linkOverridden: true,
      linkAlt: "https://project.example/fan-alt",
      linkAltOverridden: true,
    });
    expect(materials[0].basePrice).toBe(3500);
  });

  it("preserves a pending specComment draft and does not copy catalog clientNote into it", () => {
    const materials = [{
      id: "m1",
      name: "Болт",
      unit: "шт.",
      basePrice: 10,
      clientNote: "Комментарий из материала",
    }];
    const qtyOnly = hydrateCatalogEditorLine({
      id: "ln1",
      materialId: "m1",
      included: false,
      qty: 2,
    }, materials);
    expect(qtyOnly.specComment).toBe("");
    expect(qtyOnly.clientNote).toBe("Комментарий из материала");

    const withDraft = hydrateCatalogEditorLine({
      ...qtyOnly,
      qty: 3,
      specComment: "PROJECT",
    }, materials);
    expect(withDraft.specComment).toBe("PROJECT");
    expect(withDraft.clientNote).toBe("Комментарий из материала");
    expect(withDraft.farmSectionId).toBe("");
    expect(materials[0].clientNote).toBe("Комментарий из материала");
  });
});

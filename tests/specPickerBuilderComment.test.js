/**
 * STATE A (SpecPicker candidate rows) vs STATE B (created project-item rows).
 * Mutation proof: removing the candidate-row editor must fail this file.
 */
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import SpecPickerLineRow from "../src/components/SpecPickerLineRow.jsx";
import SpecPickerTable from "../src/components/SpecPickerTable.jsx";
import SpecificationItemInspector from "../src/components/SpecificationItemInspector.jsx";
import { specCommentPlaceholder } from "../src/lib/specItemComments.js";
import { hydrateCatalogEditorLine } from "../src/lib/specLineCore.js";
import { buildProjectFromBuilder, lineToMaterialPayload, lineToProjectItem } from "../src/lib/projectBuilder.js";
import { resolveEffectiveSpecComment } from "../shared/specComment.js";

const pickerRowSrc = readFileSync("src/components/SpecPickerLineRow.jsx", "utf8");
const pickerTableSrc = readFileSync("src/components/SpecPickerTable.jsx", "utf8");
const editorSrc = readFileSync("src/pages/admin/SpecEditorPage.jsx", "utf8");
const inspectorSrc = readFileSync("src/components/SpecificationItemInspector.jsx", "utf8");

const catalogMaterial = {
  id: "m_bolt",
  name: "Болт М6",
  unit: "шт.",
  basePrice: 10,
  category: "Крепёж",
  status: "active",
  clientNote: "CATALOG",
};

function candidateLine(overrides = {}) {
  return {
    id: "ln1",
    materialId: catalogMaterial.id,
    included: false,
    qty: 1,
    specComment: "",
    ...overrides,
  };
}

function pickerRowProps(ln, extras = {}) {
  return {
    ln,
    materials: [catalogMaterial],
    selectedIds: new Set(),
    toggleSelected() {},
    toggleLine() {},
    staticNames: true,
    resolveLineDisplayName: () => catalogMaterial.name,
    normalizedLines: [ln],
    emitLines() {},
    categories: ["Крепёж"],
    suppliers: [],
    unitOptions: ["шт."],
    showQty: true,
    showProjectPrice: true,
    showFarmLineGroups: true,
    farmLineGroups: [{ id: "other", label: "Прочее" }],
    ...extras,
  };
}

describe("main builder comment column (STATE A candidate row)", () => {
  it("renders Комментарий к позиции in the specification-creation table", () => {
    expect(pickerTableSrc).toContain("Комментарий к позиции");
    expect(pickerTableSrc).toContain("showProjectPrice && (");
    const html = renderToStaticMarkup(
      React.createElement(SpecPickerTable, {
        lines: [candidateLine({ included: false })],
        onChange() {},
        materials: [catalogMaterial],
        showQty: true,
        showProjectPrice: true,
        showFarmLineGroups: true,
        farmLineGroups: [{ id: "other", label: "Прочее" }],
      }),
    );
    expect(html).toContain("Комментарий к позиции");
    expect(html).toContain("Цена проекта");
  });

  it("candidate row editor shows fallback helper and keeps the input value empty", () => {
    const ln = hydrateCatalogEditorLine(candidateLine(), [catalogMaterial]);
    expect(ln.specComment).toBe("");
    expect(specCommentPlaceholder(ln)).toBe("Комментарий из материала: CATALOG");
    const html = renderToStaticMarkup(React.createElement(SpecPickerLineRow, pickerRowProps(ln)));
    expect(html).toContain("Комментарий из материала: CATALOG");
    expect(html).toMatch(/aria-label="Комментарий к позиции"/);
    expect(html).toMatch(/<textarea[^>]*><\/textarea>/);
    expect(html).not.toMatch(/<textarea[^>]*>CATALOG<\/textarea>/);
    expect(html).not.toMatch(/<textarea[^>]*>Комментарий из материала/);
  });

  it("mutation proof: candidate row branch owns the specComment editor", () => {
    expect(pickerRowSrc).toContain('value={ln.specComment || ""}');
    expect(pickerRowSrc).toContain('placeholder={specCommentPlaceholder(ln)}');
    expect(pickerRowSrc).toContain("{ specComment: e.target.value }");
    expect(pickerRowSrc).toContain('aria-label="Комментарий к позиции"');
    expect(pickerRowSrc).not.toContain("clientNote: e.target.value");
    expect(pickerRowSrc).not.toContain("onSaveMaterial(lineToMaterialPayload");
  });
});

describe("existing project_item comment editor (STATE B)", () => {
  it("keeps the SpecEditor / inspector override editor on specComment", () => {
    expect(editorSrc).toContain('data-spec-column="specComment"');
    expect(editorSrc).toContain("Комментарий к позиции");
    expect(editorSrc).toContain("editItem(it.id, { specComment: e.target.value })");
    expect(editorSrc).toContain('value={it.specComment || ""}');
    expect(editorSrc).toContain("placeholder={specCommentPlaceholder(it)}");
    expect(inspectorSrc).toContain('value={item.specComment || ""}');
    expect(inspectorSrc).toContain("patch({ specComment: e.target.value })");
  });

  it("inspector fallback is placeholder, not the textarea value", () => {
    const html = renderToStaticMarkup(
      React.createElement(SpecificationItemInspector, {
        item: {
          id: "it1",
          name: "Болт М6",
          specComment: "",
          clientNote: "CATALOG",
          qty: 1,
          price: 10,
          vatRate: 0,
          module: "general",
          includedInProject: true,
          visibleToClient: true,
          itemType: "material",
        },
        project: { currency: "₽" },
        materials: [catalogMaterial],
        rooms: [],
        lineGroups: [],
        sectionOptions: ["general"],
        onPatch() {},
        onClose() {},
        onRefreshFromBase() {},
        onDuplicate() {},
        onMove() {},
        onDelete() {},
      }),
    );
    expect(html).toContain("Комментарий из материала: CATALOG");
    expect(html).toContain(
      '<label>Комментарий к позиции<textarea rows="2" placeholder="Комментарий из материала: CATALOG"></textarea></label>',
    );
    expect(html).not.toContain(
      '<label>Комментарий к позиции<textarea rows="2">CATALOG</textarea></label>',
    );
  });
});

describe("unselected builder draft persistence", () => {
  it("pending override survives include/create and does not mutate catalog payload", () => {
    const materials = [{ ...catalogMaterial, clientNote: "CATALOG" }];
    let line = hydrateCatalogEditorLine(candidateLine({ included: false, specComment: "PROJECT" }), materials);
    expect(line.included).toBe(false);
    expect(line.specComment).toBe("PROJECT");
    line = hydrateCatalogEditorLine({ ...line, included: true, qty: 2 }, materials);
    expect(line.specComment).toBe("PROJECT");
    expect(line.clientNote).toBe("CATALOG");

    const built = buildProjectFromBuilder({
      form: { name: "P", client: "C", manualParams: {} },
      stellages: [],
      farmSections: [{ sectionName: "general", items: [line] }],
      materials,
      rooms: [],
    });
    expect(built.items).toHaveLength(1);
    expect(built.items[0].clientNote).toBe("CATALOG");
    expect(built.items[0].specComment).toBe("PROJECT");
    expect(resolveEffectiveSpecComment(built.items[0])).toBe("PROJECT");

    const catalogPayload = lineToMaterialPayload(line, "general");
    expect(catalogPayload.clientNote).toBe("CATALOG");
    expect(catalogPayload).not.toHaveProperty("specComment");
    expect(materials[0].clientNote).toBe("CATALOG");
  });

  it("qty-only rehydrate/create leaves specComment empty", () => {
    const materials = [{ ...catalogMaterial, clientNote: "Комментарий из материала" }];
    let line = hydrateCatalogEditorLine(candidateLine({ included: true, qty: 1 }), materials);
    expect(specCommentPlaceholder(line)).toBe("Комментарий из материала: Комментарий из материала");
    expect(line.specComment).toBe("");
    line = hydrateCatalogEditorLine({ ...line, qty: 8 }, materials);
    const item = lineToProjectItem(line, "general", 0);
    expect(item.specComment).toBe("");
    expect(item.clientNote).toBe("Комментарий из материала");
    expect(resolveEffectiveSpecComment(item)).toBe("Комментарий из материала");
    expect(materials[0].clientNote).toBe("Комментарий из материала");
  });

  it("create without typing a project comment keeps specComment empty", () => {
    const materials = [catalogMaterial];
    const line = hydrateCatalogEditorLine(candidateLine({ included: true }), materials);
    const built = buildProjectFromBuilder({
      form: { name: "P", client: "C", manualParams: {} },
      stellages: [],
      farmSections: [{ sectionName: "general", items: [line] }],
      materials,
      rooms: [],
    });
    expect(built.items[0].specComment).toBe("");
    expect(built.items[0].clientNote).toBe("CATALOG");
    expect(resolveEffectiveSpecComment(built.items[0])).toBe("CATALOG");
  });

  it("clearing an existing override restores catalog fallback without writing it into specComment", () => {
    const item = {
      clientNote: "CATALOG",
      specComment: "PROJECT",
    };
    expect(resolveEffectiveSpecComment(item)).toBe("PROJECT");
    const cleared = { ...item, specComment: "" };
    expect(cleared.specComment).toBe("");
    expect(resolveEffectiveSpecComment(cleared)).toBe("CATALOG");
    expect(specCommentPlaceholder(cleared)).toBe("Комментарий из материала: CATALOG");
  });
});

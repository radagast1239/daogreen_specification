import fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { runProjectMarketMutation } from "../src/lib/projectMarket.js";
import {
  MATERIAL_REPLACEMENT_UNIT_MISMATCH,
  REPLACEMENT_ERROR_MESSAGES,
  unitMismatchWarning,
} from "../shared/materialReplacement.js";

const read = (file) => fs.readFileSync(new URL(file, import.meta.url), "utf8");
const modal = read("../src/components/ReplaceMaterialModal.jsx");
const editor = read("../src/pages/admin/SpecEditorPage.jsx");

describe("M5 replacement UI authority and safety", () => {
  it("uses only the M4 project-scoped availability list as picker candidates", () => {
    expect(editor).toContain("materials={availableMaterials}");
    expect(editor).toContain("refreshAvailableMaterials");
    expect(modal).toContain("filterMaterialsForSpecAdd(materials, q)");
    expect(modal).not.toMatch(/state\.materials|globalMaterials|getMaterials\(/);
  });

  it("submits the first incompatible choice to the server before warning", () => {
    const pick = modal.slice(modal.indexOf("const pick ="), modal.indexOf("return ("));
    expect(pick).toContain("submit(material, false)");
    expect(pick).not.toContain("unitsAreCompatible");
    expect(modal).toContain("result?.error?.code === MATERIAL_REPLACEMENT_UNIT_MISMATCH");
    expect(modal).toContain("submit(pending, true)");
  });

  it("keeps the current material disabled and catalog-free manual rows actionless", () => {
    expect(modal).toContain("disabled={isCurrent || busy}");
    expect(modal).toContain('{isCurrent ? "Текущий" : "Заменить"}');
    const menu = read("../src/components/SpecificationRowMenu.jsx");
    expect(menu).toContain("!!item.materialId && !!onReplaceMaterial");
    expect(editor).toContain("onReplaceMaterial={isFrameBomLine(it) ? undefined");
  });

  it("has labeled real controls and a 390px-safe modal viewport", () => {
    expect(modal).toContain('role="dialog"');
    expect(modal).toContain('aria-modal="true"');
    expect(modal).toContain('aria-label="Поиск материала для замены"');
    expect(modal).toContain('type="button"');
    expect(modal).toContain('width: "calc(100vw - 24px)"');
    expect(modal).toContain('overflow: "auto"');
    expect(modal).toContain("autoFocus");
  });

  it("states the exact unit transition and no quantity conversion", () => {
    expect(unitMismatchWarning("шт.", "м.п.")).toBe(
      "Единица измерения изменится с «шт.» на «м.п.». Количество не будет пересчитано.",
    );
  });
});

describe("M5 friendly error routing", () => {
  it("returns a handled mismatch to the modal without a duplicate toast", async () => {
    const showError = vi.fn();
    const error = Object.assign(new Error("raw"), {
      code: MATERIAL_REPLACEMENT_UNIT_MISMATCH,
      oldUnit: "шт.",
      newUnit: "м.п.",
    });
    const result = await runProjectMarketMutation({
      mutate: async () => { throw error; },
      showError,
      extraMessages: REPLACEMENT_ERROR_MESSAGES,
      handledCodes: [MATERIAL_REPLACEMENT_UNIT_MISMATCH],
    });
    expect(result).toEqual({ ok: false, error });
    expect(showError).not.toHaveBeenCalled();
  });

  it.each([
    ["MATERIAL_REPLACEMENT_TARGET_MISSING", /недоступен/i],
    ["REVISION_CONFLICT", /другой вкладке/i],
  ])("shows a friendly stable-code message for %s", async (code, expected) => {
    const showError = vi.fn();
    const result = await runProjectMarketMutation({
      mutate: async () => { throw Object.assign(new Error("raw json"), { code }); },
      showError,
      extraMessages: REPLACEMENT_ERROR_MESSAGES,
    });
    expect(result.ok).toBe(false);
    expect(showError).toHaveBeenCalledWith(expect.stringMatching(expected));
    expect(showError).not.toHaveBeenCalledWith(expect.stringContaining("raw json"));
  });

  it("shows a generic network failure once and never reports success", async () => {
    const showError = vi.fn();
    const result = await runProjectMarketMutation({
      mutate: async () => { throw new Error("Сеть недоступна"); },
      showError,
      fallbackMessage: "Не удалось заменить материал",
    });
    expect(result.ok).toBe(false);
    expect(showError).toHaveBeenCalledOnce();
    expect(showError).toHaveBeenCalledWith("Сеть недоступна");
  });
});

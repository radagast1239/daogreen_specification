import fs from "node:fs";
import React from "react";
import { beforeAll, describe, expect, it } from "vitest";

let formatSectionTemplateApplyMessage;

beforeAll(async () => {
  globalThis.React = React;
  ({ formatSectionTemplateApplyMessage } = await import("../src/pages/admin/SpecEditorPage.jsx"));
});

describe("Release B — section template result messaging", () => {
  it("reports a full successful application with the existing concise message", () => {
    expect(formatSectionTemplateApplyMessage("Каркас", {
      added: [{ id: "a" }], alreadyExists: [], noOp: false,
    })).toBe("Шаблон «Каркас» добавлен");
  });

  it("reports an all-existing no-op without claiming the template was added", () => {
    expect(formatSectionTemplateApplyMessage("Каркас", {
      added: [], alreadyExists: [{ id: "frame" }], noOp: true,
    })).toBe("Позиции из шаблона уже добавлены");
  });

  it("reports partial addition truthfully", () => {
    expect(formatSectionTemplateApplyMessage("Каркас", {
      added: [{ id: "ordinary" }], alreadyExists: [{ id: "frame" }], noOp: false,
    })).toBe("Добавлено: 1. Уже было: 1.");
  });

  it("the real handler uses the returned DTO rather than an unconditional success toast", () => {
    const source = fs.readFileSync(new URL("../src/pages/admin/SpecEditorPage.jsx", import.meta.url), "utf8");
    const handler = source.slice(
      source.indexOf("actions.applySectionTemplate"),
      source.indexOf("Вставить шаблон", source.indexOf("actions.applySectionTemplate")),
    );
    expect(handler).toContain("formatSectionTemplateApplyMessage");
    expect(handler).toContain("result.value");
    expect(handler).not.toContain("success(`Шаблон «${tpl?.name}» добавлен`)");
  });
});

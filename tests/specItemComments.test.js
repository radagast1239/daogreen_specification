import { describe, expect, it } from "vitest";
import {
  itemHasAdminComments,
  itemHasClientNote,
  itemHasInternalNote,
  specCommentPlaceholder,
} from "../src/lib/specItemComments.js";

describe("specItemComments", () => {
  it("detects non-empty clientNote and internalNote independently", () => {
    expect(itemHasClientNote({ clientNote: "  hi " })).toBe(true);
    expect(itemHasClientNote({ clientNote: "   " })).toBe(false);
    expect(itemHasInternalNote({ internalNote: "sec" })).toBe(true);
    expect(itemHasInternalNote({ internalNote: "" })).toBe(false);
  });

  it("itemHasAdminComments is true if either field is set", () => {
    expect(itemHasAdminComments({ clientNote: "a", internalNote: "" })).toBe(true);
    expect(itemHasAdminComments({ clientNote: "", internalNote: "b" })).toBe(true);
    expect(itemHasAdminComments({ clientNote: "", internalNote: "  " })).toBe(false);
    expect(itemHasAdminComments({})).toBe(false);
  });

  it("does not treat clientComment as admin comment fields", () => {
    expect(itemHasAdminComments({ clientComment: "from client" })).toBe(false);
    expect(itemHasAdminComments({ specComment: "project override" })).toBe(false);
  });

  it("placeholder shows catalog helper and never uses specComment as the input value", () => {
    expect(specCommentPlaceholder({ clientNote: "CATALOG", specComment: "" })).toBe(
      "Комментарий из материала: CATALOG",
    );
    expect(specCommentPlaceholder({ clientNote: "CATALOG", specComment: "PROJECT" })).toBe(
      "Комментарий из материала: CATALOG",
    );
    expect(specCommentPlaceholder({ clientNote: "", specComment: "" })).toBe("Комментарий к позиции");
  });
});

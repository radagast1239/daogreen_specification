import { describe, expect, it, vi } from "vitest";
import {
  bulkPatchItemsWithFallback,
  refreshItemsFromMaterialWithFallback,
} from "../src/lib/projectItemApiFallback.js";
import { lineVisibleToClient } from "../shared/itemTypes.js";

function notFound() {
  const error = new Error("HTTP 404");
  error.status = 404;
  return error;
}

function revisionConflict(expectedRevision, currentRevision) {
  const error = new Error("PROJECT_REVISION_CONFLICT");
  error.status = 409;
  error.code = "PROJECT_REVISION_CONFLICT";
  error.expectedRevision = expectedRevision;
  error.currentRevision = currentRevision;
  return error;
}

describe("projectItemApiFallback", () => {
  it("bulkPatch falls back to sequential patchItem on 404", async () => {
    const calls = [];
    let revision = 20;
    const request = vi.fn(async (path, opts) => {
      calls.push({ path, opts });
      if (path.endsWith("/bulk-patch")) throw notFound();
      revision += 1;
      return { id: "it1", ...opts.body, revision };
    });

    const res = await bulkPatchItemsWithFallback(request, "p1", {
      itemIds: ["it:colon", "it2"],
      patch: { visibleToClient: true },
      expectedRevision: 20,
    });

    expect(res.fallback).toBe(true);
    expect(res.revision).toBe(22);
    expect(res.updated).toHaveLength(2);
    expect(calls.some((c) => c.path.includes(encodeURIComponent("it:colon")))).toBe(true);
  });

  it("hide selected payload syncs visibleToClient/visible/approved to false", async () => {
    const bodies = [];
    const request = vi.fn(async (path, opts) => {
      if (path.endsWith("/bulk-patch")) throw notFound();
      bodies.push(opts.body);
      return { id: "it1", visible: true, approved: true, ...opts.body, revision: 21 };
    });

    const res = await bulkPatchItemsWithFallback(request, "p1", {
      itemIds: ["it1"],
      patch: { visibleToClient: false },
      expectedRevision: 20,
    });

    expect(bodies[0]).toMatchObject({
      visibleToClient: false,
      visible: false,
      approved: false,
      showToClient: false,
      clientVisible: false,
    });
    expect(res.updated[0].visibleToClient).toBe(false);
    expect(res.updated[0].visible).toBe(false);
    expect(res.updated[0].approved).toBe(false);
    expect(lineVisibleToClient(res.updated[0])).toBe(false);
  });

  it("refresh falls back to per-item patch on 404", async () => {
    const request = vi.fn(async (path) => {
      if (path.endsWith("/refresh-from-material")) throw notFound();
      return { id: "it1", price: 120, revision: 21 };
    });

    const res = await refreshItemsFromMaterialWithFallback(
      request,
      "p1",
      { itemIds: ["it1"], fields: ["price"], expectedRevision: 20 },
      {
        items: [{ id: "it1", materialId: "m1" }],
        materials: [{ id: "m1", basePrice: 120 }],
      }
    );

    expect(res.fallback).toBe(true);
    expect(res.revision).toBe(21);
    expect(res.updated).toHaveLength(1);
    expect(request).toHaveBeenCalledWith(
      `/api/projects/p1/items/${encodeURIComponent("it1")}`,
      expect.objectContaining({ method: "PATCH" })
    );
  });

  it("bulk fallback preserves original basis when an external writer and GET advance observed revision", async () => {
    let serverRevision = 20;
    let observedRevision = 20;
    let businessMutations = 0;
    const sent = [];
    const request = vi.fn(async (path, opts) => {
      if (path.endsWith("/bulk-patch")) {
        serverRevision = 21; // independent writer
        observedRevision = 21; // GET observes the independent write
        throw notFound();
      }
      const expectedRevision = opts.body.expectedRevision ?? observedRevision;
      sent.push(expectedRevision);
      if (expectedRevision !== serverRevision) {
        throw revisionConflict(expectedRevision, serverRevision);
      }
      businessMutations += 1;
      serverRevision += 1;
      return { id: "it1", revision: serverRevision };
    });

    await expect(bulkPatchItemsWithFallback(request, "p1", {
      itemIds: ["it1"],
      patch: { status: "bought" },
      expectedRevision: 20,
    })).rejects.toMatchObject({
      code: "PROJECT_REVISION_CONFLICT",
      expectedRevision: 20,
      currentRevision: 21,
    });
    expect(sent).toEqual([20]);
    expect(businessMutations).toBe(0);
  });

  it("refresh fallback preserves original basis when an external writer and GET advance observed revision", async () => {
    let serverRevision = 20;
    let observedRevision = 20;
    let businessMutations = 0;
    const sent = [];
    const request = vi.fn(async (path, opts) => {
      if (path.endsWith("/refresh-from-material")) {
        serverRevision = 21; // independent writer
        observedRevision = 21; // GET observes the independent write
        throw notFound();
      }
      const expectedRevision = opts.body.expectedRevision ?? observedRevision;
      sent.push(expectedRevision);
      if (expectedRevision !== serverRevision) {
        throw revisionConflict(expectedRevision, serverRevision);
      }
      businessMutations += 1;
      serverRevision += 1;
      return { id: "it1", price: 120, revision: serverRevision };
    });

    await expect(refreshItemsFromMaterialWithFallback(
      request,
      "p1",
      { itemIds: ["it1"], fields: ["price"], expectedRevision: 20 },
      {
        items: [{ id: "it1", materialId: "m1" }],
        materials: [{ id: "m1", basePrice: 120 }],
      },
    )).rejects.toMatchObject({
      code: "PROJECT_REVISION_CONFLICT",
      expectedRevision: 20,
      currentRevision: 21,
    });
    expect(sent).toEqual([20]);
    expect(businessMutations).toBe(0);
  });

  it("bulk fallback advances only from revisions returned by its own successful PATCH chain", async () => {
    let serverRevision = 20;
    let observedRevision = 20;
    const sent = [];
    const request = vi.fn(async (path, opts) => {
      if (path.endsWith("/bulk-patch")) throw notFound();
      const expectedRevision = opts.body.expectedRevision ?? observedRevision;
      sent.push(expectedRevision);
      if (expectedRevision !== serverRevision) {
        throw revisionConflict(expectedRevision, serverRevision);
      }
      serverRevision += 1;
      observedRevision = 999; // unrelated GET/cache value must not enter the chain
      return { id: path.split("/").at(-1), revision: serverRevision };
    });

    const result = await bulkPatchItemsWithFallback(request, "p1", {
      itemIds: ["it1", "it2", "it3"],
      patch: { status: "bought" },
      expectedRevision: 20,
    });

    expect(sent).toEqual([20, 21, 22]);
    expect(result.revision).toBe(23);
    expect(serverRevision).toBe(23);
  });

  it("refresh fallback advances only from revisions returned by its own successful PATCH chain", async () => {
    let serverRevision = 20;
    let observedRevision = 20;
    const sent = [];
    const request = vi.fn(async (path, opts) => {
      if (path.endsWith("/refresh-from-material")) throw notFound();
      const expectedRevision = opts.body.expectedRevision ?? observedRevision;
      sent.push(expectedRevision);
      if (expectedRevision !== serverRevision) {
        throw revisionConflict(expectedRevision, serverRevision);
      }
      serverRevision += 1;
      observedRevision = 999;
      return { id: path.split("/").at(-1), price: 120, revision: serverRevision };
    });
    const items = ["it1", "it2", "it3"].map((id, index) => ({
      id,
      materialId: `m${index + 1}`,
    }));
    const materials = ["m1", "m2", "m3"].map((id) => ({ id, basePrice: 120 }));

    const result = await refreshItemsFromMaterialWithFallback(
      request,
      "p1",
      { itemIds: items.map((item) => item.id), fields: ["price"], expectedRevision: 20 },
      { items, materials },
    );

    expect(sent).toEqual([20, 21, 22]);
    expect(result.revision).toBe(23);
    expect(serverRevision).toBe(23);
  });

  it.each([
    ["409", () => revisionConflict(21, 22)],
    ["500", () => Object.assign(new Error("server failure"), { status: 500 })],
    ["network", () => new Error("network failure")],
  ])("failed bulk fallback PATCH (%s) stops the chain without speculative advancement", async (_label, makeError) => {
    let serverRevision = 20;
    const sent = [];
    let patchCalls = 0;
    const request = vi.fn(async (path, opts) => {
      if (path.endsWith("/bulk-patch")) throw notFound();
      patchCalls += 1;
      sent.push(opts.body.expectedRevision);
      if (patchCalls === 2) throw makeError();
      serverRevision += 1;
      return { id: "it1", revision: serverRevision };
    });

    await expect(bulkPatchItemsWithFallback(request, "p1", {
      itemIds: ["it1", "it2", "it3"],
      patch: { status: "bought" },
      expectedRevision: 20,
    })).rejects.toBeTruthy();

    expect(sent).toEqual([20, 21]);
    expect(patchCalls).toBe(2);
    expect(serverRevision).toBe(21);
  });

  it("failed refresh fallback PATCH stops the chain without speculative advancement", async () => {
    let serverRevision = 20;
    const sent = [];
    let patchCalls = 0;
    const request = vi.fn(async (path, opts) => {
      if (path.endsWith("/refresh-from-material")) throw notFound();
      patchCalls += 1;
      sent.push(opts.body.expectedRevision);
      if (patchCalls === 2) throw revisionConflict(21, 22);
      serverRevision += 1;
      return { id: "it1", price: 120, revision: serverRevision };
    });
    const items = ["it1", "it2", "it3"].map((id, index) => ({
      id,
      materialId: `m${index + 1}`,
    }));
    const materials = ["m1", "m2", "m3"].map((id) => ({ id, basePrice: 120 }));

    await expect(refreshItemsFromMaterialWithFallback(
      request,
      "p1",
      { itemIds: items.map((item) => item.id), fields: ["price"], expectedRevision: 20 },
      { items, materials },
    )).rejects.toMatchObject({ code: "PROJECT_REVISION_CONFLICT" });

    expect(sent).toEqual([20, 21]);
    expect(patchCalls).toBe(2);
    expect(serverRevision).toBe(21);
  });

  it.each([
    ["bulk", (request) => bulkPatchItemsWithFallback(request, "p1", {
      itemIds: ["it1"],
      patch: { status: "bought" },
      expectedRevision: 20,
    })],
    ["refresh", (request) => refreshItemsFromMaterialWithFallback(
      request,
      "p1",
      { itemIds: ["it1"], fields: ["price"], expectedRevision: 20 },
      {
        items: [{ id: "it1", materialId: "m1" }],
        materials: [{ id: "m1", basePrice: 120 }],
      },
    )],
  ])("%s fallback refuses to synthesize a missing response revision", async (kind, runFallback) => {
    const primarySuffix = kind === "bulk" ? "/bulk-patch" : "/refresh-from-material";
    const request = vi.fn(async (path) => {
      if (path.endsWith(primarySuffix)) throw notFound();
      return { id: "it1" };
    });

    await expect(runFallback(request)).rejects.toMatchObject({
      code: "PROJECT_REVISION_RESPONSE_INVALID",
    });
  });
});

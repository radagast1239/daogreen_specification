/**
 * Same-session project revision serialization.
 * Fails on production base 10b00c0 without the fix; must pass with the candidate.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createItemPatchQueue } from "../src/store/itemPatchQueue.js";

const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => storage.get(key) || "",
  setItem: (key, value) => storage.set(key, String(value)),
};

function deferred() {
  let resolve;
  const promise = new Promise((ok) => {
    resolve = ok;
  });
  return { promise, resolve };
}

const nextTurn = () => new Promise((r) => setTimeout(r, 0));

function createAdminWriteGate({ getRevision, setRevision, onConflict }) {
  const tails = new Map();
  function runProjectWrite(projectId, sender) {
    const previous = tails.get(projectId) || Promise.resolve();
    const next = previous.catch(() => {}).then(async () => {
      const expectedRevision = getRevision(projectId);
      try {
        const result = await sender(expectedRevision);
        const revision = Number(result?.revision);
        if (revision > 0) setRevision(projectId, revision);
        return result;
      } catch (error) {
        onConflict?.(error, projectId);
        throw error;
      }
    });
    tails.set(projectId, next);
    next.finally(() => {
      if (tails.get(projectId) === next) tails.delete(projectId);
    }).catch(() => {});
    return next;
  }
  return { runProjectWrite };
}

describe("same-session revision serialization", () => {
  beforeEach(() => {
    storage.clear();
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("CLIENT bulk→item same tick serializes and advances R→R+1→R+2", async () => {
    const requests = [];
    let serverRev = 4;
    const hold = deferred();
    let patchesStarted = 0;

    vi.stubGlobal("fetch", vi.fn(async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : {};
      requests.push({ url: String(url), body });
      if (String(url).includes("/client/") && init.method === "PATCH") {
        patchesStarted += 1;
        if (patchesStarted === 1) await hold.promise;
        const expected = Number(body.expectedRevision);
        if (expected !== serverRev) {
          return {
            ok: false,
            status: 409,
            json: async () => ({
              error: {
                code: "PROJECT_REVISION_CONFLICT",
                expectedRevision: expected,
                currentRevision: serverRev,
              },
            }),
          };
        }
        serverRev += 1;
        return {
          ok: true,
          status: 200,
          json: async () =>
            String(url).includes("/bulk")
              ? { updated: [{ id: "a", status: "bought" }], revision: serverRev }
              : { id: "ln1", status: "bought", revision: serverRev },
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ project: { id: "p1" }, revision: 4 }),
      };
    }));

    const { api } = await import("../src/lib/api.js");
    await api.getClientProject("tok");

    const bulkP = api.bulkPatchClientItems("tok", { itemIds: ["a", "b"], patch: { status: "bought" } });
    const itemP = api.patchClientItem("tok", "ln1", { status: "bought" });
    await nextTurn();
    hold.resolve();
    await expect(Promise.all([bulkP, itemP])).resolves.toBeTruthy();

    const expecteds = requests.filter((r) => r.body.expectedRevision != null).map((r) => r.body.expectedRevision);
    expect(expecteds).toEqual([4, 5]);
    expect(serverRev).toBe(6);
  });

  it("CLIENT rapid actualPrice → status → comment advances without 409", async () => {
    let serverRev = 7;
    const bodies = [];
    vi.stubGlobal("fetch", vi.fn(async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body || "{}") : {};
      if (init.method === "PATCH") {
        bodies.push(body);
        const expected = Number(body.expectedRevision);
        if (expected !== serverRev) {
          return {
            ok: false,
            status: 409,
            json: async () => ({
              error: { code: "PROJECT_REVISION_CONFLICT", expectedRevision: expected, currentRevision: serverRev },
            }),
          };
        }
        serverRev += 1;
        return { ok: true, status: 200, json: async () => ({ id: "ln1", ...body, revision: serverRev }) };
      }
      return { ok: true, status: 200, json: async () => ({ project: { id: "p1" }, revision: 7 }) };
    }));

    const { api } = await import("../src/lib/api.js");
    await api.getClientProject("tok");
    await Promise.all([
      api.patchClientItem("tok", "ln1", { actualPrice: 100 }),
      api.patchClientItem("tok", "ln1", { status: "ordered" }),
      api.patchClientItem("tok", "ln1", { clientComment: "ok" }),
    ]);
    expect(bodies.map((b) => b.expectedRevision)).toEqual([7, 8, 9]);
    expect(serverRev).toBe(10);
  });

  it("ADMIN rapid multi-item patches then publish: no stale 409", async () => {
    const { api, getCachedProjectRevision, setCachedProjectRevision } = await import("../src/lib/api.js");
    let serverRev = 10;

    vi.stubGlobal("fetch", vi.fn(async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body || "{}") : {};
      if (String(url).includes("/items/") && init.method === "PATCH") {
        await nextTurn();
        const expected = Number(body.expectedRevision);
        if (expected !== serverRev) {
          return {
            ok: false,
            status: 409,
            json: async () => ({
              error: {
                code: "PROJECT_REVISION_CONFLICT",
                expectedRevision: expected,
                currentRevision: serverRev,
              },
            }),
          };
        }
        serverRev += 1;
        const itemId = decodeURIComponent(String(url).split("/items/")[1]);
        return {
          ok: true,
          status: 200,
          json: async () => ({ id: itemId, status: body.status, revision: serverRev }),
        };
      }
      if (String(url).includes("/versions") && init.method === "POST") {
        const expected = Number(body.expectedRevision);
        if (expected !== serverRev) {
          return {
            ok: false,
            status: 409,
            json: async () => ({
              error: {
                code: "PROJECT_REVISION_CONFLICT",
                expectedRevision: expected,
                currentRevision: serverRev,
              },
            }),
          };
        }
        serverRev += 1;
        return { ok: true, status: 201, json: async () => ({ id: "v1", revision: serverRev }) };
      }
      return { ok: true, status: 200, json: async () => ({ id: "p1", revision: serverRev }) };
    }));

    await api.getProject("p1");
    const revisionRef = new Map([["p1", 10]]);
    const getRevision = (id) =>
      Math.max(Number(revisionRef.get(id)) || 0, Number(getCachedProjectRevision(id)) || 0, 1);
    const setRevision = (id, rev) => {
      revisionRef.set(id, rev);
      setCachedProjectRevision(id, rev);
    };
    const { runProjectWrite } = createAdminWriteGate({ getRevision, setRevision });
    const queue = createItemPatchQueue({
      send: ({ projectId, itemId, patch }) =>
        runProjectWrite(projectId, (expectedRevision) =>
          api.patchItem(projectId, itemId, patch, expectedRevision),
        ),
    });

    await expect(
      Promise.all([
        queue("p1:a", { projectId: "p1", itemId: "a", patch: { status: "bought" } }),
        queue("p1:b", { projectId: "p1", itemId: "b", patch: { status: "bought" } }),
        queue("p1:c", { projectId: "p1", itemId: "c", patch: { status: "bought" } }),
        queue("p1:d", { projectId: "p1", itemId: "d", patch: { status: "bought" } }),
      ]),
    ).resolves.toBeTruthy();
    expect(serverRev).toBe(14);

    await expect(
      runProjectWrite("p1", (expectedRevision) => api.createVersion("p1", { force: true }, expectedRevision)),
    ).resolves.toMatchObject({ revision: 15 });
    expect(serverRev).toBe(15);
  });

  it("ADMIN: stale GET must not downgrade revision before next write", async () => {
    let serverRev = 10;
    vi.stubGlobal("fetch", vi.fn(async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body || "{}") : {};
      if (init.method === "PATCH" && String(url).includes("/items/")) {
        const expected = Number(body.expectedRevision);
        if (expected !== serverRev) {
          return {
            ok: false,
            status: 409,
            json: async () => ({
              error: { code: "PROJECT_REVISION_CONFLICT", expectedRevision: expected, currentRevision: serverRev },
            }),
          };
        }
        serverRev += 1;
        return { ok: true, status: 200, json: async () => ({ id: "a", revision: serverRev }) };
      }
      if ((init.method || "GET") === "GET" && String(url).includes("/projects/p1")) {
        return { ok: true, status: 200, json: async () => ({ id: "p1", revision: 10 }) };
      }
      return { ok: true, status: 200, json: async () => ({ id: "p1", revision: serverRev }) };
    }));

    const { api, getCachedProjectRevision } = await import("../src/lib/api.js");
    await api.getProject("p1");
    await api.patchItem("p1", "a", { status: "bought" }, 10);
    expect(getCachedProjectRevision("p1")).toBe(11);

    await api.getProject("p1");
    expect(getCachedProjectRevision("p1")).toBe(11);

    await expect(api.patchItem("p1", "a", { status: "ordered" }, getCachedProjectRevision("p1"))).resolves.toMatchObject({
      revision: 12,
    });
  });

  it("EXTERNAL real conflict still returns 409 (locking unchanged)", async () => {
    let serverRev = 10;
    vi.stubGlobal("fetch", vi.fn(async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body || "{}") : {};
      if (init.method === "PATCH") {
        const expected = Number(body.expectedRevision);
        if (expected !== serverRev) {
          return {
            ok: false,
            status: 409,
            json: async () => ({
              error: { code: "PROJECT_REVISION_CONFLICT", expectedRevision: expected, currentRevision: serverRev },
            }),
          };
        }
        serverRev += 1;
        return { ok: true, status: 200, json: async () => ({ id: "a", revision: serverRev }) };
      }
      return { ok: true, status: 200, json: async () => ({ id: "p1", revision: serverRev }) };
    }));

    const { api } = await import("../src/lib/api.js");
    await api.getProject("p1");
    serverRev = 11;
    await expect(api.patchItem("p1", "a", { status: "bought" }, 10)).rejects.toMatchObject({
      status: 409,
      code: "PROJECT_REVISION_CONFLICT",
    });
  });

  it("MUTATION: capturing expectedRevision before the write gate runs causes rapid-admin 409", async () => {
    let serverRev = 10;
    vi.stubGlobal("fetch", vi.fn(async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body || "{}") : {};
      if (init.method === "PATCH") {
        await nextTurn();
        const expected = Number(body.expectedRevision);
        if (expected !== serverRev) {
          return {
            ok: false,
            status: 409,
            json: async () => ({
              error: { code: "PROJECT_REVISION_CONFLICT", expectedRevision: expected, currentRevision: serverRev },
            }),
          };
        }
        serverRev += 1;
        return { ok: true, status: 200, json: async () => ({ id: "x", revision: serverRev }) };
      }
      return { ok: true, status: 200, json: async () => ({ id: "p1", revision: 10 }) };
    }));

    const { api, getCachedProjectRevision } = await import("../src/lib/api.js");
    await api.getProject("p1");

    // Anti-pattern: bind R outside the serialized boundary.
    const stale = getCachedProjectRevision("p1");
    const a = api.patchItem("p1", "a", { status: "bought" }, stale);
    const b = api.patchItem("p1", "b", { status: "bought" }, stale);
    const results = await Promise.allSettled([a, b]);
    expect(results.some((r) => r.status === "rejected")).toBe(true);
  });

  it("MUTATION: failed write must not advance revision for the next queued op", async () => {
    let serverRev = 10;
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body || "{}") : {};
      if (init.method === "PATCH") {
        calls += 1;
        if (calls === 1) {
          return { ok: false, status: 500, json: async () => ({ error: "boom" }) };
        }
        const expected = Number(body.expectedRevision);
        if (expected !== serverRev) {
          return {
            ok: false,
            status: 409,
            json: async () => ({
              error: { code: "PROJECT_REVISION_CONFLICT", expectedRevision: expected, currentRevision: serverRev },
            }),
          };
        }
        serverRev += 1;
        return { ok: true, status: 200, json: async () => ({ id: "b", revision: serverRev }) };
      }
      return { ok: true, status: 200, json: async () => ({ id: "p1", revision: 10 }) };
    }));

    const { api, getCachedProjectRevision, setCachedProjectRevision } = await import("../src/lib/api.js");
    await api.getProject("p1");
    const revisionRef = new Map([["p1", 10]]);
    const getRevision = (id) =>
      Math.max(Number(revisionRef.get(id)) || 0, Number(getCachedProjectRevision(id)) || 0, 1);
    const setRevision = (id, rev) => {
      revisionRef.set(id, rev);
      setCachedProjectRevision(id, rev);
    };
    const { runProjectWrite } = createAdminWriteGate({ getRevision, setRevision });

    await expect(
      runProjectWrite("p1", (expectedRevision) => api.patchItem("p1", "a", { status: "bought" }, expectedRevision)),
    ).rejects.toBeTruthy();
    expect(getRevision("p1")).toBe(10);

    await expect(
      runProjectWrite("p1", (expectedRevision) => api.patchItem("p1", "b", { status: "bought" }, expectedRevision)),
    ).resolves.toMatchObject({ revision: 11 });
  });
});

/**
 * Same-session project revision serialization.
 * Fails on production base 10b00c0 without the fix; must pass with the candidate.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createItemPatchQueue } from "../src/store/itemPatchQueue.js";
import { createRevisionWriteQueue } from "../src/lib/revisionWriteQueue.js";
import {
  acceptProjectList,
  acceptProjectSnapshot,
  reducer,
} from "../src/store/StoreContext.jsx";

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
  const sameSession = new Map();
  const queue = createRevisionWriteQueue({
    getBasisRevision: getRevision,
    getSameSessionRevision: (projectId) => sameSession.get(projectId),
    onSuccess: (_result, projectId, revision) => {
      sameSession.set(projectId, revision);
      setRevision(projectId, revision);
    },
    onError: onConflict,
  });
  return {
    runProjectWrite: (projectId, sender, options = {}) => queue.run(projectId, sender, {
      allowSameSessionHandoff: true,
      ...options,
    }),
    queue,
  };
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

  it("FULL SNAPSHOT: keeps its construction basis and cannot overwrite a preceding item patch", async () => {
    const server = { revision: 20, item: { id: "a", status: "not_bought", clientComment: "" } };
    const snapshotBuiltAt20 = { item: { ...server.item } };
    const sameSession = new Map();
    const queue = createRevisionWriteQueue({
      getBasisRevision: () => server.revision,
      getSameSessionRevision: (id) => sameSession.get(id),
      onSuccess: (_result, id, revision) => sameSession.set(id, revision),
    });
    const send = (expectedRevision, apply) => {
      if (expectedRevision !== server.revision) {
        throw Object.assign(new Error("conflict"), {
          code: "PROJECT_REVISION_CONFLICT",
          expectedRevision,
          currentRevision: server.revision,
        });
      }
      apply();
      server.revision += 1;
      return { revision: server.revision };
    };

    const patchA = queue.run(
      "p1",
      (expected) => send(expected, () => { server.item.status = "bought"; }),
      { basisRevision: 20, allowSameSessionHandoff: true },
    );
    const staleSnapshotB = queue.run(
      "p1",
      (expected) => send(expected, () => { server.item = { ...snapshotBuiltAt20.item }; }),
      { basisRevision: 20, allowSameSessionHandoff: false },
    );

    await expect(patchA).resolves.toMatchObject({ revision: 21 });
    await expect(staleSnapshotB).rejects.toMatchObject({
      code: "PROJECT_REVISION_CONFLICT",
      expectedRevision: 20,
      currentRevision: 21,
    });
    expect(server.item).toMatchObject({ status: "bought" });
  });

  it("EXTERNAL GET: observed revision cannot authorize a payload built on an older basis", async () => {
    let observedRevision = 30;
    let serverRevision = 30;
    const queue = createRevisionWriteQueue({
      getBasisRevision: () => observedRevision,
      getSameSessionRevision: () => 0,
    });
    const localPayloadBasis = 30;

    serverRevision = 31; // independent actor
    observedRevision = 31; // optional GET observes it

    await expect(queue.run("p1", async (expectedRevision) => {
      if (expectedRevision !== serverRevision) {
        throw Object.assign(new Error("conflict"), {
          code: "PROJECT_REVISION_CONFLICT",
          expectedRevision,
          currentRevision: serverRevision,
        });
      }
      return { revision: serverRevision + 1 };
    }, {
      basisRevision: localPayloadBasis,
      allowSameSessionHandoff: true,
    })).rejects.toMatchObject({
      code: "PROJECT_REVISION_CONFLICT",
      expectedRevision: 30,
      currentRevision: 31,
    });
  });

  it("SAME SESSION: field-scoped writes inherit only accepted write-chain revisions", async () => {
    let serverRevision = 40;
    const seen = [];
    const sameSession = new Map();
    const queue = createRevisionWriteQueue({
      getBasisRevision: () => 40,
      getSameSessionRevision: (id) => sameSession.get(id),
      onSuccess: (_result, id, revision) => sameSession.set(id, revision),
    });
    const write = (expectedRevision) => {
      seen.push(expectedRevision);
      if (expectedRevision !== serverRevision) throw new Error("unexpected conflict");
      serverRevision += 1;
      return { revision: serverRevision };
    };

    await Promise.all([
      queue.run("p1", write, { basisRevision: 40, allowSameSessionHandoff: true }),
      queue.run("p1", write, { basisRevision: 40, allowSameSessionHandoff: true }),
      queue.run("p1", write, { basisRevision: 40, allowSameSessionHandoff: true }),
    ]);

    expect(seen).toEqual([40, 41, 42]);
    expect(serverRevision).toBe(43);
  });

  it("STORE: rejects lower-revision business snapshots per project and accepts equal revisions", () => {
    const currentA = { id: "a", revision: 260, name: "authoritative", items: [{ id: "kept" }] };
    const currentB = { id: "b", revision: 5, name: "old-b" };
    const staleA = { id: "a", revision: 259, name: "stale", items: [] };
    const equalB = { id: "b", revision: 5, name: "equal-replacement" };
    const discoveredC = { id: "c", revision: 1, name: "new" };

    expect(acceptProjectSnapshot(currentA, staleA)).toBe(currentA);
    expect(acceptProjectSnapshot(currentB, equalB)).toEqual({ ...equalB, itemsSource: "summary" });
    expect(acceptProjectList(
      [currentA, currentB],
      [staleA, equalB, discoveredC],
    )).toEqual([
      currentA,
      { ...equalB, itemsSource: "summary" },
      { ...discoveredC, itemsSource: "summary" },
    ]);

    const afterLocalWrite = reducer(
      { projects: [currentA], materials: [], ready: true },
      { type: "PROJECT_ITEM_UPDATE", projectId: "a", itemId: "kept", item: { name: "local", revision: 261 } },
    );
    const afterLateGet = reducer(afterLocalWrite, {
      type: "HYDRATE",
      payload: { projects: [staleA] },
    });
    expect(afterLateGet.projects[0]).toEqual(afterLocalWrite.projects[0]);
    expect(afterLateGet.projects[0]).toMatchObject({
      revision: 261,
      items: [{ id: "kept", name: "local" }],
    });
  });

  it("CLIENT external actor: an observed GET cannot rebase an explicitly basis-bound local write", async () => {
    let serverRevision = 50;
    const sent = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init = {}) => {
      const method = init.method || "GET";
      if (method === "GET") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ project: { id: "p1" }, revision: serverRevision }),
        };
      }
      const body = JSON.parse(init.body || "{}");
      sent.push(body.expectedRevision);
      if (body.expectedRevision !== serverRevision) {
        return {
          ok: false,
          status: 409,
          json: async () => ({ error: {
            code: "PROJECT_REVISION_CONFLICT",
            expectedRevision: body.expectedRevision,
            currentRevision: serverRevision,
          } }),
        };
      }
      serverRevision += 1;
      return { ok: true, status: 200, json: async () => ({ id: "a", revision: serverRevision }) };
    }));
    const { api } = await import("../src/lib/api.js");
    await api.getClientProject("external-token");
    const localBasis = 50;
    serverRevision = 51;
    await api.getClientProject("external-token");

    await expect(api.patchClientItem(
      "external-token",
      "a",
      { status: "bought" },
      localBasis,
    )).rejects.toMatchObject({ code: "PROJECT_REVISION_CONFLICT" });
    expect(sent).toEqual([50]);
  });

  it("TAIL LIFECYCLE: different keys do not block and success/failure remove settled chains", async () => {
    const queue = createRevisionWriteQueue({ getBasisRevision: () => 1 });
    const holdA = deferred();
    const a = queue.run("token-a", () => holdA.promise, { allowSameSessionHandoff: true });
    const b = queue.run("token-b", async () => ({ revision: 2 }), { allowSameSessionHandoff: true });

    await expect(b).resolves.toMatchObject({ revision: 2 });
    expect(queue.has("token-a")).toBe(true);
    holdA.resolve({ revision: 2 });
    await a;
    await nextTurn();
    expect(queue.size()).toBe(0);

    await expect(queue.run("token-fail", async () => {
      throw new Error("network");
    })).rejects.toThrow("network");
    await nextTurn();
    expect(queue.has("token-fail")).toBe(false);
    await expect(queue.run("token-fail", async () => ({ revision: 2 }))).resolves.toMatchObject({ revision: 2 });
  });

  it("TAIL LIFECYCLE: an old finally cannot delete a newer same-key tail", async () => {
    const queue = createRevisionWriteQueue({ getBasisRevision: () => 1 });
    const firstGate = deferred();
    const secondGate = deferred();
    const first = queue.run("same-token", () => firstGate.promise, { allowSameSessionHandoff: true });
    const second = queue.run("same-token", () => secondGate.promise, { allowSameSessionHandoff: true });

    firstGate.resolve({ revision: 2 });
    await first;
    await nextTurn();
    expect(queue.has("same-token")).toBe(true);

    secondGate.resolve({ revision: 3 });
    await second;
    await nextTurn();
    expect(queue.has("same-token")).toBe(false);
  });
});

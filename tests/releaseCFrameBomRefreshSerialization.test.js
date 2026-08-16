/**
 * RELEASE C / F-03 — Frame BOM refresh must take its basis from the existing
 * same-session revision write queue and feed its resulting revision back into it.
 *
 * Before the fix the panel called api.refreshFrameBom directly with the React
 * prop revision, so the refresh neither read the chain nor recorded provenance:
 * the next write in the same session replayed a stale basis and got a false 409.
 * Cross-session behaviour is unchanged and asserted here as a regression guard.
 */
import { describe, expect, it, vi } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createRevisionWriteQueue } from "../src/lib/revisionWriteQueue.js";
import { applyFrameBomRefreshRepair } from "../src/frameConstructor/frameBomAddToProject.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const panelSource = fs.readFileSync(
  path.join(repoRoot, "src/components/StellageFrameDrawingsPanel.jsx"),
  "utf8",
);

describe("F-03 / panel wiring", () => {
  it("routes the Frame BOM refresh through the shared revision write queue", () => {
    // The session behaviour below models this wiring; assert the real component
    // still uses it, so reverting the panel to a direct api call fails here.
    const wiring = panelSource.slice(
      panelSource.indexOf("refreshFrameBom:"),
      panelSource.indexOf("loadProject: actions.loadProject"),
    );
    expect(wiring).toContain("actions.runProjectWrite");
    expect(wiring).toContain("allowSameSessionHandoff: true");
    expect(wiring).toContain("expectedRevision");
    expect(wiring).not.toMatch(/refreshFrameBom:\s*\(projectId,\s*body\)\s*=>\s*api\.refreshFrameBom/);
  });
});

const materials = [
  { id: "m073", name: "Болт", unit: "шт", basePrice: 0.5, supplier: "S", link: "https://b", photoUrl: "/b.jpg" },
];
const drawingContext = {
  projectId: "p1",
  drawingId: "d1",
  moduleRackKey: "mod_protochka:st_rack",
  stellageId: "st_rack",
  rackLabel: "Стеллаж 1",
};
const purchaseDraft = [{ key: "bolt", materialId: "m073", name: "Болт", unit: "шт", qty: 312 }];

function projectAt(revision) {
  return {
    id: "p1",
    revision,
    items: [{
      id: "it_fbom_d1_mod_protochka:st_rack_bolt",
      materialId: "m073",
      qty: 1,
      price: 0,
      source: "frame_bom",
      sourceType: "frame_bom",
      sourceKey: "frame_bom:d1:mod_protochka:st_rack:bolt",
      sourceObjectIds: { drawingId: "d1", moduleRackKey: "mod_protochka:st_rack", stellageId: "st_rack", bomKey: "bolt" },
      clientNote: "Из схемы стеллажа",
    }],
  };
}

/**
 * Minimal stand-in for the admin session: one authoritative revision plus the
 * same store-side wiring StoreProvider builds around createRevisionWriteQueue.
 */
function createSession(server) {
  const stateRevision = new Map();
  const sameSession = new Map();
  const conflicts = [];
  const queue = createRevisionWriteQueue({
    getBasisRevision: (projectId) => stateRevision.get(projectId) || 0,
    getSameSessionRevision: (projectId) => sameSession.get(projectId),
    onSuccess: (_result, projectId, revision) => {
      sameSession.set(projectId, revision);
      stateRevision.set(projectId, revision);
    },
    onError: (error) => conflicts.push(error),
  });
  const runProjectWrite = (projectId, sender, options = {}) => queue.run(projectId, sender, options);
  return {
    conflicts,
    runProjectWrite,
    seed: (projectId, revision) => stateRevision.set(projectId, revision),
    basisOf: (projectId) => stateRevision.get(projectId),
    // exactly the wrapper StellageFrameDrawingsPanel installs
    refreshFrameBom: (project) => (projectId, body) => runProjectWrite(
      projectId,
      (expectedRevision) => server.refresh(projectId, { ...body, expectedRevision }),
      { basisRevision: project?.revision, allowSameSessionHandoff: true },
    ),
    normalWrite: (projectId, project) => runProjectWrite(
      projectId,
      (expectedRevision) => server.write(projectId, expectedRevision),
      { basisRevision: project?.revision, allowSameSessionHandoff: true },
    ),
  };
}

/** Server enforcing the real optimistic-lock contract. */
function createServer(startRevision) {
  const revisions = new Map([["p1", startRevision]]);
  const seen = { refresh: [], write: [] };
  function guard(projectId, expectedRevision, kind) {
    const current = revisions.get(projectId);
    seen[kind].push(expectedRevision);
    if (Number(expectedRevision) !== current) {
      const err = new Error("Проект был изменён в другой вкладке или другим пользователем.");
      err.code = "PROJECT_REVISION_CONFLICT";
      err.status = 409;
      err.expectedRevision = expectedRevision;
      err.currentRevision = current;
      throw err;
    }
    revisions.set(projectId, current + 1);
    return current + 1;
  }
  return {
    seen,
    revisionOf: (projectId) => revisions.get(projectId),
    externalWrite: (projectId) => revisions.set(projectId, revisions.get(projectId) + 1),
    refresh: async (projectId, body) => {
      const revision = guard(projectId, body.expectedRevision, "refresh");
      return { id: projectId, revision, items: [], summary: { title: "ok" }, plan: { blocked: false } };
    },
    write: async (projectId, expectedRevision) => {
      const revision = guard(projectId, expectedRevision, "write");
      return { id: projectId, revision };
    },
  };
}

const runRefresh = (session, project, server) => applyFrameBomRefreshRepair({
  project,
  purchaseDraft,
  drawingContext,
  materials,
  refreshFrameBom: session.refreshFrameBom(project),
  loadProject: async () => ({ id: "p1", revision: server.revisionOf("p1"), items: [] }),
});

describe("F-03 / 4. same-session normal write then Frame refresh", () => {
  it("hands the post-write revision to the refresh instead of the stale prop", async () => {
    const server = createServer(7);
    const session = createSession(server);
    session.seed("p1", 7);
    const project = projectAt(7); // React prop captured before either write

    await session.normalWrite("p1", project);
    const outcome = await runRefresh(session, project, server);

    expect(server.seen.write).toEqual([7]);
    // the refresh must NOT replay 7 — the queue hands it the post-write revision
    expect(server.seen.refresh).toEqual([8]);
    expect(session.conflicts).toEqual([]);
    expect(outcome.skipped).toBeUndefined();
    expect(server.revisionOf("p1")).toBe(9);
  });
});

describe("F-03 / 5. same-session Frame refresh then normal write", () => {
  it("records the refresh revision as same-session provenance", async () => {
    const server = createServer(7);
    const session = createSession(server);
    session.seed("p1", 7);
    const project = projectAt(7);

    await runRefresh(session, project, server);
    await session.normalWrite("p1", project);

    expect(server.seen.refresh).toEqual([7]);
    // stale prop is still 7; the queue must supply 8 from the refresh result
    expect(server.seen.write).toEqual([8]);
    expect(session.conflicts).toEqual([]);
    expect(session.basisOf("p1")).toBe(9);
  });

  it("serializes a refresh issued concurrently with a queued write", async () => {
    const server = createServer(7);
    const session = createSession(server);
    session.seed("p1", 7);
    const project = projectAt(7);

    const [write, refresh] = await Promise.allSettled([
      session.normalWrite("p1", project),
      runRefresh(session, project, server),
    ]);

    expect(write.status).toBe("fulfilled");
    expect(refresh.status).toBe("fulfilled");
    expect(session.conflicts).toEqual([]);
    expect(server.revisionOf("p1")).toBe(9);
  });
});

describe("F-03 / 6. external stale actor still conflicts", () => {
  it("does not widen the basis for a revision moved by another session", async () => {
    const server = createServer(7);
    const session = createSession(server);
    session.seed("p1", 7);
    const project = projectAt(7);

    server.externalWrite("p1"); // another actor commits; server now at 8

    await expect(runRefresh(session, project, server)).rejects.toMatchObject({
      code: "PROJECT_REVISION_CONFLICT",
      expectedRevision: 7,
      currentRevision: 8,
    });
    expect(session.conflicts).toHaveLength(1);
    expect(server.revisionOf("p1")).toBe(8);
  });

  it("keeps rejecting a normal write after an external move, even post-refresh", async () => {
    const server = createServer(7);
    const session = createSession(server);
    session.seed("p1", 7);
    const project = projectAt(7);

    await runRefresh(session, project, server); // session now at 8
    server.externalWrite("p1"); // another actor commits; server now at 9

    await expect(session.normalWrite("p1", project)).rejects.toMatchObject({
      code: "PROJECT_REVISION_CONFLICT",
      expectedRevision: 8,
      currentRevision: 9,
    });
  });
});

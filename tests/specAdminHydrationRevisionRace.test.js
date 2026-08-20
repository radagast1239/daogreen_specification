/**
 * F-01 corrective gate: full project hydration must be revision aware.
 *
 * Invariant under test: a request for full revision R must never satisfy — or
 * block — the need for full revision R+1. If the stored revision advances while
 * an older full GET is in flight, the system must still request the current
 * revision, and must never park on a skeleton with loadError=null and no request.
 *
 * Coverage is real-async on purpose: the loader, the StoreContext reducer/action
 * wiring, and the SpecEditor effect/view are all driven through actual promises
 * resolved in controlled orders, not stubbed helpers.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { reducer } from "../src/store/StoreContext.jsx";
import { projectTotals } from "../src/store/helpers.js";
import {
  FULL_PROJECT_NOT_APPLIED,
  FULL_PROJECT_RESPONSE_MISMATCH,
  INITIAL_HYDRATION_LOAD_STATE,
  ITEMS_SOURCE_FULL,
  ITEMS_SOURCE_SUMMARY,
  assertProjectFullyHydrated,
  createFullProjectLoader,
  fullProjectRequestKey,
  isFullProject,
  planFullProjectHydration,
  projectRevisionOf,
  resolveHydrationLoadState,
  resolveSpecEditorHydrationView,
  shouldShowSpecEmptyState,
} from "../src/store/projectHydration.js";

const PROJECT_ID = "p_test";

/* ------------------------------------------------------------------ *
 * Fixtures
 * ------------------------------------------------------------------ */

function fixtureItems(count, prefix = "it", price = 100) {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}_${i + 1}`,
    name: `Позиция ${i + 1}`,
    qty: 1,
    price,
    module: "general",
  }));
}

function summaryProject(overrides = {}) {
  return {
    id: PROJECT_ID,
    name: "Ферма сендвич ангар",
    revision: 202,
    itemCount: 206,
    items: [],
    ...overrides,
  };
}

/** Representative ~206-item full project (realistic fixture, section 25). */
function fullProject(overrides = {}) {
  const { items, itemCount, ...rest } = overrides;
  const resolvedItems = items || fixtureItems(itemCount ?? 206);
  return {
    id: PROJECT_ID,
    name: "Ферма сендвич ангар",
    revision: 202,
    ...rest,
    items: resolvedItems,
    itemCount: resolvedItems.length,
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * Drain the microtask queue completely. Each setTimeout hop runs every pending
 * microtask, so multi-hop chains (fetch -> onLoaded -> finally -> caller) settle
 * fully regardless of how deep the promise chain is.
 */
async function settle(times = 4) {
  for (let i = 0; i < times; i += 1) {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
}

/* ------------------------------------------------------------------ *
 * Real store harness: real reducer + real loader, wired as StoreProvider wires them
 * ------------------------------------------------------------------ */

function createStoreHarness({ deferLoadedDispatch = false } = {}) {
  let state = { projects: [], materials: [], ready: false };
  const listeners = new Set();
  /** every fetch the loader actually started, newest last */
  const fetches = [];
  /** every distinct request key the loader ever opened */
  const openedKeys = [];
  let seenKeys = new Set();
  const queuedLoadedActions = [];

  const notify = () => {
    listeners.forEach((fn) => fn());
  };

  const dispatch = (action) => {
    state = reducer(state, action);
    recordKeys();
    notify();
  };

  const loader = createFullProjectLoader({
    getState: () => state,
    fetchProject: (id) => {
      const d = deferred();
      fetches.push({ id, ...d });
      return d.promise;
    },
    onLoaded: (project) => {
      const action = { type: "PROJECT_ENSURE", project, itemsSource: ITEMS_SOURCE_FULL };
      if (deferLoadedDispatch) queuedLoadedActions.push(action);
      else dispatch(action);
    },
  });

  function recordKeys() {
    loader.inflightKeys().forEach((key) => {
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        openedKeys.push(key);
      }
    });
  }

  // Stable identity, exactly like the useMemo'd actions object in StoreProvider.
  const actions = {
    ensureFullProject: (id, revision) => loader.load(id, revision),
  };

  return {
    get state() {
      return state;
    },
    project: (id = PROJECT_ID) => state.projects.find((p) => p.id === id),
    dispatch,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    loader,
    actions,
    fetches,
    recordKeys,
    openedKeys,
    queuedLoadedActions,
    commitNextLoaded() {
      const action = queuedLoadedActions.shift();
      if (action) dispatch(action);
      return action || null;
    },
    commitLoadedRevision(revision) {
      const index = queuedLoadedActions.findIndex(
        (action) => projectRevisionOf(action.project) === Number(revision)
      );
      if (index < 0) return null;
      const [action] = queuedLoadedActions.splice(index, 1);
      dispatch(action);
      return action;
    },
    commitAllLoaded() {
      while (queuedLoadedActions.length) dispatch(queuedLoadedActions.shift());
    },
    /** revisions requested, in the order their requests were opened */
    requestedRevisions: () => openedKeys.map((key) => Number(key.split("@")[1])),
    hydrateSummaries: (projects) => dispatch({ type: "HYDRATE", payload: { projects } }),
    setProjects: (projects) =>
      dispatch({ type: "PROJECTS_SET", projects, itemsSource: ITEMS_SOURCE_SUMMARY }),
  };
}

/* ------------------------------------------------------------------ *
 * useEffect harness: React's dep-diff + cleanup contract, no DOM required
 * (vitest runs environment: "node" here, per vitest.config.js)
 * ------------------------------------------------------------------ */

function createEffectSlot() {
  let deps = null;
  let cleanup = null;
  let mounted = false;
  return {
    run(nextDeps, effect) {
      const same =
        mounted &&
        deps &&
        deps.length === nextDeps.length &&
        nextDeps.every((dep, i) => Object.is(dep, deps[i]));
      if (same) return;
      if (cleanup) cleanup();
      deps = nextDeps;
      mounted = true;
      cleanup = effect() || null;
    },
    unmount() {
      if (cleanup) cleanup();
      cleanup = null;
      mounted = false;
    },
  };
}

/**
 * Mirrors SpecEditorPage's hydration effect and view resolution exactly: same
 * plan/loadState/view functions, same dependency list. The "page wiring" describe
 * block below asserts the real page still matches this shape.
 */
function mountSpecEditor(harness, id = PROJECT_ID) {
  let loadState = INITIAL_HYDRATION_LOAD_STATE;
  let hydrationRetry = 0;
  const slot = createEffectSlot();
  const views = [];
  let last = null;

  const setLoadState = (next) => {
    const value = typeof next === "function" ? next(loadState) : next;
    if (Object.is(value, loadState)) return;
    loadState = value;
    render();
  };

  function render() {
    const project = harness.project(id);
    const { shouldRequest, targetRevision, requestKey } = planFullProjectHydration({
      requestedId: id,
      project,
    });
    const { requestActive, loadError } = resolveHydrationLoadState(requestKey, loadState);
    const hydrationView = resolveSpecEditorHydrationView({
      requestedId: id,
      project,
      loadError,
      loadPending: requestActive,
      requestActive,
    });
    last = { ...hydrationView, requestKey, targetRevision, shouldRequest, loadError, project };
    views.push(hydrationView.view);

    slot.run([id, harness.actions, shouldRequest, requestKey, targetRevision, hydrationRetry], () => {
      if (!id) return undefined;
      if (!shouldRequest) {
        setLoadState((prev) =>
          prev.key === requestKey && !prev.pending && !prev.error
            ? prev
            : { key: requestKey, pending: false, error: null }
        );
        return undefined;
      }
      let cancelled = false;
      setLoadState({ key: requestKey, pending: true, error: null });
      harness.actions
        .ensureFullProject(id, targetRevision)
        .catch((err) => {
          if (cancelled) return;
          setLoadState((prev) =>
            prev.key === requestKey ? { key: requestKey, pending: false, error: err } : prev
          );
        });
      return () => {
        cancelled = true;
      };
    });
    harness.recordKeys();
    return last;
  }

  const unsubscribe = harness.subscribe(render);
  render();

  return {
    get view() {
      return last.view;
    },
    get current() {
      return last;
    },
    get loadState() {
      return loadState;
    },
    views,
    retry() {
      setLoadState({ key: last.requestKey, pending: true, error: null });
      hydrationRetry += 1;
      render();
    },
    unmount() {
      unsubscribe();
      slot.unmount();
    },
  };
}

/* ------------------------------------------------------------------ *
 * BASE MODEL of the blocked candidate: inflight keyed by project id alone.
 * Kept permanently so the exact reviewer sequence stays a live RED reference.
 * ------------------------------------------------------------------ */

function createIdKeyedLoader({ getState, fetchProject, onLoaded }) {
  const inflight = new Map();
  return {
    inflightCount: () => inflight.size,
    async load(id) {
      const existing = (getState()?.projects || []).find((project) => project.id === id);
      if (isFullProject(existing)) return existing;
      const pending = inflight.get(id);
      if (pending) return pending;
      const job = Promise.resolve()
        .then(() => fetchProject(id))
        .then((project) => {
          onLoaded?.(project);
          return project;
        })
        .finally(() => {
          inflight.delete(id);
        });
      inflight.set(id, job);
      return job;
    },
  };
}

describe("F-01 reviewer blocker — old id-keyed inflight (permanent RED reference)", () => {
  it("RED: rev203 joins the in-flight rev202 promise and strands the editor on a skeleton", async () => {
    let state = { projects: [], materials: [] };
    const fetches = [];
    const loader = createIdKeyedLoader({
      getState: () => state,
      fetchProject: (id) => {
        const d = deferred();
        fetches.push({ id, ...d });
        return d.promise;
      },
      onLoaded: (project) => {
        state = reducer(state, { type: "PROJECT_ENSURE", project, itemsSource: ITEMS_SOURCE_FULL });
      },
    });

    // 1. summary rev202
    state = reducer(state, { type: "HYDRATE", payload: { projects: [summaryProject()] } });
    // 2. full GET rev202 starts and stays in flight
    loader.load(PROJECT_ID);
    await settle();
    expect(fetches).toHaveLength(1);

    // 3. newer summary rev203 arrives
    state = reducer(state, {
      type: "HYDRATE",
      payload: { projects: [summaryProject({ revision: 203, itemCount: 210 })] },
    });
    expect(projectRevisionOf(state.projects[0])).toBe(203);
    expect(isFullProject(state.projects[0])).toBe(false);

    // 4. another ensure joins the OLD rev202 promise
    loader.load(PROJECT_ID);
    await settle();

    // 5. old full202 resolves
    fetches[0].resolve(fullProject({ revision: 202 }));
    await settle();

    // 6/7. reducer correctly rejects stale full202, and no full203 was ever started
    const project = state.projects[0];
    expect(fetches).toHaveLength(1);
    expect(loader.inflightCount()).toBe(0);
    // 8. store remains summary rev203
    expect(projectRevisionOf(project)).toBe(203);
    expect(isFullProject(project)).toBe(false);
    // 9/10. loadError stays null, so the view is a skeleton nothing will ever end
    const strandedView = resolveSpecEditorHydrationView({
      requestedId: PROJECT_ID,
      project,
      loadError: null,
      loadPending: false,
      requestActive: false,
    });
    expect(strandedView.view).not.toBe("ready");
    expect(strandedView.stalled).toBe(true);
  });
});

describe("F-01 deferred React dispatch settlement", () => {
  it("OLD_REACT_TIMING_REPRO: immediate post-dispatch state assertion falsely rejects FULL203", async () => {
    let state = {
      projects: [{ ...summaryProject({ revision: 203 }), itemsSource: ITEMS_SOURCE_SUMMARY }],
      materials: [],
    };
    const queued = [];
    const response = fullProject({ revision: 203 });

    const oldSettlement = Promise.resolve().then(() => {
      queued.push({ type: "PROJECT_ENSURE", project: response, itemsSource: ITEMS_SOURCE_FULL });
      const current = state.projects[0];
      if (!isFullProject(current) || projectRevisionOf(current) < 203) {
        const error = new Error("old synchronous assertion");
        error.code = FULL_PROJECT_NOT_APPLIED;
        throw error;
      }
      return current;
    });

    await expect(oldSettlement).rejects.toMatchObject({ code: FULL_PROJECT_NOT_APPLIED });
    expect(isFullProject(state.projects[0])).toBe(false);

    state = reducer(state, queued.shift());
    expect(state.projects[0]).toMatchObject({ revision: 203, itemsSource: ITEMS_SOURCE_FULL });
  });

  it("VALID_FULL203_SETTLEMENT: resolves before the queued React reducer commit", async () => {
    const h = createStoreHarness({ deferLoadedDispatch: true });
    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    const job = h.actions.ensureFullProject(PROJECT_ID, 203);
    await settle();

    h.fetches[0].resolve(fullProject({ revision: 203 }));
    await expect(job).resolves.toMatchObject({ revision: 203 });

    expect(h.queuedLoadedActions).toHaveLength(1);
    expect(isFullProject(h.project())).toBe(false);
    h.commitNextLoaded();
    expect(h.project()).toMatchObject({ revision: 203, itemsSource: ITEMS_SOURCE_FULL });
  });

  it("PAGE_LOADING_OWNERSHIP: remains safely loading between valid settlement and context commit", async () => {
    const h = createStoreHarness({ deferLoadedDispatch: true });
    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    const page = mountSpecEditor(h);
    await settle();

    h.fetches[0].resolve(fullProject({ revision: 203 }));
    await settle();

    expect(page.view).toBe("loading");
    expect(page.loadState).toMatchObject({
      key: fullProjectRequestKey(PROJECT_ID, 203),
      pending: true,
      error: null,
    });
    expect(shouldShowSpecEmptyState(h.project())).toBe(false);

    h.commitNextLoaded();
    await settle();
    expect(page.view).toBe("ready");
    expect(page.loadState.pending).toBe(false);
    page.unmount();
  });

  it("NEWER_RESPONSE_BEHAVIOR: a FULL203 response validly satisfies target202", async () => {
    const h = createStoreHarness({ deferLoadedDispatch: true });
    h.hydrateSummaries([summaryProject({ revision: 202 })]);
    const job = h.actions.ensureFullProject(PROJECT_ID, 202);
    await settle();
    h.fetches[0].resolve(fullProject({ revision: 203, items: fixtureItems(3, "newer") }));

    await expect(job).resolves.toMatchObject({ revision: 203 });
    expect(h.queuedLoadedActions).toHaveLength(1);
    h.commitNextLoaded();
    expect(h.project()).toMatchObject({ revision: 203, itemsSource: ITEMS_SOURCE_FULL });
    expect(h.project().items[0].id).toMatch(/^newer_/);
  });

  it("OLDER_RESPONSE_BEHAVIOR: FULL202 cannot satisfy target203 or enqueue stale items", async () => {
    const h = createStoreHarness({ deferLoadedDispatch: true });
    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    const job = h.actions.ensureFullProject(PROJECT_ID, 203);
    await settle();
    h.fetches[0].resolve(fullProject({ revision: 202 }));

    await expect(job).rejects.toMatchObject({
      code: FULL_PROJECT_NOT_APPLIED,
      targetRevision: 203,
      responseRevision: 202,
    });
    expect(h.queuedLoadedActions).toHaveLength(0);
    expect(h.project()).toMatchObject({ revision: 203, itemsSource: ITEMS_SOURCE_SUMMARY });
  });

  it("fails closed when a full response belongs to another project", async () => {
    const h = createStoreHarness({ deferLoadedDispatch: true });
    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    const job = h.actions.ensureFullProject(PROJECT_ID, 203);
    await settle();
    h.fetches[0].resolve(fullProject({ id: "wrong_project", revision: 203 }));

    await expect(job).rejects.toMatchObject({
      code: FULL_PROJECT_RESPONSE_MISMATCH,
      projectId: PROJECT_ID,
      responseProjectId: "wrong_project",
    });
    expect(h.queuedLoadedActions).toHaveLength(0);
  });

  it("DISPATCH_COMMIT_GAP: queued FULL202 cannot overtake SUMMARY203", async () => {
    const h = createStoreHarness({ deferLoadedDispatch: true });
    h.hydrateSummaries([summaryProject({ revision: 202 })]);
    const page = mountSpecEditor(h);
    await settle();

    h.fetches[0].resolve(fullProject({ revision: 202, items: fixtureItems(2, "r202") }));
    await settle();
    expect(h.queuedLoadedActions).toHaveLength(1);
    expect(page.view).toBe("loading");

    h.hydrateSummaries([summaryProject({ revision: 203, itemCount: 3 })]);
    await settle();
    expect(h.requestedRevisions()).toEqual([202, 203]);

    h.commitNextLoaded();
    expect(h.project()).toMatchObject({ revision: 203, itemsSource: ITEMS_SOURCE_SUMMARY });

    h.fetches[1].resolve(fullProject({ revision: 203, items: fixtureItems(3, "r203") }));
    await settle();
    h.commitNextLoaded();
    await settle();

    expect(page.view).toBe("ready");
    expect(h.project()).toMatchObject({ revision: 203, itemsSource: ITEMS_SOURCE_FULL });
    expect(h.project().items[0].id).toMatch(/^r203_/);
    page.unmount();
  });

  it("TRUE_EMPTY and 206-item responses stay loading until their deferred commits", async () => {
    for (const fixture of [
      { revision: 1, itemCount: 0, items: [] },
      { revision: 202, itemCount: 206, items: fixtureItems(206, "real") },
    ]) {
      const h = createStoreHarness({ deferLoadedDispatch: true });
      h.hydrateSummaries([summaryProject({ revision: fixture.revision, itemCount: fixture.itemCount })]);
      const page = mountSpecEditor(h);
      await settle();
      h.fetches[0].resolve(fullProject(fixture));
      await settle();

      expect(page.view).toBe("loading");
      expect(shouldShowSpecEmptyState(h.project())).toBe(false);
      h.commitNextLoaded();
      await settle();

      expect(page.view).toBe("ready");
      expect(h.project().items).toHaveLength(fixture.itemCount);
      expect(shouldShowSpecEmptyState(h.project())).toBe(fixture.itemCount === 0);
      page.unmount();
    }
  });

  it("MULTI_REVISION: hostile deferred commit order still converges to FULL204", async () => {
    const h = createStoreHarness({ deferLoadedDispatch: true });
    h.hydrateSummaries([summaryProject({ revision: 202 })]);
    const page = mountSpecEditor(h);
    await settle();
    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    await settle();
    h.hydrateSummaries([summaryProject({ revision: 204 })]);
    await settle();
    expect(h.requestedRevisions()).toEqual([202, 203, 204]);

    h.fetches[2].resolve(fullProject({ revision: 204, items: fixtureItems(4, "r204") }));
    h.fetches[0].resolve(fullProject({ revision: 202, items: fixtureItems(2, "r202") }));
    h.fetches[1].resolve(fullProject({ revision: 203, items: fixtureItems(3, "r203") }));
    await settle();

    // Only FULL204 is eligible to enqueue: the two older requests observe that
    // the store already needs 204 and settle as superseded.
    expect(h.queuedLoadedActions.map((action) => action.project.revision)).toEqual([204]);
    h.commitLoadedRevision(204);
    await settle();

    expect(page.view).toBe("ready");
    expect(h.project()).toMatchObject({ revision: 204, itemsSource: ITEMS_SOURCE_FULL });
    expect(h.project().items[0].id).toMatch(/^r204_/);
    expect(h.fetches).toHaveLength(3);
    page.unmount();
  });

  it("PROJECT_SWITCH: queued A commit cannot own B loading or error state", async () => {
    const h = createStoreHarness({ deferLoadedDispatch: true });
    h.hydrateSummaries([
      summaryProject({ id: "p_A", revision: 10, itemCount: 2 }),
      summaryProject({ id: "p_B", revision: 20, itemCount: 3 }),
    ]);
    const pageA = mountSpecEditor(h, "p_A");
    await settle();
    h.fetches[0].resolve(fullProject({ id: "p_A", revision: 10, items: fixtureItems(2, "a") }));
    await settle();
    expect(h.queuedLoadedActions).toHaveLength(1);

    pageA.unmount();
    const pageB = mountSpecEditor(h, "p_B");
    await settle();
    expect(pageB.view).toBe("loading");

    h.commitLoadedRevision(10);
    await settle();
    expect(pageB.view).toBe("loading");
    expect(pageB.current.loadError).toBeNull();

    h.fetches[1].resolve(fullProject({ id: "p_B", revision: 20, items: fixtureItems(3, "b") }));
    await settle();
    expect(pageB.view).toBe("loading");
    h.commitLoadedRevision(20);
    await settle();

    expect(pageB.view).toBe("ready");
    expect(h.state.projects.find((project) => project.id === "p_B").items[0].id).toMatch(/^b_/);
    pageB.unmount();
  });
});

describe("revision-aware inflight", () => {
  it("GET202 and GET203 both start; rev203 never joins the rev202 promise", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject()]);

    h.actions.ensureFullProject(PROJECT_ID, 202);
    h.recordKeys();
    await settle();
    expect(h.loader.inflightKeys()).toEqual([fullProjectRequestKey(PROJECT_ID, 202)]);

    h.hydrateSummaries([summaryProject({ revision: 203, itemCount: 210 })]);
    h.actions.ensureFullProject(PROJECT_ID, 203);
    h.recordKeys();
    await settle();

    expect(h.loader.inflightKeys()).toEqual([
      fullProjectRequestKey(PROJECT_ID, 202),
      fullProjectRequestKey(PROJECT_ID, 203),
    ]);
    expect(h.fetches).toHaveLength(2);
    expect(h.requestedRevisions()).toEqual([202, 203]);
  });

  it("ensure() targets the store revision even when the caller passes a stale basis", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    h.actions.ensureFullProject(PROJECT_ID, 202); // caller lagging one render behind
    h.recordKeys();
    await settle();
    expect(h.loader.inflightKeys()).toEqual([fullProjectRequestKey(PROJECT_ID, 203)]);
  });

  it("SUMMARY_202_TO_203 through the page effect: new GET without route leave or refresh", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject()]);
    const page = mountSpecEditor(h);

    await settle();
    expect(page.view).toBe("loading");
    expect(h.requestedRevisions()).toEqual([202]);

    // Newer summary arrives while GET202 is still open — no navigation, no refresh.
    h.hydrateSummaries([summaryProject({ revision: 203, itemCount: 206 })]);
    await settle();

    expect(h.requestedRevisions()).toEqual([202, 203]);
    expect(page.view).toBe("loading");

    h.fetches[0].resolve(fullProject({ revision: 202 }));
    await settle();
    expect(page.view).toBe("loading");
    expect(page.current.loadError).toBeNull();

    h.fetches[1].resolve(fullProject({ revision: 203 }));
    await settle();
    expect(page.view).toBe("ready");
    expect(h.project().revision).toBe(203);
    expect(h.project().items).toHaveLength(206);
    expect(page.views).not.toContain("missing");
    page.unmount();
  });

  it("needsFullProject stays true across rev202 -> rev203, yet a new request still starts", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject()]);
    const before = planFullProjectHydration({ requestedId: PROJECT_ID, project: h.project() });

    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    const after = planFullProjectHydration({ requestedId: PROJECT_ID, project: h.project() });

    // The boolean the blocked candidate keyed its effect on does not change...
    expect(before.shouldRequest).toBe(true);
    expect(after.shouldRequest).toBe(true);
    // ...but the request identity does, which is what re-runs the effect.
    expect(before.requestKey).not.toBe(after.requestKey);
    expect(after.requestKey).toBe(fullProjectRequestKey(PROJECT_ID, 203));
  });
});

describe("out-of-order resolution", () => {
  it("A. GET203 resolves first, GET202 late — FULL203 stays authoritative", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject()]);
    const page = mountSpecEditor(h);
    await settle();
    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    await settle();
    expect(h.fetches).toHaveLength(2);

    h.fetches[1].resolve(fullProject({ revision: 203, items: fixtureItems(206, "r203") }));
    await settle();
    expect(page.view).toBe("ready");
    expect(h.project().items[0].id).toMatch(/^r203_/);

    h.fetches[0].resolve(fullProject({ revision: 202, items: fixtureItems(206, "r202") }));
    await settle();
    expect(page.view).toBe("ready");
    expect(h.project().revision).toBe(203);
    expect(h.project().items[0].id).toMatch(/^r203_/);
    expect(isFullProject(h.project())).toBe(true);
    page.unmount();
  });

  it("B. GET202 resolves first, GET203 late — loading holds, then FULL203 installs", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject()]);
    const page = mountSpecEditor(h);
    await settle();
    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    await settle();

    h.fetches[0].resolve(fullProject({ revision: 202, items: fixtureItems(206, "r202") }));
    await settle();
    expect(page.view).toBe("loading");
    expect(isFullProject(h.project())).toBe(false);
    expect(shouldShowSpecEmptyState(h.project())).toBe(false);

    h.fetches[1].resolve(fullProject({ revision: 203, items: fixtureItems(206, "r203") }));
    await settle();
    expect(page.view).toBe("ready");
    expect(h.project().items[0].id).toMatch(/^r203_/);
    // No false empty and no permanent skeleton anywhere in the sequence.
    expect(page.views.filter((v) => v === "error")).toHaveLength(0);
    page.unmount();
  });
});

describe("stale settlement", () => {
  it("late GET202 completion does not clear the loading state owned by GET203", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject()]);
    const page = mountSpecEditor(h);
    await settle();
    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    await settle();

    const keyBefore = page.loadState.key;
    expect(keyBefore).toBe(fullProjectRequestKey(PROJECT_ID, 203));

    h.fetches[0].resolve(fullProject({ revision: 202 }));
    await settle();

    expect(page.loadState.key).toBe(fullProjectRequestKey(PROJECT_ID, 203));
    expect(page.loadState.pending).toBe(true);
    expect(page.loadState.error).toBeNull();
    expect(page.view).toBe("loading");
    page.unmount();
  });

  it("late GET202 failure does not raise an error for the live rev203 request", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject()]);
    const page = mountSpecEditor(h);
    await settle();
    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    await settle();

    h.fetches[0].reject(new Error("network 202"));
    await settle();

    expect(page.current.loadError).toBeNull();
    expect(page.view).toBe("loading");
    expect(h.loader.isInflight(PROJECT_ID, 203)).toBe(true);

    h.fetches[1].resolve(fullProject({ revision: 203 }));
    await settle();
    expect(page.view).toBe("ready");
    page.unmount();
  });

  it("load state belonging to an older request key is not read as the current one", () => {
    const staleFailure = { key: fullProjectRequestKey(PROJECT_ID, 202), pending: false, error: new Error("stale 202") };
    expect(resolveHydrationLoadState(fullProjectRequestKey(PROJECT_ID, 203), staleFailure)).toEqual({
      requestActive: true,
      loadError: null,
    });

    const staleSuccess = { key: fullProjectRequestKey(PROJECT_ID, 202), pending: false, error: null };
    expect(resolveHydrationLoadState(fullProjectRequestKey(PROJECT_ID, 203), staleSuccess)).toEqual({
      requestActive: true,
      loadError: null,
    });

    const own = { key: fullProjectRequestKey(PROJECT_ID, 203), pending: false, error: null };
    expect(resolveHydrationLoadState(fullProjectRequestKey(PROJECT_ID, 203), own)).toEqual({
      requestActive: false,
      loadError: null,
    });
  });

  it("a rev202 failure is never rendered as a rev203 failure once the revision advances", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject()]);
    const page = mountSpecEditor(h);
    await settle();

    h.fetches[0].reject(new Error("network 202"));
    await settle();
    expect(page.view).toBe("error");
    expect(page.loadState.key).toBe(fullProjectRequestKey(PROJECT_ID, 202));

    const framesBefore = page.views.length;
    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    await settle();

    // Every frame rendered after the revision advanced must be loading, never
    // the stale rev202 error re-attributed to rev203.
    expect(page.views.slice(framesBefore)).not.toContain("error");
    expect(page.view).toBe("loading");
    expect(page.current.loadError).toBeNull();
    expect(h.loader.isInflight(PROJECT_ID, 203)).toBe(true);

    h.fetches[1].resolve(fullProject({ revision: 203 }));
    await settle();
    expect(page.view).toBe("ready");
    page.unmount();
  });

  it("a stale response can never mark the current revision successfully loaded", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject()]);
    const page = mountSpecEditor(h);
    await settle();
    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    await settle();

    h.fetches[0].resolve(fullProject({ revision: 202 }));
    await settle();

    expect(page.view).not.toBe("ready");
    expect(isFullProject(h.project())).toBe(false);
    expect(() => assertProjectFullyHydrated(h.project(), PROJECT_ID)).toThrow();
    page.unmount();
  });
});

describe("recovery contract — no permanent skeleton", () => {
  it("view resolver has no fourth state: settled + idle + not full + no error is an error/retry", () => {
    const summary = { ...summaryProject(), itemsSource: ITEMS_SOURCE_SUMMARY };
    const view = resolveSpecEditorHydrationView({
      requestedId: PROJECT_ID,
      project: summary,
      loadError: null,
      loadPending: false,
      requestActive: false,
    });
    expect(view.view).toBe("error");
    expect(view.stalled).toBe(true);
    expect(view.message).toMatch(/Повторите/);
  });

  it("enumerated states: request active -> loading, failed -> error, full -> ready", () => {
    const summary = { ...summaryProject(), itemsSource: ITEMS_SOURCE_SUMMARY };
    const full = { ...fullProject(), itemsSource: ITEMS_SOURCE_FULL };
    const base = { requestedId: PROJECT_ID };
    expect(
      resolveSpecEditorHydrationView({ ...base, project: summary, loadPending: true, requestActive: true }).view
    ).toBe("loading");
    expect(
      resolveSpecEditorHydrationView({
        ...base,
        project: summary,
        loadError: new Error("boom"),
        loadPending: false,
        requestActive: false,
      }).view
    ).toBe("error");
    expect(
      resolveSpecEditorHydrationView({ ...base, project: full, loadPending: false, requestActive: false }).view
    ).toBe("ready");
  });

  it("a response that cannot satisfy the requested revision fails truthfully", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    const page = mountSpecEditor(h);
    await settle();

    // Server answers the rev203 request with an older snapshot: the reducer
    // rejects it, so the request must not report success.
    h.fetches[0].resolve(fullProject({ revision: 201 }));
    await settle();

    expect(page.view).toBe("error");
    expect(page.current.loadError?.code).toBe(FULL_PROJECT_NOT_APPLIED);
    expect(page.current.loadError?.targetRevision).toBe(203);
    expect(page.current.loadError?.responseRevision).toBe(201);
    expect(page.views).not.toContain("ready");
    page.unmount();
  });

  it("an unsatisfiable settlement never leaves loading with no request and no error", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    const page = mountSpecEditor(h);
    await settle();
    h.fetches[0].resolve(fullProject({ revision: 201 }));
    await settle();

    expect(h.loader.inflightCount).toBe(0);
    expect(isFullProject(h.project())).toBe(false);
    // The forbidden fourth state would be view === "loading" here.
    expect(page.view).toBe("error");
    expect(page.current.loadError).toBeTruthy();
  });

  it("retry starts a fresh request for the current revision, never a settled promise", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    const page = mountSpecEditor(h);
    await settle();
    expect(h.fetches).toHaveLength(1);

    h.fetches[0].reject(new Error("network"));
    await settle();
    expect(page.view).toBe("error");
    expect(h.loader.inflightCount).toBe(0);

    page.retry();
    await settle();
    expect(h.fetches).toHaveLength(2);
    expect(h.loader.isInflight(PROJECT_ID, 203)).toBe(true);

    h.fetches[1].resolve(fullProject({ revision: 203 }));
    await settle();
    expect(page.view).toBe("ready");
    expect(h.project().items).toHaveLength(206);
    page.unmount();
  });

  it("retry after the revision advanced targets the newer revision", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    const page = mountSpecEditor(h);
    await settle();
    h.fetches[0].reject(new Error("network"));
    await settle();
    expect(page.view).toBe("error");

    h.hydrateSummaries([summaryProject({ revision: 204 })]);
    await settle();
    page.retry();
    await settle();

    expect(h.loader.isInflight(PROJECT_ID, 204)).toBe(true);
    expect(h.loader.isInflight(PROJECT_ID, 203)).toBe(false);
    page.unmount();
  });
});

describe("same-revision dedup and fetch storm", () => {
  it("N ensures at the same revision produce exactly one GET", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject()]);

    const joined = [
      h.actions.ensureFullProject(PROJECT_ID, 202),
      h.actions.ensureFullProject(PROJECT_ID, 202),
      h.actions.ensureFullProject(PROJECT_ID),
      h.actions.ensureFullProject(PROJECT_ID, 202),
      h.actions.ensureFullProject(PROJECT_ID),
    ];
    await settle();
    expect(h.fetches).toHaveLength(1);
    expect(h.loader.inflightKeys()).toEqual([fullProjectRequestKey(PROJECT_ID, 202)]);

    h.fetches[0].resolve(fullProject({ revision: 202 }));
    const results = await Promise.all(joined);
    expect(h.fetches).toHaveLength(1);
    expect(results.every((p) => p.items.length === 206)).toBe(true);
  });

  it("re-renders and repeated same-revision summaries never add a GET", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject()]);
    const page = mountSpecEditor(h);
    await settle();
    expect(h.fetches).toHaveLength(1);

    for (let i = 0; i < 5; i += 1) {
      h.hydrateSummaries([summaryProject({ name: `refresh ${i}` })]);
    }
    await settle();
    expect(h.fetches).toHaveLength(1);
    expect(h.requestedRevisions()).toEqual([202]);

    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    await settle();
    expect(h.fetches).toHaveLength(2);

    h.fetches[1].resolve(fullProject({ revision: 203 }));
    await settle();
    expect(page.view).toBe("ready");

    for (let i = 0; i < 4; i += 1) {
      h.hydrateSummaries([summaryProject({ revision: 203, name: `post ${i}` })]);
    }
    await settle();
    expect(h.fetches).toHaveLength(2);
    expect(page.view).toBe("ready");
    page.unmount();
  });

  it("a same-revision summary after FULL keeps the items and starts no GET", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject()]);
    const page = mountSpecEditor(h);
    await settle();
    h.fetches[0].resolve(fullProject({ revision: 202 }));
    await settle();
    expect(page.view).toBe("ready");

    h.hydrateSummaries([summaryProject({ name: "list refresh" })]);
    await settle();
    expect(page.view).toBe("ready");
    expect(h.project().items).toHaveLength(206);
    expect(isFullProject(h.project())).toBe(true);
    expect(h.project().name).toBe("list refresh");
    expect(h.fetches).toHaveLength(1);
    page.unmount();
  });
});

describe("multiple revision advances", () => {
  it("202/203/204 pending, resolved out of order — FULL204 wins and nothing overwrites it", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject()]);
    const page = mountSpecEditor(h);
    await settle();
    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    await settle();
    h.hydrateSummaries([summaryProject({ revision: 204 })]);
    await settle();

    expect(h.requestedRevisions()).toEqual([202, 203, 204]);
    expect(h.fetches).toHaveLength(3); // one per required revision, not per render

    h.fetches[1].resolve(fullProject({ revision: 203, items: fixtureItems(203, "r203") }));
    await settle();
    h.fetches[2].resolve(fullProject({ revision: 204, items: fixtureItems(204, "r204") }));
    await settle();
    h.fetches[0].resolve(fullProject({ revision: 202, items: fixtureItems(202, "r202") }));
    await settle();

    expect(page.view).toBe("ready");
    expect(h.project().revision).toBe(204);
    expect(h.project().items).toHaveLength(204);
    expect(h.project().items[0].id).toMatch(/^r204_/);
    expect(h.loader.inflightCount).toBe(0);
    page.unmount();
  });
});

describe("inflight cleanup", () => {
  it("an old request settling does not evict the newer inflight entry", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject()]);
    h.actions.ensureFullProject(PROJECT_ID, 202);
    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    h.actions.ensureFullProject(PROJECT_ID, 203);
    await settle();
    expect(h.loader.inflightKeys()).toHaveLength(2);

    h.fetches[0].resolve(fullProject({ revision: 202 }));
    await settle();

    expect(h.loader.isInflight(PROJECT_ID, 202)).toBe(false);
    expect(h.loader.isInflight(PROJECT_ID, 203)).toBe(true);
    expect(h.loader.inflightKeys()).toEqual([fullProjectRequestKey(PROJECT_ID, 203)]);
  });

  it("each entry is removed after its own promise settles, on success and on failure", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject()]);
    const ok = h.actions.ensureFullProject(PROJECT_ID, 202);
    expect(h.loader.isInflight(PROJECT_ID, 202)).toBe(true);
    await settle(); // the fetch itself starts a microtask later
    h.fetches[0].resolve(fullProject({ revision: 202 }));
    await ok;
    await settle();
    expect(h.loader.isInflight(PROJECT_ID, 202)).toBe(false);

    h.hydrateSummaries([summaryProject({ revision: 205 })]);
    const bad = h.actions.ensureFullProject(PROJECT_ID, 205).catch((err) => err);
    expect(h.loader.isInflight(PROJECT_ID, 205)).toBe(true);
    await settle();
    h.fetches[1].reject(new Error("boom"));
    await bad;
    await settle();
    expect(h.loader.isInflight(PROJECT_ID, 205)).toBe(false);
    expect(h.loader.inflightCount).toBe(0);
  });
});

describe("project switch race", () => {
  it("a late project A response cannot clear, error, or fill project B", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([
      summaryProject({ id: "p_A", revision: 10, itemCount: 206 }),
      summaryProject({ id: "p_B", revision: 20, itemCount: 3 }),
    ]);

    const pageA = mountSpecEditor(h, "p_A");
    await settle();
    expect(h.loader.isInflight("p_A", 10)).toBe(true);
    pageA.unmount();

    const pageB = mountSpecEditor(h, "p_B");
    await settle();
    expect(h.loader.isInflight("p_B", 20)).toBe(true);
    expect(pageB.view).toBe("loading");

    h.fetches[0].resolve(fullProject({ id: "p_A", revision: 10, items: fixtureItems(206, "a") }));
    await settle();

    expect(pageB.view).toBe("loading");
    expect(pageB.current.loadError).toBeNull();
    expect(pageB.loadState.pending).toBe(true);
    expect(h.state.projects.find((p) => p.id === "p_A").items).toHaveLength(206);

    h.fetches[1].resolve(fullProject({ id: "p_B", revision: 20, items: fixtureItems(3, "b") }));
    await settle();
    expect(pageB.view).toBe("ready");
    expect(h.state.projects.find((p) => p.id === "p_B").items).toHaveLength(3);
    expect(h.state.projects.find((p) => p.id === "p_B").items[0].id).toMatch(/^b_/);
    pageB.unmount();
  });
});

describe("per-revision failure isolation", () => {
  it("GET203 failing surfaces a truthful error and retry for rev203", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    const page = mountSpecEditor(h);
    await settle();

    h.fetches[0].reject(Object.assign(new Error("GET failed"), { status: 500 }));
    await settle();

    expect(page.view).toBe("error");
    expect(page.current.message).toBe("GET failed");
    expect(shouldShowSpecEmptyState(h.project())).toBe(false);
    page.unmount();
  });
});

describe("SpecEditorPage wiring", () => {
  const source = readFileSync(
    new URL("../src/pages/admin/SpecEditorPage.jsx", import.meta.url),
    "utf8"
  );
  const effect = source.slice(
    source.indexOf("const { shouldRequest, targetRevision, requestKey } = planFullProjectHydration"),
    source.indexOf("hydrationRetry]")
  );

  it("derives its hydration request from planFullProjectHydration", () => {
    expect(source).toContain("planFullProjectHydration({");
    expect(source).toContain("resolveHydrationLoadState(requestKey, loadState)");
    expect(effect.length).toBeGreaterThan(0);
  });

  it("keys the hydration effect on the request identity, not on a bare boolean", () => {
    const deps = source.slice(source.indexOf("}, [id, actions, shouldRequest"));
    expect(deps.startsWith("}, [id, actions, shouldRequest, requestKey, targetRevision, hydrationRetry]")).toBe(true);
  });

  it("passes the target revision to ensureFullProject", () => {
    expect(effect).toContain("actions.ensureFullProject(id, targetRevision)");
  });

  it("scopes load state transitions to the owning request key", () => {
    const occurrences = (haystack, needle) => haystack.split(needle).length - 1;
    // Success deliberately leaves the request pending until context renders the
    // FULL project. Only failures settle page-local state, and they remain keyed.
    const settlement = effect.slice(
      effect.indexOf("actions.ensureFullProject("),
      effect.indexOf("return () => {")
    );
    expect(settlement).not.toContain(".then(");
    expect(settlement).toContain(".catch((err) => {");
    expect(occurrences(settlement, "if (cancelled) return;")).toBe(1);
    expect(occurrences(settlement, "prev.key === requestKey")).toBe(1);
    // The idle branch is key-scoped too, so it cannot mark a newer key settled.
    const idleBranch = effect.slice(effect.indexOf("if (!shouldRequest)"), effect.indexOf("let cancelled"));
    expect(idleBranch).toContain("prev.key === requestKey");
  });

  it("feeds requestActive into the view resolver so no skeleton can be permanent", () => {
    expect(source).toContain("loadPending: requestActive,");
    expect(source).toContain("requestActive,");
  });

  it("no longer keys hydration on the needsFullProject boolean", () => {
    expect(source).not.toContain("needsFullProject");
  });
});

describe("preserved candidate gates under the race fix", () => {
  it("TRUE_EMPTY_PROJECT: rev1 itemCount=0 loads, then legitimately renders empty", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject({ revision: 1, itemCount: 0 })]);
    const page = mountSpecEditor(h);
    await settle();
    expect(page.view).toBe("loading");
    expect(shouldShowSpecEmptyState(h.project())).toBe(false);

    h.fetches[0].resolve(fullProject({ revision: 1, items: [] }));
    await settle();
    expect(page.view).toBe("ready");
    expect(shouldShowSpecEmptyState(h.project())).toBe(true);
    page.unmount();
  });

  it("MUTATION_GATE: item mutations stay blocked while rev203 is still loading", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject()]);
    const page = mountSpecEditor(h);
    await settle();
    h.fetches[0].resolve(fullProject({ revision: 202 }));
    await settle();
    expect(() => assertProjectFullyHydrated(h.project(), PROJECT_ID)).not.toThrow();

    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    await settle();
    expect(() => assertProjectFullyHydrated(h.project(), PROJECT_ID)).toThrow(/ещё не загружен/);

    h.fetches[1].resolve(fullProject({ revision: 203 }));
    await settle();
    expect(() => assertProjectFullyHydrated(h.project(), PROJECT_ID)).not.toThrow();
    expect(page.view).toBe("ready");
    page.unmount();
  });

  it("NEWER_SUMMARY_INVALIDATION: full202 then summary203 invalidates and refetches exactly once", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject()]);
    const page = mountSpecEditor(h);
    await settle();
    h.fetches[0].resolve(fullProject({ revision: 202 }));
    await settle();
    expect(page.view).toBe("ready");

    h.hydrateSummaries([summaryProject({ revision: 203, itemCount: 210 })]);
    await settle();
    expect(isFullProject(h.project())).toBe(false);
    expect(page.view).toBe("loading");
    expect(h.fetches).toHaveLength(2);
    expect(h.requestedRevisions()).toEqual([202, 203]);
    page.unmount();
  });

  it("OLDER_SUMMARY_NO_DOWNGRADE: a stale rev202 list cannot replace full rev203", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject({ revision: 203 })]);
    const page = mountSpecEditor(h);
    await settle();
    h.fetches[0].resolve(fullProject({ revision: 203, items: fixtureItems(206, "r203") }));
    await settle();
    expect(page.view).toBe("ready");

    h.hydrateSummaries([summaryProject({ revision: 202, name: "stale-list" })]);
    await settle();
    expect(h.project().revision).toBe(203);
    expect(h.project().name).not.toBe("stale-list");
    expect(h.project().items).toHaveLength(206);
    expect(page.view).toBe("ready");
    expect(h.fetches).toHaveLength(1);
    page.unmount();
  });

  it("REALISTIC_FIXTURE: 206-item rev203 wins the race with correct totals and no false zero", async () => {
    const h = createStoreHarness();
    h.hydrateSummaries([summaryProject()]);
    const page = mountSpecEditor(h);
    await settle();

    const totalsWhileLoading = [];
    totalsWhileLoading.push(page.view === "ready" ? projectTotals(h.project()).budget : undefined);

    h.hydrateSummaries([summaryProject({ revision: 203, itemCount: 210 })]);
    await settle();
    totalsWhileLoading.push(page.view === "ready" ? projectTotals(h.project()).budget : undefined);

    h.fetches[1].resolve(
      fullProject({ revision: 203, items: fixtureItems(210, "r203", 250) })
    );
    await settle();
    h.fetches[0].resolve(fullProject({ revision: 202, items: fixtureItems(206, "r202", 100) }));
    await settle();

    expect(page.view).toBe("ready");
    expect(h.project().items).toHaveLength(210);
    expect(h.project().revision).toBe(203);
    expect(projectTotals(h.project()).budget).toBe(210 * 250);
    // Never a rendered 0 total and never a rendered empty spec on the way there.
    expect(totalsWhileLoading).toEqual([undefined, undefined]);
    expect(page.views).not.toContain("error");
    page.unmount();
  });
});

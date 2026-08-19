/**
 * Admin SpecEditor full-project hydration gate.
 * Summary list DTOs send items=[] with a real itemCount; items.length is not provenance.
 */
import { describe, expect, it } from "vitest";
import { reducer } from "../src/store/StoreContext.jsx";
import { projectTotals } from "../src/store/helpers.js";
import {
  ITEMS_SOURCE_FULL,
  ITEMS_SOURCE_SUMMARY,
  SPEC_EMPTY_TITLE,
  acceptProjectSnapshot,
  assertProjectFullyHydrated,
  createFullProjectLoader,
  isFullProject,
  resolveSpecEditorHydrationView,
  shouldShowSpecEmptyState,
} from "../src/store/projectHydration.js";

const INITIAL = { projects: [], materials: [], ready: false, loading: false };

function fixtureItems(count, prefix = "it") {
  return Array.from({ length: count }, (_, i) => ({
    id: `${prefix}_${i + 1}`,
    name: `Позиция ${i + 1}`,
    qty: 1,
    price: 100,
    module: "general",
  }));
}

function summaryProject(overrides = {}) {
  return {
    id: "p_test",
    name: "Ферма сендвич ангар",
    revision: 202,
    itemCount: 206,
    items: [],
    ...overrides,
  };
}

function fullProject(overrides = {}) {
  const items = overrides.items || fixtureItems(overrides.itemCount ?? 206);
  return {
    id: "p_test",
    name: "Ферма сендвич ангар",
    revision: 202,
    itemCount: items.length,
    items,
    ...overrides,
    items: items,
  };
}

function hydrate(state, projects) {
  return reducer(state, { type: "HYDRATE", payload: { projects } });
}

function ensure(state, project) {
  return reducer(state, { type: "PROJECT_ENSURE", project, itemsSource: ITEMS_SOURCE_FULL });
}

function findProject(state, id) {
  return state.projects.find((project) => project.id === id);
}

function specView(requestedId, state, { loadError = null, loadPending = false } = {}) {
  const project = findProject(state, requestedId);
  return resolveSpecEditorHydrationView({
    requestedId,
    project,
    loadError,
    loadPending,
  });
}

function emptyTitleFor(requestedId, state, extra) {
  const view = specView(requestedId, state, extra);
  if (view.view !== "ready") return null;
  const project = findProject(state, requestedId);
  return shouldShowSpecEmptyState(project) ? SPEC_EMPTY_TITLE : null;
}

function headerWorkingTotal(requestedId, state, extra) {
  const view = specView(requestedId, state, extra);
  const project = findProject(state, requestedId);
  if (view.view !== "ready" || !isFullProject(project)) return undefined;
  return projectTotals(project).budget;
}

/** BASE bug: summary existence + items.length===0 was treated as an authoritative empty spec. */
function baseWrongEmptyTitle(project, loading) {
  if (loading && !project) return null;
  if (!project) return null;
  if (!project.items.length) return SPEC_EMPTY_TITLE;
  return null;
}

describe("spec admin full-project hydration", () => {
  it("A. summary non-empty project → loading → full rows", () => {
    const summary = summaryProject();
    const full = fullProject();
    const frames = [];
    let state = hydrate(INITIAL, [summary]);
    frames.push(emptyTitleFor("p_test", state, { loadPending: true }));
    expect(specView("p_test", state).view).toBe("loading");
    expect(isFullProject(findProject(state, "p_test"))).toBe(false);
    expect(shouldShowSpecEmptyState(findProject(state, "p_test"))).toBe(false);

    state = ensure(state, full);
    frames.push(emptyTitleFor("p_test", state));
    expect(specView("p_test", state).view).toBe("ready");
    expect(findProject(state, "p_test").items).toHaveLength(206);
    expect(isFullProject(findProject(state, "p_test"))).toBe(true);
    expect(frames).toEqual([null, null]);
  });

  it("A-BASE RED: summary existence used to render authoritative empty", () => {
    const summary = summaryProject();
    expect(baseWrongEmptyTitle(summary, false)).toBe(SPEC_EMPTY_TITLE);
    expect(shouldShowSpecEmptyState({ ...summary, itemsSource: ITEMS_SOURCE_SUMMARY })).toBe(false);
  });

  it("B. summary true-empty → loading → confirmed empty", () => {
    const summary = summaryProject({ itemCount: 0, items: [] });
    let state = hydrate(INITIAL, [summary]);
    expect(specView("p_test", state).view).toBe("loading");
    expect(emptyTitleFor("p_test", state, { loadPending: true })).toBeNull();

    state = ensure(state, fullProject({ items: [], itemCount: 0 }));
    expect(specView("p_test", state).view).toBe("ready");
    expect(emptyTitleFor("p_test", state)).toBe(SPEC_EMPTY_TITLE);
  });

  it("C. full GET failure → error, not empty", () => {
    const summary = summaryProject();
    const state = hydrate(INITIAL, [summary]);
    const view = specView("p_test", state, { loadError: new Error("network") });
    expect(view.view).toBe("error");
    expect(emptyTitleFor("p_test", state, { loadError: new Error("network") })).toBeNull();
    expect(shouldShowSpecEmptyState(findProject(state, "p_test"))).toBe(false);
    expect(() => assertProjectFullyHydrated(findProject(state, "p_test"), "p_test")).toThrow(/ещё не загружен/);
  });

  it("D. same-revision late HYDRATE preserves full items", () => {
    let state = hydrate(INITIAL, [summaryProject()]);
    state = ensure(state, fullProject());
    expect(findProject(state, "p_test").items).toHaveLength(206);

    state = hydrate(state, [summaryProject({ name: "Ферма сендвич ангар (list)" })]);
    const project = findProject(state, "p_test");
    expect(project.items).toHaveLength(206);
    expect(isFullProject(project)).toBe(true);
    expect(project.revision).toBe(202);
    expect(project.name).toBe("Ферма сендвич ангар (list)");
  });

  it("E. newer summary invalidates/refetches full", () => {
    let state = ensure(hydrate(INITIAL, [summaryProject()]), fullProject());
    state = hydrate(state, [summaryProject({ revision: 203, itemCount: 210, name: "rev203-list" })]);
    const project = findProject(state, "p_test");
    expect(project.revision).toBe(203);
    expect(isFullProject(project)).toBe(false);
    expect(project.items).toEqual([]);
    expect(specView("p_test", state).view).toBe("loading");
    expect(project.items).not.toHaveLength(206);
  });

  it("F. older summary cannot downgrade newer full", () => {
    let state = ensure(INITIAL, fullProject({ revision: 203 }));
    state = hydrate(state, [summaryProject({ revision: 202, name: "stale-list" })]);
    const project = findProject(state, "p_test");
    expect(project.revision).toBe(203);
    expect(project.items).toHaveLength(206);
    expect(isFullProject(project)).toBe(true);
    expect(project.name).not.toBe("stale-list");
  });

  it("G. project switch race: late A does not become B spec", () => {
    const summaryA = summaryProject({ id: "p_A", name: "A" });
    const summaryB = summaryProject({ id: "p_B", name: "B", itemCount: 3 });
    const fullA = fullProject({ id: "p_A", items: fixtureItems(206, "a") });
    const fullB = fullProject({ id: "p_B", items: fixtureItems(3, "b"), itemCount: 3 });

    let requestedId = "p_A";
    let state = hydrate(INITIAL, [summaryA, summaryB]);
    expect(specView(requestedId, state).view).toBe("loading");

    requestedId = "p_B";
    expect(specView(requestedId, state).view).toBe("loading");
    expect(emptyTitleFor(requestedId, state)).toBeNull();

    state = ensure(state, fullA);
    expect(specView("p_B", state).view).toBe("loading");
    expect(findProject(state, "p_B").items).toEqual([]);
    expect(findProject(state, "p_A").items).toHaveLength(206);
    expect(emptyTitleFor("p_B", state)).toBeNull();

    state = ensure(state, fullB);
    expect(specView("p_B", state).view).toBe("ready");
    expect(findProject(state, "p_B").items).toHaveLength(3);
    expect(findProject(state, "p_B").items[0].id).toMatch(/^b_/);
  });

  it("H. no false 0 ₽ before full hydration", () => {
    const summary = summaryProject();
    let state = hydrate(INITIAL, [summary]);
    expect(headerWorkingTotal("p_test", state, { loadPending: true })).toBeUndefined();
    expect(Number.isFinite(projectTotals(findProject(state, "p_test")).budget)).toBe(true);
    expect(projectTotals(findProject(state, "p_test")).budget).toBe(0);

    state = ensure(state, fullProject());
    expect(headerWorkingTotal("p_test", state)).toBeGreaterThan(0);

    state = hydrate(INITIAL, [summaryProject({ itemCount: 0 })]);
    state = ensure(state, fullProject({ items: [], itemCount: 0 }));
    expect(headerWorkingTotal("p_test", state)).toBe(0);
  });

  it("I. no duplicate full-fetch storm", async () => {
    const full = fullProject();
    let fetches = 0;
    const store = { projects: [summaryProject()] };
    const loader = createFullProjectLoader({
      getState: () => store,
      fetchProject: async (id) => {
        fetches += 1;
        expect(id).toBe("p_test");
        return full;
      },
      onLoaded: (project) => {
        store.projects = ensure({ projects: store.projects, materials: [] }, project).projects;
      },
    });

    const [a, b, c] = await Promise.all([
      loader.load("p_test"),
      loader.load("p_test"),
      loader.load("p_test"),
    ]);
    expect(fetches).toBe(1);
    expect(a.items).toHaveLength(206);
    expect(b.items).toHaveLength(206);
    expect(c.items).toHaveLength(206);

    await loader.load("p_test");
    expect(fetches).toBe(1);

    const listHydrate = hydrate(
      { projects: store.projects, materials: [] },
      Array.from({ length: 13 }, (_, i) => summaryProject({ id: `p_${i}`, itemCount: i === 0 ? 206 : 0 })),
    );
    expect(listHydrate.projects).toHaveLength(13);
    expect(fetches).toBe(1);
  });

  it("J. HYDRATE of summaries does not mark them full", () => {
    const state = hydrate(INITIAL, [
      summaryProject({ id: "p1", itemCount: 206 }),
      summaryProject({ id: "p2", itemCount: 0 }),
    ]);
    expect(state.projects.every((project) => project.itemsSource === ITEMS_SOURCE_SUMMARY)).toBe(true);
    expect(state.projects.every((project) => !isFullProject(project))).toBe(true);
  });
});

describe("spec admin hydration mutation proofs", () => {
  it("1. summary project is not full merely because it exists", () => {
    const summary = { ...summaryProject(), itemsSource: ITEMS_SOURCE_SUMMARY };
    expect(Boolean(summary)).toBe(true);
    expect(isFullProject(summary)).toBe(false);
    expect(resolveSpecEditorHydrationView({ requestedId: summary.id, project: summary }).view).toBe("loading");
    expect(() => assertProjectFullyHydrated(summary, summary.id)).toThrow();
  });

  it("2. later HYDRATE cannot overwrite full items with summary items=[]", () => {
    let state = ensure(INITIAL, fullProject());
    state = hydrate(state, [summaryProject({ revision: 202, items: [] })]);
    expect(findProject(state, "p_test").items).toHaveLength(206);
    expect(isFullProject(findProject(state, "p_test"))).toBe(true);
  });

  it("3. newer summary is not combined with stale full items as authoritative", () => {
    const merged = acceptProjectSnapshot(
      { ...fullProject(), itemsSource: ITEMS_SOURCE_FULL },
      summaryProject({ revision: 203, items: [], itemCount: 210 }),
      ITEMS_SOURCE_SUMMARY,
    );
    expect(merged.revision).toBe(203);
    expect(isFullProject(merged)).toBe(false);
    expect(merged.items).toEqual([]);
    expect(resolveSpecEditorHydrationView({ requestedId: "p_test", project: merged }).view).toBe("loading");
  });

  it("4. full GET failure does not fall through to empty-state", () => {
    const summary = { ...summaryProject(), itemsSource: ITEMS_SOURCE_SUMMARY };
    const view = resolveSpecEditorHydrationView({
      requestedId: "p_test",
      project: summary,
      loadError: Object.assign(new Error("GET failed"), { status: 500 }),
    });
    expect(view.view).toBe("error");
    expect(shouldShowSpecEmptyState(summary)).toBe(false);
    expect(emptyTitleFor("p_test", { projects: [summary] }, { loadError: new Error("GET failed") })).toBeNull();
  });

  it("5. project-switch late response cannot replace current project view", () => {
    const fullA = { ...fullProject({ id: "p_A", items: fixtureItems(2, "a") }), itemsSource: ITEMS_SOURCE_FULL };
    const summaryB = { ...summaryProject({ id: "p_B", itemCount: 4 }), itemsSource: ITEMS_SOURCE_SUMMARY };
    const view = resolveSpecEditorHydrationView({
      requestedId: "p_B",
      project: summaryB,
    });
    expect(view.view).toBe("loading");
    expect(fullA.id).not.toBe("p_B");
    expect(shouldShowSpecEmptyState(summaryB)).toBe(false);
  });
});

describe("spec admin hydration refreshCore ordering", () => {
  it("HYDRATE summary → PROJECT_ENSURE full → HYDRATE summary keeps full at same revision", () => {
    let state = hydrate(INITIAL, [summaryProject()]);
    state = ensure(state, fullProject());
    state = hydrate(state, [summaryProject({ name: "again" })]);
    expect(isFullProject(findProject(state, "p_test"))).toBe(true);
    expect(findProject(state, "p_test").items).toHaveLength(206);
  });

  it("PROJECT_ENSURE full rev 10 then HYDRATE summary rev 11 requires refetch", () => {
    let state = ensure(INITIAL, fullProject({ revision: 10, items: fixtureItems(5) }));
    state = hydrate(state, [summaryProject({ revision: 11, itemCount: 5 })]);
    expect(isFullProject(findProject(state, "p_test"))).toBe(false);
    expect(specView("p_test", state).view).toBe("loading");
  });
});

describe("spec admin hydration flicker sequence", () => {
  it("never shows empty title between navigation and successful full GET", () => {
    const titles = [];
    let state = INITIAL;
    titles.push(emptyTitleFor("p_test", state, { loadPending: true }));
    state = hydrate(state, [summaryProject()]);
    titles.push(emptyTitleFor("p_test", state, { loadPending: true }));
    titles.push(emptyTitleFor("p_test", state, { loadPending: false }));
    state = ensure(state, fullProject());
    titles.push(emptyTitleFor("p_test", state));
    expect(titles).toEqual([null, null, null, null]);
  });
});

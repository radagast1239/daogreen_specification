/**
 * Store-only provenance for project.items.
 *
 * List/summary DTOs intentionally send items=[] with a real itemCount.
 * items.length cannot distinguish SUMMARY_PROJECT from a true-empty FULL project.
 */

export const ITEMS_SOURCE_SUMMARY = "summary";
export const ITEMS_SOURCE_FULL = "full";
export const SPEC_EMPTY_TITLE = "В проекте нет позиций";

export function isFullProject(project) {
  return Boolean(project) && project.itemsSource === ITEMS_SOURCE_FULL;
}

export function withItemsSource(project, source) {
  if (!project) return project;
  if (project.itemsSource === source) return project;
  return { ...project, itemsSource: source };
}

function revisionOf(project) {
  return Number(project?.revision) || 0;
}

export function incomingProjectIsOlder(current, incoming) {
  const currentRevision = revisionOf(current);
  const incomingRevision = revisionOf(incoming);
  return currentRevision > 0 && incomingRevision > 0 && incomingRevision < currentRevision;
}

/**
 * Merge a store project with an incoming snapshot.
 * incomingSource must be passed by the dispatcher — never inferred from items.length.
 */
export function acceptProjectSnapshot(current, incoming, incomingSource = ITEMS_SOURCE_SUMMARY) {
  if (!incoming) return current || incoming;
  const markedIncoming = withItemsSource(incoming, incomingSource);
  if (!current) return markedIncoming;
  if (incomingProjectIsOlder(current, incoming)) return current;

  if (incomingSource === ITEMS_SOURCE_FULL) {
    return markedIncoming;
  }

  const incomingRev = revisionOf(incoming);
  const currentRev = revisionOf(current);
  if (incomingRev > currentRev && currentRev > 0) {
    return markedIncoming;
  }

  if (isFullProject(current)) {
    return {
      ...current,
      ...incoming,
      items: current.items,
      itemsSource: ITEMS_SOURCE_FULL,
      revision: currentRev || incomingRev,
    };
  }

  return markedIncoming;
}

export function acceptProjectList(currentProjects = [], incomingProjects = [], incomingSource = ITEMS_SOURCE_SUMMARY) {
  const currentById = new Map((currentProjects || []).map((project) => [project.id, project]));
  return (incomingProjects || []).map((incoming) =>
    acceptProjectSnapshot(currentById.get(incoming?.id), incoming, incomingSource)
  );
}

export function resolveSpecEditorHydrationView({
  requestedId,
  project,
  loadError,
  loadPending,
} = {}) {
  if (!requestedId) return { view: "missing" };
  if (project && project.id === requestedId && isFullProject(project)) {
    return { view: "ready" };
  }
  if (loadError) {
    const message = loadError?.message || String(loadError) || "Не удалось загрузить проект";
    return { view: "error", message };
  }
  void loadPending;
  return { view: "loading" };
}

export function shouldShowSpecEmptyState(project) {
  return isFullProject(project) && Array.isArray(project.items) && project.items.length === 0;
}

export function assertProjectFullyHydrated(project, projectId = project?.id) {
  if (project && (!projectId || project.id === projectId) && isFullProject(project)) return;
  const err = new Error("Проект ещё не загружен");
  err.code = "PROJECT_NOT_HYDRATED";
  throw err;
}

export function createFullProjectLoader({ getState, fetchProject, onLoaded }) {
  const inflight = new Map();
  return {
    get inflightCount() {
      return inflight.size;
    },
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

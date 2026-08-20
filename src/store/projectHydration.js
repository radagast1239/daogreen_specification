/**
 * Store-only provenance for project.items.
 *
 * List/summary DTOs intentionally send items=[] with a real itemCount.
 * items.length cannot distinguish SUMMARY_PROJECT from a true-empty FULL project.
 *
 * Fullness is revision-scoped: a full snapshot of revision R stops being
 * authoritative the moment the store learns about revision R+1. Every full
 * project request therefore carries the revision it was started for, so a
 * request for R can never satisfy — or block — the need for R+1.
 */

export const ITEMS_SOURCE_SUMMARY = "summary";
export const ITEMS_SOURCE_FULL = "full";
export const SPEC_EMPTY_TITLE = "В проекте нет позиций";
export const FULL_PROJECT_NOT_APPLIED = "FULL_PROJECT_NOT_APPLIED";
export const FULL_PROJECT_RESPONSE_MISMATCH = "FULL_PROJECT_RESPONSE_MISMATCH";
export const HYDRATION_STALLED_MESSAGE = "Проект не догрузился полностью. Повторите попытку.";

export function isFullProject(project) {
  return Boolean(project) && project.itemsSource === ITEMS_SOURCE_FULL;
}

export function withItemsSource(project, source) {
  if (!project) return project;
  if (project.itemsSource === source) return project;
  return { ...project, itemsSource: source };
}

export function projectRevisionOf(project) {
  return Number(project?.revision) || 0;
}

export function incomingProjectIsOlder(current, incoming) {
  const currentRevision = projectRevisionOf(current);
  const incomingRevision = projectRevisionOf(incoming);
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

  const incomingRev = projectRevisionOf(incoming);
  const currentRev = projectRevisionOf(current);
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

/* ------------------------------------------------------------------ *
 * Full project request provenance
 * ------------------------------------------------------------------ */

/** Identity of one full-project GET: which project, and for which revision basis. */
export function fullProjectRequestKey(projectId, revision) {
  return `${projectId}@${Number(revision) || 0}`;
}

/** A stored project satisfies a request only if it is full AND not behind it. */
export function fullProjectRequestSatisfied(project, targetRevision) {
  return isFullProject(project) && projectRevisionOf(project) >= (Number(targetRevision) || 0);
}

/**
 * What the SpecEditor needs right now. requestKey changes whenever the stored
 * revision advances, which is what makes a rev202 to rev203 summary arrival
 * start a new GET instead of silently joining the in-flight rev202 one.
 */
export function planFullProjectHydration({ requestedId, project } = {}) {
  if (!requestedId) {
    return { shouldRequest: false, targetRevision: 0, requestKey: null };
  }
  const current = project && project.id === requestedId ? project : null;
  const targetRevision = projectRevisionOf(current);
  return {
    shouldRequest: !isFullProject(current),
    targetRevision,
    requestKey: fullProjectRequestKey(requestedId, targetRevision),
  };
}

export const INITIAL_HYDRATION_LOAD_STATE = { key: null, pending: true, error: null };

/**
 * Load state is owned by a request key, never by a bare project id: a settled
 * rev202 GET must not report success or failure for the live rev203 request.
 * A key we have not attempted yet still counts as active — the effect that owns
 * it is about to start it, and the view must not fall through to a stalled state.
 */
export function resolveHydrationLoadState(requestKey, loadState = INITIAL_HYDRATION_LOAD_STATE) {
  const sameKey = Boolean(requestKey) && loadState?.key === requestKey;
  return {
    requestActive: !sameKey || Boolean(loadState?.pending),
    loadError: sameKey ? loadState?.error || null : null,
  };
}

export function resolveSpecEditorHydrationView({
  requestedId,
  project,
  loadError,
  loadPending,
  requestActive,
} = {}) {
  if (!requestedId) return { view: "missing" };
  if (project && project.id === requestedId && isFullProject(project)) {
    return { view: "ready" };
  }
  if (loadError) {
    const message = loadError?.message || String(loadError) || "Не удалось загрузить проект";
    return { view: "error", message };
  }
  // Not hydrated, nothing failed, and the caller proved nothing is in flight:
  // never park on a skeleton that no request will ever end.
  if (loadPending === false && requestActive === false) {
    return { view: "error", message: HYDRATION_STALLED_MESSAGE, stalled: true };
  }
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

  const projectFromState = (id) =>
    (getState()?.projects || []).find((project) => project.id === id);

  /**
   * The revision the store needs full items for right now. The store wins over a
   * caller-supplied basis that render lag may have left behind, so ensure() can
   * never target a revision the store has already moved past.
   */
  const targetRevisionFor = (id, requestedRevision) =>
    Math.max(Number(requestedRevision) || 0, projectRevisionOf(projectFromState(id)));

  return {
    get inflightCount() {
      return inflight.size;
    },
    inflightKeys() {
      return Array.from(inflight.keys());
    },
    isInflight(id, revision) {
      return inflight.has(fullProjectRequestKey(id, revision));
    },
    targetRevisionFor,
    async load(id, requestedRevision) {
      const targetRevision = targetRevisionFor(id, requestedRevision);
      const existing = projectFromState(id);
      if (fullProjectRequestSatisfied(existing, targetRevision)) return existing;

      const key = fullProjectRequestKey(id, targetRevision);
      const pending = inflight.get(key);
      if (pending) return pending;

      const job = Promise.resolve()
        .then(() => fetchProject(id))
        .then((project) => {
          const currentBeforeDispatch = projectFromState(id);
          const currentRevision = projectRevisionOf(currentBeforeDispatch);
          const responseRevision = projectRevisionOf(project);

          if (!project || project.id !== id) {
            const err = new Error(HYDRATION_STALLED_MESSAGE);
            err.code = FULL_PROJECT_RESPONSE_MISMATCH;
            err.projectId = id;
            err.responseProjectId = project?.id || null;
            err.targetRevision = targetRevision;
            err.responseRevision = responseRevision;
            throw err;
          }

          // A request whose target has already been overtaken no longer owns
          // the current page state. Do not enqueue its older snapshot, and do
          // not turn its settlement into an error for the newer request.
          if (currentRevision > targetRevision && responseRevision < currentRevision) {
            return project;
          }

          // A response older than the revision this request owns cannot satisfy
          // it. This is decided from request/response provenance, not by asking
          // React whether the dispatch below has committed already.
          if (responseRevision < targetRevision) {
            const err = new Error(HYDRATION_STALLED_MESSAGE);
            err.code = FULL_PROJECT_NOT_APPLIED;
            err.projectId = id;
            err.targetRevision = targetRevision;
            err.responseRevision = responseRevision;
            throw err;
          }

          // Matching and newer snapshots are valid full-GET results. Reducer
          // ordering remains the authority for a revision advance that races
          // between this observation and the eventual React render.
          onLoaded?.(project);
          return project;
        })
        .finally(() => {
          // Retire this exact request only — a newer key keeps its own slot.
          if (inflight.get(key) === job) inflight.delete(key);
        });

      inflight.set(key, job);
      return job;
    },
  };
}

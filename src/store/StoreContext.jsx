import React, { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { buildReferenceData } from "../lib/referenceData.js";
import { applyClientSectionsFromSettings } from "../lib/clientSectionsConfig.js";
import { buildItemsFromModules } from "../lib/apiHelpers.js";
import { api as apiClient, setCachedProjectRevision } from "../lib/api.js";
import {
  reconcileItemClientVisibilityFlags,
  reconcileProjectItemsVisibility,
  applyClientVisibilityPatch,
} from "../../shared/itemTypes.js";
import { patchTouchesClientDelivery } from "../../shared/projectPublishedRelease.js";
import { createItemPatchQueue } from "./itemPatchQueue.js";
import { createRevisionWriteQueue } from "../lib/revisionWriteQueue.js";
import { Modal } from "../components/ui.jsx";
import { reconcileItemCatalogFields } from "../../shared/itemTypes.js";
import { createDebouncedTask } from "../lib/debouncedTask.js";
import {
  ITEMS_SOURCE_FULL,
  ITEMS_SOURCE_SUMMARY,
  acceptProjectList,
  acceptProjectSnapshot,
  assertProjectFullyHydrated,
  createFullProjectLoader,
  isFullProject,
} from "./projectHydration.js";

export { buildItemsFromModules };
export { acceptProjectList, acceptProjectSnapshot, isFullProject };

const StoreContext = createContext(null);

function reconcileStoredItem(item, materials = []) {
  const material = item?.materialId
    ? materials.find((m) => m.id === item.materialId)
    : null;
  return reconcileItemClientVisibilityFlags(reconcileItemCatalogFields(item, material), material);
}

export function reducer(state, action) {
  switch (action.type) {
    case "HYDRATE":
      return {
        ...state,
        ...action.payload,
        ...(Array.isArray(action.payload?.projects)
          ? { projects: acceptProjectList(state.projects, action.payload.projects, ITEMS_SOURCE_SUMMARY) }
          : {}),
        ready: true,
      };
    case "SET_LOADING":
      return { ...state, loading: action.loading };
    case "SET_ERROR":
      return { ...state, error: action.error };
    case "MATERIALS_SET":
      return { ...state, materials: action.materials, materialsLoaded: true };
    case "MODULES_SET":
      return { ...state, modules: action.modules, modulesLoaded: true };
    case "PROJECTS_SET":
      return {
        ...state,
        projects: acceptProjectList(state.projects, action.projects, action.itemsSource || ITEMS_SOURCE_SUMMARY),
      };
    case "PROJECT_SET":
      return {
        ...state,
        projects: state.projects.map((p) =>
          p.id === action.project.id
            ? acceptProjectSnapshot(p, action.project, action.itemsSource || ITEMS_SOURCE_FULL)
            : p
        ),
      };
    case "DASHBOARD_SET":
      return { ...state, dashboard: action.dashboard };
    case "SETTINGS_SET":
      return {
        ...state,
        settings: action.settings,
        reference: action.reference,
      };
    case "MATERIAL_ADD":
      return { ...state, materials: [...state.materials, action.material], materialsLoaded: true };
    case "MATERIAL_UPDATE_ONE":
      return {
        ...state,
        materials: state.materials.map((x) => (x.id === action.id ? action.material : x)),
      };
    case "MATERIAL_REMOVE":
      return { ...state, materials: state.materials.filter((x) => x.id !== action.id) };
    case "PROJECT_PREPEND":
      return {
        ...state,
        projects: [
          acceptProjectSnapshot(null, action.project, action.itemsSource || ITEMS_SOURCE_FULL),
          ...state.projects,
        ],
      };
    case "PROJECT_REMOVE":
      return { ...state, projects: state.projects.filter((p) => p.id !== action.id) };
    case "PROJECT_TOKEN":
      return {
        ...state,
        projects: state.projects.map((p) =>
          p.id === action.id ? { ...p, clientToken: action.clientToken } : p
        ),
      };
    case "PROJECT_ITEM_UPDATE":
      return {
        ...state,
        projects: state.projects.map((p) => {
          if (p.id !== action.projectId) return p;
          const next = {
            ...p,
            updatedAt: action.updatedAt === undefined ? p.updatedAt : action.updatedAt,
            items: p.items.map((it) =>
              it.id === action.itemId
                ? reconcileStoredItem({ ...it, ...action.item }, state.materials)
                : it
            ),
          };
          const incomingRevision = Number(action.item?.revision);
          if (incomingRevision > 0) {
            next.revision = Math.max(Number(p.revision) || 0, incomingRevision);
          }
          // Optimistic: any client-facing edit after a published release needs republish.
          if (p.publishedRelease && patchTouchesClientDelivery(action.item)) {
            next.hasUnpublishedChanges = true;
          }
          return next;
        }),
      };
    case "PROJECT_REVISION":
      return {
        ...state,
        projects: state.projects.map((p) => {
          if (p.id !== action.id) return p;
          const incoming = Number(action.revision) || 0;
          if (!(incoming > 0)) return p;
          return { ...p, revision: Math.max(Number(p.revision) || 0, incoming) };
        }),
      };
    case "PROJECT_RELEASE_FLAGS":
      return {
        ...state,
        projects: state.projects.map((p) =>
          p.id === action.projectId
            ? {
                ...p,
                hasUnpublishedChanges: action.hasUnpublishedChanges,
                unpublishedSummary: action.unpublishedSummary ?? p.unpublishedSummary,
                publishedRelease: action.publishedRelease !== undefined
                  ? action.publishedRelease
                  : p.publishedRelease,
              }
            : p
        ),
      };
    case "PROJECT_ITEM_ADD":
      return {
        ...state,
        projects: state.projects.map((p) =>
          p.id === action.projectId
            ? {
                ...p,
                items: [...p.items, action.item],
                ...(p.publishedRelease ? { hasUnpublishedChanges: true } : {}),
              }
            : p
        ),
      };
    case "PROJECT_ITEM_REMOVE":
      return {
        ...state,
        projects: state.projects.map((p) =>
          p.id === action.projectId
            ? {
                ...p,
                items: p.items.filter((it) => it.id !== action.itemId),
                ...(p.publishedRelease ? { hasUnpublishedChanges: true } : {}),
              }
            : p
        ),
      };
    case "PROJECT_ITEMS_VISIBILITY_PATCH": {
      const idSet = new Set(action.itemIds || []);
      return {
        ...state,
        projects: state.projects.map((p) =>
          p.id !== action.projectId
            ? p
            : {
                ...p,
                items: p.items.map((it) =>
                  idSet.has(it.id)
                    ? applyClientVisibilityPatch(it, action.patch)
                    : it
                ),
              }
        ),
      };
    }
    case "PROJECT_ENSURE": {
      const existing = state.projects.find((p) => p.id === action.project?.id);
      const accepted = acceptProjectSnapshot(
        existing,
        action.project,
        action.itemsSource || ITEMS_SOURCE_FULL,
      );
      const project = accepted === existing
        ? existing
        : reconcileProjectItemsVisibility(accepted, state.materials);
      return state.projects.some((p) => p.id === project.id)
        ? {
            ...state,
            projects: state.projects.map((p) => (p.id === project.id ? project : p)),
          }
        : { ...state, projects: [project, ...state.projects] };
    }
    default:
      return state;
  }
}

const initial = {
  ready: false,
  loading: true,
  error: null,
  materials: [],
  modules: [],
  materialsLoaded: false,
  modulesLoaded: false,
  projects: [],
  dashboard: null,
  settings: {},
  reference: buildReferenceData({}),
};

function nextMonotonicRevision(current, incoming) {
  const cur = Number(current) || 0;
  const next = Number(incoming) || 0;
  return next > cur ? next : cur;
}

function acceptLocalProjectRevision(revisionMap, projectId, value) {
  const incoming = Number(value?.revision ?? value) || 0;
  const next = nextMonotonicRevision(revisionMap.get(projectId), incoming);
  if (projectId && next > 0) {
    revisionMap.set(projectId, next);
    setCachedProjectRevision(projectId, next);
  }
  return next;
}

export function StoreProvider({ children }) {
  const [state, dispatch] = useReducer(reducer, initial);
  const stateRef = useRef(state);
  stateRef.current = state;
  const revisionRef = useRef(new Map());
  const sameSessionRevisionRef = useRef(new Map());
  const projectWriteQueueRef = useRef(null);
  const [revisionConflict, setRevisionConflict] = useState(null);
  const [, tick] = useState(0);
  const materialsInflight = useRef(null);
  const modulesInflight = useRef(null);
  const itemPatchQueueRef = useRef(null);
  const runProjectWriteRef = useRef(null);
  const fullProjectLoaderRef = useRef(null);

  const currentProjectBasisRevision = useCallback((projectId) => {
    const fromState = Number(
      stateRef.current.projects.find((project) => project.id === projectId)?.revision
    ) || 0;
    return Math.max(fromState, 1);
  }, []);

  const noteRevisionConflict = useCallback((error, projectId) => {
    if (error?.code !== "PROJECT_REVISION_CONFLICT") return false;
    setRevisionConflict({
      projectId: projectId || error.projectId,
      expectedRevision: error.expectedRevision,
      currentRevision: error.currentRevision,
      scope: "admin",
    });
    return true;
  }, []);

  if (!projectWriteQueueRef.current) {
    projectWriteQueueRef.current = createRevisionWriteQueue({
      getBasisRevision: currentProjectBasisRevision,
      getSameSessionRevision: (projectId) => sameSessionRevisionRef.current.get(projectId),
      onSuccess: (_result, projectId, revision) => {
        sameSessionRevisionRef.current.set(
          projectId,
          nextMonotonicRevision(sameSessionRevisionRef.current.get(projectId), revision),
        );
        acceptLocalProjectRevision(revisionRef.current, projectId, revision);
        dispatch({ type: "PROJECT_REVISION", id: projectId, revision });
      },
      onError: noteRevisionConflict,
    });
  }

  if (!fullProjectLoaderRef.current) {
    fullProjectLoaderRef.current = createFullProjectLoader({
      getState: () => stateRef.current,
      fetchProject: (id) => apiClient.getProject(id),
      onLoaded: (project) => {
        acceptLocalProjectRevision(revisionRef.current, project?.id, project);
        dispatch({ type: "PROJECT_ENSURE", project, itemsSource: ITEMS_SOURCE_FULL });
      },
    });
  }

  const requireHydratedProject = useCallback((projectId) => {
    assertProjectFullyHydrated(
      stateRef.current.projects.find((project) => project.id === projectId),
      projectId,
    );
  }, []);

  const runProjectWrite = useCallback((projectId, sender, options) =>
    projectWriteQueueRef.current.run(projectId, sender, options), []);

  runProjectWriteRef.current = runProjectWrite;

  const releaseFlagsRefreshRef = useRef(new Map());
  const scheduleReleaseFlagsRefresh = useCallback((projectId) => {
    if (!projectId) return;
    let task = releaseFlagsRefreshRef.current.get(projectId);
    if (!task) {
      task = createDebouncedTask(async () => {
        try {
          const p = await apiClient.getProject(projectId);
          const revision = Number(p?.revision);
          if (revision > 0) {
            acceptLocalProjectRevision(revisionRef.current, projectId, revision);
            dispatch({ type: "PROJECT_REVISION", id: projectId, revision });
          }
          dispatch({
            type: "PROJECT_RELEASE_FLAGS",
            projectId,
            hasUnpublishedChanges: !!p.hasUnpublishedChanges,
            unpublishedSummary: p.unpublishedSummary,
            publishedRelease: p.publishedRelease,
          });
        } catch {
          /* ignore transient refresh errors */
        }
      }, 450);
      releaseFlagsRefreshRef.current.set(projectId, task);
    }
    task.schedule();
  }, []);

  const scheduleReleaseFlagsRefreshRef = useRef(scheduleReleaseFlagsRefresh);
  scheduleReleaseFlagsRefreshRef.current = scheduleReleaseFlagsRefresh;

  if (!itemPatchQueueRef.current) {
    itemPatchQueueRef.current = createItemPatchQueue({
      send: ({ projectId, itemId, patch }) => runProjectWriteRef.current(
        projectId,
        (expectedRevision) => apiClient.patchItem(projectId, itemId, patch, expectedRevision),
        { allowSameSessionHandoff: true },
      ),
      onOptimistic: ({ projectId, itemId, patch }) => {
        dispatch({ type: "PROJECT_ITEM_UPDATE", projectId, itemId, item: patch });
      },
      onSettled: (item, { projectId, itemId }) => {
        dispatch({ type: "PROJECT_ITEM_UPDATE", projectId, itemId, item });
        scheduleReleaseFlagsRefreshRef.current(projectId);
      },
      onLatestError: (_error, { projectId, itemId }, _revision, lastConfirmed) => {
        // Do not reload the project after a transient save failure: a stale snapshot
        // could overwrite a qty already confirmed by an earlier queued PATCH.
        if (lastConfirmed) {
          dispatch({ type: "PROJECT_ITEM_UPDATE", projectId, itemId, item: lastConfirmed });
        }
      },
    });
  }

  const refreshSettings = useCallback(async () => {
    const settings = await apiClient.getSettings();
    const reference = buildReferenceData(settings);
    applyClientSectionsFromSettings(settings);
    dispatch({ type: "SETTINGS_SET", settings, reference });
    return settings;
  }, []);

  const refreshMaterials = useCallback(async () => {
    const materials = await apiClient.getMaterials();
    dispatch({ type: "MATERIALS_SET", materials });
    return materials;
  }, []);

  const refreshModules = useCallback(async () => {
    const modules = await apiClient.getModules();
    dispatch({ type: "MODULES_SET", modules });
    return modules;
  }, []);

  const ensureMaterials = useCallback(async () => {
    if (state.materialsLoaded) return state.materials;
    if (!materialsInflight.current) {
      materialsInflight.current = refreshMaterials().finally(() => {
        materialsInflight.current = null;
      });
    }
    return materialsInflight.current;
  }, [state.materialsLoaded, state.materials, refreshMaterials]);

  const ensureModules = useCallback(async () => {
    if (state.modulesLoaded) return state.modules;
    if (!modulesInflight.current) {
      modulesInflight.current = refreshModules().finally(() => {
        modulesInflight.current = null;
      });
    }
    return modulesInflight.current;
  }, [state.modulesLoaded, state.modules, refreshModules]);

  const refreshProjects = useCallback(async () => {
    const projects = await apiClient.getProjects();
    dispatch({ type: "PROJECTS_SET", projects });
    return projects;
  }, []);

  const refreshDashboard = useCallback(async () => {
    const dashboard = await apiClient.getDashboard();
    dispatch({ type: "DASHBOARD_SET", dashboard });
    return dashboard;
  }, []);

  const refreshCore = useCallback(async ({ silent = false, full = false } = {}) => {
    if (!silent) {
      dispatch({ type: "SET_LOADING", loading: true });
      dispatch({ type: "SET_ERROR", error: null });
    }
    try {
      if (full) {
        const [materials, modules, projects, settings] = await Promise.all([
          apiClient.getMaterials(),
          apiClient.getModules(),
          apiClient.getProjects(),
          apiClient.getSettings(),
        ]);
        const reference = buildReferenceData(settings);
        applyClientSectionsFromSettings(settings);
        dispatch({
          type: "HYDRATE",
          payload: {
            materials,
            modules,
            projects,
            settings,
            reference,
            materialsLoaded: true,
            modulesLoaded: true,
            loading: false,
          },
        });
      } else {
        const [projects, settings] = await Promise.all([
          apiClient.getProjects(),
          apiClient.getSettings(),
        ]);
        const reference = buildReferenceData(settings);
        applyClientSectionsFromSettings(settings);
        dispatch({
          type: "HYDRATE",
          payload: { projects, settings, reference, loading: false },
        });
      }
    } catch (e) {
      dispatch({ type: "SET_ERROR", error: e.message });
      dispatch({ type: "SET_LOADING", loading: false });
    }
  }, []);

  const refresh = useCallback(() => refreshCore({ full: true }), [refreshCore]);

  useEffect(() => {
    if (typeof window !== "undefined" && /\/client(\/p)?\//.test(window.location.pathname)) {
      dispatch({ type: "HYDRATE", payload: { loading: false, ready: true, error: null } });
      return;
    }
    refreshCore();
  }, [refreshCore]);

  const actions = useMemo(
    () => ({
      refresh,
      refreshCore,
      ensureMaterials,
      ensureModules,
      refreshSettings,
      refreshMaterials,
      refreshModules,
      refreshProjects,
      refreshDashboard,
      async materialAdd(material) {
        const m = await apiClient.createMaterial(material);
        dispatch({ type: "MATERIAL_ADD", material: m });
        return m;
      },
      async materialUpdate(id, patch) {
        const m = await apiClient.updateMaterial(id, patch);
        dispatch({ type: "MATERIAL_UPDATE_ONE", id, material: m });
        return m;
      },
      async materialDelete(id) {
        await apiClient.deleteMaterial(id);
        dispatch({ type: "MATERIAL_REMOVE", id });
      },
      async projectCreate(data) {
        const p = await apiClient.createProject(data);
        acceptLocalProjectRevision(revisionRef.current, p.id, p);
        dispatch({ type: "PROJECT_PREPEND", project: p });
        return p;
      },
      async projectUpdate(id, patch, writeOptions = {}) {
        const p = await runProjectWrite(
          id,
          (expectedRevision) => apiClient.updateProject(id, { ...patch, expectedRevision }),
          writeOptions,
        );
        dispatch({ type: "PROJECT_SET", project: p });
        return p;
      },
      async projectDelete(id) {
        await apiClient.deleteProject(id);
        dispatch({ type: "PROJECT_REMOVE", id });
      },
      async projectDuplicate(id, body = {}) {
        const p = await apiClient.duplicateProject(id, body);
        dispatch({ type: "PROJECT_PREPEND", project: p });
        return p;
      },
      async approveAll(id) {
        const p = await runProjectWrite(
          id,
          (expectedRevision) => apiClient.approveAll(id, expectedRevision),
          { allowSameSessionHandoff: true },
        );
        dispatch({ type: "PROJECT_SET", project: p });
        return p;
      },
      async createVersion(id, opts = {}) {
        try {
          return await runProjectWrite(
            id,
            (expectedRevision) => apiClient.createVersion(id, opts, expectedRevision),
            { allowSameSessionHandoff: true },
          );
        } catch (e) {
          const err = new Error(e.message);
          if (e.problems) err.problems = e.problems;
          throw err;
        }
      },
      async regenerateToken(id) {
        const { clientToken } = await runProjectWrite(
          id,
          (expectedRevision) => apiClient.regenerateToken(id, expectedRevision),
          { allowSameSessionHandoff: true },
        );
        dispatch({ type: "PROJECT_TOKEN", id, clientToken });
        return clientToken;
      },
      async archiveProject(id) {
        await runProjectWrite(
          id,
          (expectedRevision) => apiClient.archiveProject(id, expectedRevision),
          { allowSameSessionHandoff: true },
        );
        dispatch({ type: "PROJECT_REMOVE", id });
      },
      async itemUpdate(projectId, itemId, patch) {
        requireHydratedProject(projectId);
        return itemPatchQueueRef.current(`${projectId}:${itemId}`, { projectId, itemId, patch });
      },
      async itemAdd(projectId, item) {
        requireHydratedProject(projectId);
        const created = await runProjectWrite(
          projectId,
          (expectedRevision) => apiClient.addItem(projectId, item, expectedRevision),
          { allowSameSessionHandoff: true },
        );
        dispatch({ type: "PROJECT_ITEM_ADD", projectId, item: created });
        scheduleReleaseFlagsRefresh(projectId);
        return created;
      },
      /**
       * Replace the material of a persisted row. The server returns the whole
       * updated item, so the row is refreshed from authoritative state rather
       * than patched optimistically — the identity fields all move together.
       */
      async itemReplaceMaterial(projectId, itemId, { materialId, allowUnitMismatch = false } = {}) {
        requireHydratedProject(projectId);
        const updated = await runProjectWrite(
          projectId,
          (expectedRevision) => apiClient.replaceItemMaterial(
            projectId,
            itemId,
            { materialId, allowUnitMismatch },
            expectedRevision,
          ),
          { allowSameSessionHandoff: true },
        );
        dispatch({ type: "PROJECT_ITEM_UPDATE", projectId, itemId, item: updated });
        scheduleReleaseFlagsRefresh(projectId);
        return updated;
      },
      async itemDelete(projectId, itemId) {
        requireHydratedProject(projectId);
        await runProjectWrite(
          projectId,
          (expectedRevision) => apiClient.deleteItem(projectId, itemId, expectedRevision),
          { allowSameSessionHandoff: true },
        );
        dispatch({ type: "PROJECT_ITEM_REMOVE", projectId, itemId });
        scheduleReleaseFlagsRefresh(projectId);
      },
      async importExcel(file, opts) {
        const result = await apiClient.importExcel(file, opts);
        await refreshMaterials();
        return result;
      },
      async loadProject(id) {
        const p = await apiClient.getProject(id);
        acceptLocalProjectRevision(revisionRef.current, id, p);
        dispatch({ type: "PROJECT_ENSURE", project: p, itemsSource: ITEMS_SOURCE_FULL });
        return p;
      },
      async ensureFullProject(id, revision) {
        return fullProjectLoaderRef.current.load(id, revision);
      },
      applyItemsVisibilityPatch(projectId, itemIds, patch) {
        requireHydratedProject(projectId);
        dispatch({ type: "PROJECT_ITEMS_VISIBILITY_PATCH", projectId, itemIds, patch });
      },
      async clientPatchItem(token, itemId, patch, basisRevision) {
        return apiClient.patchClientItem(token, itemId, patch, basisRevision);
      },
      async loadClientProject(token) {
        return apiClient.getClientProject(token);
      },
      async clientPatchCooling(_token, _safetyFactor) {
        // Engineering cooling factor is immutable for clients after publish.
        return { ok: false, code: "CLIENT_ENGINEERING_MUTATION_FORBIDDEN" };
      },
      async bulkPatchItems(projectId, body) {
        requireHydratedProject(projectId);
        return runProjectWrite(
          projectId,
          (expectedRevision) => apiClient.bulkPatchItems(projectId, { ...body, expectedRevision }),
          { allowSameSessionHandoff: true },
        );
      },
      async refreshItemsFromMaterial(projectId, body, context) {
        requireHydratedProject(projectId);
        const result = await runProjectWrite(
          projectId,
          (expectedRevision) => apiClient.refreshItemsFromMaterial(
            projectId,
            { ...body, expectedRevision },
            context,
          ),
          { allowSameSessionHandoff: true },
        );
        for (const it of result?.updated || []) {
          dispatch({ type: "PROJECT_ITEM_UPDATE", projectId, itemId: it.id, item: it });
        }
        return result;
      },
      async applySectionTemplate(projectId, body) {
        requireHydratedProject(projectId);
        return runProjectWrite(
          projectId,
          (expectedRevision) => apiClient.applySectionTemplate(
            projectId,
            { ...body, expectedRevision },
          ),
          { allowSameSessionHandoff: true },
        );
      },
      async importFromProject(projectId, body) {
        requireHydratedProject(projectId);
        return runProjectWrite(
          projectId,
          (expectedRevision) => apiClient.importFromProject(
            projectId,
            { ...body, expectedRevision },
          ),
          { allowSameSessionHandoff: true },
        );
      },
      async reviewReplacement(projectId, itemId, body) {
        requireHydratedProject(projectId);
        return runProjectWrite(
          projectId,
          (expectedRevision) => apiClient.reviewReplacement(
            projectId,
            itemId,
            { ...body, expectedRevision },
          ),
          { allowSameSessionHandoff: true },
        );
      },
      noteRevisionConflict,
      rerender: () => tick((n) => n + 1),
    }),
    [
      refresh,
      refreshCore,
      ensureMaterials,
      ensureModules,
      refreshSettings,
      refreshMaterials,
      refreshModules,
      refreshProjects,
      refreshDashboard,
      runProjectWrite,
      requireHydratedProject,
      noteRevisionConflict,
      scheduleReleaseFlagsRefresh,
    ]
  );

  const value = useMemo(() => ({ state, dispatch, actions }), [state, actions]);
  const loadCurrentProject = async () => {
    const projectId = revisionConflict?.projectId;
    if (!projectId) return;
    const project = await apiClient.getProject(projectId);
    acceptLocalProjectRevision(revisionRef.current, projectId, project);
    dispatch({ type: "PROJECT_ENSURE", project });
    setRevisionConflict(null);
  };
  return (
    <StoreContext.Provider value={value}>
      {children}
      {revisionConflict && (
        <Modal
          title="Конфликт изменений проекта"
          onClose={() => setRevisionConflict(null)}
          footer={<>
            <button type="button" className="btn" onClick={() => setRevisionConflict(null)}>Остаться и скопировать свои изменения</button>
            <button type="button" className="btn btn-primary" onClick={loadCurrentProject}>Загрузить актуальную версию</button>
          </>}
        >
          <p>Проект изменён в другой вкладке. Ваши изменения не сохранены поверх новой версии.</p>
          <p className="muted">Серверная версия: {revisionConflict.currentRevision}; версия этой вкладки: {revisionConflict.expectedRevision}.</p>
        </Modal>
      )}
    </StoreContext.Provider>
  );
}

export function useStore() {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error("useStore must be used inside StoreProvider");
  return ctx;
}

export function useReference() {
  return useStore().state.reference;
}

export function useDispatch() {
  const { state, actions } = useStore();
  return async (action) => {
    switch (action.type) {
      case "MATERIAL_ADD":
        return actions.materialAdd(action.material);
      case "MATERIAL_UPDATE":
        return actions.materialUpdate(action.id, action.patch);
      case "MATERIAL_DELETE":
        return actions.materialDelete(action.id);
      case "PROJECT_CREATE":
        return actions.projectCreate(action.project);
      case "PROJECT_UPDATE":
        return actions.projectUpdate(action.id, action.patch, {
          basisRevision: action.basisRevision,
          allowSameSessionHandoff: action.allowSameSessionHandoff === true,
        });
      case "PROJECT_DELETE":
        return actions.projectDelete(action.id);
      case "PROJECT_DUPLICATE":
        return actions.projectDuplicate(action.id);
      case "ITEM_UPDATE":
        return actions.itemUpdate(action.projectId, action.itemId, action.patch);
      case "ITEM_ADD":
        return actions.itemAdd(action.projectId, action.item);
      case "ITEM_DELETE":
        return actions.itemDelete(action.projectId, action.itemId);
      default:
        break;
    }
  };
}

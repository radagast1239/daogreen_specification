import { isFrameBomLine, resolveAdminItemSourceLabel } from "../../../shared/frameBomProjectItems.js";
import { applyResidualFrameBomTwinRepair } from "../../frameConstructor/frameBomAddToProject.js";
import { buildBuilderDraftPath, isDraftProject, resolveBuilderWizardStep } from "../../../shared/projectLifecycle.js";
import SaveSectionTemplateModal from "../../components/SaveSectionTemplateModal.jsx";
import AddMaterialToSpecModal from "../../components/AddMaterialToSpecModal.jsx";
import ReplaceMaterialModal from "../../components/ReplaceMaterialModal.jsx";
import { REPLACEMENT_ERROR_MESSAGES } from "../../../shared/materialReplacement.js";
import { buildProjectItemFromMaterial, findDuplicateMaterialInModule } from "../../lib/addProjectItemFromMaterial.js";
import { api } from "../../lib/api.js";
import { useProjectAvailableMaterials } from "../../lib/useProjectAvailableMaterials.js";
import {
  MARKET_SCOPE_DOMESTIC,
  PROJECT_MARKET_HINT,
  PROJECT_MARKET_OPTIONS,
  countForeignLinkedItems,
  foreignItemsWarning,
  requiresForeignSwitchConfirmation,
  runProjectMarketMutation,
} from "../../lib/projectMarket.js";
import { projectMarketScope } from "../../../shared/marketScope.js";
import CoolingFarmTab from "../../components/CoolingFarmTab.jsx";
import RoomsEditor from "../../components/RoomsEditor.jsx";
import StructuredSpecEditor from "../../components/StructuredSpecEditor.jsx";
import { hasStructuredSpecEditor } from "../../lib/materialDisplay.js";
import FloorPlanField from "../../components/FloorPlanField.jsx";
import FloorPlanPin from "../../components/FloorPlanPin.jsx";
import { defaultRooms, isFarmGeneralItem, newRoom, roomLabel } from "../../lib/roomHelpers.js";
import {
  applyAndSelectNextRoom,
  applyCoolingCalcToRoom,
  clearRoomCooling,
} from "../../../shared/roomCoolingWorkflow.js";
import { SPECIALIST_MAP, PURCHASE_STATUSES } from "../../data/modules.js";
import { VAT_RATES, lineGross, lineContributesToSum, RESPONSIBLE_OPTIONS } from "../../lib/itemHelpers.js";
import {
  projectTotals,
  projectStats,
  groupBy,
  mergedPurchaseList,
  money,
  num,
} from "../../store/helpers.js";
import { useStore } from "../../store/StoreContext.jsx";
import {
  INITIAL_HYDRATION_LOAD_STATE,
  isFullProject,
  planFullProjectHydration,
  resolveHydrationLoadState,
  resolveSpecEditorHydrationView,
  shouldShowSpecEmptyState,
} from "../../store/projectHydration.js";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, Link, useSearchParams, useNavigate, useLocation } from "react-router-dom";
import ProjectWorkspaceHeader from "../../components/ProjectWorkspaceHeader.jsx";
import SpecificationItemInspector from "../../components/SpecificationItemInspector.jsx";
import SpecificationRowMenu from "../../components/SpecificationRowMenu.jsx";
import { DEFAULT_SPECIFICATION_COLUMN_PRESET, SPECIFICATION_COLUMN_PRESETS, specificationPresetHasColumn } from "../../lib/specificationColumnPresets.js";
import {
  parseProjectWorkspaceView,
  buildProjectWorkspaceSearch,
  normalizeProjectWorkspaceView,
} from "../../lib/projectWorkspaceView.js";
import "../../styles/project-workspace.css";
import "../../styles/specification-table.css";
import { matchSpecLineFilter } from "../../../shared/specLineFilters.js";
import { PROJECT_LINE_TYPES, PROJECT_LINE_TYPE_LABELS, lineVisibleToClient, buildClientVisibilityPatch } from "../../../shared/itemTypes.js";
import { formatCatalogRefreshToast } from "../../../shared/refreshItemFromMaterial.js";
import { buildModuleSelectionFromIds } from "../../../shared/specLineSelection.js";
import { FARM_LINE_GROUPS, farmLineGroupLabel } from "../../../shared/farmLineGroups.js";
import SpecSectionToolbar from "../../components/SpecSectionToolbar.jsx";
import { absolutePhotoUrl } from "../../lib/photoHelpers.js";
import { clientLink, photoSrc } from "../../lib/api.js";
import AuthMediaImg from "../../components/AuthMediaImg.jsx";
import { useClipboardImagePaste } from "../../lib/useClipboardImagePaste.js";
import { PageHeader } from "../../components/Layout.jsx";
import ProjectCurrencyFields, { currencyFieldsForApi } from "../../components/ProjectCurrencyFields.jsx";
import { normalizeProjectCurrency } from "../../../shared/projectCurrency.js";
import { Progress, Stat, Empty, ClientLinkModal, StatusChip } from "../../components/ui.jsx";
import Breadcrumbs from "../../components/Breadcrumbs.jsx";
import Collapsible from "../../components/Collapsible.jsx";
import PageSkeleton from "../../components/PageSkeleton.jsx";
import { useToast } from "../../components/Toast.jsx";
import StellageFrameDrawingsPanel from "../../components/StellageFrameDrawingsPanel.jsx";
import ProjectReleaseHistory from "../../components/ProjectReleaseHistory.jsx";
import RoomCoolingEditor from "../../components/RoomCoolingEditor.jsx";
import { syncRoomAcSpecItems } from "../../../shared/roomAcSync.js";
import ReplacementReviewModal from "../../components/ReplacementReviewModal.jsx";
import MaterialChangesReviewPanel from "../../components/MaterialChangesReviewPanel.jsx";
import { buildMaterialChangesReview } from "../../../shared/materialChangesReview.js";
import ActivityFeed from "../../components/ActivityFeed.jsx";
import PublishChecklist, { PublishGateModal } from "../../components/PublishChecklist.jsx";
import ProjectHqBar from "../../components/ProjectHqBar.jsx";
import ProjectClientReadinessPanel from "../../components/ProjectClientReadinessPanel.jsx";
import CreateProjectOnboarding from "../../components/CreateProjectOnboarding.jsx";
import {
  buildProjectSendReadiness,
  buildReadyToSendConfirmText,
  projectStatusNeedsConfirm,
  resolveProjectStatusForSave,
  shouldConfirmReadyToSend,
  getProjectStatusLabel,
} from "../../../shared/projectStatus.js";
import { buildProjectPreSendChecklist } from "../../../shared/projectPreSendChecklist.js";
import { shouldShowCreateOnboarding } from "../../../shared/projectCreation.js";
import ProjectCoolingSummary from "../../components/ProjectCoolingSummary.jsx";
import SpecQuickFilters from "../../components/SpecQuickFilters.jsx";
import PrePublishCheckModal from "../../components/PrePublishCheckModal.jsx";
import PublishVersionModal from "../../components/PublishVersionModal.jsx";
import ImportFromProjectModal from "../../components/ImportFromProjectModal.jsx";
import CompareProjectsModal from "../../components/CompareProjectsModal.jsx";
import DuplicateProjectModal from "../../components/DuplicateProjectModal.jsx";
import ClientSchemesEditor from "../../components/ClientSchemesEditor.jsx";
import FarmPowerEditor from "../../components/FarmPowerEditor.jsx";
import { filterItemsForViewMode } from "../../../shared/projectReadiness.js";
import { parsePublishRulesSettings } from "../../lib/publishRulesConfig.js";
import { clientLinkActiveState } from "../../../shared/clientProjectLoadState.js";
import { copyToClipboard } from "../../lib/copyText.js";
import { createDebouncedTask } from "../../lib/debouncedTask.js";
import {
  getFloorPlanEntry,
  getFloorPlanUrl,
  listUploadedSchemes,
  setFloorPlanTitle,
  setFloorPlanUrl,
} from "../../lib/clientSchemes.js";
import { itemHasAdminComments, itemHasClientNote, itemHasInternalNote, specCommentPlaceholder } from "../../lib/specItemComments.js";
import { resolveEffectiveSpecComment } from "../../../shared/specComment.js";
import {
  compositionGroupLabel,
  groupItemsByComposition,
  isStellageModuleTitle,
  STELLAGE_GROUPS,
} from "../../../shared/stellageComposition.js";

export function formatSectionTemplateApplyMessage(templateName, result = {}) {
  const added = Array.isArray(result.added) ? result.added.length : 0;
  const alreadyExists = Array.isArray(result.alreadyExists) ? result.alreadyExists.length : 0;
  if (!added) return "Позиции из шаблона уже добавлены";
  if (alreadyExists) return `Добавлено: ${added}. Уже было: ${alreadyExists}.`;
  return `Шаблон «${templateName || ""}» добавлен`;
}

const TAB_LABELS = {
  spec: "Спецификация",
  merged: "Общий список",
  spec_lists: "Специалисты",
  calc: "Расчёт охлаждения",
};

export default function SpecEditorPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const highlightItemId = searchParams.get("item");
  const sectionParam = searchParams.get("section");
  const focusParam = searchParams.get("focus");
  const workspaceView = parseProjectWorkspaceView(searchParams);
  const stellagesPanelRef = useRef(null);

  const setWorkspaceView = useCallback(
    (next, { replace = false } = {}) => {
      const view = normalizeProjectWorkspaceView(next);
      if (view === workspaceView && searchParams.get("view") === view) return;
      if (view === workspaceView && view === "spec" && !searchParams.get("view") && next == null) return;
      const search = buildProjectWorkspaceSearch(searchParams, view);
      nav({ pathname: location.pathname, search: search ? `?${search}` : "" }, { replace });
    },
    [nav, location.pathname, searchParams, workspaceView]
  );
  const { state, actions } = useStore();
  const { confirm, success, error, info } = useToast();
  const project = state.projects.find((p) => p.id === id);
  const [tab, setTab] = useState("spec");
  const [versionMsg, setVersionMsg] = useState("");
  const [linkOpen, setLinkOpen] = useState(false);
  // Keyed by request identity (project + revision basis), never by project id
  // alone: a settled rev202 GET must not report success for a live rev203 one.
  const [loadState, setLoadState] = useState(INITIAL_HYDRATION_LOAD_STATE);
  const [hydrationRetry, setHydrationRetry] = useState(0);
  const [companyName, setCompanyName] = useState("Daogreen");
  const [linkTemplate, setLinkTemplate] = useState("");
  const [activity, setActivity] = useState([]);
  const [publishCheck, setPublishCheck] = useState(null);
  const [publishCheckLoading, setPublishCheckLoading] = useState(false);
  const [gateModal, setGateModal] = useState(null);
  const [prePublishOpen, setPrePublishOpen] = useState(false);
  const [publishConfirm, setPublishConfirm] = useState(null); // { force: boolean } | null
  const [viewMode, setViewMode] = useState("designer");
  const [importOpen, setImportOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [dupOpen, setDupOpen] = useState(false);
  const [sectionTemplates, setSectionTemplates] = useState([]);
  const [applyTplId, setApplyTplId] = useState("");
  const [replacementReviewItem, setReplacementReviewItem] = useState(null);
  const [activeCoolingRoomId, setActiveCoolingRoomId] = useState(null);
  const [specQuickFilters, setSpecQuickFilters] = useState([]);
  const specQuickFilter = specQuickFilters.at(-1) || "";
  const [specSelectedIds, setSpecSelectedIds] = useState([]);
  const [statusSaving, setStatusSaving] = useState(false);
  const [specModalOpen, setSpecModalOpen] = useState(false);
  const [createOnboardingDismissed, setCreateOnboardingDismissed] = useState(false);
  const [currencyDraft, setCurrencyDraft] = useState(null);
  const [currencySaving, setCurrencySaving] = useState(false);
  const clearSpecSelectionRef = useRef(null);
  const applySpecSelectionRef = useRef(null);
  const itemRefreshRef = useRef(null);

  const [materialReviewOpen, setMaterialReviewOpen] = useState(false);
  const [inspectItemRequest, setInspectItemRequest] = useState(null);
  const retainedCatalogFields = project?.manualParams?.retainedCatalogFields || {};
  const materialChangesReview = useMemo(
    () =>
      buildMaterialChangesReview(project?.items || [], state.materials, {
        retainedByItem: retainedCatalogFields,
      }),
    [project?.items, state.materials, retainedCatalogFields]
  );
  const replacementPending = useMemo(
    () => (project?.items || []).filter((i) => i.status === "replacement_check"),
    [project?.items]
  );
  const headerReadiness = useMemo(() => {
    if (!project) return null;
    const checklist = buildProjectPreSendChecklist(project.items || [], state.materials, {
      publishCheck,
    });
    return buildProjectSendReadiness(checklist);
  }, [project, state.materials, publishCheck]);

  const currencyValue = currencyDraft || normalizeProjectCurrency(project || {});

  const saveProjectCurrency = async () => {
    if (!project?.id || currencySaving) return;
    setCurrencySaving(true);
    try {
      const fields = currencyFieldsForApi(currencyValue);
      await actions.projectUpdate(project.id, fields, {
        basisRevision: project.revision,
        allowSameSessionHandoff: true,
      });
      setCurrencyDraft(null);
      success("Валюта проекта сохранена");
    } catch (e) {
      error(e.message || "Не удалось сохранить валюту");
    } finally {
      setCurrencySaving(false);
    }
  };

  const applyAllCatalogUpdates = async () => {
    /* kept for workspace parity tests — panel owns bulk update UX */
    setMaterialReviewOpen(true);
  };

  useEffect(() => {
    api.getSettings().then((s) => {
      setCompanyName(s.companyName || "Daogreen");
      setLinkTemplate(parsePublishRulesSettings(s).clientLinkTemplate);
    }).catch(() => {});
  }, []);

  const refreshPublishCheck = useCallback(() => {
    if (!id) return Promise.resolve();
    setPublishCheckLoading(true);
    return api
      .publishCheck(id)
      .then(setPublishCheck)
      .catch(() => setPublishCheck(null))
      .finally(() => setPublishCheckLoading(false));
  }, [id]);

  const refreshActivity = useCallback(() => {
    if (!id) return Promise.resolve();
    return api.getProjectActivity(id).then(setActivity).catch(() => setActivity([]));
  }, [id]);

  useEffect(() => {
    itemRefreshRef.current?.cancel();
    itemRefreshRef.current = createDebouncedTask(() => {
      refreshActivity();
      refreshPublishCheck();
    });
    return () => itemRefreshRef.current?.cancel();
  }, [refreshActivity, refreshPublishCheck]);

  const scheduleItemRefresh = useCallback(() => itemRefreshRef.current?.schedule(), []);

  useEffect(() => {
    refreshPublishCheck();
  }, [id, project?.updatedAt]);

  useEffect(() => {
    if (!id) return;
    refreshActivity();
  }, [refreshActivity, project?.updatedAt]);

  useEffect(() => {
    if (!highlightItemId) return;
    setTab("spec");
    if (workspaceView !== "spec") setWorkspaceView("spec", { replace: true });
  }, [highlightItemId, workspaceView, setWorkspaceView]);

  useEffect(() => {
    if (sectionParam !== "stellages" || !project?.id) return;
    setTab("spec");
    if (workspaceView !== "design") setWorkspaceView("design", { replace: true });
    const timer = window.setTimeout(() => {
      stellagesPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [sectionParam, project?.id, workspaceView, setWorkspaceView]);

  useEffect(() => {
    if (focusParam !== "general") return;
    setTab("merged");
    if (workspaceView !== "spec") setWorkspaceView("spec", { replace: true });
  }, [focusParam, workspaceView, setWorkspaceView]);

  useEffect(() => {
    api.listSectionTemplates().then(setSectionTemplates).catch(() => setSectionTemplates([]));
  }, [project?.updatedAt]);

  // requestKey encodes the revision basis, so a rev202 -> rev203 summary arrival
  // re-runs this effect even though shouldRequest stays true the whole time.
  const { shouldRequest, targetRevision, requestKey } = planFullProjectHydration({
    requestedId: id,
    project,
  });

  useEffect(() => {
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
    actions.ensureFullProject(id, targetRevision)
      .catch((err) => {
        if (cancelled) return;
        setLoadState((prev) => (prev.key === requestKey ? { key: requestKey, pending: false, error: err } : prev));
      });
    return () => {
      cancelled = true;
    };
  }, [id, actions, shouldRequest, requestKey, targetRevision, hydrationRetry]);

  useEffect(() => {
    if (!isFullProject(project) || project.id !== id) return;
    if (!isDraftProject(project)) return;
    nav(buildBuilderDraftPath(project.id, { step: resolveBuilderWizardStep(project) }), { replace: true });
  }, [project, id, nav]);

  // Declared above the early returns so the hook order stays stable while the
  // project is still loading.
  const marketScope = projectMarketScope(project);
  const [marketSaving, setMarketSaving] = useState(false);
  const foreignLinkedCount = useMemo(
    () => countForeignLinkedItems(project?.items, state.materials),
    [project?.items, state.materials]
  );
  const {
    materials: availableMaterials,
    refresh: refreshAvailableMaterials,
  } = useProjectAvailableMaterials(project);
  const refreshProjectMarketAuthority = useCallback(async () => {
    if (!project?.id) return;
    await Promise.allSettled([
      actions.loadProject(project.id),
      refreshAvailableMaterials(),
    ]);
  }, [actions, project?.id, refreshAvailableMaterials]);
  // These hooks must run for summary/loading and full renders alike. Keeping
  // them above the hydration returns prevents the summary -> full transition
  // from changing SpecEditorPage's hook order.
  const uploadedSchemes = useMemo(
    () => listUploadedSchemes(project?.manualParams),
    [project?.manualParams]
  );
  const [bomTwinRepairBusy, setBomTwinRepairBusy] = useState(false);

  const { requestActive, loadError } = resolveHydrationLoadState(requestKey, loadState);
  const hydrationView = resolveSpecEditorHydrationView({
    requestedId: id,
    project,
    loadError,
    loadPending: requestActive,
    requestActive,
  });

  if (hydrationView.view === "loading") {
    return (
      <div className="content">
        <PageSkeleton lines={3} />
      </div>
    );
  }

  if (hydrationView.view === "error") {
    return (
      <>
        <PageHeader title="Не удалось загрузить проект" />
        <div className="content">
          <Empty title="Не удалось загрузить проект" hint={hydrationView.message}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                // Re-enter the one hydration effect so the retry always targets
                // the revision the store needs now, never a settled stale promise.
                setLoadState({ key: requestKey, pending: true, error: null });
                setHydrationRetry((n) => n + 1);
              }}
            >
              Повторить
            </button>
            <Link className="btn" to="/">К проектам</Link>
          </Empty>
        </div>
      </>
    );
  }

  if (!project) {
    return (
      <>
        <PageHeader title="Проект не найден" />
        <div className="content">
          <Empty title="Такого проекта нет" hint="Возможно он удалён.">
            <Link className="btn btn-primary" to="/">К проектам</Link>
          </Empty>
        </div>
      </>
    );
  }

  const totals = projectTotals(project);
  const stats = projectStats(project);

  const patchItem = (itemId, patch) =>
    actions
      .itemUpdate(project.id, itemId, patch)
      .then(() => {
        scheduleItemRefresh();
      })
      .catch((e) => error(e.message || "Не удалось сохранить позицию"));

  const saveRooms = async (rooms) => {
    await actions.projectUpdate(project.id, { rooms }, { basisRevision: project.revision });
    await syncRoomAcSpecItems({ ...project, rooms }, rooms, actions);
  };

  // ---- Cooling calculator → room workflow (calc tab) ----
  const coolingRooms = project.rooms?.length ? project.rooms : [];
  const activeCoolingRoom =
    coolingRooms.find((r) => r.id === activeCoolingRoomId) || coolingRooms[0] || null;
  const effectiveCoolingRoomId = activeCoolingRoom?.id || null;

  const applyCoolingToRoom = async ({ roomId, snapshot }) => {
    const id = roomId || effectiveCoolingRoomId;
    if (!id) return;
    const next = coolingRooms.map((r) => (r.id === id ? applyCoolingCalcToRoom(r, snapshot) : r));
    await saveRooms(next);
  };

  const applyCoolingAndNext = async ({ roomId, snapshot }) => {
    const id = roomId || effectiveCoolingRoomId;
    if (!id) return;
    const { rooms: next, nextRoomId } = applyAndSelectNextRoom(coolingRooms, id, snapshot);
    await saveRooms(next);
    if (nextRoomId) setActiveCoolingRoomId(nextRoomId);
  };

  const duplicateCoolingToNewRoom = async ({ fromRoomId, snapshot }) => {
    const from = coolingRooms.find((r) => r.id === (fromRoomId || effectiveCoolingRoomId)) || null;
    const created = applyCoolingCalcToRoom(newRoom(from?.name ? `Копия — ${from.name}` : "Новая комната"), snapshot);
    await saveRooms([...coolingRooms, created]);
    setActiveCoolingRoomId(created.id);
  };

  const clearCoolingRoom = async ({ roomId }) => {
    const id = roomId || effectiveCoolingRoomId;
    if (!id) return;
    const next = coolingRooms.map((r) => (r.id === id ? clearRoomCooling(r) : r));
    await saveRooms(next);
  };

  const saveManualParam = (key, value) => {
    const mp = project.manualParams && typeof project.manualParams === "object" ? project.manualParams : {};
    return actions.projectUpdate(
      project.id,
      { manualParams: { ...mp, [key]: value } },
      { basisRevision: project.revision },
    );
  };

  const changeMarketScope = async (nextScope) => {
    if (nextScope === marketScope || marketSaving) return;
    // Existing foreign rows are preserved by the server; the admin is warned
    // that they simply stop being addable, never that they are removed.
    if (requiresForeignSwitchConfirmation(nextScope, foreignLinkedCount)) {
      const ok = await confirm({
        title: "Сменить рынок на «Россия»?",
        message: foreignItemsWarning(foreignLinkedCount),
        confirmLabel: "Сменить рынок",
      });
      if (!ok) return;
    }
    setMarketSaving(true);
    try {
      await actions.projectUpdate(project.id, { marketScope: nextScope }, {
        basisRevision: project.revision,
        allowSameSessionHandoff: true,
      });
      success("Рынок проекта обновлён");
    } catch (e) {
      // The project row is rejected as a whole, so the stored market still
      // wins. Reload it after validation/revision/network failures when the
      // server is reachable, rather than leaving a stale tab authoritative.
      try {
        await actions.loadProject(project.id);
      } catch {
        /* retain the last confirmed non-optimistic state */
      }
      error(e.message || "Не удалось сменить рынок проекта");
    } finally {
      setMarketSaving(false);
    }
  };

  const floorPlanEntry = getFloorPlanEntry(project.manualParams);
  const floorPlanUrl = floorPlanEntry.url || getFloorPlanUrl(project.manualParams);
  const showFloorPlanPin = uploadedSchemes.length > 0 && workspaceView === "design";

  const saveFloorPlanUrl = (url, meta = {}) => {
    const mp = project.manualParams && typeof project.manualParams === "object" ? project.manualParams : {};
    return actions.projectUpdate(
      project.id,
      { manualParams: setFloorPlanUrl(mp, url, meta) },
      { basisRevision: project.revision },
    );
  };
  const saveFloorPlanTitle = (title) => {
    const mp = project.manualParams && typeof project.manualParams === "object" ? project.manualParams : {};
    return actions.projectUpdate(
      project.id,
      { manualParams: setFloorPlanTitle(mp, title) },
      { basisRevision: project.revision },
    );
  };
  const doPublishVersion = async (force = false, releaseComment = "") => {
    try {
      const body = force ? { force: true } : {};
      if (releaseComment != null && String(releaseComment).length) {
        body.releaseComment = releaseComment;
      }
      const v = await actions.createVersion(project.id, body);
      setVersionMsg(
        `Опубликована версия ${v.versionNumber}${
          v.summary?.delta != null ? `: Δ ${v.summary.delta} ₽` : ""
        }`
      );
      success(force ? "Версия опубликована (принудительно)" : "Версия опубликована");
      setPublishConfirm(null);
      await refreshPublishCheck();
      await actions.loadProject(project.id);
    } catch (e) {
      if (e.problems?.length) {
        error(`Не хватает данных: ${e.problems.length} замечаний`);
        setPublishCheck((prev) => ({ ...prev, ok: false, problems: e.problems }));
      } else {
        error(e.message);
      }
      throw e;
    }
  };

  const requestPublishVersion = () => {
    if (publishCheck?.status === "blocked") setGateModal({ action: "version" });
    else setPublishConfirm({ force: false });
  };

  const requestClientLink = () => {
    if (!url) return;
    if (publishCheck?.status === "blocked") setGateModal({ action: "link" });
    else setLinkOpen(true);
  };

  const approveAll = async () => {
    await actions.approveAll(project.id);
    await refreshPublishCheck();
    api.getProjectActivity(project.id).then(setActivity).catch(() => {});
    success("Все позиции отмечены для клиента");
  };

  const publishVersion = requestPublishVersion;

  const exportSpec = async () => {
    const { downloadXlsx } = await import("../../lib/exportXlsx.js");
    const { computeLineMoney, roundMoney } = await import("../../../shared/moneyCalc.js");
    const draft = { ...project, exportKind: "draft" };
    const currency = draft.currency || "₽";
    const rows = (draft.items || []).map((it) => {
      const money = computeLineMoney(it, { priceMode: "planned" });
      return {
        Фото: absolutePhotoUrl(it.imageUrl || it.photoUrl),
        Модуль: it.module,
        Категория: it.category,
        Наименование: it.name,
        Ед: it.unit,
        Кол: it.qty,
        Цена: it.price,
        "НДС %": it.vatRate ?? 0,
        Сумма: roundMoney(money.gross),
        Ссылка: it.link,
        _link: it.link || "",
        _photo: absolutePhotoUrl(it.imageUrl || it.photoUrl) || "",
        Видно: it.visible ? "да" : "нет",
        Утверждено: it.approved ? "да" : "нет",
        Источник: it.source === "planner" ? `план: ${it.sourceType || ""}` : "ручная/модуль",
      };
    });
    downloadXlsx(`${draft.name || "project"}_спецификация_рабочая_${currency}`, rows);
  };

  const url = project.clientToken ? clientLink(project.clientToken) : "";

  const regenerateLink = async () => {
    if (
      !(await confirm({
        title: "Перегенерировать ссылку?",
        message: "Старая ссылка клиента перестанет работать.",
        confirmLabel: "Перегенерировать",
      }))
    )
      return;
    await actions.regenerateToken(project.id);
    success("Новая ссылка создана");
    setLinkOpen(true);
  };

  const copyClientLink = async () => {
    if (!url) return;
    const ok = await copyToClipboard(url);
    if (ok) success("Ссылка скопирована");
    else error("Не удалось скопировать — выделите ссылку вручную");
  };

  const exportClientPdf = async () => {
    try {
      const { projectForAdminClientPdfExport, resolveAdminClientExportProject } = await import("../../lib/exportProjectContext.js");
      const exportProject = resolveAdminClientExportProject(project);
      const visibleItems = filterItemsForViewMode(exportProject.items || [], "client");
      if (!visibleItems.length) {
        error("Нет позиций для клиента");
        return;
      }
      const { generateClientPurchasePdf } = await import("../../lib/clientPdfExport.js");
      const pdfProject = projectForAdminClientPdfExport(project);
      await generateClientPurchasePdf({
        project: pdfProject,
        items: visibleItems,
        branding: { companyName },
        purchaseStatuses: PURCHASE_STATUSES,
        pageUrl: url || window.location.href,
        mode: "client_full",
        clientToken: project.clientToken,
      });
    } catch (e) {
      error(e.message || "Ошибка PDF");
    }
  };

  const exportClientExcel = async () => {
    try {
      const { projectForAdminClientExcelExport, resolveAdminClientExportProject } = await import("../../lib/exportProjectContext.js");
      const exportProject = resolveAdminClientExportProject(project);
      const visibleItems = filterItemsForViewMode(exportProject.items || [], "client");
      if (!visibleItems.length) {
        error("Нет позиций для клиента");
        return;
      }
      const { downloadClientWorkbook } = await import("../../lib/clientExcelExport.js");
      const excelProject = projectForAdminClientExcelExport(project);
      await new Promise((r) => setTimeout(r, 0));
      downloadClientWorkbook(excelProject, visibleItems, {
        purchaseStatuses: PURCHASE_STATUSES,
        branding: { companyName },
        versionInfo: excelProject.version > 0 ? { versionNumber: excelProject.version } : null,
      });
    } catch (e) {
      error(e.message || "Ошибка Excel");
    }
  };

  const showCreateOnboarding =
    !createOnboardingDismissed &&
    shouldShowCreateOnboarding(project, searchParams) &&
    !(project?.items || []).length;

  const dismissCreateOnboarding = async () => {
    setCreateOnboardingDismissed(true);
    if (!project?.id) return;
    try {
      await actions.projectUpdate(project.id, {
        manualParams: { ...(project.manualParams || {}), showCreateOnboarding: false },
      }, { basisRevision: project.revision });
    } catch {
      /* banner already closed locally */
    }
  };

  const handleProjectStatusChange = async (nextRaw) => {
    if (!project?.id) return;
    const next = resolveProjectStatusForSave(nextRaw);
    if (next === project.status) return;

    const checklist = buildProjectPreSendChecklist(project.items || [], state.materials, {
      publishCheck,
    });
    const readiness = buildProjectSendReadiness(checklist);

    if (shouldConfirmReadyToSend(next, readiness)) {
      const ok = await confirm({
        title: "Готов к отправке",
        message: buildReadyToSendConfirmText(readiness),
        confirmLabel: "Всё равно отметить готовым",
        cancelLabel: "Вернуться к исправлению",
      });
      if (!ok) return;
    } else if (projectStatusNeedsConfirm(next)) {
      const ok = await confirm({
        title: getProjectStatusLabel(next),
        message: `Отметить проект как «${getProjectStatusLabel(next)}»?`,
        confirmLabel: "Да",
      });
      if (!ok) return;
    }

    setStatusSaving(true);
    try {
      await actions.projectUpdate(project.id, { status: next }, {
        basisRevision: project.revision,
        allowSameSessionHandoff: true,
      });
      success(`Статус: ${getProjectStatusLabel(next)}`);
    } catch (e) {
      error(e.message || "Не удалось сохранить статус");
    } finally {
      setStatusSaving(false);
    }
  };

  const handleRepairBomTwins = async () => {
    if (!project?.id || bomTwinRepairBusy) return;
    const ok = await confirm({
      title: "Убрать дубли BOM?",
      message:
        "Будут удалены только безопасные дубли каркаса (builder twin при наличии канонического BOM). Позиции полива и ручные строки не трогаются.",
      confirmLabel: "Убрать дубли",
    });
    if (!ok) return;
    setBomTwinRepairBusy(true);
    try {
      const outcome = await applyResidualFrameBomTwinRepair({
        project,
        deleteItem: (projectId, itemId) => actions.itemDelete(projectId, itemId),
        updateProject: (projectId, patch) => actions.projectUpdate(
          projectId,
          patch,
          { basisRevision: project.revision },
        ),
        loadProject: (projectId) => actions.loadProject(projectId),
      });
      success(`Удалено дублей: ${outcome.summary?.removedCount || 0}`);
    } catch (e) {
      error(e.message || "Не удалось убрать дубли BOM");
    } finally {
      setBomTwinRepairBusy(false);
    }
  };

  const prepareClientNotice = () => {
    setTab("spec");
    setPrePublishOpen(true);
  };

  const handleDashboardFilter = (filterId) => {
    setTab("spec");
    setSpecQuickFilters(filterId ? [filterId] : []);
  };

  const bulkDeliveryPatch = async (patch) => {
    if (!specSelectedIds.length || !project) return;
    const ids = [...specSelectedIds];
    const normalizedPatch =
      patch.visibleToClient != null ? buildClientVisibilityPatch(patch.visibleToClient) : patch;
    try {
      await actions.bulkPatchItems(project.id, { itemIds: ids, patch: normalizedPatch });
      await actions.loadProject(project.id);
      if (patch.visibleToClient != null) {
        actions.applyItemsVisibilityPatch(project.id, ids, normalizedPatch);
      }
      success(`Обновлено позиций: ${ids.length}`);
    } catch (e) {
      error(e.message);
    }
  };

  const bulkDeliveryRefreshPrice = async () => {
    if (!specSelectedIds.length || !project) return;
    try {
      const res = await actions.refreshItemsFromMaterial(
        project.id,
        { itemIds: specSelectedIds, fields: ["price"] },
        { items: project.items, materials: state.materials }
      );
      await actions.loadProject(project.id);
      success(`Обновлено позиций: ${res.updated?.length || 0}`);
    } catch (e) {
      error(e.message);
    }
  };

  const breadcrumbs = (
    <Breadcrumbs
      items={[
        { label: "Проекты", to: "/" },
        { label: project.client || "Клиент", to: "/clients" },
        { label: project.name, to: `/project/${project.id}` },
        { label: TAB_LABELS[tab] || tab },
      ]}
    />
  );

  const handleWorkspaceViewChange = (next) => {
    if (specModalOpen && next !== workspaceView) {
      error("Сначала завершите или закройте открытое окно");
      return;
    }
    setWorkspaceView(next);
  };

  const headerReadinessLabel = publishCheckLoading
    ? "обновляется…"
    : headerReadiness?.shortTitle || null;

  return (
    <>
      {linkOpen && url && (
        <ClientLinkModal
          url={url}
          projectName={project.name}
          clientName={project.client}
          companyName={companyName}
          linkTemplate={linkTemplate}
          onClose={() => setLinkOpen(false)}
        />
      )}
      {replacementReviewItem && (
        <ReplacementReviewModal
          projectId={project.id}
          item={replacementReviewItem}
          currency={project.currency}
          onClose={() => setReplacementReviewItem(null)}
          onDone={() => actions.loadProject(project.id)}
        />
      )}
      {gateModal && publishCheck && (
        <PublishGateModal
          title={gateModal.action === "link" ? "Ссылка клиенту — проверка" : "Утверждение версии — проверка"}
          check={publishCheck}
          onClose={() => setGateModal(null)}
          proceedLabel={gateModal.action === "link" ? "Всё равно открыть ссылку" : "Всё равно утвердить"}
          projectId={project.id}
          onProceed={async () => {
            setGateModal(null);
            if (gateModal.action === "link") setLinkOpen(true);
            else setPublishConfirm({ force: true });
          }}
        />
      )}
      {publishConfirm && (
        <PublishVersionModal
          project={project}
          force={!!publishConfirm.force}
          onClose={() => setPublishConfirm(null)}
          onPublish={async (comment, force) => {
            await doPublishVersion(!!force, comment);
          }}
        />
      )}
      {dupOpen && (
        <DuplicateProjectModal
          sourceProject={project}
          onClose={() => setDupOpen(false)}
          onSubmit={async (body) => {
            const p = await actions.projectDuplicate(project.id, body);
            setDupOpen(false);
            success(`Создан проект «${p.name}»`);
            window.location.href = `/spec/project/${p.id}`;
          }}
        />
      )}
      {importOpen && (
        <ImportFromProjectModal
          targetProjectId={project.id}
          projects={state.projects}
          onClose={() => setImportOpen(false)}
          onMarketConflict={refreshProjectMarketAuthority}
          onImported={async () => {
            await actions.loadProject(project.id);
            success("Позиции добавлены");
            api.getProjectActivity(project.id).then(setActivity).catch(() => {});
          }}
        />
      )}
      {compareOpen && (
        <CompareProjectsModal
          projectId={project.id}
          projects={state.projects}
          onClose={() => setCompareOpen(false)}
        />
      )}
      {prePublishOpen && (
        <PrePublishCheckModal
          check={publishCheck}
          loading={publishCheckLoading}
          projectId={project.id}
          onClose={() => setPrePublishOpen(false)}
          onProceed={
            publishCheck?.status !== "blocked"
              ? async () => {
                  setPrePublishOpen(false);
                  setPublishConfirm({ force: false });
                }
              : publishCheck?.allowForcePublish
                ? async () => {
                    setPrePublishOpen(false);
                    setPublishConfirm({ force: true });
                  }
                : undefined
          }
          proceedLabel="Утвердить версию"
        />
      )}
      <ProjectWorkspaceHeader
        project={project}
        breadcrumbs={breadcrumbs}
        workspaceView={workspaceView}
        onWorkspaceViewChange={handleWorkspaceViewChange}
        statusLabel={getProjectStatusLabel(project.status)}
        workingTotal={isFullProject(project) ? totals.budget : undefined}
        publishedTotal={project.publishedRelease?.plannedTotal}
        readinessLabel={headerReadinessLabel}
        formatMoney={(value) => money(value, project.currency)}
        publishActions={{
          clientUrl: url,
          onOpenClientLink: requestClientLink,
          onCopyClientLink: copyClientLink,
          onExportPdf: exportClientPdf,
          onExportExcel: exportClientExcel,
          onPublish: () => setPrePublishOpen(true),
        }}
      />

      <div className="content">
        <CreateProjectOnboarding
          visible={showCreateOnboarding}
          onDismiss={dismissCreateOnboarding}
        />

        {/* —— Клиентская выдача (keep mounted) —— */}
        <div
          className={workspaceView === "publish" ? undefined : "pw-pane--inactive"}
          data-workspace-pane="publish"
          aria-hidden={workspaceView !== "publish"}
          hidden={workspaceView !== "publish"}
        >
          <ProjectHqBar
            project={project}
            items={project.items || []}
            materials={state.materials}
            publishCheck={publishCheck}
            publishCheckLoading={publishCheckLoading}
            clientUrl={url}
            onRefreshPublishCheck={refreshPublishCheck}
            onOpenPrePublish={() => setPrePublishOpen(true)}
            onOpenClientLink={requestClientLink}
            onOpenClientPreview={() => url && window.open(url, "_blank", "noopener,noreferrer")}
            onCopyClientLink={copyClientLink}
            onExportPdf={exportClientPdf}
            onExportExcel={exportClientExcel}
            onFilterSelect={handleDashboardFilter}
            onProjectStatusChange={handleProjectStatusChange}
            statusSaving={statusSaving}
            onOpenPlan={() => nav(`/project/${project.id}/plan`)}
            onImportFromPast={() => setImportOpen(true)}
            onCompare={() => setCompareOpen(true)}
            onDuplicate={() => setDupOpen(true)}
            onApproveAll={approveAll}
            onResetLink={regenerateLink}
            onInternalExcel={exportSpec}
            hidePrimaryActions
          />

          <div className="card" style={{ marginBottom: 16, maxWidth: 420, padding: "14px 16px" }} data-testid="project-market-card">
            <div className="field" style={{ marginBottom: 0 }}>
              <span id="project-market-label">Рынок проекта</span>
              <div className="row" style={{ gap: 8, marginTop: 6 }} role="group" aria-labelledby="project-market-label">
                {PROJECT_MARKET_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    className={"btn btn-sm" + (marketScope === option.id ? " btn-primary" : " btn-ghost")}
                    aria-pressed={marketScope === option.id}
                    disabled={marketSaving}
                    onClick={() => changeMarketScope(option.id)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
            <p className="muted" style={{ fontSize: 12, margin: "8px 0 0" }}>
              {PROJECT_MARKET_HINT}
            </p>
          </div>

          <div className="card" style={{ marginBottom: 16, maxWidth: 420, padding: "14px 16px" }} data-testid="client-language-card">
            <label className="field" style={{ marginBottom: 0 }}>
              Язык клиентской версии
              <select
                value={project.manualParams?.clientLanguage || "ru"}
                onChange={(event) => saveManualParam("clientLanguage", event.target.value)}
              >
                <option value="ru">Русский</option>
                <option value="en">English</option>
              </select>
            </label>
            <p className="muted" style={{ fontSize: 12, margin: "8px 0 0" }}>
              Язык новой клиентской ссылки и документов
            </p>
          </div>

          {(() => {
            const linkState = clientLinkActiveState(project);
            if (!linkState.needsPublishBeforeClientLink) return null;
            return (
              <div className="card" style={{ marginBottom: 16, padding: "14px 16px", borderColor: "var(--warn)" }}>
                <strong>Клиентская ссылка пока неактивна</strong>
                <p className="muted" style={{ margin: "8px 0 12px" }}>
                  Токен клиента создан, но опубликованная версия отсутствует. Клиент увидит сообщение
                  «Проект пока не опубликован», пока вы не опубликуете версию.
                </p>
                <button type="button" className="btn primary" onClick={() => setPrePublishOpen(true)}>
                  Опубликовать версию
                </button>
              </div>
            );
          })()}

          {project.publishedRelease && project.hasUnpublishedChanges && (
            <div className="card" style={{ marginBottom: 16, padding: "14px 16px", borderColor: "var(--warn)", background: "var(--warn-bg, rgba(255, 193, 7, 0.08))" }}>
              <strong>Есть неопубликованные изменения</strong>
              <p className="muted" style={{ margin: "8px 0 12px" }}>
                Клиент видит опубликованную версию {project.publishedRelease.versionNumber}.
                Рабочая спецификация изменилась — опубликуйте новую версию перед отправкой.
              </p>
              <button type="button" className="btn primary" onClick={() => setPrePublishOpen(true)}>
                Опубликовать новую версию
              </button>
            </div>
          )}

          <ProjectClientReadinessPanel
            items={project.items || []}
            materials={state.materials}
            currency={project.currency}
            stellageConfigs={project.stellageConfigs || []}
            publishCheck={publishCheck}
            activeFilter={specQuickFilter}
            onFilterSelect={handleDashboardFilter}
            selectedItemIds={specSelectedIds}
            onSelectItems={(ids) => applySpecSelectionRef.current?.(ids)}
            onBulkShowClient={() => bulkDeliveryPatch(buildClientVisibilityPatch(true))}
            onBulkHideClient={() => bulkDeliveryPatch(buildClientVisibilityPatch(false))}
            onBulkRefreshPrice={bulkDeliveryRefreshPrice}
            onClearSelection={() => clearSpecSelectionRef.current?.()}
            onRepairBomTwins={handleRepairBomTwins}
            bomTwinRepairBusy={bomTwinRepairBusy}
          />

          {materialChangesReview.count > 0 && (
            <div className="card mcr-card" style={{ padding: "12px 16px", marginBottom: 14, borderColor: "var(--accent)" }}>
              <strong>Изменения в базе материалов: {materialChangesReview.count} позиций</strong>
              <p className="muted" style={{ fontSize: 13, margin: "6px 0 10px" }}>
                {[
                  materialChangesReview.summary.prices ? `цены: ${materialChangesReview.summary.prices}` : null,
                  materialChangesReview.summary.names ? `названия: ${materialChangesReview.summary.names}` : null,
                  materialChangesReview.summary.links ? `ссылки: ${materialChangesReview.summary.links}` : null,
                  materialChangesReview.summary.suppliers ? `поставщики: ${materialChangesReview.summary.suppliers}` : null,
                  materialChangesReview.summary.other ? `характеристики/другие: ${materialChangesReview.summary.other}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || "есть отличия от каталога"}
              </p>
              <button type="button" className="btn btn-sm btn-primary" onClick={() => setMaterialReviewOpen(true)}>
                Проверить изменения
              </button>
            </div>
          )}

          <MaterialChangesReviewPanel
            open={materialReviewOpen}
            onClose={() => setMaterialReviewOpen(false)}
            review={materialChangesReview}
            project={project}
            materials={state.materials}
            actions={actions}
            onPatchItem={(itemId, patch) => actions.itemUpdate(project.id, itemId, patch)}
            onOpenItem={(itemId) => {
              setTab("spec");
              setInspectItemRequest(itemId);
            }}
            success={success}
            error={error}
            confirm={confirm}
            retainedByItem={retainedCatalogFields}
            onRetainedChange={() => {}}
            onAfterChange={async () => {
              await actions.loadProject(project.id);
              refreshPublishCheck();
            }}
          />

          {replacementPending.length > 0 && (
            <div className="card" style={{ padding: "12px 16px", marginBottom: 14, borderColor: "var(--accent)" }}>
              <strong>Замены на проверке: {replacementPending.length}</strong>
              <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
                {replacementPending.slice(0, 6).map((it) => (
                  <button
                    key={it.id}
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setReplacementReviewItem(it)}
                  >
                    {it.name.slice(0, 40)}
                    {it.name.length > 40 ? "…" : ""}
                  </button>
                ))}
              </div>
            </div>
          )}

          <Collapsible
            title="История публикаций"
            subtitle={project.version ? `v${project.version}` : "нет версий"}
            defaultOpen={false}
          >
            <ProjectReleaseHistory projectId={project.id} currency={project.currency} />
          </Collapsible>

          <Collapsible title="История: клиент и Daogreen" subtitle={`${activity.length} записей`} defaultOpen={false}>
            <ActivityFeed activity={activity} title="" />
          </Collapsible>

          <Collapsible title="Сводка и прогресс" subtitle={`${stats.total} позиций`} defaultOpen={false}>
            <div className="stat-grid" style={{ marginBottom: 0 }}>
              <Stat k="Без НДС" v={money(totals.budgetNet, project.currency)} />
              <Stat k="НДС" v={money(totals.vatAmount, project.currency)} />
              <Stat k="Итого" v={money(totals.budget, project.currency)} />
              <Stat k="Потрачено" v={money(totals.spent, project.currency)} />
              <div className="card stat">
                <div className="k">Прогресс</div>
                <div className="v num">{totals.progress}%</div>
                <div style={{ marginTop: 8 }}><Progress value={totals.progress} /></div>
              </div>
            </div>

            <div className="row wrap" style={{ gap: 14, marginBottom: 14, fontSize: 12.5 }}>
              <span className="muted">Позиций: <b className="num">{stats.total}</b></span>
              <span className="muted">Для клиента: <b className="num">{stats.approved}</b></span>
              <span className="muted">Скрыто: <b className="num">{stats.hidden}</b></span>
              {stats.noPrice > 0 && <span className="chip chip--amber chip-dot">без цены: {stats.noPrice}</span>}
              {stats.noLink > 0 && <span className="chip chip--neutral chip-dot">без ссылки: {stats.noLink}</span>}
            </div>
          </Collapsible>
        </div>

        {/* —— Проектирование (stellages + documents; SpecTab design section below) —— */}
        <div
          className={workspaceView === "design" ? undefined : "pw-pane--inactive"}
          data-workspace-pane="design"
          aria-hidden={workspaceView !== "design"}
          hidden={workspaceView !== "design"}
          ref={stellagesPanelRef}
        >
          <StellageFrameDrawingsPanel project={project} />
          <ProjectDocuments projectId={project.id} />
        </div>

        {/* —— Спецификация chrome —— */}
        <div
          className={workspaceView === "spec" ? undefined : "pw-pane--inactive"}
          data-workspace-pane="spec-chrome"
          aria-hidden={workspaceView !== "spec"}
          hidden={workspaceView !== "spec"}
        >
          <div className="print-header">
            <h1>{project.name}</h1>
            <p>
              {project.client || "—"}
              {project.city ? ` · ${project.city}` : ""} · спецификация · {new Date().toLocaleDateString("ru-RU")}
            </p>
          </div>

          {project.version > 0 && (
            <p className="muted no-print" style={{ fontSize: 12, margin: "0 0 12px" }}>
              Версия {project.version} опубликована. Правки сохраняются без новой версии — для снимка нажмите «Утвердить версию».
            </p>
          )}

          <div className="row wrap no-print view-mode-toggle" style={{ gap: 8, marginBottom: 14 }}>
            <span className="muted" style={{ fontSize: 12, alignSelf: "center" }}>Режим:</span>
            {[
              ["designer", "Проектировщик"],
              ["client", "Предпросмотр клиента"],
            ].map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`btn btn-sm${viewMode === id ? " btn-primary" : ""}`}
                onClick={() => setViewMode(id)}
              >
                {label}
              </button>
            ))}
            {viewMode === "client" && (
              <span className="chip chip--amber" style={{ fontSize: 11 }}>
                Только то, что увидит клиент
              </span>
            )}
          </div>

          {sectionTemplates.length > 0 && (
            <div className="row wrap no-print" style={{ gap: 8, marginBottom: 14, alignItems: "center" }}>
              <span className="muted" style={{ fontSize: 12 }}>Шаблон раздела:</span>
              <select
                value={applyTplId}
                onChange={(e) => setApplyTplId(e.target.value)}
                style={{ width: "auto", minWidth: 220 }}
              >
                <option value="">— выберите —</option>
                {sectionTemplates.map((t) => (
                  <option key={t.id} value={t.id}>{t.name} ({t.moduleName})</option>
                ))}
              </select>
              <button
                type="button"
                className="btn btn-sm"
                disabled={!applyTplId}
                onClick={async () => {
                  const tpl = sectionTemplates.find((t) => t.id === applyTplId);
                  const result = await runProjectMarketMutation({
                    mutate: async () => {
                      const applied = await actions.applySectionTemplate(project.id, {
                        templateId: applyTplId,
                        targetModule: tpl?.moduleName,
                      });
                      await actions.loadProject(project.id);
                      return applied;
                    },
                    refreshAuthority: refreshProjectMarketAuthority,
                    showError: error,
                    fallbackMessage: "Не удалось вставить шаблон",
                  });
                  if (result.ok) {
                    const message = formatSectionTemplateApplyMessage(tpl?.name, result.value);
                    if (result.value?.noOp) info(message);
                    else success(message);
                  }
                }}
              >
                Вставить шаблон
              </button>
            </div>
          )}

          {/* Tabs */}
          <div className="toolbar toolbar--tabs" style={{ borderBottom: "1px solid var(--line)", paddingBottom: 0, gap: 0 }}>
            {[
              ["spec", "Спецификация"],
              ["merged", "Общий список"],
              ["spec_lists", "Специалисты"],
              ["calc", "Расчёт охлаждения фермы"],
            ].map(([k, label]) => (
              <button
                key={k}
                onClick={() => setTab(k)}
                className="btn btn-ghost"
                style={{
                  borderRadius: "6px 6px 0 0",
                  borderBottom: tab === k ? "3px solid var(--brand)" : "3px solid transparent",
                  color: tab === k ? "var(--brand)" : "var(--muted)",
                  background: tab === k ? "var(--bg-light)" : "transparent",
                  fontWeight: tab === k ? 700 : 500,
                  padding: "10px 16px",
                  marginRight: 4,
                }}
              >
                {label}
              </button>
            ))}
          </div>

          {versionMsg && <p className="muted" style={{ fontSize: 13, marginBottom: 10 }}>{versionMsg}</p>}
        </div>

        {/* SpecTab keep-mounted for design + spec table state */}
        <div
          className={
            workspaceView === "design" || (workspaceView === "spec" && tab === "spec")
              ? undefined
              : "pw-pane--inactive"
          }
          data-workspace-pane="spec-tab"
          aria-hidden={!(workspaceView === "design" || (workspaceView === "spec" && tab === "spec"))}
          hidden={!(workspaceView === "design" || (workspaceView === "spec" && tab === "spec"))}
        >
          <div className={workspaceView === "spec" && tab === "spec" ? undefined : "pw-pane--inactive"}>
            <ProjectCoolingSummary
              project={project}
              onOpenCalc={() => {
                setTab("calc");
                setWorkspaceView("spec");
              }}
            />
          </div>
          <SpecTab
            project={project}
            patchItem={patchItem}
            actions={actions}
            saveRooms={saveRooms}
            floorPlanUrl={floorPlanUrl}
            floorPlanTitle={floorPlanEntry.title}
            floorPlanMimeType={floorPlanEntry.mimeType}
            onFloorPlanChange={saveFloorPlanUrl}
            onFloorPlanTitleChange={saveFloorPlanTitle}
            manualParams={project.manualParams}
            onManualParamsChange={(mp) => actions.projectUpdate(
              project.id,
              { manualParams: mp },
              { basisRevision: project.revision },
            )}
            highlightItemId={highlightItemId}
            inspectItemRequest={inspectItemRequest}
            onInspectItemRequestHandled={() => setInspectItemRequest(null)}
            viewMode={viewMode}
            quickFilters={specQuickFilters}
            onQuickFilterChange={setSpecQuickFilters}
            onSelectionChange={setSpecSelectedIds}
            publishCheck={publishCheck}
            onBulkShowClient={() => bulkDeliveryPatch(buildClientVisibilityPatch(true))}
            onBulkHideClient={() => bulkDeliveryPatch(buildClientVisibilityPatch(false))}
            onBulkRefreshPrice={bulkDeliveryRefreshPrice}
            registerClearSelection={(fn) => {
              clearSpecSelectionRef.current = fn;
            }}
            registerApplySelection={(fn) => {
              applySpecSelectionRef.current = fn;
            }}
            workspaceView={workspaceView}
            onModalOpenChange={setSpecModalOpen}
            availableMaterials={availableMaterials}
            refreshAvailableMaterials={refreshProjectMarketAuthority}
          />
        </div>

        <div
          className={workspaceView === "spec" && tab === "merged" ? undefined : "pw-pane--inactive"}
          data-workspace-pane="merged"
          aria-hidden={!(workspaceView === "spec" && tab === "merged")}
          hidden={!(workspaceView === "spec" && tab === "merged")}
        >
          <MergedTab project={project} />
        </div>
        <div
          className={workspaceView === "spec" && tab === "spec_lists" ? undefined : "pw-pane--inactive"}
          data-workspace-pane="spec-lists"
          aria-hidden={!(workspaceView === "spec" && tab === "spec_lists")}
          hidden={!(workspaceView === "spec" && tab === "spec_lists")}
        >
          <SpecialistTab project={project} />
        </div>
        <div
          className={workspaceView === "spec" && tab === "calc" ? undefined : "pw-pane--inactive"}
          data-workspace-pane="calc"
          aria-hidden={!(workspaceView === "spec" && tab === "calc")}
          hidden={!(workspaceView === "spec" && tab === "calc")}
        >
          <CoolingFarmTab
            project={project}
            actions={actions}
            onApplyToProject={async ({ coolingKw, coolingBtu }) => {
              const mp =
                project.manualParams && typeof project.manualParams === "object"
                  ? project.manualParams
                  : {};
              await actions.projectUpdate(project.id, {
                manualParams: {
                  ...mp,
                  coolingPower: coolingKw,
                  coolingBtu,
                },
              }, { basisRevision: project.revision });
            }}
            rooms={coolingRooms}
            activeRoomId={effectiveCoolingRoomId}
            onActiveRoomChange={setActiveCoolingRoomId}
            onApplyToRoom={applyCoolingToRoom}
            onApplyAndNext={applyCoolingAndNext}
            onDuplicateToNewRoom={duplicateCoolingToNewRoom}
            onClearRoomCooling={clearCoolingRoom}
          />
        </div>
      </div>

      {showFloorPlanPin && <FloorPlanPin schemes={uploadedSchemes} title="Схема помещения" />}
    </>
  );
}

const DOC_TYPES = [
  ["invoice", "Счёт"],
  ["quote", "КП"],
  ["manual", "Инструкция"],
  ["frame_drawing", "Чертёж каркаса"],
  ["other", "Прочее"],
];

function DocTitleInput({ value, onCommit }) {
  const [draft, setDraft] = useState(value);
  const editingRef = useRef(false);
  const cancelCommitRef = useRef(false);

  useEffect(() => {
    if (!editingRef.current) setDraft(value);
  }, [value]);

  const commit = () => {
    editingRef.current = false;
    if (cancelCommitRef.current) {
      cancelCommitRef.current = false;
      setDraft(value);
      return;
    }
    const next = String(draft || "").trim();
    if (!next) {
      setDraft(value);
      return;
    }
    if (next !== value) onCommit(next);
    setDraft(next);
  };

  return (
    <input
      className="spec-cell-input"
      value={draft}
      aria-label="Название документа"
      onFocus={() => {
        editingRef.current = true;
        cancelCommitRef.current = false;
      }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          cancelCommitRef.current = true;
          e.currentTarget.blur();
        }
      }}
      style={{ width: "min(320px, 100%)", fontSize: 13 }}
    />
  );
}

function ProjectDocuments({ projectId }) {
  const { confirm, success, error } = useToast();
  const [docs, setDocs] = useState([]);
  const [docType, setDocType] = useState("other");
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const docTypeRef = useRef(docType);
  docTypeRef.current = docType;

  const load = () =>
    api
      .getProjectDocuments(projectId)
      .then(setDocs)
      .catch(() => setDocs([]))
      .finally(() => setLoading(false));

  useEffect(() => {
    load();
  }, [projectId]);

  const upload = async (file) => {
    if (!file || uploading) return;
    setUploading(true);
    try {
      await api.uploadProjectDocument(projectId, file, docTypeRef.current);
      success("Файл загружен");
      load();
    } catch (e) {
      error(e.message);
    } finally {
      setUploading(false);
    }
  };

  const { pasteZoneProps } = useClipboardImagePaste({
    disabled: uploading,
    onImage: (file) => upload(file),
  });

  const remove = async (d) => {
    if (!(await confirm({ title: "Удалить документ?", message: d.filename, confirmLabel: "Удалить" }))) return;
    await api.deleteDocument(d.id);
    load();
  };

  const rename = async (d, filename) => {
    try {
      await api.renameDocument(d.id, filename);
      setDocs((prev) => prev.map((x) => (x.id === d.id ? { ...x, filename } : x)));
      success("Название обновлено");
    } catch (e) {
      error(e.message);
    }
  };

  const typeLabel = (t) => DOC_TYPES.find(([k]) => k === t)?.[1] || t;

  return (
    <Collapsible title="Документы проекта" subtitle={loading ? "…" : `${docs.length} файлов`} defaultOpen={false}>
      <div className="card" style={{ padding: 12, marginBottom: 12 }} {...pasteZoneProps}>
        <div className="row wrap" style={{ gap: 8, marginBottom: 8 }}>
          <select value={docType} onChange={(e) => setDocType(e.target.value)} style={{ width: "auto" }}>
            {DOC_TYPES.map(([k, l]) => (
              <option key={k} value={k}>{l}</option>
            ))}
          </select>
          <label className="btn btn-sm">
            {uploading ? "Загрузка…" : "Загрузить файл"}
            <input type="file" hidden disabled={uploading} onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ""; }} />
          </label>
          <span className="muted" style={{ fontSize: 12, alignSelf: "center" }}>
            Загрузите файл или вставьте скриншот Ctrl+V
          </span>
        </div>
        {!docs.length ? (
          <p className="muted" style={{ fontSize: 13, margin: 0 }}>Счета, КП и инструкции — видны клиенту во вкладке «Документы».</p>
        ) : (
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
            {docs.map((d) => (
              <li key={d.id} style={{ marginBottom: 8 }}>
                <span className="chip chip--neutral" style={{ marginRight: 6 }}>{typeLabel(d.type)}</span>
                <DocTitleInput value={d.filename} onCommit={(name) => rename(d, name)} />
                <a href={photoSrc(d.url)} target="_blank" rel="noopener noreferrer" style={{ marginLeft: 8 }}>
                  Открыть
                </a>
                <button className="btn btn-ghost btn-sm" style={{ marginLeft: 6 }} onClick={() => remove(d)}>✕</button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Collapsible>
  );
}

/* ---------------- Спецификация ---------------- */
function SpecTab({
  project,
  patchItem,
  actions,
  saveRooms,
  floorPlanUrl,
  floorPlanTitle,
  floorPlanMimeType,
  onFloorPlanChange,
  onFloorPlanTitleChange,
  manualParams,
  onManualParamsChange,
  highlightItemId,
  inspectItemRequest,
  onInspectItemRequestHandled,
  viewMode = "designer",
  quickFilters = [],
  onQuickFilterChange,
  onSelectionChange,
  publishCheck,
  onBulkShowClient,
  onBulkHideClient,
  onBulkRefreshPrice,
  registerClearSelection,
  registerApplySelection,
  workspaceView = "spec",
  onModalOpenChange,
  availableMaterials = [],
  refreshAvailableMaterials,
}) {
  const { confirm, success, error } = useToast();
  const { state } = useStore();
  // Global catalogue: still the resolver for every persisted row, including
  // rows whose material is no longer selectable for this project's market.
  const materials = state.materials;
  const modules = state.modules;

  /**
   * Every project item-add goes through here so a market conflict can never
   * surface as an unhandled rejection or an optimistic row.
   */
  const addProjectItem = async (item, { successMessage = "" } = {}) => {
    const result = await runProjectMarketMutation({
      mutate: () => actions.itemAdd(project.id, item),
      refreshAuthority: refreshAvailableMaterials,
      showError: error,
      fallbackMessage: "Не удалось добавить позицию",
    });
    if (result.ok && successMessage) success(successMessage);
    return result.ok;
  };
  const stellageGroups = state.reference?.stellageGroups?.length
    ? state.reference.stellageGroups
    : STELLAGE_GROUPS;
  const clientPreview = viewMode === "client";
  const readOnly = clientPreview;
  const displayItems = useMemo(
    () => (clientPreview ? filterItemsForViewMode(project.items, "client") : project.items),
    [project.items, clientPreview]
  );
  const groups = useMemo(() => groupBy(displayItems, "module"), [displayItems]);
  const rooms = project.rooms?.length ? project.rooms : defaultRooms();
  const hasFarmItems = project.items.some((it) => isFarmGeneralItem(project, it));
  const [moduleFilters, setModuleFilters] = useState({});
  const [moduleSelected, setModuleSelected] = useState({});
  const [suppliers, setSuppliers] = useState([]);
  const [saveTplModule, setSaveTplModule] = useState(null);
  const [commentExpandId, setCommentExpandId] = useState(null);
  const [addMaterialModule, setAddMaterialModule] = useState(null);
  const [replaceMaterialItemId, setReplaceMaterialItemId] = useState(null);
  const [columnPreset, setColumnPreset] = useState(DEFAULT_SPECIFICATION_COLUMN_PRESET);
  const [inspectedItemId, setInspectedItemId] = useState(null);
  const inspectorTriggerRefs = useRef(new Map());
  const moduleScrollRefs = useRef({});

  const inspectedItem = useMemo(
    () => project.items.find((item) => item.id === inspectedItemId) || null,
    [project.items, inspectedItemId]
  );

  useEffect(() => {
    if (inspectedItemId && !inspectedItem) setInspectedItemId(null);
  }, [inspectedItemId, inspectedItem]);

  useEffect(() => {
    if (!inspectItemRequest) return;
    setInspectedItemId(inspectItemRequest);
    onInspectItemRequestHandled?.();
  }, [inspectItemRequest, onInspectItemRequestHandled]);

  const closeInspector = useCallback(() => {
    const trigger = inspectorTriggerRefs.current.get(inspectedItemId);
    setInspectedItemId(null);
    window.setTimeout(() => trigger?.focus(), 0);
  }, [inspectedItemId]);

  useEffect(() => {
    onModalOpenChange?.(Boolean(saveTplModule || addMaterialModule));
    return () => onModalOpenChange?.(false);
  }, [saveTplModule, addMaterialModule, onModalOpenChange]);

  useEffect(() => {
    api.getSuppliers().then(setSuppliers).catch(() => setSuppliers([]));
  }, []);

  const selectedItemIds = useMemo(() => {
    const ids = [];
    for (const set of Object.values(moduleSelected)) {
      for (const id of set || []) ids.push(id);
    }
    return ids;
  }, [moduleSelected]);

  useEffect(() => {
    onSelectionChange?.(selectedItemIds);
  }, [selectedItemIds, onSelectionChange]);

  useEffect(() => {
    registerClearSelection?.(() => setModuleSelected({}));
  }, [registerClearSelection]);

  useEffect(() => {
    registerApplySelection?.((ids) => {
      setModuleSelected(buildModuleSelectionFromIds(project.items, ids));
    });
  }, [registerApplySelection, project.items]);

  const refreshFromBase = async (itemIds, fields) => {
    if (!itemIds.length) {
      error("Выберите позиции с materialId");
      return;
    }
    const linkedIds = itemIds.filter((id) => project.items.find((it) => it.id === id)?.materialId);
    if (!linkedIds.length) {
      error("Нет позиций с привязкой к материалу в базе");
      return;
    }
    const touchesNameOrPrice = !fields?.length || fields.includes("all") || fields.includes("name") || fields.includes("price");
    if (touchesNameOrPrice) {
      const needsConfirm = linkedIds.some((id) => {
        const it = project.items.find((row) => row.id === id);
        const mat = materials.find((row) => row.id === it?.materialId);
        if (!it?.materialId || !mat) return false;
        const nameDiff = !!it.nameOverridden || String(it.name || "") !== String(mat.name || "");
        const priceDiff = (Number(it.price) || 0) !== (Number(mat.basePrice) || 0);
        return nameDiff || priceDiff;
      });
      if (needsConfirm) {
        const ok = await confirm({
          title: "Обновить из базы",
          message: "Вернуть название и цену из базы материалов? Ручные изменения этой позиции будут сброшены",
          confirmLabel: "Обновить",
        });
        if (!ok) return;
      }
    }
    try {
      const res = await actions.refreshItemsFromMaterial(
        project.id,
        { itemIds: linkedIds, fields },
        { items: project.items, materials }
      );
      const changedFields = [...new Set((res.results || []).flatMap((row) => row.changedFields || []))];
      const anyChanged = (res.results || []).some((row) => row.changed) || (res.updated || []).length > 0;
      success(anyChanged ? formatCatalogRefreshToast(changedFields) : "Позиция уже соответствует базе");
    } catch (e) {
      error(e.message);
    }
  };

  const resetItemNameFromBase = async (item) => {
    const mat = materials.find((row) => row.id === item.materialId);
    if (!item.materialId || !mat) return;
    const ok = await confirm({
      title: "Вернуть название из базы",
      message: "Текущее название позиции будет заменено названием из базы материалов.",
      confirmLabel: "Вернуть",
    });
    if (!ok) return;
    await patchItem(item.id, { name: mat.name || "", nameOverridden: false });
  };

  const REFRESH_ACTIONS = [
    ["price", "Обновить цену из базы"],
    ["link", "Обновить ссылку из базы"],
    ["photo", "Обновить фото из базы"],
    ["all", "Обновить выбранные из базы"],
  ];

  const scrolledHighlightRef = useRef(null);

  useEffect(() => {
    if (!highlightItemId) {
      scrolledHighlightRef.current = null;
      return;
    }
    if (scrolledHighlightRef.current === highlightItemId) return;

    const scrollToItem = () => {
      const el = document.getElementById(`spec-item-${highlightItemId}`);
      if (!el) return false;
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.classList.add("spec-row--highlight");
      window.setTimeout(() => el.classList.remove("spec-row--highlight"), 3500);
      scrolledHighlightRef.current = highlightItemId;
      return true;
    };

    const t = window.setTimeout(() => {
      if (!scrollToItem()) {
        window.setTimeout(scrollToItem, 300);
      }
    }, 200);
    return () => window.clearTimeout(t);
  }, [highlightItemId, project.items.length]);

  const passesFilter = (it, moduleFilter = "") => {
    if (!matchSpecLineFilter(it, moduleFilter, "project")) return false;
    return quickFilters.every((filterId) => matchSpecLineFilter(it, filterId, "project"));
  };

  const sectionNames = useMemo(() => groups.map(([m]) => m), [groups]);

  const bulkPatchModule = async (module, patch) => {
    const ids = [...(moduleSelected[module] || [])];
    if (!ids.length) return;
    try {
      if (patch.__copyToSection) {
        const target = patch.__copyToSection;
        for (const id of ids) {
          const it = project.items.find((i) => i.id === id);
          if (!it) continue;
          // A copy is a new row, so the server treats it as a new material
          // link and may reject a foreign one in a domestic project.
          const copied = await addProjectItem({ ...it, module: target, section: target });
          if (!copied) return;
        }
      } else {
        await actions.bulkPatchItems(project.id, { itemIds: ids, patch });
        await actions.loadProject(project.id);
      }
      setModuleSelected((s) => ({ ...s, [module]: new Set() }));
      success(`Обновлено позиций: ${ids.length}`);
    } catch (e) {
      error(e.message);
    }
  };

  const addCustomItem = (module) =>
    addProjectItem({
      module,
      section: module,
      name: "Произвольная позиция",
      unit: "шт.",
      category: "Прочее",
      link: "",
      clientNote: "",
      qty: 1,
      price: 0,
      itemType: "note",
      materialId: null,
      includedInProject: true,
      visibleToClient: true,
      visible: true,
      approved: true,
      enabled: true,
      status: "not_bought",
      actualPrice: null,
      clientComment: "",
    });

  const replaceMaterialItem = useMemo(
    () => project.items.find((it) => it.id === replaceMaterialItemId) || null,
    [project.items, replaceMaterialItemId],
  );

  /**
   * Swap the material of one persisted row. Server-authoritative: a market or
   * unit conflict is reported, never applied optimistically, and the row keeps
   * its id so quantity and purchase state stay attached to it.
   */
  const replaceItemMaterial = async (material, { allowUnitMismatch = false } = {}) => {
    const result = await runProjectMarketMutation({
      mutate: () => actions.itemReplaceMaterial(project.id, replaceMaterialItemId, {
        materialId: material.id,
        allowUnitMismatch,
      }),
      refreshAuthority: refreshAvailableMaterials,
      showError: error,
      fallbackMessage: "Не удалось заменить материал",
      extraMessages: REPLACEMENT_ERROR_MESSAGES,
      handledCodes: ["MATERIAL_REPLACEMENT_UNIT_MISMATCH"],
    });
    if (result.ok) success(`Материал заменён: ${material.name}`);
    return result;
  };

  const addItemFromMaterial = async (module, mat) => {
    const sortOrder = (project.items || []).length;
    const asManualDuplicate = Boolean(
      findDuplicateMaterialInModule(project.items || [], mat.id, module),
    );
    const item = buildProjectItemFromMaterial(mat, module, {
      sortOrder,
      qty: 1,
      asManualDuplicate,
    });
    await addProjectItem(item, { successMessage: `Добавлено: ${mat.name}` });
  };

  const openAddItem = (module) => setAddMaterialModule(module);

  if (shouldShowSpecEmptyState(project))
    return <Empty title="В проекте нет позиций" hint="Добавь модули при создании проекта или вручную ниже." />;

  if (clientPreview && !displayItems.length)
    return (
      <Empty
        title="Клиенту пока нечего показать"
        hint="Включите позиции в проект или снимите отметку «Скрыто»."
      />
    );

  return (
    <div style={{ marginTop: 16 }}>
      {saveTplModule && (
        <SaveSectionTemplateModal
          module={saveTplModule}
          itemCount={project.items.filter((it) => it.module === saveTplModule).length}
          onClose={() => setSaveTplModule(null)}
          onSave={async ({ name, note }) => {
            await api.saveSectionTemplate(project.id, saveTplModule, { name, note });
            setSaveTplModule(null);
            success(`Шаблон «${name}» сохранён`);
          }}
        />
      )}
      {addMaterialModule && (
        <AddMaterialToSpecModal
          module={addMaterialModule}
          materials={availableMaterials}
          existingItems={project.items}
          onClose={() => setAddMaterialModule(null)}
          onSelect={async (mat) => {
            const mod = addMaterialModule;
            setAddMaterialModule(null);
            await addItemFromMaterial(mod, mat);
          }}
          onCustom={() => {
            const mod = addMaterialModule;
            setAddMaterialModule(null);
            addCustomItem(mod);
          }}
        />
      )}
      {replaceMaterialItem && (
        <ReplaceMaterialModal
          item={replaceMaterialItem}
          materials={availableMaterials}
          onClose={() => setReplaceMaterialItemId(null)}
          onReplace={replaceItemMaterial}
        />
      )}
      {!clientPreview && (
      <>
      <div
        className={workspaceView === "design" ? undefined : "pw-pane--inactive"}
        data-workspace-pane="spec-design"
        aria-hidden={workspaceView !== "design"}
        hidden={workspaceView !== "design"}
      >
      <Collapsible title="Схема, комнаты и электропотребление" defaultOpen={hasFarmItems || rooms.length > 0 || !!floorPlanUrl}>
        <FloorPlanField
          value={floorPlanUrl || ""}
          title={floorPlanTitle || "Схема помещения"}
          mimeType={floorPlanMimeType || "image/*"}
          onChange={onFloorPlanChange}
          onTitleChange={onFloorPlanTitleChange}
          projectId={project.id}
          identityKey={`${project.id}:${floorPlanUrl || "empty"}`}
        />
        {(hasFarmItems || rooms.length > 0) && (
          <div style={{ marginTop: 12 }}>
            <RoomsEditor rooms={rooms} onChange={(next) => saveRooms(next)} compact />
            <RoomCoolingEditor
              rooms={rooms}
              onChange={(next) => saveRooms(next)}
            />
            <div className="card" style={{ padding: 14, marginTop: 14 }}>
              <h4 style={{ margin: "0 0 8px" }}>Электропотребление фермы</h4>
              <FarmPowerEditor manualParams={manualParams} onChange={onManualParamsChange} rooms={rooms} />
            </div>
          </div>
        )}
      </Collapsible>

      <Collapsible title="Схемы для клиента" subtitle="трубы, стеллажи, помещения…" defaultOpen={false}>
        <ClientSchemesEditor
          manualParams={manualParams}
          onChange={onManualParamsChange}
          projectId={project.id}
        />
      </Collapsible>

      <Collapsible title="Корзина расходников" defaultOpen={!!manualParams?.consumablesCartUrl}>
        <p className="muted" style={{ fontSize: 12, margin: "0 0 10px" }}>
          Ссылка на собранную корзину расходных материалов (из мастера «Новый проект»).
        </p>
        <input
          type="url"
          className="spec-cell-input"
          placeholder="https://…"
          value={manualParams?.consumablesCartUrl || ""}
          onChange={(e) =>
            onManualParamsChange({ ...(manualParams || {}), consumablesCartUrl: e.target.value })
          }
        />
      </Collapsible>
      </div>

      <div
        className={workspaceView === "spec" ? undefined : "pw-pane--inactive"}
        data-workspace-pane="spec-table"
        aria-hidden={workspaceView !== "spec"}
        hidden={workspaceView !== "spec"}
      >
      <div className="spec-table-controls">
      <SpecQuickFilters
        items={project.items || []}
        materials={materials}
        publishCheck={publishCheck}
        quickFilters={quickFilters}
        onQuickFilterChange={onQuickFilterChange}
        selectedItemIds={selectedItemIds}
        onSelectItems={(ids) => {
          const next = buildModuleSelectionFromIds(project.items || [], ids);
          setModuleSelected(next);
        }}
        onBulkShowClient={onBulkShowClient}
        onBulkHideClient={onBulkHideClient}
        onBulkRefreshPrice={onBulkRefreshPrice}
        onClearSelection={() => setModuleSelected({})}
      />
      {!clientPreview && (
        <div className="spec-columns" role="group" aria-label="Набор колонок спецификации">
          <span className="spec-columns__label muted">Колонки</span>
          {Object.entries(SPECIFICATION_COLUMN_PRESETS).map(([id, preset]) => (
            <button
              key={id}
              type="button"
              className={`btn btn-sm${columnPreset === id ? " btn-primary" : ""}`}
              aria-pressed={columnPreset === id}
              onClick={() => setColumnPreset(id)}
            >
              {preset.label}
            </button>
          ))}
        </div>
      )}
      </div>
      </div>
      </>
      )}

      <div
        className={workspaceView === "spec" ? undefined : "pw-pane--inactive"}
        data-workspace-pane="spec-sections"
        aria-hidden={workspaceView !== "spec"}
        hidden={workspaceView !== "spec"}
      >
      {groups.map(([module, items]) => {
        const moduleFilter = moduleFilters[module] || "";
        const modSelected = moduleSelected[module] || new Set();
        const visibleItems = items.filter((it) => passesFilter(it, moduleFilter));
        const selectAllVisible = () => {
          setModuleSelected((s) => ({
            ...s,
            [module]: new Set(visibleItems.map((it) => it.id)),
          }));
        };
        if (!visibleItems.length) return null;
        const modSum = visibleItems.filter(lineContributesToSum).reduce((s, i) => s + lineGross(i), 0);
        const specColSpan = clientPreview
          ? (hasFarmItems ? 12 : 11)
          : (hasFarmItems ? 23 : 22);
        const isStellage = isStellageModuleTitle(module, modules);
        const lineGroups = isStellage ? stellageGroups : FARM_LINE_GROUPS;
        const editItem = readOnly ? () => Promise.resolve() : patchItem;
        const renderItemRow = (it) => {
          const catalogMaterial = materials.find((material) => material.id === it.materialId);
          const catalogPrice = Number(catalogMaterial?.basePrice) || 0;
          const catalogLink = catalogMaterial?.link || "";
          const catalogLinkAlt = catalogMaterial?.linkAlt || "";
          const priceChanged = Boolean(catalogMaterial) && Number(it.price || 0) !== catalogPrice;
          const linkChanged = Boolean(catalogMaterial) && (it.link || "") !== catalogLink;
          const linkAltChanged = Boolean(catalogMaterial) && (it.linkAlt || "") !== catalogLinkAlt;
          const frameBomSourceLabel = clientPreview ? "" : resolveAdminItemSourceLabel(it);
          const commentsOpen = commentExpandId === it.id;
          const hasComments = itemHasAdminComments(it);
          return (
            <React.Fragment key={it.id}>
                  <tr
                    id={`spec-item-${it.id}`}
                    className={((it.includedInProject === false ? "row-hidden " : "") + (highlightItemId === it.id ? "spec-row--highlight " : "") + (inspectedItemId === it.id ? "spec-row--inspected" : ""))}
                  >
                    {!clientPreview && (
                    <td data-spec-column="select" hidden={!specificationPresetHasColumn(columnPreset, "select")} className="spec-select-cell" style={{ width: 36 }}>
                      <input
                        type="checkbox"
                        checked={modSelected.has(it.id)}
                        onChange={(e) => {
                          setModuleSelected((s) => {
                            const next = new Set(s[module] || []);
                            if (e.target.checked) next.add(it.id);
                            else next.delete(it.id);
                            return { ...s, [module]: next };
                          });
                        }}
                      />
                    </td>
                    )}
                    <td data-spec-column="photo" hidden={!specificationPresetHasColumn(columnPreset, "photo")} className="spec-photo">
                      {photoSrc(it.imageUrl || it.photoUrl) ? (
                        <AuthMediaImg
                          src={photoSrc(it.imageUrl || it.photoUrl)}
                          alt=""
                          className="thumb-img"
                        />
                      ) : (
                        <div className="thumb" style={{ fontSize: 28 }}>
                          {(it.name || "?").trim().charAt(0).toUpperCase()}
                        </div>
                      )}
                    </td>
                    <td data-spec-column="name" hidden={!specificationPresetHasColumn(columnPreset, "name")} className="spec-name-cell" style={{ minWidth: 200 }}>
                      {readOnly ? (
                        <div>
                          <strong className="spec-name-text" title={it.name || ""}>{it.name}</strong>
                          {resolveEffectiveSpecComment(it) && (
                            <div className="spec-name-meta muted">{resolveEffectiveSpecComment(it)}</div>
                          )}
                        </div>
                      ) : (
                        <>
                      <input
                        className="input-inline spec-name-input"
                        value={it.name}
                        title={it.name || ""}
                        onChange={(e) => editItem(it.id, { name: e.target.value, ...(it.materialId ? { nameOverridden: true } : {}) })}
                      />
                      {it.comment && !hasStructuredSpecEditor(it.name) && (
                        <div className="spec-name-meta muted">{it.comment}</div>
                      )}
                      {it.source === "planner" && (
                        <div className="chip" style={{ fontSize: 10, marginTop: 4 }}>
                          из плана · {it.sourceType || "object"}
                        </div>
                      )}
                      {frameBomSourceLabel && (
                        <div className="chip chip--neutral" style={{ fontSize: 10, marginTop: 4 }}>
                          {frameBomSourceLabel}
                        </div>
                      )}
                      {hasStructuredSpecEditor(it.name) && (
                        <StructuredSpecEditor
                          compact
                          name={it.name}
                          values={it}
                          onChange={(patch) => editItem(it.id, patch)}
                        />
                      )}
                        </>
                      )}
                    </td>
                    <td data-spec-column="unit" hidden={!specificationPresetHasColumn(columnPreset, "unit")} style={{ width: 70 }}>
                      {readOnly ? (
                        <span>{it.unit}</span>
                      ) : (
                      <input className="input-inline" value={it.unit} onChange={(e) => editItem(it.id, { unit: e.target.value })} />
                      )}
                    </td>
                    <td data-spec-column="qty" hidden={!specificationPresetHasColumn(columnPreset, "qty")} className="right spec-qty-cell">
                      {readOnly ? (
                        <span className="num">{it.qty}</span>
                      ) : (
                      <input
                        className="input-inline num spec-qty-input"
                        type="number"
                        value={it.qty}
                        onChange={(e) => editItem(it.id, { qty: Number(e.target.value) || 0 })}
                      />
                      )}
                    </td>
                    <td data-spec-column="price" hidden={!specificationPresetHasColumn(columnPreset, "price")} className="right" style={{ width: 100 }}>
                      {readOnly ? (
                        <span className="num">{it.price}</span>
                      ) : (
                        <div style={{ display: "grid", gap: 3 }}>
                          <input
                            className="input-inline num"
                            style={{ textAlign: "right" }}
                            type="number"
                            value={it.price}
                            onChange={(e) => editItem(it.id, { price: Number(e.target.value) || 0, ...(it.materialId ? { priceOverridden: true } : {}) })}
                          />
                          {priceChanged && (
                            <button
                              type="button"
                              className="btn btn-xs btn-ghost"
                              title={`Вернуть цену из базы: ${catalogPrice}`}
                              onClick={() => editItem(it.id, { price: catalogPrice, priceOverridden: false })}
                            >
                              ↺ база
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                    <td
                      data-spec-column="specComment"
                      hidden={!specificationPresetHasColumn(columnPreset, "specComment")}
                      className="spec-spec-comment-cell"
                      style={{ minWidth: 180, maxWidth: 260 }}
                    >
                      {readOnly ? (
                        <span style={{ fontSize: 12, whiteSpace: "pre-wrap" }}>
                          {String(it.specComment || "").trim() || "—"}
                        </span>
                      ) : (
                        <label className="spec-spec-comment-field" title="Если заполнить — заменит комментарий из базы материалов только в этой спецификации.">
                          <textarea
                            className="input-inline"
                            rows={2}
                            value={it.specComment || ""}
                            placeholder={specCommentPlaceholder(it)}
                            aria-label="Комментарий к позиции"
                            onChange={(e) => editItem(it.id, { specComment: e.target.value })}
                          />
                        </label>
                      )}
                    </td>
                    <td data-spec-column="vat" hidden={!specificationPresetHasColumn(columnPreset, "vat")} style={{ width: 56 }}>
                      {readOnly ? (
                        <span className="num">{it.vatRate || 0}%</span>
                      ) : (
                      <select
                        className="input-inline"
                        value={it.vatRate || 0}
                        onChange={(e) => editItem(it.id, { vatRate: Number(e.target.value) })}
                      >
                        {VAT_RATES.map((r) => (
                          <option key={r} value={r}>
                            {r}%
                          </option>
                        ))}
                      </select>
                      )}
                    </td>
                    <td data-spec-column="supplier" hidden={!specificationPresetHasColumn(columnPreset, "supplier")} style={{ width: 100 }}>
                      {readOnly || it.materialId ? (
                        <span
                          className={`spec-supplier${it.materialId ? " spec-supplier--catalog" : ""}`}
                          title={it.supplier ? `${it.supplier}${it.materialId ? " · поставщик из базы материалов" : ""}` : (it.materialId ? "Поставщик закреплён в базе материалов" : undefined)}
                        >
                          {it.supplier || "—"}
                        </span>
                      ) : (
                      <input
                        className="input-inline spec-supplier-input"
                        value={it.supplier || ""}
                        placeholder="поставщик"
                        title={it.supplier || ""}
                        onChange={(e) => editItem(it.id, { supplier: e.target.value })}
                      />
                      )}
                    </td>
                    {hasFarmItems && (
                      <td data-spec-column="room" hidden={!specificationPresetHasColumn(columnPreset, "room")} style={{ width: 130 }}>
                        {isFarmGeneralItem(project, it) ? (
                          <select
                            className="input-inline"
                            value={it.roomId || ""}
                            onChange={(e) => editItem(it.id, { roomId: e.target.value })}
                          >
                            <option value="">—</option>
                            {rooms.map((r) => (
                              <option key={r.id} value={r.id}>{roomLabel(rooms, r.id) || r.name}</option>
                            ))}
                          </select>
                        ) : (
                          <span className="muted" style={{ fontSize: 12 }}>—</span>
                        )}
                      </td>
                    )}
                    <td data-spec-column="sum" hidden={!specificationPresetHasColumn(columnPreset, "sum")} className="right num" style={{ width: 100, fontWeight: 600 }}>
                      {lineContributesToSum(it) ? money(lineGross(it), project.currency) : "—"}
                    </td>
                    <td data-spec-column="links" hidden={!specificationPresetHasColumn(columnPreset, "links")} style={{ minWidth: 170, maxWidth: 240 }}>
                      {readOnly ? (
                        <span className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                          {it.link && <a href={it.link} target="_blank" rel="noreferrer">основная ↗</a>}
                          {it.linkAlt && <a href={it.linkAlt} target="_blank" rel="noreferrer">доп. ↗</a>}
                          {!it.link && !it.linkAlt && <span className="muted">—</span>}
                        </span>
                      ) : (
                        <div style={{ display: "grid", gap: 4 }}>
                          <div className="row" style={{ gap: 4 }}>
                            <input
                              className="input-inline"
                              value={it.link || ""}
                              placeholder="Основная ссылка"
                              onChange={(e) => editItem(it.id, { link: e.target.value })}
                            />
                            {it.link && <a href={it.link} target="_blank" rel="noreferrer" title="Открыть">↗</a>}
                            {linkChanged && (
                              <button type="button" className="btn btn-xs btn-ghost" title="Вернуть основную ссылку из базы" onClick={() => editItem(it.id, { link: catalogLink })}>↺</button>
                            )}
                          </div>
                          <div className="row" style={{ gap: 4 }}>
                            <input
                              className="input-inline"
                              value={it.linkAlt || ""}
                              placeholder="Дополнительная ссылка"
                              onChange={(e) => editItem(it.id, { linkAlt: e.target.value })}
                            />
                            {it.linkAlt && <a href={it.linkAlt} target="_blank" rel="noreferrer" title="Открыть">↗</a>}
                            {linkAltChanged && (
                              <button type="button" className="btn btn-xs btn-ghost" title="Вернуть дополнительную ссылку из базы" onClick={() => editItem(it.id, { linkAlt: catalogLinkAlt })}>↺</button>
                            )}
                          </div>
                        </div>
                      )}
                    </td>
                    <td data-spec-column="purchaseStatus" hidden={!specificationPresetHasColumn(columnPreset, "purchaseStatus")} style={{ minWidth: 120, maxWidth: 150 }}>
                      {readOnly || clientPreview ? (
                        <StatusChip status={it.status || "not_bought"} statuses={PURCHASE_STATUSES} />
                      ) : (
                        <select
                          className="input-inline"
                          value={it.status || "not_bought"}
                          onChange={(e) =>
                            editItem(it.id, { status: e.target.value, purchaseStatus: e.target.value })
                          }
                        >
                          {PURCHASE_STATUSES.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.label}
                            </option>
                          ))}
                        </select>
                      )}
                      {(it.status === "need_help" ||
                        it.status === "not_fit" ||
                        it.status === "replacement_check") && (
                        <div style={{ marginTop: 4 }}>
                          <StatusChip status={it.status} statuses={PURCHASE_STATUSES} />
                        </div>
                      )}
                    </td>
                    {!clientPreview && (
                    <td data-spec-column="comments" hidden={!specificationPresetHasColumn(columnPreset, "comments")} className="spec-comment-cell">
                      <button
                        type="button"
                        className={`spec-comment-toggle${hasComments ? " has-notes" : ""}${commentsOpen ? " is-open" : ""}`}
                        title={hasComments ? "Комментарии (есть текст)" : "Комментарии"}
                        aria-expanded={commentsOpen}
                        aria-label="Комментарии к позиции"
                        onClick={() => setCommentExpandId(commentsOpen ? null : it.id)}
                      >
                        💬
                        {hasComments && (
                          <span className="spec-comment-toggle__dots" aria-hidden>
                            {itemHasClientNote(it) ? <span className="dot dot--client" /> : null}
                            {itemHasInternalNote(it) ? <span className="dot dot--internal" /> : null}
                          </span>
                        )}
                      </button>
                    </td>
                    )}
                    <td data-spec-column="clientComment" hidden={!specificationPresetHasColumn(columnPreset, "clientComment")} style={{ minWidth: 100, maxWidth: 160, fontSize: 12 }}>
                      {it.clientComment ? (
                        <span className="chip chip--amber" style={{ whiteSpace: "normal", textAlign: "left" }}>
                          {it.clientComment}
                        </span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    {!clientPreview && (
                    <>
                    <td data-spec-column="deliveryDays" hidden={!specificationPresetHasColumn(columnPreset, "deliveryDays")} style={{ width: 56 }}>
                      <input
                        className="input-inline num"
                        type="number"
                        min={0}
                        placeholder="—"
                        value={it.deliveryDays || ""}
                        onChange={(e) => editItem(it.id, { deliveryDays: Number(e.target.value) || 0 })}
                      />
                    </td>
                    <td data-spec-column="group" hidden={!specificationPresetHasColumn(columnPreset, "group")} style={{ width: 100 }}>
                      <select
                        className="input-inline"
                        value={it.subcategory || ""}
                        onChange={(e) => editItem(it.id, { subcategory: e.target.value })}
                      >
                        <option value="">—</option>
                        {lineGroups.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td data-spec-column="type" hidden={!specificationPresetHasColumn(columnPreset, "type")} style={{ width: 100 }}>
                      <select
                        className="input-inline"
                        value={it.itemType || "material"}
                        onChange={(e) => editItem(it.id, { itemType: e.target.value })}
                      >
                        {PROJECT_LINE_TYPES.map((t) => (
                          <option key={t} value={t}>
                            {PROJECT_LINE_TYPE_LABELS[t]}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td data-spec-column="included" hidden={!specificationPresetHasColumn(columnPreset, "included")} style={{ width: 60, textAlign: "center" }} title="Включена в проект и сумму">
                      <input
                        type="checkbox"
                        checked={it.includedInProject !== false}
                        onChange={(e) =>
                          editItem(it.id, {
                            includedInProject: e.target.checked,
                            enabled: e.target.checked,
                            ...(e.target.checked
                              ? { visibleToClient: true, visible: true, approved: true }
                              : {}),
                          })
                        }
                      />
                    </td>
                    <td data-spec-column="clientVisibility" hidden={!specificationPresetHasColumn(columnPreset, "clientVisibility") && !specificationPresetHasColumn(columnPreset, "hidden")} style={{ width: 60, textAlign: "center" }} title="Скрыто от клиента">
                      <input
                        type="checkbox"
                        checked={it.includedInProject !== false && !lineVisibleToClient(it, materials.find((m) => m.id === it.materialId))}
                        disabled={it.includedInProject === false}
                        onChange={(e) =>
                          editItem(it.id, {
                            visibleToClient: !e.target.checked,
                            visible: !e.target.checked,
                            approved: !e.target.checked,
                          })
                        }
                      />
                    </td>
                    <td data-spec-column="catalog" hidden={!specificationPresetHasColumn(columnPreset, "catalog")} style={{ width: 44 }}>
                      {it.materialId ? (
                        <details className="refresh-from-base">
                          <summary className="btn btn-ghost btn-sm" title="Обновить из базы материалов">
                            ↻ база
                          </summary>
                          <div className="refresh-from-base-menu">
                            {REFRESH_ACTIONS.map(([field, label]) => (
                              <button
                                key={field}
                                type="button"
                                className="btn btn-ghost btn-sm"
                                onClick={() =>
                                  refreshFromBase([it.id], field === "all" ? ["all"] : [field])
                                }
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                        </details>
                      ) : (
                        <span className="muted" style={{ fontSize: 11 }}>—</span>
                      )}
                    </td>
                    <td data-spec-column="delete" hidden={!specificationPresetHasColumn(columnPreset, "delete")} style={{ width: 36 }}>
                      <button
                        className="btn btn-ghost btn-sm"
                        title="Удалить"
                        onClick={async () => {
                          if (
                            await confirm({
                              title: "Удалить позицию?",
                              message: it.name,
                              confirmLabel: "Удалить",
                            })
                          )
                            actions.itemDelete(project.id, it.id);
                        }}
                      >
                        ✕
                      </button>
                    </td>
                    <td data-spec-column="details" className="spec-details-cell">
                      <span tabIndex={-1} aria-expanded={inspectedItemId === it.id} ref={(node) => node ? inspectorTriggerRefs.current.set(it.id, node) : inspectorTriggerRefs.current.delete(it.id)}>
                      <SpecificationRowMenu
                        item={it}
                        material={materials.find((row) => row.id === it.materialId) || null}
                        sectionOptions={sectionNames}
                        onDetails={() => setInspectedItemId(it.id)}
                        onRefresh={() => refreshFromBase([it.id], ["all"])}
                        onResetName={() => resetItemNameFromBase(it)}
                        onReplaceMaterial={isFrameBomLine(it) ? undefined : () => setReplaceMaterialItemId(it.id)}
                        onDuplicate={() => addProjectItem({ ...it })}
                        onMove={(target) => patchItem(it.id, { module: target, section: target })}
                        onDelete={async () => {
                          if (await confirm({ title: "Удалить позицию?", message: it.name, confirmLabel: "Удалить" })) actions.itemDelete(project.id, it.id);
                        }}
                      />
                      {it.nameOverridden && <div className="chip chip--neutral spec-name-override" title="Название изменено вручную в этом проекте">Изменено в проекте</div>}
                      </span>
                    </td>
                    </>
                    )}
                  </tr>
                  {!clientPreview && commentsOpen && (
                    <tr className="spec-comment-expand-row">
                      <td colSpan={specColSpan}>
                        <div className="spec-comment-expand">
                          <label className="spec-comment-field">
                            <span>Комментарий к позиции</span>
                            <textarea
                              rows={2}
                              value={it.specComment || ""}
                              placeholder={specCommentPlaceholder(it)}
                              title="Если заполнить — заменит комментарий из базы материалов только в этой спецификации."
                              onChange={(e) => editItem(it.id, { specComment: e.target.value })}
                            />
                            <span className="muted" style={{ fontSize: 11 }}>
                              Если заполнить — заменит комментарий из базы материалов только в этой спецификации.
                            </span>
                          </label>
                          <label className="spec-comment-field">
                            <span>Комментарий клиенту</span>
                            <textarea
                              rows={2}
                              value={it.clientNote || ""}
                              placeholder="Видно клиенту и в клиентских PDF/Excel"
                              onChange={(e) => editItem(it.id, { clientNote: e.target.value })}
                            />
                          </label>
                          <label className="spec-comment-field">
                            <span>Внутренний комментарий</span>
                            <textarea
                              rows={2}
                              value={it.internalNote || ""}
                              placeholder="Только в админке"
                              onChange={(e) => editItem(it.id, { internalNote: e.target.value })}
                            />
                          </label>
                          {!it.materialId && (
                            <div className="spec-comment-field" style={{ display: "grid", gap: 8 }}>
                              <span>Английская версия (необязательно, для EN-публикации)</span>
                              <input
                                className="input"
                                value={it.nameEn || ""}
                                placeholder="English name"
                                onChange={(e) => editItem(it.id, { nameEn: e.target.value })}
                              />
                              <textarea
                                rows={2}
                                value={it.descriptionEn || ""}
                                placeholder="English description"
                                onChange={(e) => editItem(it.id, { descriptionEn: e.target.value })}
                              />
                              <input
                                className="input"
                                value={it.unitEn || ""}
                                placeholder="English unit"
                                onChange={(e) => editItem(it.id, { unitEn: e.target.value })}
                              />
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}
            </React.Fragment>
          );
        };
        const bodyRows = isStellageModuleTitle(module, modules)
          ? groupItemsByComposition(visibleItems, materials, stellageGroups).flatMap(([gId, gItems]) => [
              gId !== "other" ? (
                <tr key={`${module}-g-${gId}`}>
                  <td colSpan={specColSpan} className="spec-group-head">
                    {compositionGroupLabel(gId, stellageGroups)}
                  </td>
                </tr>
              ) : null,
              ...gItems.map(renderItemRow),
            ]).filter(Boolean)
          : visibleItems.map(renderItemRow);
        const longModuleList = bodyRows.length >= 36;
        return (
        <Collapsible
          key={module}
          title={module}
          subtitle={`${visibleItems.length} поз. · ${money(modSum, project.currency)}`}
          defaultOpen={groups.length <= 4}
          actions={
            !clientPreview ? (
            <span className="row" style={{ gap: 6 }}>
            <button className="btn btn-sm btn-ghost" onClick={() => setSaveTplModule(module)}>
              Сохранить как шаблон
            </button>
            <button className="btn btn-sm btn-ghost" onClick={() => openAddItem(module)}>
              ＋ позиция
            </button>
            </span>
            ) : null
          }
        >
          {!clientPreview && (
          <SpecSectionToolbar
            mode="project"
            filterId={moduleFilter}
            onFilterChange={(id) => setModuleFilters((s) => ({ ...s, [module]: id }))}
            selectedCount={modSelected.size}
            visibleCount={visibleItems.length}
            onSelectAll={selectAllVisible}
            onClearSelection={() => setModuleSelected((s) => ({ ...s, [module]: new Set() }))}
            onBulkPatch={(patch) => bulkPatchModule(module, patch)}
            sectionOptions={sectionNames}
            suppliers={suppliers}
            purchaseStatuses={PURCHASE_STATUSES}
            responsibleOptions={RESPONSIBLE_OPTIONS}
          />
          )}
          <div
            ref={(el) => {
              moduleScrollRefs.current[module] = el;
            }}
            className="card spec-module-table-scroll"
            style={{
              overflowX: "auto",
              ...(longModuleList
                ? { maxHeight: "min(72vh, 820px)", overflowY: "auto", WebkitOverflowScrolling: "touch" }
                : {}),
            }}
          >
            <table className="spec" data-preset={columnPreset}>
              <thead className="virtual-table-head">
                <tr>
                  {!clientPreview && <th data-spec-column="select" hidden={!specificationPresetHasColumn(columnPreset, "select")} style={{ width: 36 }} aria-label="Выбор" />}
                  <th data-spec-column="photo" hidden={!specificationPresetHasColumn(columnPreset, "photo")} style={{ width: 48 }}>Фото</th>
                  <th data-spec-column="name" hidden={!specificationPresetHasColumn(columnPreset, "name")}>Наименование</th>
                  <th data-spec-column="unit" hidden={!specificationPresetHasColumn(columnPreset, "unit")}>Ед</th>
                  <th data-spec-column="qty" hidden={!specificationPresetHasColumn(columnPreset, "qty")} className="right spec-qty-cell">Кол-во</th>
                  <th data-spec-column="price" hidden={!specificationPresetHasColumn(columnPreset, "price")} className="right">Цена</th>
                  <th
                    data-spec-column="specComment"
                    hidden={!specificationPresetHasColumn(columnPreset, "specComment")}
                    title="Если заполнить — заменит комментарий из базы материалов только в этой спецификации."
                  >
                    Комментарий к позиции
                  </th>
                  <th data-spec-column="vat" hidden={!specificationPresetHasColumn(columnPreset, "vat")}>НДС</th>
                  <th data-spec-column="supplier" hidden={!specificationPresetHasColumn(columnPreset, "supplier")}>Поставщик</th>
                  {hasFarmItems && <th data-spec-column="room" hidden={!specificationPresetHasColumn(columnPreset, "room")} style={{ width: 130 }}>Комната</th>}
                  <th data-spec-column="sum" hidden={!specificationPresetHasColumn(columnPreset, "sum")} className="right">Сумма</th>
                  <th data-spec-column="links" hidden={!specificationPresetHasColumn(columnPreset, "links")}>Ссылка</th>
                  <th data-spec-column="purchaseStatus" hidden={!specificationPresetHasColumn(columnPreset, "purchaseStatus")} style={{ width: 130 }}>Статус закупки</th>
                  {!clientPreview && <th data-spec-column="comments" hidden={!specificationPresetHasColumn(columnPreset, "comments")} className="spec-comment-cell" title="Комментарии к позиции">💬</th>}
                  <th data-spec-column="clientComment" hidden={!specificationPresetHasColumn(columnPreset, "clientComment")} title="Комментарий клиента">Клиент</th>
                  {!clientPreview && (
                    <>
                  <th data-spec-column="deliveryDays" hidden={!specificationPresetHasColumn(columnPreset, "deliveryDays")} title="Срок поставки, дней">Дней</th>
                  <th data-spec-column="group" hidden={!specificationPresetHasColumn(columnPreset, "group")}>Группа</th>
                  <th data-spec-column="type" hidden={!specificationPresetHasColumn(columnPreset, "type")}>Тип</th>
                  <th data-spec-column="included" hidden={!specificationPresetHasColumn(columnPreset, "included")} title="В проекте">В проекте</th>
                  <th data-spec-column="clientVisibility" hidden={!specificationPresetHasColumn(columnPreset, "clientVisibility") && !specificationPresetHasColumn(columnPreset, "hidden")} title="Скрыто от клиента">Скрыто</th>
                  <th data-spec-column="catalog" hidden={!specificationPresetHasColumn(columnPreset, "catalog")} title="Обновить снимок из базы">База</th>
                  <th data-spec-column="delete" hidden={!specificationPresetHasColumn(columnPreset, "delete")}></th>
                    </>
                  )}
                  {!clientPreview && <th data-spec-column="details" className="spec-details-cell">Подробнее</th>}
                </tr>
              </thead>
              <tbody>{bodyRows}</tbody>
            </table>
          </div>
        </Collapsible>
      );
      })}
      {!clientPreview && inspectedItem && (
        <SpecificationItemInspector
          item={inspectedItem}
          project={project}
          materials={materials}
          rooms={rooms}
          lineGroups={isStellageModuleTitle(inspectedItem.module, modules) ? stellageGroups : FARM_LINE_GROUPS}
          sectionOptions={sectionNames}
          onPatch={patchItem}
          onClose={closeInspector}
          onRefreshFromBase={(itemId) => refreshFromBase([itemId], ["all"])}
          onDuplicate={(item) => addProjectItem({ ...item })}
          onMove={(item, target) => patchItem(item.id, { module: target, section: target })}
          onDelete={async (item) => {
            const ok = await confirm({ title: "Удалить позицию?", message: item.name, confirmLabel: "Удалить" });
            if (ok) actions.itemDelete(project.id, item.id);
          }}
        />
      )}
      </div>
    </div>
  );
}

/* ---------------- Общий список ---------------- */
function MergedTab({ project }) {
  const rows = useMemo(() => mergedPurchaseList(project), [project.items]);
  const mergedScrollRef = useRef(null);
  const exportMerged = async () => {
    const { downloadXlsx } = await import("../../lib/exportXlsx.js");
    const { roundMoney } = await import("../../../shared/moneyCalc.js");
    downloadXlsx(
      `${project.name}_общий_список`,
      rows.map((r) => ({
        Наименование: r.name,
        Ед: r.unit,
        Кол: r.qty,
        Цена: r.price,
        Сумма: roundMoney(r.sumVat ?? r.sum),
        Источники: r.sources.map((s) => `${s.module}: ${num(s.qty)}`).join("; "),
        _link: r.link || "",
      }))
    );
  };

  if (!rows.length) return <Empty title="Нет утверждённых позиций" hint="Утверди позиции — они попадут в общий список." />;

  return (
    <div style={{ marginTop: 16 }}>
      <div className="toolbar">
        <span className="muted">{rows.length} уникальных позиций · одинаковые объединены</span>
        <button className="btn btn-sm" style={{ marginLeft: "auto" }} onClick={exportMerged}>Excel ↓</button>
      </div>
      <div
        ref={mergedScrollRef}
        className="card"
        style={
          rows.length >= 48
            ? { overflowX: "auto", maxHeight: "min(70vh, 720px)", overflowY: "auto" }
            : { overflowX: "auto" }
        }
      >
        <table className="spec">
          <thead className="virtual-table-head">
            <tr>
              <th>Наименование</th>
              <th>Ед</th>
              <th className="right">Всего</th>
              <th className="right">Сумма</th>
              <th>Откуда</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td>
                  {r.name} <span className="tag-cat">{r.category}</span>
                </td>
                <td>{r.unit}</td>
                <td className="right num" style={{ fontWeight: 600 }}>
                  {num(r.qty)}
                </td>
                <td className="right num">{money(r.sum, project.currency)}</td>
                <td className="muted" style={{ fontSize: 12 }}>
                  {r.sources.map((s) => `${s.module} (${num(s.qty)})`).join(" · ")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ---------------- Списки специалистов ---------------- */
function SpecialistTab({ project }) {
  const merged = useMemo(() => mergedPurchaseList(project), [project.items]);
  const bySpecialist = useMemo(() => {
    const map = new Map();
    for (const r of merged) {
      const sp = SPECIALIST_MAP[r.category] || "Клиент";
      if (!map.has(sp)) map.set(sp, []);
      map.get(sp).push(r);
    }
    return [...map.entries()];
  }, [merged]);

  if (!merged.length) return <Empty title="Нет утверждённых позиций" />;

  return (
    <div style={{ marginTop: 16 }}>
      {bySpecialist.map(([sp, rows]) => (
        <section key={sp}>
          <div className="section-head">
            <div className="spine" />
            <h3>{sp}</h3>
            <span className="count">{rows.length} позиц.</span>
          </div>
          <div className="card" style={{ overflowX: "auto" }}>
            <table className="spec">
              <thead>
                <tr>
                  <th>Наименование</th>
                  <th>Ед</th>
                  <th className="right">Всего</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td>{r.name}</td>
                    <td>{r.unit}</td>
                    <td className="right num">{num(r.qty)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </div>
  );
}

import React, { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { useStore } from "../../store/StoreContext.jsx";
import { projectTotals, money } from "../../store/helpers.js";
import { PURCHASE_STATUSES } from "../../data/modules.js";
import { clientVisibleItems, clientPurchaseItems } from "../../lib/itemHelpers.js";
import { Progress, Empty, Modal } from "../../components/ui.jsx";
import PageSkeleton from "../../components/PageSkeleton.jsx";
import { setClientScope } from "../../components/ClientGuard.jsx";
import { photoSrc } from "../../lib/api.js";
import { clientTabDefs, heroEyebrow, legacyTabToPurchaseMode } from "../../lib/clientBrandConfig.js";
import { printPDF } from "../../lib/exportDownload.js";
import { ClientSchemesViewer, ClientRackImagesViewer } from "../../components/ClientSchemesEditor.jsx";
import ClientOverviewPanel from "../../components/client/ClientOverviewPanel.jsx";
import ClientPurchasePanel from "../../components/client/ClientPurchasePanel.jsx";
import { isClosedPurchaseStatus } from "../../lib/itemHelpers.js";
import { applyClientSectionsFromSettings } from "../../lib/clientSectionsConfig.js";
import ClientPurchaseGuide from "../../components/client/ClientPurchaseGuide.jsx";
import ClientPurchaseViewToggles from "../../components/client/ClientPurchaseViewToggles.jsx";
import ClientPdfExportModal from "../../components/client/ClientPdfExportModal.jsx";
import ClientReplacementModal from "../../components/client/ClientReplacementModal.jsx";
import {
  getClientCompactMode,
  getClientPurchaseLayout,
  setClientCompactMode,
  setClientPurchaseLayout,
} from "../../lib/clientPurchaseView.js";
import { mergedPurchaseRows } from "../../store/helpers.js";
import { STELLAGE_GROUPS } from "../../../shared/stellageComposition.js";
import { clientPurchaseDashboard } from "../../../shared/clientPurchaseStats.js";
import { groupClientFrameDocuments } from "../../../shared/frameDrawingTargets.js";
import { api } from "../../lib/api.js";
import {
  classifyClientProjectLoadError,
  CLIENT_LOAD_ERROR,
} from "../../../shared/clientProjectLoadState.js";
import {
  clientProjectLoadMessageI18n,
  normalizeClientLanguage,
  t,
} from "../../../shared/clientI18n.js";

function clientPageStyle(branding) {
  const brand = branding.brandColor || "#116355";
  const accent = branding.brandAccentColor || "#7fc9a8";
  const bg = branding.brandBgColor || "#f0f7f4";
  return {
    "--client-brand": brand,
    "--client-accent": accent,
    "--client-bg": bg,
    background: `radial-gradient(ellipse 100% 60% at 50% -10%, ${accent}2e, transparent 55%), linear-gradient(180deg, ${bg} 0%, ${bg}dd 100%)`,
  };
}

export default function ClientProjectPage() {
  const { token } = useParams();
  const { state, actions } = useStore();
  const [data, setData] = useState(null);
  const [tab, setTab] = useState("overview");
  const [purchaseMode, setPurchaseMode] = useState("categories");
  const [purchaseFilter, setPurchaseFilter] = useState("todo");
  const [showBought, setShowBought] = useState(false);
  const [targetSection, setTargetSection] = useState(null);
  const purchaseStatuses = data?.purchaseStatuses || PURCHASE_STATUSES;
  const [supplierFilter, setSupplierFilter] = useState("");
  const [purchaseQuery, setPurchaseQuery] = useState("");
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);
  const [qrUrl, setQrUrl] = useState("");
  const [replacementItem, setReplacementItem] = useState(null);
  const [pdfExportOpen, setPdfExportOpen] = useState(false);
  const [purchaseLayout, setPurchaseLayoutState] = useState(() => getClientPurchaseLayout());
  const [clientCompact, setClientCompactState] = useState(() => getClientCompactMode());
  const [topbarExpanded, setTopbarExpanded] = useState(() =>
    typeof window !== "undefined" ? !window.matchMedia("(max-width: 860px)").matches : true
  );
  const [revisionConflict, setRevisionConflict] = useState(null);
  const clientLanguage = normalizeClientLanguage(data?.project?.clientLanguage);

  useEffect(() => {
    if (typeof document === "undefined") return undefined;
    const previous = document.documentElement.lang;
    document.documentElement.lang = clientLanguage;
    return () => {
      document.documentElement.lang = previous;
    };
  }, [clientLanguage]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia("(max-width: 860px)");
    const onChange = () => {
      if (mq.matches) setTopbarExpanded(false);
    };
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (token) setClientScope(decodeURIComponent(token));
  }, [token]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    import("qrcode").then(({ default: QRCode }) => {
      QRCode.toDataURL(window.location.href, { width: 200, margin: 1 }).then(setQrUrl).catch(() => {});
    });
  }, [token]);

  useEffect(() => {
    setLoading(true);
    setErr("");
    actions
      .loadClientProject(decodeURIComponent(token || ""))
      .then((fresh) => {
        applyClientSectionsFromSettings({ clientSectionsJson: fresh.branding?.clientSectionsJson });
        setData(fresh);
      })
      .catch((e) => {
        const kind = classifyClientProjectLoadError(e);
        if (kind === CLIENT_LOAD_ERROR.EXPIRED) setErr("expired");
        else if (kind === CLIENT_LOAD_ERROR.NOT_PUBLISHED) setErr("not_published");
        else if (kind === CLIENT_LOAD_ERROR.NOT_FOUND) setErr("notfound");
        else setErr("network");
      })
      .finally(() => setLoading(false));
  }, [token, actions]);

  if (loading && !data) {
    return (
      <div className="client-wrap" style={{ paddingTop: 40 }}>
        <PageSkeleton lines={2} />
      </div>
    );
  }

  if (err === "expired") {
    const msg = clientProjectLoadMessageI18n(clientLanguage, "EXPIRED");
    return (
      <div className="client-wrap" style={{ paddingTop: 60 }}>
        <Empty title={msg.title} hint={msg.hint} />
      </div>
    );
  }

  if (err === "not_published") {
    const msg = clientProjectLoadMessageI18n(clientLanguage, "NOT_PUBLISHED");
    return (
      <div className="client-wrap" style={{ paddingTop: 60 }}>
        <Empty title={msg.title} hint={msg.hint} />
      </div>
    );
  }

  if (err === "notfound" || err === "network") {
    const kind = err === "notfound" ? CLIENT_LOAD_ERROR.NOT_FOUND : CLIENT_LOAD_ERROR.NETWORK;
    const msg = clientProjectLoadMessageI18n(
      clientLanguage,
      kind === CLIENT_LOAD_ERROR.NOT_FOUND ? "NOT_FOUND" : "NETWORK",
    );
    return (
      <div className="client-wrap" style={{ paddingTop: 60 }}>
        <Empty title={msg.title} hint={msg.hint} />
      </div>
    );
  }

  if (err)
    return (
      <div className="client-wrap" style={{ paddingTop: 60 }}>
        <Empty title={t(clientLanguage, "client.error.loadFailed.title")} hint={t(clientLanguage, "client.error.loadFailed.hint")} />
      </div>
    );

  if (!data)
    return (
      <div className="client-wrap" style={{ paddingTop: 60 }}>
        <div className="muted">{t(clientLanguage, "client.common.loading")}</div>
      </div>
    );

  const project = data.project;
  const branding = data.branding || {};
  const documents = data.documents || [];
  const activity = data.activity || [];
  const versionInfo = data.versionInfo;
  const visibleItems = clientVisibleItems(project);
  const totals = projectTotals(project);
  const suppliers = [...new Set(visibleItems.map((i) => i.supplier).filter(Boolean))].sort();
  const filteredCount = supplierFilter
    ? visibleItems.filter((i) => i.supplier === supplierFilter).length
    : visibleItems.length;

  const brandStyle = clientPageStyle(branding);

  const filterSupplier = (list) =>
    supplierFilter ? list.filter((i) => i.supplier === supplierFilter) : list;


  const purchaseItems = clientPurchaseItems({ items: visibleItems });
  const purchaseDash = clientPurchaseDashboard(purchaseItems);
  const hasPurchase = visibleItems.length > 0;
  const clientTabs = clientTabDefs(branding, clientLanguage);
  const activeTab = clientTabs.some(([k]) => k === tab) ? tab : clientTabs[0]?.[0] || "overview";
  const stellageGroups = data.catalog?.stellageGroups?.length
    ? data.catalog.stellageGroups
    : state.reference?.stellageGroups?.length
      ? state.reference.stellageGroups
      : STELLAGE_GROUPS;
  const delta = versionInfo?.summary?.delta;

  const openPurchase = (mode = "categories") => {
    const m = mode === "all" ? "categories" : mode === "ordered" ? "closed" : mode;
    setPurchaseMode(m);
    if (m === "closed") setShowBought(true);
    setTab("purchase");
  };

  // Клик по разделу в «Обзоре» → «Купить сейчас», режим «По разделам», раскрыть и проскроллить раздел
  const openPurchaseSection = (sectionId) => {
    setPurchaseMode("categories");
    setTargetSection(sectionId || null);
    setTab("purchase");
  };

  // Смена режима закупки: для «Заказано/Куплено» автоматически показываем закрытые позиции
  const handlePurchaseModeChange = (m) => {
    setPurchaseMode(m);
    if (m === "closed") setShowBought(true);
    setTargetSection(null);
  };

  const mapLegacyTab = (nextTab) => {
    if (nextTab === "merged") {
      setPurchaseMode("categories");
      setTab("purchase");
      return;
    }
    const legacy = ["categories", "modules", "plumber", "electric", "installer", "climate", "consumables", "install", "cooling"];
    if (legacy.includes(nextTab)) {
      setPurchaseMode(legacyTabToPurchaseMode(nextTab));
      setTab("purchase");
      return;
    }
    setTab(nextTab);
  };

  const reloadClientProject = async () => {
    const fresh = await actions.loadClientProject(decodeURIComponent(token || ""));
    applyClientSectionsFromSettings({ clientSectionsJson: fresh.branding?.clientSectionsJson });
    setData(fresh);
    setRevisionConflict(null);
    return fresh;
  };

  const handleClientWriteError = (error) => {
    if (error?.code === "PROJECT_REVISION_CONFLICT") {
      setRevisionConflict({
        expectedRevision: error.expectedRevision,
        currentRevision: error.currentRevision,
        projectId: error.projectId,
      });
      return true;
    }
    return false;
  };

  const patch = async (itemId, p) => {
    setData((prev) => {
      if (!prev?.project?.items) return prev;
      const items = prev.project.items.map((it) => (it.id === itemId ? { ...it, ...p } : it));
      return { ...prev, project: { ...prev.project, items } };
    });
    try {
      const updated = await actions.clientPatchItem(
        decodeURIComponent(token || ""),
        itemId,
        p,
        data?.revision,
      );
      if (updated?.id) {
        setData((prev) => {
          if (!prev?.project?.items) return prev;
          const items = prev.project.items.map((it) => (it.id === itemId ? { ...it, ...updated } : it));
          const next = { ...prev, project: { ...prev.project, items } };
          if (updated.revision != null) next.revision = updated.revision;
          return next;
        });
      }
    } catch (error) {
      if (handleClientWriteError(error)) return;
      await reloadClientProject();
    }
  };

  const patchBulk = async (itemIds, p) => {
    const idSet = new Set(itemIds);
    setData((prev) => {
      if (!prev?.project?.items) return prev;
      const items = prev.project.items.map((it) => (idSet.has(it.id) ? { ...it, ...p } : it));
      return { ...prev, project: { ...prev.project, items } };
    });
    try {
      const result = await api.bulkPatchClientItems(decodeURIComponent(token || ""), {
        itemIds,
        patch: p,
        expectedRevision: data?.revision,
      });
      const byId = new Map((result?.updated || []).map((it) => [it.id, it]));
      if (byId.size || result?.revision != null) {
        setData((prev) => {
          if (!prev?.project?.items) return prev;
          const items = byId.size
            ? prev.project.items.map((it) => (byId.has(it.id) ? { ...it, ...byId.get(it.id) } : it))
            : prev.project.items;
          const next = { ...prev, project: { ...prev.project, items } };
          if (result.revision != null) next.revision = result.revision;
          return next;
        });
      }
    } catch (error) {
      if (handleClientWriteError(error)) return;
      await reloadClientProject();
    }
  };

  const proposeReplacement = async (body) => {
    try {
      await api.proposeClientReplacement(decodeURIComponent(token || ""), replacementItem.id, {
        ...body,
        expectedRevision: data?.revision,
      });
      await reloadClientProject();
    } catch (error) {
      if (handleClientWriteError(error)) return;
      throw error;
    }
  };

  const exportPdf = async (mode = "client_full") => {
    const { generateClientPurchasePdf } = await import("../../lib/clientPdfExport.js");
    const { projectForClientPdfExport } = await import("../../lib/clientExportProject.js");
    await generateClientPurchasePdf({
      project: projectForClientPdfExport(project),
      items: visibleItems,
      branding,
      purchaseStatuses,
      pageUrl: typeof window !== "undefined" ? window.location.href : "",
      mode,
      clientToken: token,
    });
  };

  const exportExcel = async () => {
    const { downloadClientWorkbook } = await import("../../lib/clientExcelExport.js");
    const { projectForClientExcelExport } = await import("../../lib/clientExportProject.js");
    // Yield so the UI can paint a busy state before the sync workbook build.
    await new Promise((r) => setTimeout(r, 0));
    downloadClientWorkbook(projectForClientExcelExport(project), visibleItems, {
      purchaseStatuses,
      branding,
      versionInfo,
    });
  };

  return (
    <div
      className={`client-page${clientCompact ? " client-compact-tables" : ""}`}
      style={brandStyle}
    >
      <div className="print-header">
        <h1>{project.name}</h1>
        <p>
          {branding.companyName || "Daogreen"} · {project.client}
          {project.city ? ` · ${project.city}` : ""} · {t(clientLanguage, "client.printHeader.specificationSuffix")}
        </p>
      </div>

      <div className="client-wrap">
      <header
        className={
          "client-topbar no-print" +
          (topbarExpanded ? " client-topbar--expanded" : " client-topbar--compact")
        }
        style={{ "--topbar-brand": branding.brandColor || "#116355" }}
      >
        <div className="client-topbar__row">
          <div className="client-topbar__brand">
            {branding.logoUrl ? (
              <img src={branding.logoUrl} alt="" className="client-topbar__logo" />
            ) : (
              <div className="client-topbar__mark">{(branding.companyName || "D").charAt(0)}</div>
            )}
            <div className="client-topbar__titles">
              <div className="client-topbar__eyebrow">{branding.companyName || heroEyebrow(branding, clientLanguage)}</div>
              <h1 className="client-topbar__title">{project.name}</h1>
              <p className="client-topbar__sub">
                {project.client}
                {project.city ? ` · ${project.city}` : ""}
                {project.version > 1 ? ` · v${project.version}` : ""}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="client-topbar__toggle btn btn-ghost btn-sm"
            aria-expanded={topbarExpanded}
            aria-label={t(clientLanguage, topbarExpanded ? "client.topbar.collapseAria" : "client.topbar.expandAria")}
            onClick={() => setTopbarExpanded((v) => !v)}
          >
            {topbarExpanded ? "▲" : "▼"}
          </button>
          <div className="client-topbar__actions">
            <button type="button" className="btn btn-sm" onClick={exportExcel}>
              Excel
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setPdfExportOpen(true)}>
              PDF
            </button>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => openPurchase("categories")}>
              {t(clientLanguage, "client.topbar.goToList")}
            </button>
          </div>
        </div>
        <div className="client-topbar__foot">
          <div className="client-topbar__progress-mini">
            <Progress value={totals.progress} />
          </div>
          <div className="client-topbar__meta">
            <span className="num">{totals.progress}%</span>
            <span className="muted">
              · {t(clientLanguage, "client.topbar.boughtCount", { bought: purchaseDash.boughtCount, total: purchaseDash.totalCount })}
            </span>
            <span className="muted">· {t(clientLanguage, "client.topbar.remainingAmount", { amount: money(totals.remaining, project.currency) })}</span>
            {versionInfo && delta != null && delta !== 0 && (
              <span className="client-topbar__delta">
                v{versionInfo.versionNumber}: {delta > 0 ? "+" : ""}
                {money(delta, project.currency)}
              </span>
            )}
          </div>
        </div>
      </header>

      <ClientSchemesViewer images={project.clientImages?.projectSchemes || []} language={clientLanguage} />
      <ClientRackImagesViewer images={project.clientImages?.rackImages || []} />
      {!hasPurchase && (
        <div className="card" style={{ padding: 16, marginBottom: 16, borderColor: "var(--accent)" }}>
          <strong>{t(clientLanguage, "client.empty.purchaseListEmpty.title")}</strong>
          <p className="muted" style={{ margin: "8px 0 0", fontSize: 13 }}>
            {t(clientLanguage, "client.empty.purchaseListEmpty.hint")}
          </p>
        </div>
      )}
      <div className="client-tabs no-print">
        {clientTabs.map(([k, label]) => (
          <button key={k} className={"btn btn-sm" + (activeTab === k ? " btn-primary" : "")} onClick={() => mapLegacyTab(k)}>
            {label}
          </button>
        ))}
      </div>

      {(activeTab === "purchase") && hasPurchase && (
        <>
          <ClientPurchaseGuide
            language={clientLanguage}
            projectId={project.id}
            itemCount={purchaseItems.length}
            uniqueCount={mergedPurchaseRows(purchaseItems, { stellageConfigs: project?.stellageConfigs || project?.stellageCounts || [] }).length}
          />
          <div className="client-purchase-toolbar no-print">
            <input
              className="client-purchase-toolbar__search"
              placeholder={t(clientLanguage, "client.purchase.searchPlaceholder")}
              value={purchaseQuery}
              onChange={(e) => setPurchaseQuery(e.target.value)}
            />
            <ClientPurchaseViewToggles
              language={clientLanguage}
              layout={purchaseLayout}
              compact={clientCompact}
              onLayoutChange={(next) => {
                setClientPurchaseLayout(next);
                setPurchaseLayoutState(next);
              }}
              onCompactChange={(next) => {
                setClientCompactMode(next);
                setClientCompactState(next);
              }}
            />
          </div>
          <div className="client-supplier-bar no-print">
            <strong style={{ fontSize: 13 }}>{t(clientLanguage, "client.purchase.supplierFilter")}</strong>
            <select value={supplierFilter} onChange={(e) => setSupplierFilter(e.target.value)} style={{ width: "auto" }}>
              <option value="">{t(clientLanguage, "client.purchase.allSuppliers", { count: visibleItems.length })}</option>
              {suppliers.map((s) => {
                const cnt = visibleItems.filter((i) => i.supplier === s).length;
                return (
                  <option key={s} value={s}>
                    {s} ({cnt})
                  </option>
                );
              })}
            </select>
            {supplierFilter && (
              <span className="muted" style={{ fontSize: 13 }}>
                {t(clientLanguage, "client.purchase.filteredSupplier", { count: filteredCount, supplier: supplierFilter })}
              </span>
            )}
            <span className="muted" style={{ marginLeft: "auto", fontSize: 12 }}>
              {t(clientLanguage, "client.purchase.closedCount", {
                count: purchaseItems.filter((i) => isClosedPurchaseStatus(i.status)).length,
                total: purchaseItems.length,
              })}
            </span>
          </div>
        </>
      )}

      {activeTab === "docs" && (
        <DocsTab
          project={project}
          documents={documents}
          qrUrl={qrUrl}
          onExportExcel={exportExcel}
          onOpenPdf={() => setPdfExportOpen(true)}
          language={clientLanguage}
        />
      )}

      {!hasPurchase && activeTab !== "docs" ? (
        <Empty title={t(clientLanguage, "client.empty.specNotReady.title")} hint={t(clientLanguage, "client.empty.specNotReady.hint")} />
      ) : activeTab !== "docs" ? (
        <>
          {activeTab === "overview" && (
            <ClientOverviewPanel
              project={project}
              language={clientLanguage}
              totals={totals}
              items={purchaseItems}
              branding={branding}
              activity={activity}
              qrUrl={qrUrl}
              onOpenPurchase={(sectionId) => (sectionId ? openPurchaseSection(sectionId) : openPurchase("categories"))}
            />
          )}
          {activeTab === "purchase" && (
            <ClientPurchasePanel
              project={project}
              language={clientLanguage}
              items={purchaseItems}
              mode={purchaseMode}
              onModeChange={handlePurchaseModeChange}
              filter={purchaseFilter}
              onFilterChange={setPurchaseFilter}
              showBought={showBought}
              onShowBoughtChange={setShowBought}
              targetSection={targetSection}
              onTargetConsumed={() => setTargetSection(null)}
              supplierFilter={supplierFilter}
              purchaseQuery={purchaseQuery}
              patch={patch}
              patchBulk={patchBulk}
              purchaseStatuses={purchaseStatuses}
              materials={data.catalog?.materials || []}
              modules={data.catalog?.modules || []}
              stellageGroups={stellageGroups}
              onProposeReplacement={setReplacementItem}
              simple
              layout={purchaseLayout}
              compact={clientCompact}
              clientToken={decodeURIComponent(token || "")}
            />
          )}
        </>
      ) : null}
      </div>

      <ClientBrandFooter branding={branding} />
      <ClientReplacementModal
        open={!!replacementItem}
        itemName={replacementItem?.name}
        onClose={() => setReplacementItem(null)}
        onSubmit={proposeReplacement}
        language={clientLanguage}
      />
      <ClientPdfExportModal
        open={pdfExportOpen}
        items={visibleItems}
        onClose={() => setPdfExportOpen(false)}
        onExport={exportPdf}
        language={clientLanguage}
      />
      {revisionConflict && (
        <Modal
          title="Конфликт изменений проекта"
          onClose={() => setRevisionConflict(null)}
          footer={<>
            <button type="button" className="btn" onClick={() => setRevisionConflict(null)}>Остаться и скопировать свои изменения</button>
            <button type="button" className="btn btn-primary" onClick={reloadClientProject}>Загрузить актуальную версию</button>
          </>}
        >
          <p>Проект изменён в другой вкладке. Ваши изменения не сохранены поверх новой версии.</p>
          <p className="muted">Серверная версия: {revisionConflict.currentRevision}; версия этой вкладки: {revisionConflict.expectedRevision}.</p>
        </Modal>
      )}
    </div>
  );
}

function ClientBrandFooter({ branding }) {
  const parts = [
    branding.contactPhone,
    branding.contactEmail,
    branding.contactTelegram,
  ].filter(Boolean);
  if (!parts.length && !branding.companyName) return null;
  return (
    <footer className="client-brand-footer no-print">
      <div style={{ fontWeight: 700, color: "var(--client-brand, var(--brand))" }}>
        {branding.companyName || "Daogreen"}
      </div>
      {parts.length > 0 && <div style={{ marginTop: 6 }}>{parts.join(" · ")}</div>}
    </footer>
  );
}

function DocsTab({ documents, qrUrl, onExportExcel, onOpenPdf, language }) {
  const [excelBusy, setExcelBusy] = useState(false);
  const frameGroups = groupClientFrameDocuments(documents || []);
  const otherDocs = (documents || []).filter((d) => d.type !== "frame_drawing");
  const runExcel = async () => {
    if (excelBusy) return;
    setExcelBusy(true);
    try {
      await onExportExcel?.();
    } finally {
      setExcelBusy(false);
    }
  };
  return (
    <div className="card" style={{ padding: 22, marginTop: 16 }}>
      <h3>{t(language, "client.docs.title")}</h3>
      <p className="muted" style={{ fontSize: 13 }}>
        {t(language, "client.docs.description")}
      </p>
      <div style={{ marginTop: 14 }}>
        <div className="muted" style={{ fontSize: 12, marginBottom: 6, fontWeight: 600 }}>Excel</div>
        <div className="row wrap" style={{ gap: 8 }}>
          <button type="button" className="btn" onClick={runExcel} disabled={excelBusy}>
            {excelBusy ? t(language, "client.docs.buildingExcel") : t(language, "client.docs.downloadExcel")}
          </button>
        </div>
      </div>
      <div style={{ marginTop: 16 }}>
        <div className="muted" style={{ fontSize: 12, marginBottom: 6, fontWeight: 600 }}>PDF</div>
        <div className="row wrap" style={{ gap: 8 }}>
          <button type="button" className="btn btn-primary" onClick={onOpenPdf} disabled={excelBusy}>
            {t(language, "client.docs.downloadPdf")}
          </button>
          <button type="button" className="btn" onClick={printPDF} disabled={excelBusy}>
            {t(language, "client.docs.printPage")}
          </button>
        </div>
      </div>
      {frameGroups.length > 0 && (
        <div style={{ marginTop: 16 }}>
          <div className="muted" style={{ fontSize: 12, marginBottom: 6, fontWeight: 600 }}>{t(language, "client.docs.drawingsTitle")}</div>
          {frameGroups.map((group) => (
            <div key={group.label} style={{ marginBottom: 12 }}>
              <div className="muted" style={{ fontSize: 11, fontWeight: 600, marginBottom: 4 }}>{group.label}</div>
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {group.items.map((d) => (
                  <li key={d.id} style={{ marginBottom: 8 }}>
                    <a href={photoSrc(d.accessUrl || d.url)} target="_blank" rel="noreferrer">
                      {d.drawingTitle || d.filename}
                    </a>
                    {d.drawingVersion ? (
                      <span className="muted" style={{ fontSize: 12 }}> · v{d.drawingVersion}</span>
                    ) : null}
                    {d.uploadedAt ? (
                      <span className="muted" style={{ fontSize: 12 }}>
                        {" "}· {new Date(d.uploadedAt).toLocaleDateString(t(language, "client.pdf.dateLocale"))}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      {otherDocs.length > 0 && (
        <ul style={{ marginTop: 16, paddingLeft: 18 }}>
          {otherDocs.map((d) => (
            <li key={d.id} style={{ marginBottom: 8 }}>
              <a href={photoSrc(d.accessUrl || d.url)} target="_blank" rel="noreferrer">
                {d.filename}
              </a>
              <span className="muted" style={{ fontSize: 12 }}> · {d.type}</span>
            </li>
          ))}
        </ul>
      )}
      {qrUrl && (
        <div style={{ marginTop: 20 }}>
          <img src={qrUrl} alt="QR" width={140} />
        </div>
      )}
    </div>
  );
}

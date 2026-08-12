import React, { useMemo, useState } from "react";
import { photoSrc } from "../lib/api.js";
import { materialSpecSubtitle } from "../lib/materialDisplay.js";
import { filterMaterialsForSpecAdd } from "../lib/addProjectItemFromMaterial.js";
import { materialCatalogScope, MARKET_SCOPE_FOREIGN } from "../../shared/marketScope.js";
import {
  MATERIAL_REPLACEMENT_UNIT_MISMATCH,
  REPLACEMENT_PRICE_NOTE,
  unitMismatchWarning,
} from "../../shared/materialReplacement.js";

/**
 * Swap the catalogue material behind one existing project row.
 *
 * Candidates come from the M4 project-scoped availability list, so a Россия
 * project can only ever offer domestic targets. The row keeps its quantity and
 * commercial state; only the catalogue identity changes.
 */
export default function ReplaceMaterialModal({
  item,
  materials = [],
  onClose,
  onReplace,
}) {
  const [q, setQ] = useState("");
  const [pending, setPending] = useState(null);
  const [busy, setBusy] = useState(false);

  const catalog = useMemo(() => filterMaterialsForSpecAdd(materials, q), [materials, q]);
  const currentId = String(item?.materialId || "");

  const submit = async (material, allowUnitMismatch) => {
    setBusy(true);
    try {
      const result = await onReplace?.(material, { allowUnitMismatch });
      if (result?.ok) {
        onClose?.();
        return;
      }
      if (!allowUnitMismatch && result?.error?.code === MATERIAL_REPLACEMENT_UNIT_MISMATCH) {
        setPending({
          ...material,
          oldUnit: result.error.oldUnit ?? item?.unit ?? "",
          newUnit: result.error.newUnit ?? material.unit ?? "",
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const pick = (material) => {
    if (material.id === currentId) return;
    setPending(null);
    // The server is authoritative: the first request is always unconfirmed.
    // Only its stable mismatch code may open the carry-quantity confirmation.
    submit(material, false);
  };

  return (
    <div className="overlay" onClick={onClose}>
      <div
        className="modal"
        style={{ width: "calc(100vw - 24px)", maxWidth: 720, maxHeight: "85vh", boxSizing: "border-box", display: "flex", flexDirection: "column" }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={`Заменить материал: ${item?.name || ""}`}
      >
        <div className="modal-head">
          <strong>Заменить материал</strong>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label="Закрыть">✕</button>
        </div>

        <p className="muted" style={{ fontSize: 13, margin: "0 0 4px" }}>
          Текущий материал: <b>{item?.name}</b> · {item?.unit} · {item?.qty} шт. в позиции
        </p>
        <p className="muted" style={{ fontSize: 12, margin: "0 0 10px" }}>
          {REPLACEMENT_PRICE_NOTE}
        </p>

        {pending && (
          <div
            className="card"
            style={{ padding: 12, marginBottom: 10, borderColor: "var(--warn, #c88)" }}
            role="alertdialog"
            aria-label="Единица измерения изменится"
          >
            <p style={{ margin: "0 0 8px", fontSize: 13 }}>
              {unitMismatchWarning(pending.oldUnit || "", pending.newUnit || "")}
            </p>
            <div className="row" style={{ gap: 8 }}>
              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setPending(null)}>
                Отмена
              </button>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={busy}
                autoFocus
                onClick={() => submit(pending, true)}
              >
                Всё равно заменить
              </button>
            </div>
          </div>
        )}

        <input
          type="text"
          placeholder="Поиск…"
          aria-label="Поиск материала для замены"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={{ marginBottom: 10 }}
        />

        <div style={{ overflow: "auto", flex: 1 }}>
          <table className="table">
            <tbody>
              {catalog.map((m) => {
                const isCurrent = m.id === currentId;
                const foreign = materialCatalogScope(m) === MARKET_SCOPE_FOREIGN;
                const src = photoSrc(m.imageUrl || m.photoUrl);
                return (
                  <tr key={m.id} className={isCurrent ? "material-picker-row--added" : undefined}>
                    <td style={{ width: 52 }}>
                      {src ? <img src={src} alt="" style={{ maxWidth: 44, maxHeight: 44, objectFit: "contain" }} /> : null}
                    </td>
                    <td>
                      <div>
                        <b>{m.name}</b>{" "}
                        <span className="badge" style={{ fontSize: 11 }}>
                          {foreign ? "Зарубежный" : "Россия"}
                        </span>
                      </div>
                      <div className="muted" style={{ fontSize: 12 }}>
                        {materialSpecSubtitle(m)}
                      </div>
                      <div className="muted" style={{ fontSize: 12 }}>
                        {m.unit}
                        {m.supplier ? ` · ${m.supplier}` : ""}
                        {m.basePrice ? ` · базовая цена ${m.basePrice}` : ""}
                      </div>
                    </td>
                    <td style={{ width: 120 }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={isCurrent || busy}
                        onClick={() => pick(m)}
                      >
                        {isCurrent ? "Текущий" : "Заменить"}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="row" style={{ gap: 8, marginTop: 12, justifyContent: "flex-end" }}>
          <button type="button" className="btn btn-sm" onClick={onClose}>Отмена</button>
        </div>
      </div>
    </div>
  );
}

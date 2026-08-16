import React from "react";
import { t } from "../../../shared/clientI18n.js";
import {
  resolveClientSupplierName,
  resolveClientSupplierSite,
  resolveClientSupplierPublicComment,
} from "../../../shared/supplierClientDisplay.js";

export default function ClientSupplierLine({
  item,
  language = "ru",
  labeled = false,
  empty = "",
}) {
  const name = resolveClientSupplierName(item);
  const site = resolveClientSupplierSite(item);
  const publicComment = resolveClientSupplierPublicComment(item);
  if (!name) return empty ? <>{empty}</> : null;
  return (
    <>
      {labeled ? <b>{t(language, "client.itemCard.supplierLabel")}</b> : null}
      {labeled ? " " : null}
      {name}
      {site ? (
        <>
          {" "}
          <a href={site} target="_blank" rel="noreferrer">
            {t(language, "client.supplier.openSite")}
          </a>
        </>
      ) : null}
      {publicComment ? (
        <div className="client-supplier-comment" style={{ marginTop: 4 }}>
          <b>{t(language, "client.itemCard.supplierCommentLabel")}</b> {publicComment}
        </div>
      ) : null}
    </>
  );
}

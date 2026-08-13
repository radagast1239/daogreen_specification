import { describe, it, expect } from "vitest";
import * as XLSX from "xlsx";
import { projectTotals } from "../src/store/helpers.js";
import { clientPurchaseDashboard } from "../shared/clientPurchaseStats.js";
import { actualPurchaseTotal, publishedPlannedTotal } from "../shared/publishedPurchaseTotals.js";
import { calculatePurchaseSummary, computeLineMoney } from "../shared/moneyCalc.js";
import { formatClientLineTotal } from "../shared/clientPurchaseRows.js";
import { buildPdfCoverData } from "../src/lib/clientPdfExport.js";
import { buildClientWorkbook } from "../src/lib/clientExcelExport.js";
import { t } from "../shared/clientI18n.js";

function item(over = {}) {
  return {
    id: "a",
    name: "Sink",
    unit: "шт.",
    qty: 1,
    price: 10000,
    actualPrice: null,
    status: "not_bought",
    itemType: "material",
    itemRole: "purchase",
    includedInProject: true,
    enabled: true,
    visibleToClient: true,
    approved: true,
    category: "Прочее",
    clientSection: "other",
    ...over,
  };
}

function tenItemProject(sinkOver = {}) {
  const items = Array.from({ length: 10 }, (_, i) =>
    item({ id: `i${i}`, price: 10000, name: `Item ${i}` }),
  );
  items[0] = { ...items[0], name: "Sink", ...sinkOver };
  return items;
}

describe("purchase actual total UX + export parity", () => {
  it("EXAMPLE_100K_10K_5K: plan / current / bought / remaining", () => {
    const items = tenItemProject({ actualPrice: 5000, status: "bought" });
    const totals = projectTotals({ items, currency: "₽" });
    const dash = clientPurchaseDashboard(items);
    const purchase = calculatePurchaseSummary(items);

    expect(totals.budget).toBe(100000);
    expect(totals.current).toBe(95000);
    expect(totals.spent).toBe(5000);
    expect(totals.remaining).toBe(90000);

    expect(publishedPlannedTotal(items)).toBe(100000);
    expect(actualPurchaseTotal(items)).toBe(95000);
    expect(dash.plannedSum).toBe(100000);
    expect(dash.currentSum).toBe(95000);
    expect(dash.boughtSum).toBe(5000);
    expect(dash.remainingSum).toBe(90000);
    expect(purchase.spentGross).toBe(5000);
  });

  it("HIGHER_ACTUAL_PRICE increases current factual total", () => {
    const items = tenItemProject({ actualPrice: 15000, status: "bought" });
    const totals = projectTotals({ items });
    expect(totals.budget).toBe(100000);
    expect(totals.current).toBe(105000);
    expect(totals.spent).toBe(15000);
  });

  it("QTY multiplies unit actualPrice", () => {
    const items = tenItemProject({ qty: 2, price: 10000, actualPrice: 5000, status: "bought" });
    // base 9*10000 + planned line 20000 = 110000 plan; factual = 90000 + 10000 = 100000
    const totals = projectTotals({ items });
    expect(totals.budget).toBe(110000);
    expect(totals.current).toBe(100000);
    expect(totals.spent).toBe(10000);
    expect(totals.budget - totals.current).toBe(10000);
  });

  it("ZERO_ACTUAL_PRICE is real zero, not missing", () => {
    const items = tenItemProject({ actualPrice: 0, status: "bought" });
    const totals = projectTotals({ items });
    expect(totals.current).toBe(90000);
    expect(totals.spent).toBe(0);
    expect(actualPurchaseTotal(items)).toBe(90000);
  });

  it("HAVE_SEMANTICS: have excluded from spent; actual overlay still in current", () => {
    const items = [
      item({ id: "open", price: 20000, status: "not_bought" }),
      item({ id: "have", price: 8000, status: "have", actualPrice: 1000 }),
    ];
    const totals = projectTotals({ items });
    expect(totals.spent).toBe(0);
    expect(totals.budget).toBe(28000);
    expect(totals.current).toBe(21000); // 20000 + 1000
    expect(totals.remaining).toBe(20000);
  });

  it("MIXED project matches canonical helpers", () => {
    const items = [
      item({ id: "A", price: 20000, status: "not_bought" }),
      item({ id: "B", price: 15000, status: "ordered", actualPrice: null }),
      item({ id: "C", price: 10000, status: "bought", actualPrice: 5000 }),
      item({ id: "D", price: 10000, status: "bought", actualPrice: 12000 }),
      item({ id: "E", price: 8000, status: "have", actualPrice: 1000 }),
      item({ id: "F", price: 7000, status: "bought", actualPrice: 0 }),
    ];
    const totals = projectTotals({ items });
    const dash = clientPurchaseDashboard(items);
    expect(totals.budget).toBe(70000);
    expect(totals.current).toBe(53000);
    expect(totals.spent).toBe(32000); // B15k + C5k + D12k + F0
    expect(totals.remaining).toBe(20000);
    expect(dash.currentSum).toBe(totals.current);
    expect(dash.plannedSum).toBe(totals.budget);
    expect(dash.boughtSum).toBe(totals.spent);
  });

  it("PDF_BOUGHT_ACTUAL + cover expose plan and current", () => {
    const items = tenItemProject({ actualPrice: 5000, status: "bought" });
    const cover = buildPdfCoverData({ name: "P", currency: "₽" }, items, {});
    expect(cover.totalAmount).toContain("100");
    expect(cover.currentAmount).toContain("95");
    // spent parity via summary helper used by budgetLines
    const purchase = calculatePurchaseSummary(items);
    expect(purchase.spentGross).toBe(5000);
    expect(actualPurchaseTotal(items)).toBe(95000);
  });

  it("EXCEL_BOUGHT_ACTUAL summary matches UI metrics", () => {
    const items = tenItemProject({ actualPrice: 5000, status: "bought" });
    const wb = buildClientWorkbook(
      { name: "P", client: "C", currency: "₽", version: 1 },
      items,
      {},
    );
    const sheetName = wb.SheetNames.find((n) => /summary|свод/i.test(n)) || wb.SheetNames.find((n) => n.includes("02") || n.includes("Summary") || n.includes("Сводка"));
    expect(sheetName).toBeTruthy();
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { defval: "" });
    const map = Object.fromEntries(rows.map((r) => [r.Поле || r.Field, r.Значение ?? r.Value]));
    const planKey = t("ru", "client.excel.summary.budget");
    const currentKey = t("ru", "client.excel.summary.current");
    const boughtKey = t("ru", "client.excel.summary.bought");
    const remainingKey = t("ru", "client.excel.summary.remaining");
    expect(Number(map[planKey])).toBe(100000);
    expect(Number(map[currentKey])).toBe(95000);
    expect(Number(map[boughtKey])).toBe(5000);
    expect(Number(map[remainingKey])).toBe(90000);
  });

  it("MUTATION_PROOFS: planned KPI remains; current uses actualPurchaseTotal", () => {
    const items = tenItemProject({ actualPrice: 5000, status: "bought" });
    const totals = projectTotals({ items });
    expect(totals.budget).not.toBe(totals.current);
    expect(totals.current).toBe(actualPurchaseTotal(items));
    expect(totals.budget).toBe(publishedPlannedTotal(items));
  });

  it("i18n labels distinguish plan vs current", () => {
    expect(t("ru", "client.overview.plan")).toBe("План");
    expect(t("ru", "client.overview.current")).toBe("Текущая стоимость");
    expect(t("en", "client.overview.plan")).toBe("Plan");
    expect(t("en", "client.overview.current")).toBe("Current cost");
    expect(t("ru", "client.dashboard.plan")).toBe("План");
    expect(t("ru", "client.dashboard.current")).toBe("Текущая стоимость");
  });

  it("LINE_CARD: planned line gross stays planned; label is План not Итого/Сумма", () => {
    const bought = item({
      id: "sink",
      qty: 1,
      price: 10000,
      actualPrice: 5000,
      status: "bought",
    });
    expect(formatClientLineTotal(bought)).toBe(10000);
    expect(computeLineMoney(bought, { priceMode: "planned" }).gross).toBe(10000);
    expect(computeLineMoney(bought, { priceMode: "actual" }).gross).toBe(5000);

    const qty2 = item({ qty: 2, price: 10000, actualPrice: 5000, status: "bought" });
    expect(formatClientLineTotal(qty2)).toBe(20000);
    expect(computeLineMoney(qty2, { priceMode: "actual" }).gross).toBe(10000);

    const ruSum = t("ru", "client.itemCard.sumLabel", { sum: "10 000 ₽" });
    const enSum = t("en", "client.itemCard.sumLabel", { sum: "10 000 ₽" });
    expect(ruSum).toMatch(/План/);
    expect(ruSum).not.toMatch(/Итого|Сумма/);
    expect(enSum).toMatch(/Plan/);
    expect(enSum).not.toMatch(/Total|Amount/);
    expect(t("ru", "client.purchaseTable.sum")).toBe("План");
    expect(t("en", "client.purchaseTable.sum")).toBe("Plan");
  });

  it("MUTATION_PROOF: ambiguous Итого/Сумма line label must not return", () => {
    expect(t("ru", "client.itemCard.sumLabel", { sum: "x" })).not.toBe("/ед · Сумма: x");
    expect(t("ru", "client.itemCard.sumLabel", { sum: "x" })).not.toContain("Итого");
    expect(t("en", "client.itemCard.sumLabel", { sum: "x" })).not.toBe("/unit · Amount: x");
    expect(t("en", "client.itemCard.sumLabel", { sum: "x" })).not.toContain("Total");
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { chromium } from "@playwright/test";
import { createServer } from "vite";

const PROJECT_ID = "p_MdjltdDdOA";

const summaryProject = {
  id: PROJECT_ID,
  name: "Ферма сендвич ангар",
  revision: 202,
  itemCount: 1,
  items: [],
  manualParams: {},
  rooms: [],
  selectedModules: [],
  zones: [],
  stellageConfigs: [],
  currency: "₽",
  status: "active",
  type: "ферма",
  clientToken: "local-read-only-token",
};

const fullProject = {
  ...summaryProject,
  items: [{
    id: "it_real_1",
    materialId: "m_real_1",
    module: "general",
    section: "Основное",
    category: "Оборудование",
    name: "Production-shaped row",
    unit: "шт.",
    qty: 1,
    price: 100,
    vatRate: 0,
    includedInProject: true,
    enabled: true,
    visible: true,
    visibleToClient: true,
    approved: true,
    itemType: "material",
    status: "not_bought",
  }],
};

let browser;
let vite;

afterEach(async () => {
  await browser?.close();
  await vite?.close();
  browser = null;
  vite = null;
});

describe("SpecEditor active-project hydration render", () => {
  it("keeps hook order stable while a summary becomes a full project", async () => {
    vite = await createServer({
      base: "/spec/",
      logLevel: "silent",
      server: { host: "127.0.0.1", port: 0, open: false },
    });
    await vite.listen();
    const origin = new URL(vite.resolvedUrls.local[0]).origin;

    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    await context.addInitScript(() => {
      localStorage.setItem("daogreen-admin-key", "white-screen-regression-key");
    });
    const page = await context.newPage();
    const runtimeErrors = [];
    page.on("pageerror", (error) => runtimeErrors.push(error.message));
    page.on("console", (message) => {
      if (
        message.type() === "error"
        && /Rendered more hooks|change in the order of Hooks/.test(message.text())
      ) runtimeErrors.push(message.text());
    });

    await page.route("**/spec/api/**", async (route) => {
      const path = new URL(route.request().url()).pathname.replace(/^\/spec/, "");
      let body = {};
      if (path === "/api/projects") body = [summaryProject];
      else if (path === `/api/projects/${PROJECT_ID}`) {
        await new Promise((resolve) => setTimeout(resolve, 75));
        body = fullProject;
      } else if (path === "/api/admin/settings") body = { companyName: "Daogreen" };
      else if (path.startsWith("/api/materials")) body = [];
      else if (path === "/api/admin/modules") body = [];
      else if (path === "/api/projects/section-templates/list") body = [];
      else if (path.endsWith("/available-materials")) body = [];
      else if (path.endsWith("/activity")) body = [];
      else if (path.endsWith("/publish-check")) body = { ok: true, status: "ok", problems: [] };
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    });

    await page.goto(`${origin}/spec/project/${PROJECT_ID}`);
    await expect.poll(async () => {
      if (runtimeErrors.length) return `RUNTIME_ERROR: ${runtimeErrors.join(" | ")}`;
      return page.locator("body").innerText();
    }, { timeout: 15_000 }).toContain("Рабочая сумма: 100 ₽");
    expect(runtimeErrors).toEqual([]);
  }, 30_000);
});

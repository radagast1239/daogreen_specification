import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ClientRackImagesViewer, ClientSchemesViewer } from "../src/components/ClientSchemesEditor.jsx";
import FloorPlanViewer from "../src/components/FloorPlanViewer.jsx";
import { resolveFloorPlanImageSource } from "../src/lib/floorPlanImageSource.js";

const SECRET_URL = "/uploads/private/SECRET_INTERNAL_IMAGE_781.png";
const SECRET_PATH = "releases/private/SECRET_INTERNAL_IMAGE_781.png";
const SCOPED_URL = "/api/client/p/redacted/images/demo_image_1";

const missingAccessFixture = {
  id: "demo_image_1",
  title: "Схема",
  mimeType: "image/png",
  accessUrl: "",
  url: SECRET_URL,
  assetPath: SECRET_PATH,
};

describe("published client image source contract", () => {
  it("renders a safe placeholder and never exposes a legacy raw source", () => {
    const clientMarkup = renderToStaticMarkup(React.createElement(ClientSchemesViewer, {
      images: [missingAccessFixture],
    }));
    const modalMarkup = renderToStaticMarkup(React.createElement(FloorPlanViewer, {
      schemes: [missingAccessFixture],
      activeIndex: 0,
      onActiveIndexChange: () => {},
      open: true,
      onClose: () => {},
    }));

    for (const markup of [clientMarkup, modalMarkup]) {
      expect(markup).toContain("Изображение недоступно");
      expect(markup).not.toContain(SECRET_URL);
      expect(markup).not.toContain(SECRET_PATH);
      expect(markup).not.toMatch(/<img[^>]+src=["'][^"']*uploads\//i);
    }
    expect(resolveFloorPlanImageSource(missingAccessFixture)).toBe("");
  });

  it("prioritizes the scoped access URL throughout the client gallery", () => {
    const fixture = { ...missingAccessFixture, accessUrl: SCOPED_URL };
    const markup = renderToStaticMarkup(React.createElement(ClientSchemesViewer, {
      images: [fixture],
    }));

    expect(resolveFloorPlanImageSource(fixture)).toBe(SCOPED_URL);
    expect(markup).toContain(`src="${SCOPED_URL}"`);
    expect(markup).not.toContain(SECRET_URL);
    expect(markup).not.toContain(SECRET_PATH);
  });

  it("keeps rack gallery entries safe when one access URL is missing", () => {
    const good = {
      id: "rack_good",
      rackId: "rack_1",
      rackTitle: "Стеллаж",
      title: "Доступное изображение",
      mimeType: "image/png",
      accessUrl: "/api/client/p/redacted/images/rack_good",
    };
    const missing = {
      ...missingAccessFixture,
      id: "rack_missing",
      rackId: "rack_1",
      rackTitle: "Стеллаж",
    };
    const markup = renderToStaticMarkup(React.createElement(ClientRackImagesViewer, {
      images: [good, missing],
    }));

    expect(markup).toContain("Доступное изображение");
    expect(markup).toContain("Изображение недоступно");
    expect(markup).not.toContain(SECRET_URL);
    expect(markup).not.toContain(SECRET_PATH);
  });

  it("permits only explicit, safe local authenticated-admin legacy media", () => {
    const adminImage = { url: "/uploads/private/admin-plan.png" };

    expect(resolveFloorPlanImageSource(adminImage)).toBe("");
    expect(resolveFloorPlanImageSource(adminImage, {
      allowAuthenticatedLegacyUrl: true,
    })).toBe(adminImage.url);
    expect(resolveFloorPlanImageSource({ url: "https://evil.example/image.png" }, {
      allowAuthenticatedLegacyUrl: true,
    })).toBe("");
    expect(resolveFloorPlanImageSource({ url: "/uploads/../private/image.png" }, {
      allowAuthenticatedLegacyUrl: true,
    })).toBe("");
  });
});

describe("client image static trust-sink guard", () => {
  it("keeps client image consumers accessUrl-only and admin opt-ins explicit", () => {
    const root = process.cwd();
    const viewer = fs.readFileSync(path.join(root, "src/components/FloorPlanViewer.jsx"), "utf8");
    const editor = fs.readFileSync(path.join(root, "src/components/ClientSchemesEditor.jsx"), "utf8");
    const publicClient = editor.split("/** Просмотр схем на клиентской странице */")[1] || "";
    const clientPage = fs.readFileSync(path.join(root, "src/pages/client/ClientProjectPage.jsx"), "utf8");
    const clientImageMounts = clientPage.match(/<Client(?:Schemes|RackImages)Viewer[^>]+\/>/g)?.join("\n") || "";
    const guarded = [viewer, publicClient, clientImageMounts].join("\n");

    expect(guarded).not.toMatch(/accessUrl\s*(?:\|\||\?\?)\s*(?:\w+\??\.)?url/);
    expect(guarded).not.toMatch(/\b(?:entry|image)\??\.(?:url|assetPath|path|filename|originalFilename|storagePath)\b/);
    expect(guarded).not.toMatch(/(?:assetPath|filename)[^\n]{0,80}(?:src|href)\s*=/);
    expect(publicClient).not.toMatch(/isPdfScheme\(\s*\w+\s*\)/);
    expect(viewer).not.toContain(".url");
    expect(publicClient).not.toContain(".url");
    expect(publicClient).not.toContain("allowAuthenticatedLegacyUrl");

    expect(editor.split("/** Просмотр схем на клиентской странице */")[0])
      .toContain("allowAuthenticatedLegacyUrl");
    for (const file of [
      "src/components/FloorPlanPin.jsx",
      "src/components/FloorPlanField.jsx",
      "src/components/RackImagesEditor.jsx",
    ]) {
      expect(fs.readFileSync(path.join(root, file), "utf8"))
        .toContain("allowAuthenticatedLegacyUrl");
    }
  });
});

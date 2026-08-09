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

function findMatchingDelimiter(source, openIndex, opening, closing) {
  let depth = 0;
  let quote = "";
  let escaped = false;

  for (let index = openIndex; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === quote) quote = "";
      continue;
    }
    if (character === "\"" || character === "'" || character === "`") {
      quote = character;
      continue;
    }
    if (character === opening) depth += 1;
    if (character === closing && (depth -= 1) === 0) return index;
  }
  return -1;
}

function findMatchingBrace(source, openIndex) {
  return findMatchingDelimiter(source, openIndex, "{", "}");
}

function extractResolverBody(source) {
  const declaration = source.indexOf("function resolveFloorPlanImageSource");
  if (declaration < 0) return "";
  const parametersStart = source.indexOf("(", declaration);
  const parametersEnd = findMatchingDelimiter(source, parametersStart, "(", ")");
  const bodyStart = parametersEnd < 0 ? -1 : source.indexOf("{", parametersEnd);
  const bodyEnd = findMatchingBrace(source, bodyStart);
  return bodyStart >= 0 && bodyEnd > bodyStart
    ? source.slice(bodyStart + 1, bodyEnd)
    : "";
}

function withoutExplicitAdminBranches(resolverBody) {
  let result = resolverBody;
  const adminIf = /if\s*\(\s*allowAuthenticatedLegacyUrl\s*(?:===\s*true\s*)?&&\s*isSafeLocalAdminMediaUrl\s*\([^)]*\)\s*\)\s*{/g;
  let match;

  while ((match = adminIf.exec(result))) {
    const branchStart = result.indexOf("{", match.index);
    const branchEnd = findMatchingBrace(result, branchStart);
    if (branchEnd < 0) break;
    result = `${result.slice(0, match.index)} ${result.slice(branchEnd + 1)}`;
    adminIf.lastIndex = match.index + 1;
  }
  return result;
}

function compactEvidence(kind) {
  const evidence = {
    "resolver-raw-url-return": "default resolver path returns raw url",
    "resolver-access-url-fallback": "accessUrl and raw url share a fallback expression",
    "consumer-access-url-fallback": "public consumer falls back from accessUrl to raw url",
    "consumer-raw-image-source": "public consumer reads a raw image source field",
    "consumer-raw-source-binding": "public consumer binds assetPath or filename to src/href",
    "consumer-admin-opt-in": "public consumer enables the authenticated-admin legacy path",
  };
  return evidence[kind] || "client image trust-sink violation";
}

function findClientImageTrustSinkViolations({ resolverSource, consumerSources }) {
  const violations = [];
  const add = (file, kind) => violations.push({ file, kind, evidence: compactEvidence(kind) });
  const accessReference = String.raw`(?:\baccessUrl\b|\bimage\s*\?*\.\s*accessUrl\b)`;
  const rawUrlReference = String.raw`(?:\burl\b|\bimage\s*\?*\.\s*url\b)`;
  const resolverBody = withoutExplicitAdminBranches(extractResolverBody(resolverSource));
  const returnExpressions = [...resolverBody.matchAll(/\breturn\s+([\s\S]*?);/g)]
    .map((match) => match[1]);

  for (const expression of returnExpressions) {
    const hasAccessUrl = new RegExp(accessReference).test(expression);
    const hasRawUrl = new RegExp(rawUrlReference).test(expression);
    if (hasAccessUrl && hasRawUrl && /\|\||\?\?|\?[^:]*:/.test(expression)) {
      add("src/lib/floorPlanImageSource.js", "resolver-access-url-fallback");
    } else if (hasRawUrl) {
      add("src/lib/floorPlanImageSource.js", "resolver-raw-url-return");
    }
  }

  for (const { file, source } of consumerSources) {
    if (new RegExp(`${accessReference}\\s*(?:\\|\\||\\?\\?)\\s*${rawUrlReference}`, "s").test(source)) {
      add(file, "consumer-access-url-fallback");
    }
    if (/\b(?:entry|image)\s*\?*\.\s*(?:url|assetPath|path|filename|originalFilename|storagePath)\b/.test(source)) {
      add(file, "consumer-raw-image-source");
    }
    if (/(?:assetPath|filename)[^;]{0,160}(?:src|href)\s*=/.test(source)) {
      add(file, "consumer-raw-source-binding");
    }
    if (/\ballowAuthenticatedLegacyUrl\b\s*(?:=\s*{\s*true\s*}|:\s*true)/.test(source)) {
      add(file, "consumer-admin-opt-in");
    }
  }
  return violations;
}

function mutateResolverDefaultReturn(source, replacement) {
  const marker = '  return "";';
  const markerIndex = source.lastIndexOf(marker);
  if (markerIndex < 0) throw new Error("Safe resolver return marker not found");
  return `${source.slice(0, markerIndex)}${replacement}${source.slice(markerIndex + marker.length)}`;
}

function loadResolverFromSource(source) {
  const executable = source.replace(/\bexport\s+function\s+resolveFloorPlanImageSource/, "function resolveFloorPlanImageSource");
  return Function(`${executable}\nreturn resolveFloorPlanImageSource;`)();
}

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
    const resolverSource = fs.readFileSync(path.join(root, "src/lib/floorPlanImageSource.js"), "utf8");
    const consumerSources = [
      { file: "src/components/FloorPlanViewer.jsx", source: viewer },
      { file: "src/components/ClientSchemesEditor.jsx#public", source: publicClient },
      { file: "src/pages/client/ClientProjectPage.jsx#image-mounts", source: clientImageMounts },
    ];

    expect(findClientImageTrustSinkViolations({ resolverSource, consumerSources })).toEqual([]);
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

  it("catches raw URL fallbacks in the resolver across supported syntax variants", () => {
    const root = process.cwd();
    const resolverSource = fs.readFileSync(path.join(root, "src/lib/floorPlanImageSource.js"), "utf8");
    const mutations = [
      mutateResolverDefaultReturn(resolverSource, [
        "  const accessUrl = image?.accessUrl;",
        "  const url = image?.url;",
        "  return accessUrl || url;",
      ].join("\n")),
      mutateResolverDefaultReturn(resolverSource, "  return image.accessUrl ?? image.url;"),
      mutateResolverDefaultReturn(resolverSource, [
        "  const { accessUrl, url } = image;",
        "  return accessUrl",
        "    || url;",
      ].join("\n")),
      mutateResolverDefaultReturn(resolverSource, [
        "  const { accessUrl, url } = image;",
        "  return accessUrl ? accessUrl : url;",
      ].join("\n")),
    ];

    for (const mutation of mutations) {
      expect(findClientImageTrustSinkViolations({
        resolverSource: mutation,
        consumerSources: [],
      })).toEqual([expect.objectContaining({
        file: "src/lib/floorPlanImageSource.js",
        kind: "resolver-access-url-fallback",
      })]);
    }
  });

  it("couples behavioral and static detection for the same legacy fallback mutation", () => {
    const root = process.cwd();
    const resolverSource = fs.readFileSync(path.join(root, "src/lib/floorPlanImageSource.js"), "utf8");
    const mutation = mutateResolverDefaultReturn(resolverSource, [
      "  const accessUrl = image?.accessUrl;",
      "  const url = image?.url;",
      "  return accessUrl || url;",
    ].join("\n"));
    const mutatedResolver = loadResolverFromSource(mutation);
    const markup = renderToStaticMarkup(React.createElement("img", {
      src: mutatedResolver(missingAccessFixture),
    }));
    const staticViolations = findClientImageTrustSinkViolations({
      resolverSource: mutation,
      consumerSources: [],
    });

    expect(markup).toContain(SECRET_URL);
    expect(markup).toMatch(/<img[^>]+src=["'][^"']*uploads\//i);
    expect(staticViolations).toEqual([expect.objectContaining({
      kind: "resolver-access-url-fallback",
    })]);
  });
});

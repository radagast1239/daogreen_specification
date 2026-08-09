import { describe, expect, it } from "vitest";
import {
  buildClientImageDtoManifest,
  isSafeClientImageId,
  normalizeClientImageMimeType,
  safeClientImageFilename,
} from "../backend/src/services/clientImageDto.js";

describe("client image DTO allowlist", () => {
  it("projects only display fields and a route-bound access URL", () => {
    const manifest = {
      projectSchemes: [{
        id: "scheme-1",
        title: "План",
        mimeType: "image/png",
        url: "/uploads/internal/secret.png",
        assetPath: "releases/private/secret.png",
        filename: "secret.png",
        absolutePath: "/opt/private/secret.png",
        contentHash: "secret-hash",
        sizeBytes: 781,
      }],
      rackImages: [{
        id: "rack-image-1",
        title: "Стеллаж",
        mimeType: "image/webp",
        rackId: "rack-1",
        rackTitle: "Стеллаж 1",
        url: "/uploads/internal/rack.webp",
        debug: { path: "/opt/private" },
      }],
    };

    expect(buildClientImageDtoManifest(manifest, {
      accessBaseUrl: "/api/client/p/token/images",
    })).toEqual({
      projectSchemes: [{
        id: "scheme-1",
        accessUrl: "/api/client/p/token/images/scheme-1",
        title: "План",
        mimeType: "image/png",
      }],
      rackImages: [{
        id: "rack-image-1",
        accessUrl: "/api/client/p/token/images/rack-image-1",
        title: "Стеллаж",
        mimeType: "image/webp",
        rackId: "rack-1",
        rackTitle: "Стеллаж 1",
      }],
    });
  });

  it("rejects path-shaped/duplicate identities and infers legacy PDF MIME server-side", () => {
    const dto = buildClientImageDtoManifest({
      projectSchemes: [
        { id: "legacy.pdf", title: "PDF", mimeType: "image/*", url: "/uploads/legacy/file.pdf" },
        { id: "../escape", title: "bad", url: "/uploads/bad.png" },
      ],
      rackImages: [
        { id: "legacy.pdf", rackId: "rack-1", title: "duplicate", url: "/uploads/dup.png" },
        { id: "rack-good", rackId: "rack/escape", title: "bad rack", url: "/uploads/bad.png" },
      ],
    }, { accessBaseUrl: "/api/client/p/token/images" });

    expect(dto.projectSchemes).toHaveLength(1);
    expect(dto.projectSchemes[0].mimeType).toBe("application/pdf");
    expect(dto.rackImages).toEqual([]);
    expect(normalizeClientImageMimeType({ url: "/uploads/x.jpeg" })).toBe("image/jpeg");
    expect(safeClientImageFilename({ url: "/uploads/x.pdf" })).toBe("client-image.pdf");
    expect(isSafeClientImageId("floorPlanUrl")).toBe(true);
    expect(isSafeClientImageId("/uploads/secret.png")).toBe(false);
  });
});

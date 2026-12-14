import { describe, it, expect } from "vitest";
import { MAX_IMAGE_EDGE, fitWithin, isHeic, jpegName, needsReencode } from "./receiptImage";

describe("isHeic", () => {
  it("detects HEIC/HEIF by MIME type or extension", () => {
    expect(isHeic(new File(["x"], "a.jpg", { type: "image/heic" }))).toBe(true);
    expect(isHeic(new File(["x"], "a.jpg", { type: "image/heif" }))).toBe(true);
    expect(isHeic(new File(["x"], "IMG_0001.HEIC"))).toBe(true);
    expect(isHeic(new File(["x"], "a.heif", { type: "" }))).toBe(true);
    expect(isHeic(new File(["x"], "a.jpg", { type: "image/jpeg" }))).toBe(false);
  });
});

describe("fitWithin", () => {
  it("scales the long edge down to the max and never upscales", () => {
    expect(fitWithin(5000, 2500, 2500)).toEqual({ width: 2500, height: 1250 });
    expect(fitWithin(3000, 4000, 2000)).toEqual({ width: 1500, height: 2000 });
    expect(fitWithin(800, 600, 2500)).toEqual({ width: 800, height: 600 });
  });
});

describe("needsReencode", () => {
  it("keeps small JPEG/PNG files untouched", () => {
    expect(needsReencode("image/jpeg", 1000, 2000, 500_000)).toBe(false);
    expect(needsReencode("image/png", 1000, 2000, 500_000)).toBe(false);
  });

  it("re-encodes oversized, heavy, or unsupported images", () => {
    expect(needsReencode("image/jpeg", MAX_IMAGE_EDGE + 1, 100, 500_000)).toBe(true);
    expect(needsReencode("image/jpeg", 1000, 1000, 5 * 1024 * 1024)).toBe(true);
    expect(needsReencode("image/webp", 100, 100, 1000)).toBe(true);
  });
});

describe("jpegName", () => {
  it("swaps the extension to .jpg", () => {
    expect(jpegName("IMG_1.HEIC")).toBe("IMG_1.jpg");
    expect(jpegName("photo.jpeg")).toBe("photo.jpeg");
    expect(jpegName("receipt")).toBe("receipt.jpg");
    expect(jpegName("my.receipt.png")).toBe("my.receipt.jpg");
  });
});

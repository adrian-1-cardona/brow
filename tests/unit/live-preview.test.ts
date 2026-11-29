import { describe, expect, it } from "vitest";
import { applyLiveRepair, previewPolygon, type RepairPatch } from "../../src/lib/live-preview";
import { isProtected, pointInPolygon } from "../../src/lib/geometry";
import type { Brow } from "../../src/lib/types";

const brow: Brow = {
  side: "left", origin: { x: 20, y: 50 }, axis: { x: 1, y: 0 }, normal: { x: 0, y: -1 }, length: 100,
  sourcePolygon: [{ x: 20, y: 38 }, { x: 45, y: 38 }, { x: 70, y: 38 }, { x: 95, y: 38 }, { x: 120, y: 38 },
    { x: 120, y: 69 }, { x: 95, y: 69 }, { x: 70, y: 69 }, { x: 45, y: 69 }, { x: 20, y: 69 }],
  polygon: [{ x: 20, y: 45 }, { x: 120, y: 45 }, { x: 120, y: 55 }, { x: 20, y: 55 }],
};

function pixels(hair = false, shift = 0): ImageData {
  const image = { width: 180, height: 100, data: new Uint8ClampedArray(180 * 100 * 4) } as ImageData;
  for (let at = 0; at < image.data.length; at += 4) image.data.set([180, 140, 110, 255], at);
  if (hair) for (let y = 47; y < 67; y++) for (let x = 55 + shift; x < 65 + shift; x++)
    image.data.set([25, 20, 15, 255], (y * image.width + x) * 4);
  return image;
}

function patch(): RepairPatch {
  return { pixels: pixels(), brows: [brow], left: 0, top: 0, width: 180, height: 100, captured: 0 };
}

describe("live neural skin composite", () => {
  it("replaces the full stray band while preserving every protected and non-brow pixel", () => {
    const image = pixels(true), before = new Uint8ClampedArray(image.data);
    expect(applyLiveRepair(image, [brow], patch())).toBeGreaterThan(70);
    for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
      const at = (y * image.width + x) * 4;
      if (before[at] !== image.data[at]) {
        expect(isProtected({ x, y }, [brow])).toBe(false);
        expect(pointInPolygon({ x, y }, previewPolygon(brow))).toBe(true);
      }
      expect(image.data[at + 3]).toBe(before[at + 3]);
    }
    expect(image.data[(62 * image.width + 60) * 4]).toBeGreaterThan(170);
  });
  it("keeps eye pixels untouched even if a repair region overlaps them", () => {
    const withEye = { ...brow, eyePolygon: [{ x: 50, y: 58 }, { x: 70, y: 58 }, { x: 70, y: 70 }, { x: 50, y: 70 }] };
    const image = pixels(true), before = new Uint8ClampedArray(image.data);
    applyLiveRepair(image, [withEye], patch());
    for (let y = 58; y <= 70; y++) for (let x = 50; x <= 70; x++) {
      const at = (y * image.width + x) * 4;
      expect(image.data.slice(at, at + 4)).toEqual(before.slice(at, at + 4));
    }
  });
  it("maps a captured repair to the currently moving brow rather than leaving it at old screen coordinates", () => {
    const move = (p: { x: number; y: number }) => ({ x: p.x + 20, y: p.y });
    const moved = { ...brow, origin: move(brow.origin), polygon: brow.polygon.map(move), sourcePolygon: brow.sourcePolygon.map(move) };
    const image = pixels(true, 20);
    expect(applyLiveRepair(image, [moved], patch())).toBeGreaterThan(70);
    expect(image.data[(62 * image.width + 80) * 4]).toBeGreaterThan(170);
    expect(image.data[(62 * image.width + 60) * 4]).toBe(180);
  });
  it("rejects a repair after a large scale change", () => {
    const image = pixels(true), before = new Uint8ClampedArray(image.data);
    expect(applyLiveRepair(image, [{ ...brow, length: brow.length * 2 }], patch())).toBe(0);
    expect(image.data).toEqual(before);
  });
  it("preserves fractional, sloped borders and the other protected brow", () => {
    const tilted = { ...brow, polygon: brow.polygon.map(p => ({ x: p.x + 0.3, y: p.y + p.x * 0.023 })) };
    const other = { ...brow, side: "right" as const,
      polygon: [{ x: 56.1, y: 58.2 }, { x: 61.3, y: 57.8 }, { x: 63.7, y: 64.6 }] };
    const image = pixels(true), before = new Uint8ClampedArray(image.data);
    applyLiveRepair(image, [tilted, other], patch());
    for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
      if (!isProtected({ x, y }, [tilted, other])) continue;
      const at = (y * image.width + x) * 4;
      expect(image.data.slice(at, at + 4)).toEqual(before.slice(at, at + 4));
    }
  });
  it("matches the current exposure immediately while a fresh model result is pending", () => {
    const image = pixels(true);
    for (let at = 0; at < image.data.length; at += 4)
      for (let c = 0; c < 3; c++) image.data[at + c] = Math.round(image.data[at + c] * 0.75);
    const repaired = patch();
    repaired.anchors = [{ side: "left", local: { x: 0.5, y: 0.32 }, color: [180, 140, 110] }];
    applyLiveRepair(image, [brow], repaired);
    const at = (62 * image.width + 60) * 4;
    expect(Array.from(image.data.slice(at, at + 3))).toEqual([135, 105, 83]);
  });
  it("matches per-channel camera color changes without modifying protected hair", () => {
    const image = pixels(true), ratios = [0.8, 0.9, 1.1];
    for (let at = 0; at < image.data.length; at += 4)
      for (let c = 0; c < 3; c++) image.data[at + c] = Math.round(image.data[at + c] * ratios[c]);
    const before = new Uint8ClampedArray(image.data), repaired = patch();
    repaired.anchors = [{ side: "left", local: { x: 0.5, y: 0.32 }, color: [180, 140, 110] }];
    applyLiveRepair(image, [brow], repaired);
    const at = (62 * image.width + 60) * 4;
    expect(Array.from(image.data.slice(at, at + 3))).toEqual([144, 126, 121]);
    const inside = (50 * image.width + 60) * 4;
    expect(image.data.slice(inside, inside + 4)).toEqual(before.slice(inside, inside + 4));
  });
  it("erases dark stray hairs while leaving nearby skin-toned camera pixels mostly alone", () => {
    const image = pixels(true), before = new Uint8ClampedArray(image.data);
    applyLiveRepair(image, [brow], patch());
    const hair = (62 * image.width + 60) * 4;
    expect(image.data[hair]).toBeGreaterThan(160);
    // Skin just beside the hair strand should not become a shaded patch.
    const skin = (62 * image.width + 70) * 4;
    expect(Math.abs(image.data[skin] - before[skin])).toBeLessThan(25);
    expect(Math.abs(image.data[skin + 1] - before[skin + 1])).toBeLessThan(25);
  });
});

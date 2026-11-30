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
  it("preserves a moving green threader and its edge while clearing surrounding stray hairs", () => {
    for (const x of [57, 62, 67]) {
      const image = pixels(true);
      for (let y = 57; y <= 66; y++) image.data.set([25, 175, 65, 255], (y * image.width + x) * 4);
      image.data.set([90, 130, 85, 255], (62 * image.width + x + 1) * 4);
      const before = new Uint8ClampedArray(image.data);
      expect(applyLiveRepair(image, [brow], patch())).toBeGreaterThan(0);
      for (let y = 57; y <= 66; y++) {
        const at = (y * image.width + x) * 4;
        expect(image.data.slice(at, at + 4)).toEqual(before.slice(at, at + 4));
      }
      const edge = (62 * image.width + x + 1) * 4;
      expect(image.data.slice(edge, edge + 4)).toEqual(before.slice(edge, edge + 4));
    }
  });
  it("limits invented model colors to current nearby skin instead of painting a foreign background", () => {
    const image = pixels(true), repaired = patch();
    repaired.anchors = [{ side: "left", local: { x: 0.5, y: 0.32 }, color: [180, 140, 110] }];
    for (let y = 55; y < 72; y++) for (let x = 45; x < 80; x++)
      repaired.pixels.data.set([40, 230, 240, 255], (y * image.width + x) * 4);
    expect(applyLiveRepair(image, [brow], repaired)).toBeGreaterThan(0);
    const at = (62 * image.width + 60) * 4;
    for (let c = 0; c < 3; c++) expect(Math.abs(image.data[at + c] - [180, 140, 110][c])).toBeLessThanOrEqual(18);
  });
  it("reaches the lower hair fringe beyond the estimated landmark band while preserving eyelids", () => {
    const image = pixels(), withEye = { ...brow,
      eyePolygon: [{ x: 45, y: 80 }, { x: 80, y: 80 }, { x: 80, y: 95 }, { x: 45, y: 95 }] };
    for (let y = 72; y <= 88; y++) for (let x = 55; x <= 65; x++)
      image.data.set([25, 20, 15, 255], (y * image.width + x) * 4);
    const before = new Uint8ClampedArray(image.data);
    applyLiveRepair(image, [withEye], patch());
    expect(Array.from(image.data.slice((76 * image.width + 60) * 4, (76 * image.width + 60) * 4 + 3))).toEqual([180, 140, 110]);
    for (let y = 80; y <= 95; y++) for (let x = 45; x <= 80; x++) {
      const at = (y * image.width + x) * 4;
      expect(image.data.slice(at, at + 4)).toEqual(before.slice(at, at + 4));
    }
  });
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
  it("follows sudden darkening and recovery on the same model patch", () => {
    const repaired = patch();
    repaired.anchors = [{ side: "left", local: { x: 0.5, y: 0.32 }, color: [180, 140, 110] }];
    for (const exposure of [0.35, 0.1, 0.2, 1, 0.45]) {
      const image = pixels(true);
      for (let at = 0; at < image.data.length; at += 4)
        for (let c = 0; c < 3; c++) image.data[at + c] = Math.round(image.data[at + c] * exposure);
      const before = new Uint8ClampedArray(image.data);
      expect(applyLiveRepair(image, [brow], repaired)).toBeGreaterThan(0);
      const hair = (62 * image.width + 60) * 4, inside = (50 * image.width + 60) * 4;
      expect(Array.from(image.data.slice(hair, hair + 3))).toEqual([180, 140, 110].map(c => Math.round(c * exposure)));
      expect(image.data.slice(inside, inside + 4)).toEqual(before.slice(inside, inside + 4));
    }
  });
  it("brightens an older dim repair immediately without a gain ceiling", () => {
    const repaired = patch();
    for (let at = 0; at < repaired.pixels.data.length; at += 4)
      repaired.pixels.data.set([60, 50, 40], at);
    repaired.anchors = [{ side: "left", local: { x: 0.5, y: 0.32 }, color: [60, 50, 40] }];
    const image = pixels(true);
    applyLiveRepair(image, [brow], repaired);
    const at = (62 * image.width + 60) * 4;
    expect(Array.from(image.data.slice(at, at + 3))).toEqual([180, 140, 110]);
  });
  it("follows a large white balance shift without retaining the old warm patch", () => {
    const repaired = patch(), ratios = [0.32, 0.45, 0.7];
    repaired.anchors = [{ side: "left", local: { x: 0.5, y: 0.32 }, color: [180, 140, 110] }];
    const image = pixels(true);
    for (let at = 0; at < image.data.length; at += 4)
      for (let c = 0; c < 3; c++) image.data[at + c] = Math.round(image.data[at + c] * ratios[c]);
    applyLiveRepair(image, [brow], repaired);
    const at = (62 * image.width + 60) * 4;
    expect(Array.from(image.data.slice(at, at + 3))).toEqual([58, 63, 77]);
  });
  it("keeps faint stray-hair residue cleared when the same scene dims", () => {
    const image = pixels(), repaired = patch();
    repaired.anchors = [{ side: "left", local: { x: 0.5, y: 0.32 }, color: [180, 140, 110] }];
    for (let y = 56; y <= 67; y++) for (let x = 50; x <= 75; x++)
      image.data.set([155, 115, 85, 255], (y * image.width + x) * 4);
    for (let at = 0; at < image.data.length; at += 4)
      for (let c = 0; c < 3; c++) image.data[at + c] = Math.round(image.data[at + c] * 0.35);
    applyLiveRepair(image, [brow], repaired);
    const at = (62 * image.width + 60) * 4;
    expect(Array.from(image.data.slice(at, at + 3))).toEqual([63, 49, 39]);
  });
  it("keeps the current camera pixels when all lighting anchors are unusable", () => {
    const repaired = patch(), image = pixels(true);
    repaired.anchors = [{ side: "left", local: { x: 0.5, y: 0.32 }, color: [180, 140, 110] }];
    for (let y = 17; y <= 19; y++) for (let x = 69; x <= 71; x++)
      image.data.set([0, 0, 0, 255], (y * image.width + x) * 4);
    const before = new Uint8ClampedArray(image.data);
    expect(applyLiveRepair(image, [brow], repaired)).toBe(0);
    expect(image.data).toEqual(before);
  });
  it("does not reuse uncorrected repair colors when no exposure samples were captured", () => {
    const image = pixels(true), before = new Uint8ClampedArray(image.data), repaired = patch();
    repaired.anchors = [];
    expect(applyLiveRepair(image, [brow], repaired)).toBe(0);
    expect(image.data).toEqual(before);
  });
  it("ignores a single shadowed sample when the other skin samples agree", () => {
    const image = pixels(true), repaired = patch();
    repaired.anchors = [0.25, 0.5, 0.75].map(x => ({ side: "left", local: { x, y: 0.32 }, color: [180, 140, 110] }));
    for (let at = 0; at < image.data.length; at += 4)
      for (let c = 0; c < 3; c++) image.data[at + c] = Math.round(image.data[at + c] * 0.35);
    for (let y = 17; y <= 19; y++) for (let x = 44; x <= 46; x++)
      image.data.set([12, 10, 8, 255], (y * image.width + x) * 4);
    applyLiveRepair(image, [brow], repaired);
    const at = (62 * image.width + 60) * 4;
    expect(Array.from(image.data.slice(at, at + 3))).toEqual([63, 49, 39]);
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
  it("tapers individual real hair tips instead of preserving a broad shadow band", () => {
    const image = pixels();
    for (let y = 48; y <= 60; y++) {
      image.data.set([25, 20, 15, 255], (y * image.width + 60) * 4);
      for (let x = 85; x <= 95; x++) image.data.set([25, 20, 15, 255], (y * image.width + x) * 4);
    }
    const inside = image.data[(54 * image.width + 60) * 4];
    applyLiveRepair(image, [brow], patch());
    const tip = image.data[(56 * image.width + 60) * 4];
    const denseEdge = image.data[(56 * image.width + 90) * 4];
    expect(tip).toBeLessThan(denseEdge - 10);
    expect(tip).toBeGreaterThan(25);
    expect(image.data[(59 * image.width + 60) * 4]).toBeGreaterThan(170);
    expect(image.data[(54 * image.width + 60) * 4]).toBe(inside);
  });
  it("preserves the same fine hair edge when lighting dims instead of hardening the cut", () => {
    let normalTip = 0;
    for (const exposure of [1, 0.35]) {
      const image = pixels(), repaired = patch();
      repaired.anchors = [{ side: "left", local: { x: 0.5, y: 0.32 }, color: [180, 140, 110] }];
      for (let y = 48; y <= 60; y++) image.data.set([130, 90, 60, 255], (y * image.width + 60) * 4);
      for (let at = 0; at < image.data.length; at += 4)
        for (let c = 0; c < 3; c++) image.data[at + c] = Math.round(image.data[at + c] * exposure);
      applyLiveRepair(image, [brow], repaired);
      const tip = image.data[(56 * image.width + 60) * 4];
      if (exposure === 1) normalTip = tip;
      else expect(Math.abs(tip - normalTip * exposure)).toBeLessThanOrEqual(1);
    }
  });
  it("clears low-contrast dark residue instead of leaving a partially faded grey band", () => {
    const image = pixels();
    for (let y = 56; y <= 67; y++) for (let x = 50; x <= 75; x++)
      image.data.set([155, 115, 85, 255], (y * image.width + x) * 4);
    applyLiveRepair(image, [brow], patch());
    expect(Array.from(image.data.slice((62 * image.width + 60) * 4, (62 * image.width + 60) * 4 + 3))).toEqual([180, 140, 110]);
  });
  it("retains natural skin variation when the model only differs by a few levels", () => {
    const image = pixels(), before = new Uint8ClampedArray(image.data), repaired = patch();
    for (let at = 0; at < repaired.pixels.data.length; at += 4)
      for (let c = 0; c < 3; c++) repaired.pixels.data[at + c] += 3;
    applyLiveRepair(image, [brow], repaired);
    expect(image.data).toEqual(before);
  });
  it("clears a grey halo even when its luminance matches the repaired skin", () => {
    const image = pixels();
    // Almost equal luminance, but a visibly cooler, less saturated hair halo.
    for (let y = 56; y <= 67; y++) for (let x = 50; x <= 75; x++)
      image.data.set([160, 145, 119, 255], (y * image.width + x) * 4);
    applyLiveRepair(image, [brow], patch());
    expect(Array.from(image.data.slice((62 * image.width + 60) * 4, (62 * image.width + 60) * 4 + 3))).toEqual([180, 140, 110]);
  });
  it("removes light stray hair without replacing the wider forehead context", () => {
    const image = pixels();
    for (let y = 56; y <= 67; y++) for (let x = 55; x <= 65; x++)
      image.data.set([225, 215, 200, 255], (y * image.width + x) * 4);
    image.data.set([120, 90, 70, 255], (20 * image.width + 60) * 4);
    applyLiveRepair(image, [brow], patch());
    expect(Array.from(image.data.slice((62 * image.width + 60) * 4, (62 * image.width + 60) * 4 + 3))).toEqual([180, 140, 110]);
    expect(Array.from(image.data.slice((20 * image.width + 60) * 4, (20 * image.width + 60) * 4 + 3))).toEqual([120, 90, 70]);
  });
});

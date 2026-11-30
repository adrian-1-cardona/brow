import { describe, expect, it } from "vitest";
import {
  applyVerifiedPatches,
  browsObstructed,
  handNearBrows,
  lightLevel,
} from "../../src/lib/render";
import { pointInPolygon } from "../../src/lib/geometry";
import { type Brow, type VerifiedPatch } from "../../src/lib/types";
const brow: Brow = {
  side: "left",
  origin: { x: 20, y: 50 },
  axis: { x: 1, y: 0 },
  normal: { x: 0, y: -1 },
  length: 100,
  sourcePolygon: [
    { x: 20, y: 38 },
    { x: 120, y: 38 },
    { x: 120, y: 69 },
    { x: 20, y: 69 },
  ],
  polygon: [
    { x: 20, y: 45 },
    { x: 120, y: 45 },
    { x: 120, y: 55 },
    { x: 20, y: 55 },
  ],
};
function imageFixture() {
  const image = {
    width: 160,
    height: 100,
    data: new Uint8ClampedArray(160 * 100 * 4),
  } as ImageData;
  for (let i = 0; i < image.data.length; i += 4)
    image.data.set([180, 140, 110, 255], i);
  for (let y = 47; y < 67; y++)
    for (let x = 55; x < 65; x++)
      image.data.set([25, 20, 15, 255], (y * 160 + x) * 4);
  return image;
}
const patch: VerifiedPatch = {
  id: "test",
  side: "left",
  u: 0.4,
  v: -0.12,
  radius: 0.045,
  verified: true,
};
describe("obstruction checks", () => {
  it("does not treat a cropped forehead reference as an obstruction", () => {
    const image = imageFixture();
    const move = (p: { x: number; y: number }) => ({ x: p.x, y: p.y - 30 });
    const close = { ...brow, origin: move(brow.origin), sourcePolygon: brow.sourcePolygon.map(move), polygon: brow.polygon.map(move) };
    expect(browsObstructed(image, [close])).toBe(false);
  });
  it("uses natural brow measurements independently of the selected shape or calibration", () => {
    const natural = { origin: brow.origin, axis: brow.axis, normal: brow.normal, length: brow.length };
    const first = { ...brow, observed: natural };
    const adjusted = { ...first, origin: { x: 85, y: 35 }, length: 50,
      axis: { x: 0.96, y: 0.28 }, normal: { x: 0.28, y: -0.96 } };
    const image = imageFixture();
    expect(browsObstructed(image, [first])).toBe(false);
    expect(browsObstructed(image, [adjusted])).toBe(false);
    for (let y = 69; y < 90; y++) for (let x = 0; x < 20; x++)
      image.data.set([20, 18, 15, 255], (y * 160 + x) * 4);
    expect(browsObstructed(image, [first])).toBe(true);
    expect(browsObstructed(image, [adjusted])).toBe(true);
  });
  it("does not mistake the warm inner-brow shadow for a dark tool", () => {
    const image = imageFixture();
    for (let y = 69; y < 90; y++) for (let x = 0; x < 20; x++)
      image.data.set([110, 62, 41, 255], (y * 160 + x) * 4);
    expect(browsObstructed(image, [brow])).toBe(false);
  });
  it("detects a dark obstruction beneath the brow without changing the frame", () => {
    const image = imageFixture();
    for (let y = 69; y < 90; y++)
      for (let x = 0; x < 20; x++)
        image.data.set([20, 18, 15, 255], (y * 160 + x) * 4);
    const before = new Uint8ClampedArray(image.data);
    expect(browsObstructed(image, [brow])).toBe(true);
    expect(image.data).toEqual(before);
  });
});

describe("optional verified touch-ups", () => {
  it("leaves the entire frame untouched without manual verification", () => {
    const image = imageFixture(),
      before = new Uint8ClampedArray(image.data);
    applyVerifiedPatches(image, [brow], [{ ...patch, verified: false }]);
    expect(image.data).toEqual(before);
  });
  it("changes verified dark pixels and preserves every pixel inside the outline and outside the reviewed disc", () => {
    const image = imageFixture(),
      before = new Uint8ClampedArray(image.data);
    applyVerifiedPatches(image, [brow], [patch]);
    let changed = 0;
    for (let y = 0; y < image.height; y++)
      for (let x = 0; x < image.width; x++) {
        const i = (y * image.width + x) * 4;
        const differs = before[i] !== image.data[i];
        if (differs) {
          changed++;
          expect(pointInPolygon({ x, y }, brow.polygon)).toBe(false);
          expect(Math.hypot(x - 60, y - 62)).toBeLessThan(4.5);
        }
        expect(image.data[i + 3]).toBe(before[i + 3]);
      }
    expect(changed).toBeGreaterThan(0);
  });
  it("preserves protected pixels even if an approved patch moves across the boundary", () => {
    const image = imageFixture(),
      before = new Uint8ClampedArray(image.data);
    applyVerifiedPatches(image, [brow], [{ ...patch, v: 0, radius: 0.04 }]);
    expect(image.data).toEqual(before);
  });
  it("rejects edits outside the eyebrow envelope", () => {
    const image = imageFixture(),
      before = new Uint8ClampedArray(image.data);
    applyVerifiedPatches(image, [brow], [{ ...patch, v: -0.6 }]);
    expect(image.data).toEqual(before);
  });
  it("detects only nearby hand fingertips", () => {
    const hand = Array.from({ length: 21 }, () => ({ x: 0, y: 0 }));
    hand[8] = { x: 0.4, y: 0.5 };
    expect(handNearBrows([hand], [brow], 160, 100)).toBe(true);
    expect(handNearBrows([hand], [], 160, 100)).toBe(false);
    expect(lightLevel(imageFixture())).toBeGreaterThan(42);
  });
});

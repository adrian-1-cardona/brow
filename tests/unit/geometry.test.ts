import { describe, expect, it } from "vitest";
import {
  EYE_INDICES,
  EYE_CONTOURS,
  BROW_INDICES,
  coverTransform,
  displayToSource,
  fromBrowLocal,
  isFrontFacing,
  isProtected,
  LandmarkSmoother,
  makeBrows,
  pointInPolygon,
  polygonDistance,
  sourceToDisplay,
  toBrowLocal,
} from "../../src/lib/geometry";
import { defaultCalibration, type Point } from "../../src/lib/types";
import { BrowGuideTracker } from "../../src/lib/brow-guide";
import { rowSpans } from "../../src/lib/render";

function faceFixture(): Point[] {
  const face = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }));
  for (const [side, [inner, outer]] of Object.entries(EYE_INDICES)) {
    face[inner] = { x: side === "left" ? 0.57 : 0.43, y: 0.49 };
    face[outer] = { x: side === "left" ? 0.75 : 0.25, y: 0.47 };
  }
  for (const side of ["left", "right"] as const) {
    const direction = side === "left" ? 1 : -1;
    BROW_INDICES[side].upper.forEach((id, i) => {
      const t = i / 4;
      const x = 0.5 + direction * (0.055 + t * 0.22);
      const y = 0.37 + 0.02 * t - 0.035 * Math.sin(Math.PI * t);
      face[id] = { x, y };
      face[BROW_INDICES[side].lower[i]] = { x, y: y + 0.03 };
    });
  }
  return face;
}
describe("face-relative eyebrow geometry", () => {
  it("protects the actual eyelids without classifying the lower brow fringe as an eye", () => {
    const face = faceFixture();
    for (const side of ["left", "right"] as const) {
      const [inner, outer] = EYE_INDICES[side].map(id => face[id]);
      EYE_CONTOURS[side].forEach((id, i) => {
        const t = i <= 8 ? i / 8 : (16 - i) / 8;
        face[id] = { x: inner.x + (outer.x - inner.x) * t,
          y: inner.y + (outer.y - inner.y) * t + (i <= 8 ? -1 : 1) * Math.sin(t * Math.PI) * 0.025 };
      });
    }
    const result = makeBrows(face, "soft-arch", defaultCalibration(), 800, 600);
    for (const brow of result) {
      expect(brow.eyePolygon).toHaveLength(16);
      for (const id of EYE_CONTOURS[brow.side])
        expect(pointInPolygon({ x: face[id].x * 800, y: face[id].y * 600 }, brow.eyePolygon!)).toBe(true);
      const [a, b] = EYE_INDICES[brow.side].map(id => face[id]);
      const fringe = { x: (a.x + b.x) * 400, y: (a.y + b.y) * 300 - 33 };
      expect(pointInPolygon(fringe, brow.eyePolygon!)).toBe(false);
    }
  });
  it("keeps a protected band around a closed eyelid", () => {
    const face = faceFixture();
    for (const side of ["left", "right"] as const) {
      const [a, b] = EYE_INDICES[side].map(id => face[id]);
      EYE_CONTOURS[side].forEach((id, i) => {
        const t = i <= 8 ? i / 8 : (16 - i) / 8;
        face[id] = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
      });
    }
    for (const brow of makeBrows(face, "soft-arch", defaultCalibration(), 800, 600)) {
      const [a, b] = EYE_INDICES[brow.side].map(id => face[id]);
      const center = { x: (a.x + b.x) * 400, y: (a.y + b.y) * 300 };
      expect(pointInPolygon(center, brow.eyePolygon!)).toBe(true);
      expect(pointInPolygon({ x: center.x, y: center.y - 5 }, brow.eyePolygon!)).toBe(true);
    }
  });
  it("retains eye protection when an occluded eye's corner span collapses", () => {
    const face = faceFixture();
    face[362] = { ...face[263] };
    const brow = makeBrows(face, "soft-arch", defaultCalibration(), 800, 600)[0];
    const center = { x: face[263].x * 800, y: face[263].y * 600 };
    expect(pointInPolygon(center, brow.eyePolygon!)).toBe(true);
    expect(pointInPolygon({ x: center.x - 10, y: center.y + 5 }, brow.eyePolygon!)).toBe(true);
  });
  it("returns no guidelines until a style is explicitly selected", () =>
    expect(
      makeBrows(faceFixture(), null, defaultCalibration(), 800, 600),
    ).toEqual([]));
  it("rejects missing and degenerate landmarks", () => {
    expect(makeBrows([], "straight", defaultCalibration(), 800, 600)).toEqual(
      [],
    );
    expect(
      makeBrows(
        Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 })),
        "straight",
        defaultCalibration(),
        800,
        600,
      ),
    ).toEqual([]);
  });
  it("makes two unfilled, closed-region polygons with a more lifted soft arch", () => {
    const a = makeBrows(
      faceFixture(),
      "straight",
      defaultCalibration(),
      800,
      600,
    );
    const b = makeBrows(
      faceFixture(),
      "soft-arch",
      defaultCalibration(),
      800,
      600,
    );
    expect(a).toHaveLength(2);
    expect(a[0].polygon.length).toBeGreaterThan(30);
    const straightPeak = Math.max(
      ...a[0].polygon.map((p) => toBrowLocal(p, a[0]).y),
    );
    const archPeak = Math.max(
      ...b[0].polygon.map((p) => toBrowLocal(p, b[0]).y),
    );
    expect(archPeak).toBeGreaterThan(straightPeak + 0.04);
    expect(
      pointInPolygon(fromBrowLocal({ x: 0.4, y: 0.02 }, a[0]), a[0].polygon),
    ).toBe(true);
  });
  it("moves with translated, scaled and rotated facial landmarks", () => {
    const face = faceFixture(),
      before = makeBrows(face, "straight", defaultCalibration(), 800, 600)[0];
    const moved = face.map((p) => ({ x: p.x + 0.06, y: p.y + 0.1 }));
    const after = makeBrows(
      moved,
      "straight",
      defaultCalibration(),
      800,
      600,
    )[0];
    expect(after.origin.x - before.origin.x).toBeCloseTo(48);
    expect(after.origin.y - before.origin.y).toBeCloseTo(60);
    const larger = makeBrows(
      face,
      "straight",
      defaultCalibration(),
      1600,
      1200,
    )[0];
    expect(larger.length).toBeCloseTo(before.length * 2);
    const local = { x: 0.6, y: -0.17 };
    expect(toBrowLocal(fromBrowLocal(local, before), before).x).toBeCloseTo(
      local.x,
    );
    expect(toBrowLocal(fromBrowLocal(local, before), before).y).toBeCloseTo(
      local.y,
    );
  });
  it("follows the brows when their height changes independently of the eyes", () => {
    const face = faceFixture();
    const before = makeBrows(face, "straight", defaultCalibration(), 800, 600);
    for (const indices of Object.values(BROW_INDICES))
      for (const id of [...indices.upper, ...indices.lower]) face[id].y -= 0.06;
    const after = makeBrows(face, "straight", defaultCalibration(), 800, 600);
    after.forEach((brow, i) => {
      expect(brow.origin.y - before[i].origin.y).toBeCloseTo(-36);
      expect(brow.origin.x).toBeCloseTo(before[i].origin.x);
      expect(brow.sourcePolygon[0].y).toBeCloseTo(
        before[i].sourcePolygon[0].y - 36,
      );
    });
  });
  it("calibrates one brow without changing the other", () => {
    const calibration = defaultCalibration(),
      face = faceFixture();
    const before = makeBrows(face, "straight", calibration, 800, 600);
    calibration.left.y = 0.04;
    calibration.left.rotation = 4;
    const after = makeBrows(face, "straight", calibration, 800, 600);
    expect(after[0].origin.y).toBeLessThan(before[0].origin.y);
    expect(after[1]).toEqual(before[1]);
  });

  it.each([
    {
      style: "straight" as const,
      width: 722,
      brows: {
        left: {
          upper: [
            [419, 489],
            [475, 489],
            [523, 492],
            [558, 510],
            [575, 534],
          ],
          lower: [
            [406, 519],
            [467, 509],
            [512, 511],
            [542, 524],
            [561, 543],
          ],
        },
        right: {
          upper: [
            [310, 474],
            [257, 458],
            [208, 447],
            [169, 453],
            [144, 471],
          ],
          lower: [
            [314, 507],
            [259, 479],
            [215, 468],
            [181, 471],
            [157, 484],
          ],
        },
      },
      bounds: { left: [393, 580, 481, 543], right: [130, 326, 441, 509] },
    },
    {
      style: "soft-arch" as const,
      width: 721,
      brows: {
        left: {
          upper: [
            [420, 486],
            [475, 485],
            [523, 489],
            [558, 507],
            [575, 532],
          ],
          lower: [
            [407, 517],
            [467, 505],
            [512, 508],
            [542, 521],
            [561, 541],
          ],
        },
        right: {
          upper: [
            [310, 470],
            [256, 452],
            [208, 441],
            [169, 447],
            [143, 467],
          ],
          lower: [
            [314, 503],
            [259, 474],
            [214, 463],
            [181, 467],
            [156, 480],
          ],
        },
      },
      bounds: { left: [393, 579, 477, 543], right: [132, 326, 428, 506] },
    },
  ])(
    "keeps the selected $style shape aligned to the supplied brow landmarks",
    ({ style, width, brows: observed, bounds }) => {
      const face = faceFixture();
      for (const side of ["left", "right"] as const)
        for (const edge of ["upper", "lower"] as const)
          BROW_INDICES[side][edge].forEach((id, i) => {
            face[id] = {
              x: observed[side][edge][i][0] / width,
              y: observed[side][edge][i][1] / 1086,
            };
          });
      const brows = makeBrows(face, style, defaultCalibration(), width, 1086);
      for (const brow of brows) {
        const x = brow.polygon.map((p) => p.x),
          y = brow.polygon.map((p) => p.y);
        const actual = [
          Math.min(...x),
          Math.max(...x),
          Math.min(...y),
          Math.max(...y),
        ];
        if (style === "soft-arch") {
          actual.forEach((value, i) => expect(Math.abs(value - bounds[brow.side][i])).toBeLessThan(2));
        } else {
          // Straight now fits the detected brow instead of reproducing the
          // old photographed arch. It must still cover that person's length.
          const ids = BROW_INDICES[brow.side];
          const observedX = [...ids.upper, ...ids.lower].map(id => face[id].x * width);
          expect(Math.abs(actual[0] - Math.min(...observedX))).toBeLessThan(15);
          expect(Math.abs(actual[1] - Math.max(...observedX))).toBeLessThan(15);
        }
      }
    },
  );

  it.each([false, true])("keeps the reference shape aligned when the head rolls (calibrated: %s)", (adjusted) => {
    const face = faceFixture();
    const calibration = defaultCalibration();
    if (adjusted) {
      calibration.left.x = 0.03; calibration.left.y = 0.02;
      calibration.right.x = -0.025; calibration.right.y = -0.015;
    }
    const rotate = (p: Point) => ({
      x: 400 + (p.x - 400) * Math.cos(0.2) - (p.y - 300) * Math.sin(0.2),
      y: 300 + (p.x - 400) * Math.sin(0.2) + (p.y - 300) * Math.cos(0.2),
    });
    const rolled = face.map((p) => {
      const pixel = rotate({ x: p.x * 800, y: p.y * 600 });
      return { x: pixel.x / 800, y: pixel.y / 600 };
    });
    const before = makeBrows(face, "soft-arch", calibration, 800, 600);
    const after = makeBrows(
      rolled,
      "soft-arch",
      calibration,
      800,
      600,
    );
    before.forEach((brow, side) =>
      brow.polygon.forEach((point, i) => {
        const expected = rotate(point);
        expect(after[side].polygon[i].x).toBeCloseTo(expected.x);
        expect(after[side].polygon[i].y).toBeCloseTo(expected.y);
      }),
    );
  });
});

describe("personal straight brow fit", () => {
  it("keeps the hunter contour attached when moving much closer to the camera", () => {
    const face = faceFixture(), tracker = new BrowGuideTracker();
    const first = tracker.update(makeBrows(face, "straight", defaultCalibration(), 800, 600), "hunter");
    const move = (p: Point) => ({ x: 0.5 + (p.x - 0.5) * 1.65, y: 0.52 + (p.y - 0.5) * 1.65 });
    const close = tracker.update(makeBrows(face.map(move), "straight", defaultCalibration(), 800, 600), "hunter");
    first.forEach((brow, side) => brow.polygon.forEach((p, i) => {
      const expected = move({ x: p.x / 800, y: p.y / 600 });
      expect(close[side].polygon[i].x).toBeCloseTo(expected.x * 800, 7);
      expect(close[side].polygon[i].y).toBeCloseTo(expected.y * 600, 7);
    }));
  });
  const edges = (brow: ReturnType<typeof makeBrows>[number], u: number) => rowSpans(brow.polygon.map(p => {
    const local = toBrowLocal(p, brow); return { x: local.y, y: local.x };
  }), u);
  it.each([0, 0.2])("keeps the subtle hunter angle relative to the face at roll %s", roll => {
    const face = faceFixture().map(p => {
      const x = p.x * 800 - 400, y = p.y * 600 - 300;
      return { x: (400 + x * Math.cos(roll) - y * Math.sin(roll)) / 800,
        y: (300 + x * Math.sin(roll) + y * Math.cos(roll)) / 600 };
    });
    for (const brow of makeBrows(face, "straight", defaultCalibration(), 800, 600)) {
      const a = fromBrowLocal({ x: 0.25, y: edges(brow, 0.25)[0] }, brow);
      const b = fromBrowLocal({ x: 0.60, y: edges(brow, 0.60)[0] }, brow);
      expect(Math.abs((b.x - a.x) * Math.sin(roll) - (b.y - a.y) * Math.cos(roll))).toBeLessThan(3);
    }
  });
  it("keeps both edges of the main body straight while tapering the natural tail", () => {
    for (const brow of makeBrows(faceFixture(), "straight", defaultCalibration(), 800, 600)) {
      const us = [0.22, 0.30, 0.40, 0.50, 0.60];
      for (const side of [0, 1]) {
        const first = edges(brow, us[0])[side], last = edges(brow, us[us.length - 1])[side];
        for (const u of us) {
          const line = first + (last - first) * (u - us[0]) / (us[us.length - 1] - us[0]);
          expect(Math.abs(edges(brow, u)[side] - line) * brow.length).toBeLessThan(0.75);
        }
      }
      const body = edges(brow, 0.5), tail = edges(brow, 0.93);
      expect(tail[1] - tail[0]).toBeLessThan((body[1] - body[0]) * 0.5);
    }
  });
  it("fits natural thickness independently for each brow", () => {
    const face = faceFixture(), before = makeBrows(face, "straight", defaultCalibration(), 800, 600);
    BROW_INDICES.left.upper.forEach((id, i) => {
      face[id].y -= 0.012;
      face[BROW_INDICES.left.lower[i]].y += 0.012;
    });
    const after = makeBrows(face, "straight", defaultCalibration(), 800, 600);
    const thickness = (b: typeof before[number]) => { const e = edges(b, 0.5); return (e[1] - e[0]) * b.length; };
    expect(thickness(after[0])).toBeGreaterThan(thickness(before[0]) + 4);
    expect(after[1]).toEqual(before[1]);
  });
});

describe("collision detection", () => {
  const polygon = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ];
  it.each([
    { x: 5, y: 5 },
    { x: 0, y: 5 },
    { x: 10, y: 10 },
  ])("protects interiors and borders: %o", (p) =>
    expect(pointInPolygon(p, polygon)).toBe(true),
  );
  it("measures proximity beyond the polygon and supports a warning margin", () => {
    expect(polygonDistance({ x: 12, y: 5 }, polygon)).toBe(2);
    const brow = makeBrows(
      faceFixture(),
      "straight",
      defaultCalibration(),
      800,
      600,
    )[0];
    const a = brow.polygon[8], b = brow.polygon[9], span = Math.hypot(b.x - a.x, b.y - a.y);
    const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    let p = { x: middle.x - (b.y - a.y) / span * 2, y: middle.y + (b.x - a.x) / span * 2 };
    if (pointInPolygon(p, brow.polygon))
      p = { x: middle.x + (b.y - a.y) / span * 2, y: middle.y - (b.x - a.x) / span * 2 };
    expect(isProtected(p, [brow])).toBe(false);
    expect(isProtected(p, [brow], 3)).toBe(true);
    expect(isProtected({ x: 0, y: 0 }, [brow], 3)).toBe(false);
  });
});

describe("camera coordinate transformations", () => {
  it.each([
    [1280, 720, 390, 520],
    [640, 480, 1200, 590],
    [1920, 1080, 768, 1024],
  ])(
    "roundtrips crop, resize and mirroring (%i×%i → %i×%i)",
    (sw, sh, dw, dh) => {
      const p = { x: sw * 0.36, y: sh * 0.57 };
      for (const mirror of [true, false]) {
        const displayed = sourceToDisplay(p, sw, sh, dw, dh, mirror);
        const source = displayToSource(displayed, sw, sh, dw, dh, mirror);
        expect(source.x).toBeCloseTo(p.x);
        expect(source.y).toBeCloseTo(p.y);
      }
    },
  );
  it("uses cover cropping with centered offsets", () =>
    expect(coverTransform(800, 600, 400, 600)).toEqual({
      scale: 1,
      x: -200,
      y: 0,
    }));
});

describe("front-facing pose", () => {
  it("keeps the guide when one eye is closed or covered during close-up grooming", () => {
    const face = faceFixture();
    face[454] = { x: 0.78, y: 0.52 };
    face[234] = { x: 0.22, y: 0.52 };
    face[1] = { x: 0.5, y: 0.55 };
    expect(isFrontFacing(face)).toBe(true);
    // Collapse one eye span the way a finger-covered lid can.
    face[362] = { ...face[263] };
    expect(isFrontFacing(face)).toBe(true);
    face[1] = { x: 0.72, y: 0.55 };
    expect(isFrontFacing(face)).toBe(false);
  });
});

describe("tracking stabilization", () => {
  it("does not move the brow when an eye corner is displaced by a finger", () => {
    const smoother = new LandmarkSmoother(), face = faceFixture();
    face[234] = { x: 0.25, y: 0.6 };
    face[454] = { x: 0.75, y: 0.6 };
    face[1] = { x: 0.5, y: 0.58 };
    smoother.update(face, 0.9);
    const closed = face.map(p => ({ ...p }));
    closed[263] = { x: 0.67, y: 0.54 };
    closed[362] = { ...closed[263] };
    const actual = smoother.update(closed, 0.9);
    for (const side of ["left", "right"] as const)
      for (const id of [...BROW_INDICES[side].upper, ...BROW_INDICES[side].lower])
        expect(actual[id]).toEqual(face[id]);
  });
  it("follows a slow, independent brow pull without leaving a smoothing gap", () => {
    const smoother = new LandmarkSmoother(), face = faceFixture();
    smoother.update(face, 0.95);
    const pulled = face.map(p => ({ ...p }));
    for (const id of [...BROW_INDICES.left.upper, ...BROW_INDICES.left.lower]) pulled[id].y += 0.004;
    const actual = smoother.update(pulled, 0.95);
    for (const id of [...BROW_INDICES.left.upper, ...BROW_INDICES.left.lower])
      expect(actual[id].y).toBeCloseTo(pulled[id].y, 10);
    for (const id of BROW_INDICES.right.upper)
      expect(actual[id]).toEqual(face[id]);
  });
  it("tracks close-up zoom and roll with stable facial anchors while an eye is covered", () => {
    const smoother = new LandmarkSmoother(), face = faceFixture();
    face[234] = { x: 0.2, y: 0.55 }; face[454] = { x: 0.8, y: 0.55 };
    face[1] = { x: 0.5, y: 0.6 }; face[4] = { x: 0.5, y: 0.56 };
    face[6] = { x: 0.5, y: 0.42 }; face[168] = { x: 0.5, y: 0.38 };
    face[197] = { x: 0.5, y: 0.45 }; face[195] = { x: 0.5, y: 0.49 };
    const aspect = 800 / 600;
    smoother.update(face, 0.95, aspect);
    const close = face.map(p => {
      const x = (p.x - 0.5) * aspect, y = p.y - 0.5;
      return { x: 0.53 + 1.4 * (x * Math.cos(0.15) - y * Math.sin(0.15)) / aspect,
        y: 0.6 + 1.4 * (x * Math.sin(0.15) + y * Math.cos(0.15)) };
    });
    close[263].y += 0.05;
    close[362] = { ...close[263] };
    const actual = smoother.update(close, 0.95, aspect);
    for (const indices of Object.values(BROW_INDICES))
      for (const id of [...indices.upper, ...indices.lower]) {
        expect(actual[id].x).toBeCloseTo(close[id].x, 10);
        expect(actual[id].y).toBeCloseTo(close[id].y, 10);
      }
  });
  it("follows whole-face translation, scale and roll without smoothing lag", () => {
    const smoother = new LandmarkSmoother();
    const face = faceFixture();
    smoother.update(face, 0.9);
    const moved = face.map(p => ({
      x: 0.55 + 1.1 * ((p.x - 0.5) * Math.cos(0.1) - (p.y - 0.5) * Math.sin(0.1)),
      y: 0.53 + 1.1 * ((p.x - 0.5) * Math.sin(0.1) + (p.y - 0.5) * Math.cos(0.1)),
    }));
    const actual = smoother.update(moved, 0.9);
    for (const indices of Object.values(BROW_INDICES))
      for (const id of [...indices.upper, ...indices.lower]) {
        expect(actual[id].x).toBeCloseTo(moved[id].x, 8);
        expect(actual[id].y).toBeCloseTo(moved[id].y, 8);
      }
  });
  it("attenuates jitter and resets immediately after tracking loss", () => {
    const smoother = new LandmarkSmoother();
    smoother.update([{ x: 0.5, y: 0.5 }], 0.8);
    const result = smoother.update([{ x: 0.501, y: 0.5 }], 0.8);
    expect(result[0].x).toBeGreaterThan(0.5);
    expect(result[0].x).toBeLessThan(0.501);
    smoother.update([], 0.8);
    expect(smoother.update([{ x: 0.7, y: 0.2 }], 0.8)[0].x).toBe(0.7);
  });
});

describe("brow-attached grooming guide", () => {
  const brows = (face: Point[]) => makeBrows(face, "soft-arch", defaultCalibration(), 800, 600);
  it("moves the personal straight shape with the skin without refitting and double-counting a pull", () => {
    const tracker = new BrowGuideTracker(), face = faceFixture();
    const before = makeBrows(face, "straight", defaultCalibration(), 800, 600);
    tracker.update(before, "straight");
    const pulled = face.map(p => ({ ...p }));
    for (const edge of [BROW_INDICES.left.upper, BROW_INDICES.left.lower])
      for (const i of [1, 2, 3]) pulled[edge[i]].y += 20 / 600;
    const after = tracker.update(makeBrows(pulled, "straight", defaultCalibration(), 800, 600), "straight");
    const middle = before[0].polygon.findIndex(p => Math.abs(toBrowLocal(p, before[0]).x - 0.5) < 0.025);
    expect(middle).toBeGreaterThanOrEqual(0);
    const movement = after[0].polygon[middle].y - before[0].polygon[middle].y;
    expect(movement).toBeGreaterThan(18);
    expect(movement).toBeLessThan(22);
  });
  it("follows local downward bending while keeping the other brow and camera pixels separate", () => {
    const tracker = new BrowGuideTracker(), face = faceFixture();
    const before = brows(face);
    tracker.update(before, "soft-arch");
    const pulled = face.map(p => ({ ...p }));
    for (const edge of [BROW_INDICES.left.upper, BROW_INDICES.left.lower]) {
      pulled[edge[1]].y += 0.02;
      pulled[edge[2]].y += 0.04;
      pulled[edge[3]].y += 0.02;
    }
    const unwarped = brows(pulled), after = tracker.update(unwarped, "soft-arch");
    const middle = before[0].polygon.findIndex(p => Math.abs(toBrowLocal(p, before[0]).x - 0.5) < 0.02);
    expect(middle).toBeGreaterThanOrEqual(0);
    expect(after[0].polygon[middle].y - before[0].polygon[middle].y).toBeGreaterThan(20);
    after[1].polygon.forEach((p, i) => {
      expect(p.x).toBeCloseTo(before[1].polygon[i].x, 8);
      expect(p.y).toBeCloseTo(before[1].polygon[i].y, 8);
    });
    expect(after[0].sourcePolygon).toEqual(unwarped[0].sourcePolygon);
    expect(after[0].eyePolygon).toEqual(unwarped[0].eyePolygon);
    expect(unwarped[0].polygon).toEqual(before[0].polygon);
    tracker.update(before, "soft-arch").forEach((b, side) => b.polygon.forEach((p, i) => {
      expect(p.x).toBeCloseTo(before[side].polygon[i].x, 8);
      expect(p.y).toBeCloseTo(before[side].polygon[i].y, 8);
    }));
  });
  it("scales and rolls the same guide when moving closer, with an eyelid closed", () => {
    const tracker = new BrowGuideTracker(), face = faceFixture();
    const before = tracker.update(brows(face), "soft-arch");
    const move = (p: Point): Point => {
      const x = p.x * 800 - 400, y = p.y * 600 - 300;
      return { x: (420 + 1.5 * (x * Math.cos(0.13) - y * Math.sin(0.13))) / 800,
        y: (310 + 1.5 * (x * Math.sin(0.13) + y * Math.cos(0.13))) / 600 };
    };
    const close = face.map(move);
    close[362] = { ...close[263] };
    const after = tracker.update(brows(close), "soft-arch");
    before.forEach((brow, side) => brow.polygon.forEach((p, i) => {
      const expected = move({ x: p.x / 800, y: p.y / 600 });
      expect(after[side].polygon[i].x).toBeCloseTo(expected.x * 800, 8);
      expect(after[side].polygon[i].y).toBeCloseTo(expected.y * 600, 8);
    }));
  });
  it("retains its reference through temporary tracking loss and resets for a new shape", () => {
    const tracker = new BrowGuideTracker(), face = faceFixture();
    tracker.update(brows(face), "first");
    for (const edge of [BROW_INDICES.left.upper, BROW_INDICES.left.lower]) face[edge[2]].y += 0.04;
    const raw = brows(face), pulled = tracker.update(raw, "first");
    tracker.update([], "first");
    expect(tracker.update(raw, "first")).toEqual(pulled);
    expect(tracker.update(raw, "new-shape-or-calibration")).toEqual(raw);
  });
});

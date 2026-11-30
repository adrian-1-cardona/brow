import {
  type Adjustment,
  type Brow,
  type BrowSide,
  type BrowStyle,
  type Calibration,
  type Point,
} from "./types";
import { BROW_PROFILES, fitStraightBrow } from "./brow-profiles";

export const clamp = (n: number, min: number, max: number) =>
  Math.max(min, Math.min(max, n));
export const distance = (a: Point, b: Point) =>
  Math.hypot(a.x - b.x, a.y - b.y);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export const EYE_INDICES = { left: [362, 263], right: [133, 33] } as const;
// Ordered upper lid (inner to outer), then lower lid back to the inner end.
// These are the eye connections exported by the vendored face landmarker.
export const EYE_CONTOURS = {
  left: [362, 398, 384, 385, 386, 387, 388, 466, 263, 249, 390, 373, 374, 380, 381, 382],
  right: [133, 173, 157, 158, 159, 160, 161, 246, 33, 7, 163, 144, 145, 153, 154, 155],
} as const;
export const BROW_INDICES = {
  left: { upper: [336, 296, 334, 293, 300], lower: [285, 295, 282, 283, 276] },
  right: { upper: [107, 66, 105, 63, 70], lower: [55, 65, 52, 53, 46] },
} as const;

export function pointInPolygon(p: Point, polygon: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[j],
      b = polygon[i];
    if (distanceToSegment(p, a, b) < 1e-7) return true;
    if (
      a.y > p.y !== b.y > p.y &&
      p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x
    )
      inside = !inside;
  }
  return inside;
}

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const d = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  const t = d
    ? clamp(((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / d, 0, 1)
    : 0;
  return distance(p, { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) });
}

export function polygonDistance(p: Point, polygon: Point[]): number {
  return pointInPolygon(p, polygon)
    ? 0
    : Math.min(
        ...polygon.map((a, i) =>
          distanceToSegment(p, a, polygon[(i + 1) % polygon.length]),
        ),
      );
}

export const isProtected = (p: Point, brows: Brow[], margin = 0) =>
  brows.some((b) => polygonDistance(p, b.polygon) <= margin);

export function toBrowLocal(p: Point, brow: Pick<Brow, "origin" | "axis" | "normal" | "length">): Point {
  const x = p.x - brow.origin.x,
    y = p.y - brow.origin.y;
  return {
    x: (x * brow.axis.x + y * brow.axis.y) / brow.length,
    y: (x * brow.normal.x + y * brow.normal.y) / brow.length,
  };
}
export function fromBrowLocal(p: Point, brow: Pick<Brow, "origin" | "axis" | "normal" | "length">): Point {
  return {
    x: brow.origin.x + brow.length * (p.x * brow.axis.x + p.y * brow.normal.x),
    y: brow.origin.y + brow.length * (p.x * brow.axis.y + p.y * brow.normal.y),
  };
}

function makeBrow(
  landmarks: Point[],
  side: BrowSide,
  style: BrowStyle,
  adjustment: Adjustment,
  width: number,
  height: number,
): Brow | null {
  const indices = BROW_INDICES[side];
  const pixel = (i: number) => ({
    x: landmarks[i].x * width,
    y: landmarks[i].y * height,
  });
  if (
    [...indices.upper, ...indices.lower, ...EYE_INDICES[side]].some(
      (i) =>
        !landmarks[i] ||
        !Number.isFinite(landmarks[i].x) ||
        !Number.isFinite(landmarks[i].y),
    )
  )
    return null;
  const upper = indices.upper.map(pixel),
    lower = indices.lower.map(pixel);
  const midpoint = (a: Point, b: Point) => ({
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
  });
  const inner = midpoint(upper[0], lower[0]),
    outer = midpoint(upper[4], lower[4]);
  const observedLength = distance(inner, outer);
  if (observedLength < width * 0.025) return null;
  const observedAngle = Math.atan2(outer.y - inner.y, outer.x - inner.x);
  const observedAxis = {
    x: Math.cos(observedAngle),
    y: Math.sin(observedAngle),
  };
  const observedNormal = { x: -observedAxis.y, y: observedAxis.x };
  if (observedNormal.y > 0) {
    observedNormal.x *= -1;
    observedNormal.y *= -1;
  }
  let faceAxis: Point | undefined;
  for (const [a, b] of [[234, 454], [33, 263]]) {
    if (!landmarks[a] || !landmarks[b]) continue;
    const first = pixel(a), second = pixel(b), span = distance(first, second);
    if (!Number.isFinite(span) || span < width * 0.12) continue;
    faceAxis = { x: (second.x - first.x) / span, y: (second.y - first.y) / span };
    break;
  }
  const profile = style === "straight"
    ? fitStraightBrow(upper, lower, { origin: inner, axis: observedAxis, normal: observedNormal, length: observedLength }, faceAxis)
    : BROW_PROFILES[style][side];
  const angle = observedAngle + (adjustment.rotation * Math.PI) / 180;
  const axis = { x: Math.cos(angle), y: Math.sin(angle) };
  const normal = { x: -axis.y, y: axis.x };
  if (normal.y > 0) {
    normal.x *= -1;
    normal.y *= -1;
  }
  const rawLength = observedLength * profile.length;
  const length = rawLength * clamp(adjustment.width, 0.9, 1.12);
  const screenRight = observedAxis.x < 0 ? -1 : 1;
  const brow: Brow = {
    side,
    observed: { origin: inner, axis: observedAxis, normal: observedNormal, length: observedLength },
    origin: {
      x:
        inner.x +
        observedLength *
          (profile.offset[0] * observedAxis.x +
            profile.offset[1] * observedNormal.x) +
        rawLength * (adjustment.x * observedAxis.x * screenRight + adjustment.y * observedNormal.x),
      y:
        inner.y +
        observedLength *
          (profile.offset[0] * observedAxis.y +
            profile.offset[1] * observedNormal.y) +
        rawLength * (adjustment.x * observedAxis.y * screenRight + adjustment.y * observedNormal.y),
    },
    axis,
    normal,
    length,
    polygon: [],
    eyePolygon: (() => {
      const [a, b] = EYE_INDICES[side].map(pixel);
      const span = distance(a, b);
      if (span > 1) {
        const axis = { x: (b.x - a.x) / span, y: (b.y - a.y) / span };
        const normal = { x: -axis.y, y: axis.x };
        if (normal.y > 0) { normal.x *= -1; normal.y *= -1; }
        const contour = EYE_CONTOURS[side].map(id => landmarks[id] ? pixel(id) : { x: NaN, y: NaN });
        const local = contour.map(p => ({
          x: (p.x - a.x) * axis.x + (p.y - a.y) * axis.y,
          y: (p.x - a.x) * normal.x + (p.y - a.y) * normal.y,
        }));
        if (local.every(p => Number.isFinite(p.x + p.y) && p.x >= -span * 0.1 &&
          p.x <= span * 1.1 && Math.abs(p.y) <= span * 0.5)) {
          const padding = Math.max(2.5, span * 0.06);
          return contour.map((p, i) => ({
            x: p.x + axis.x * (2 * local[i].x / span - 1) * padding + normal.x * (i < 9 ? padding : -padding),
            y: p.y + axis.y * (2 * local[i].x / span - 1) * padding + normal.y * (i < 9 ? padding : -padding),
          }));
        }
      }
      // Missing or implausible eyelid points retain conservative protection.
      if (span <= 1) {
        const radius = Math.max(width * 0.025, observedLength * 0.3);
        return [{ x: a.x - radius, y: a.y - radius }, { x: a.x + radius, y: a.y - radius },
          { x: a.x + radius, y: a.y + radius }, { x: a.x - radius, y: a.y + radius }];
      }
      const radius = distance(a, b) * 0.30;
      return [
        { x: a.x + observedNormal.x * radius, y: a.y + observedNormal.y * radius },
        { x: b.x + observedNormal.x * radius, y: b.y + observedNormal.y * radius },
        { x: b.x - observedNormal.x * radius, y: b.y - observedNormal.y * radius },
        { x: a.x - observedNormal.x * radius, y: a.y - observedNormal.y * radius },
      ];
    })(),
    sourcePolygon: [
      ...upper.map((p, i) => {
        const edge = i === 0 ? -0.04 : i === 4 ? 0.04 : 0;
        return {
          x:
            p.x +
            observedLength * (observedNormal.x * 0.09 + observedAxis.x * edge),
          y:
            p.y +
            observedLength * (observedNormal.y * 0.09 + observedAxis.y * edge),
        };
      }),
      ...[...lower]
        .reverse()
        .map((p) => ({
          x: p.x - observedNormal.x * observedLength * 0.13,
          y: p.y - observedNormal.y * observedLength * 0.13,
        })),
    ],
  };
  const points = profile.contour;
  // keep the traced outline smooth between points.
  for (let i = 0; i < points.length; i++) {
    const a = points[(i + points.length - 1) % points.length];
    const b = points[i],
      c = points[(i + 1) % points.length];
    const d = points[(i + 2) % points.length];
    for (let step = 0; step < 4; step++) {
      const t = step / 4;
      const curve = (axis: 0 | 1) =>
        0.5 *
        (2 * b[axis] +
          (-a[axis] + c[axis]) * t +
          (2 * a[axis] - 5 * b[axis] + 4 * c[axis] - d[axis]) * t * t +
          (-a[axis] + 3 * b[axis] - 3 * c[axis] + d[axis]) * t * t * t);
      const x = curve(0);
      const y =
        curve(1) * clamp(adjustment.thickness, 0.85, 1.25) +
        Math.sin(Math.PI * clamp(x, 0, 1)) *
          clamp(adjustment.arch, -0.02, 0.035);
      brow.polygon.push(fromBrowLocal({ x, y }, brow));
    }
  }
  return brow;
}

export function makeBrows(
  face: Point[],
  style: BrowStyle | null,
  calibration: Calibration,
  width: number,
  height: number,
): Brow[] {
  if (!style) return [];
  return (["left", "right"] as const)
    .map((side) =>
      makeBrow(face, side, style, calibration[side], width, height),
    )
    .filter((b): b is Brow => b !== null);
}

export function inBrowRegion(p: Point, brow: Brow) {
  const local = toBrowLocal(p, brow);
  return (
    local.x >= -0.08 && local.x <= 1.08 && local.y >= -0.3 && local.y <= 0.32
  );
}

export function coverTransform(
  sourceWidth: number,
  sourceHeight: number,
  displayWidth: number,
  displayHeight: number,
) {
  const scale = Math.max(
    displayWidth / sourceWidth,
    displayHeight / sourceHeight,
  );
  return {
    scale,
    x: (displayWidth - sourceWidth * scale) / 2,
    y: (displayHeight - sourceHeight * scale) / 2,
  };
}
export function displayToSource(
  p: Point,
  sw: number,
  sh: number,
  dw: number,
  dh: number,
  mirror = true,
): Point {
  const t = coverTransform(sw, sh, dw, dh);
  const x = (p.x - t.x) / t.scale;
  return { x: mirror ? sw - x : x, y: (p.y - t.y) / t.scale };
}
export function sourceToDisplay(
  p: Point,
  sw: number,
  sh: number,
  dw: number,
  dh: number,
  mirror = true,
): Point {
  const t = coverTransform(sw, sh, dw, dh);
  return {
    x: (mirror ? sw - p.x : p.x) * t.scale + t.x,
    y: p.y * t.scale + t.y,
  };
}

// Prefer cheeks/nose over eye spans so a closed or finger-covered eye does not
// drop the red guide during close-up grooming.
export function isFrontFacing(face: Point[]): boolean {
  const leftCheek = face[454],
    rightCheek = face[234],
    nose = face[1];
  if (leftCheek && rightCheek && nose) {
    const width = Math.abs(leftCheek.x - rightCheek.x);
    if (width > 0.12) {
      const mid = (leftCheek.x + rightCheek.x) / 2;
      return Math.abs(nose.x - mid) / width < 0.28;
    }
  }
  const leftOuter = face[263],
    rightOuter = face[33],
    leftInner = face[362],
    rightInner = face[133];
  if (!leftOuter || !rightOuter || !leftInner || !rightInner) return false;
  const leftSpan = Math.abs(leftOuter.x - leftInner.x);
  const rightSpan = Math.abs(rightOuter.x - rightInner.x);
  if (leftSpan < 1e-4 && rightSpan < 1e-4) return false;
  // Close-up or one covered eye: keep the guide if either eye span is usable.
  if (leftSpan < 1e-4 || rightSpan < 1e-4)
    return Math.max(leftSpan, rightSpan) > 0.02;
  return Math.max(leftSpan, rightSpan) / Math.min(leftSpan, rightSpan) < 3.2;
}

export class LandmarkSmoother {
  private previous: Point[] = [];
  reset() {
    this.previous = [];
  }
  update(points: Point[], stability: number, aspect = 1): Point[] {
    if (points.length !== this.previous.length || !points.length) {
      this.previous = points.map((p) => ({ ...p }));
      return this.previous;
    }
    // Follow head translation, scale and roll immediately; smooth only the
    // remaining landmark noise in the moving face's coordinate system.
    let align = (p: Point): Point => ({ ...p });
    const fit = (ids: number[]) => {
      const valid = ids.filter(id => this.previous[id] && points[id] &&
        Number.isFinite(this.previous[id].x + this.previous[id].y + points[id].x + points[id].y));
      if (valid.length < 2) return false;
      const mean = (face: Point[]) => valid.reduce((sum, id) => ({
        x: sum.x + face[id].x / valid.length,
        y: sum.y + face[id].y / valid.length,
      }), { x: 0, y: 0 });
      const a = mean(this.previous), b = mean(points);
      let denominator = 0, real = 0, imaginary = 0;
      for (const id of valid) {
        const dx = (this.previous[id].x - a.x) * aspect, dy = this.previous[id].y - a.y;
        const nx = (points[id].x - b.x) * aspect, ny = points[id].y - b.y;
        denominator += dx * dx + dy * dy;
        real += nx * dx + ny * dy;
        imaginary += ny * dx - nx * dy;
      }
      if (denominator < 1e-6) return false;
      real /= denominator; imaginary /= denominator;
      align = p => ({
        x: b.x + (real * (p.x - a.x) * aspect - imaginary * (p.y - a.y)) / aspect,
        y: b.y + imaginary * (p.x - a.x) * aspect + real * (p.y - a.y),
      });
      return true;
    };
    // A finger closing an eye must not drag the other brow through the head
    // transform. Nose and cheek anchors remain independent of eyelid motion.
    if (!fit([1, 4, 6, 168, 197, 195, 234, 454])) fit([33, 263]);
    const browMotion = new Map<number, Point>();
    for (const indices of Object.values(BROW_INDICES)) {
      const ids = [...indices.upper, ...indices.lower].filter(id => points[id] && this.previous[id]);
      if (ids.length !== 10) continue;
      const residuals = ids.map(id => {
        const old = align(this.previous[id]);
        return { x: points[id].x - old.x, y: points[id].y - old.y };
      });
      const median = (axis: "x" | "y") => {
        const values = residuals.map(p => p[axis]).sort((a, b) => a - b);
        return (values[4] + values[5]) / 2;
      };
      const motion = { x: median("x"), y: median("y") };
      ids.forEach(id => browMotion.set(id, motion));
    }
    this.previous = points.map((p, i) => {
      const old = align(this.previous[i]);
      const motion = browMotion.get(i);
      if (motion) { old.x += motion.x; old.y += motion.y; }
      const movement = distance(p, old);
      // smooth small jitters without lagging behind bigger moves.
      const alpha = clamp(1 - stability + movement * 64, 0.18, 1);
      return { x: lerp(old.x, p.x, alpha), y: lerp(old.y, p.y, alpha) };
    });
    return this.previous;
  }
}

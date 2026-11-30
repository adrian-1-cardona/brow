import { fromBrowLocal, toBrowLocal } from "./geometry";
import type { Brow, BrowSide, Point } from "./types";

// Five skin stations along each brow. Head translation, zoom and roll are
// already handled by Brow's coordinate system; these capture local bending.
function stations(brow: Brow): Point[] {
  return Array.from({ length: 5 }, (_, i) => {
    const upper = toBrowLocal(brow.sourcePolygon[i], brow);
    const lower = toBrowLocal(brow.sourcePolygon[9 - i], brow);
    return { x: (upper.x + lower.x) / 2, y: (upper.y + lower.y) / 2 };
  });
}

function sample(points: Point[], x: number): number {
  if (x <= points[0].x) return points[0].y;
  if (x >= points[points.length - 1].x) return points[points.length - 1].y;
  let i = 0;
  while (i < points.length - 2 && x > points[i + 1].x) i++;
  const a = points[i], b = points[i + 1];
  const previous = points[Math.max(0, i - 1)], next = points[Math.min(points.length - 1, i + 2)];
  const span = b.x - a.x, t = (x - a.x) / span;
  const m0 = (b.y - previous.y) / (b.x - previous.x) * span;
  const m1 = (next.y - a.y) / (next.x - a.x) * span;
  return (2 * t ** 3 - 3 * t ** 2 + 1) * a.y + (t ** 3 - 2 * t ** 2 + t) * m0 +
    (-2 * t ** 3 + 3 * t ** 2) * b.y + (t ** 3 - t ** 2) * m1;
}

export class BrowGuideTracker {
  private key = "";
  private reference = new Map<BrowSide, { stations: Point[]; contour: Point[] }>();

  // Reference coordinates are normalized to each brow, so temporary loss or
  // moving closer must not establish a new, shifted grooming boundary.
  update(brows: Brow[], key: string): Brow[] {
    if (key !== this.key) {
      this.reference.clear();
      this.key = key;
    }
    return brows.map(brow => {
      if (brow.sourcePolygon.length !== 10) return brow;
      const current = stations(brow);
      if (current.some((p, i) => !Number.isFinite(p.x + p.y) ||
        (i > 0 && p.x <= current[i - 1].x))) return brow;
      const reference = this.reference.get(brow.side);
      if (!reference) {
        this.reference.set(brow.side, { stations: current, contour: brow.polygon.map(p => toBrowLocal(p, brow)) });
        return brow;
      }
      return {
        ...brow,
        polygon: reference.contour.map(local => {
          const p = fromBrowLocal(local, brow);
          // Move both edges with the underlying skin while retaining the
          // selected outline's thickness. Never anchor this to the eyelid.
          const shift = (sample(current, local.x) - sample(reference.stations, local.x)) * brow.length;
          return { x: p.x + shift * brow.normal.x, y: p.y + shift * brow.normal.y };
        }),
      };
    });
  }
}

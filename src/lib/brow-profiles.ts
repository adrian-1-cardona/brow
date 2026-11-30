import type { Brow, BrowSide, BrowStyle, Point } from "./types";

export type BrowProfile = {
  offset: [number, number];
  length: number;
  contour: [number, number][];
};

// Fit a parallel-sided body through the observed hair band, with a rounded
// head and the person's own tapered tail. No photographed arch is imposed.
export function fitStraightBrow(upper: Point[], lower: Point[], basis: Pick<Brow, "origin" | "axis" | "normal" | "length">, faceAxis?: Point): BrowProfile {
  const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));
  const local = (p: Point) => {
    const x = p.x - basis.origin.x, y = p.y - basis.origin.y;
    return { x: (x * basis.axis.x + y * basis.axis.y) / basis.length,
      y: (x * basis.normal.x + y * basis.normal.y) / basis.length };
  };
  const stations = upper.map((p, i) => {
    const top = local(p), bottom = local(lower[i]);
    return { x: (top.x + bottom.x) / 2, y: (top.y + bottom.y) / 2, top: top.y, bottom: bottom.y };
  });
  const body = stations.slice(0, 4);
  const meanX = body.reduce((sum, p) => sum + p.x, 0) / body.length;
  const meanY = body.reduce((sum, p) => sum + p.y, 0) / body.length;
  const variance = body.reduce((sum, p) => sum + (p.x - meanX) ** 2, 0);
  const along = faceAxis ? faceAxis.x * basis.axis.x + faceAxis.y * basis.axis.y : 0;
  const across = faceAxis ? faceAxis.x * basis.normal.x + faceAxis.y * basis.normal.y : 0;
  // Straight follows face roll rather than the downward angle of each tail.
  const levelSlope = Math.abs(along) > 0.3 ? across / along
    : variance > 1e-6 ? 0.25 * body.reduce((sum, p) => sum + (p.x - meanX) * (p.y - meanY), 0) / variance : 0;
  // Hunter reference: a low, straight body with a subtle outward lift.
  const slope = levelSlope + 0.025;
  const floor = Math.max(...body.map(p => p.bottom - 0.10 - slope * p.x));
  const ceiling = Math.min(...body.map(p => p.top + 0.07 - slope * p.x));
  const thicknesses = body.map(p => Math.abs(p.top - p.bottom)).sort((a, b) => a - b);
  const measured = (thicknesses[1] + thicknesses[2]) / 2;
  const thickness = Math.max(0.06, Math.min(clamp(measured * 1.15 + 0.03, 0.07, 0.24), (ceiling - floor) * 0.92));
  const intercept = ceiling - floor >= thickness
    ? clamp(meanY - slope * meanX, floor + thickness / 2, ceiling - thickness / 2)
    : (floor + ceiling) / 2;
  const knots = [-0.025, 0.015, 0.13, 0.34, 0.55, 0.78, 0.90, 1.025];
  const widths = [0.16, 0.42, 0.50, 0.50, 0.50, 0.50, 0.24, 0.015];
  const edge = (sign: number): [number, number][] => knots.map((u, i) => {
    const t = clamp((u - 0.78) / 0.245, 0, 1), tail = t * t * (3 - 2 * t);
    const tailHeight = Math.max(stations[4].y, slope * 1.025 + intercept - thickness * 0.35);
    const center = (slope * u + intercept) * (1 - tail) + tailHeight * tail;
    return [(u + 0.03) / 1.06, (center - intercept + sign * thickness * widths[i]) / 1.06];
  });
  return { offset: [-0.03, intercept], length: 1.06, contour: [...edge(-1), ...edge(1).reverse()] };
}

// A flat illustration for the Straight button; live contours are fitted above.
const straightIllustration = fitStraightBrow(
  [0, 0.25, 0.5, 0.75, 1].map(x => ({ x, y: -0.08 })),
  [0, 0.25, 0.5, 0.75, 1].map(x => ({ x, y: 0.08 })),
  { origin: { x: 0, y: 0 }, axis: { x: 1, y: 0 }, normal: { x: 0, y: -1 }, length: 1 },
);

// Soft Arch retains the supplied photographic reference proportions.
export const BROW_PROFILES = {
  straight: { left: straightIllustration, right: straightIllustration },
  "soft-arch": {
    left: {
      offset: [-0.0761, -0.0421],
      length: 1.1392,
      contour: [
        [-0.0019, -0.0911],
        [0.1403, -0.019],
        [0.3053, 0.0526],
        [0.476, 0.0745],
        [0.6569, 0.076],
        [0.8416, 0.0615],
        [1, 0.0126],
        [0.9811, 0.0707],
        [0.8505, 0.1712],
        [0.6979, 0.2441],
        [0.5618, 0.2697],
        [0.3965, 0.249],
        [0.2386, 0.196],
        [0.0807, 0.1431],
        [-0.013, 0.082],
        [-0.0257, -0.0115],
      ],
    },
    right: {
      offset: [-0.0532, -0.0479],
      length: 1.1608,
      contour: [
        [-0.0147, 0.0809],
        [0.155, 0.1416],
        [0.3422, 0.2222],
        [0.5431, 0.275],
        [0.6992, 0.2996],
        [0.8336, 0.2515],
        [0.9579, 0.1458],
        [1, 0.0095],
        [0.8723, 0.073],
        [0.7371, 0.1105],
        [0.566, 0.0977],
        [0.3765, 0.0546],
        [0.1804, -0.004],
        [0.0164, -0.0598],
        [-0.0228, -0.0195],
      ],
    },
  },
} satisfies Record<BrowStyle, Record<BrowSide, BrowProfile>>;

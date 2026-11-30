import type { BrowSide, BrowStyle } from "./types";

export type BrowProfile = {
  offset: [number, number];
  length: number;
  contour: [number, number][];
};

// Traced from the user's chosen full-size Hunter reference. Coordinates run
// from the inner head to the outer tail, with the natural tail tilt removed.
// Both sides mirror the same target; live landmarks only position and scale it.
const referenceHead = { x: 27, y: 610 }, referenceTail = { x: 410, y: 596 };
const referenceLength = Math.hypot(referenceTail.x - referenceHead.x, referenceTail.y - referenceHead.y);
const referenceAxis = { x: (referenceTail.x - referenceHead.x) / referenceLength, y: (referenceTail.y - referenceHead.y) / referenceLength };
const referenceOutline: [number, number][] = [
  [22, 605], [31, 587], [65, 578], [118, 570], [185, 557],
  [250, 546], [292, 538], [333, 549], [372, 571], [410, 596],
  [373, 600], [322, 602], [256, 603], [188, 610], [120, 618],
  [68, 628], [37, 628], [25, 619],
];
export const STRAIGHT_REFERENCE: BrowProfile = {
  offset: [-0.04, -0.025], length: 1.10,
  contour: referenceOutline.map(([px, py]) => {
    const x = px - referenceHead.x, y = py - referenceHead.y;
    return [(x * referenceAxis.x + y * referenceAxis.y) / referenceLength,
      (x * referenceAxis.y - y * referenceAxis.x) / referenceLength];
  }),
};

// Soft Arch retains the supplied photographic reference proportions.
export const BROW_PROFILES = {
  straight: { left: STRAIGHT_REFERENCE, right: STRAIGHT_REFERENCE },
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

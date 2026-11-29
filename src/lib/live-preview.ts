import { clamp, fromBrowLocal, pointInPolygon, toBrowLocal } from "./geometry";
import { browsObstructed, inSpans, rowSpans } from "./render";
import type { Brow, BrowSide, Point } from "./types";

export type PreviewStatus = "waiting" | "preparing" | "unavailable" | "obstructed" | "changed";

// The repair needs context beyond the landmark band, including outer tails.
export function previewPolygon(brow: Brow): Point[] {
  return brow.sourcePolygon.map((p, index) => {
    const local = toBrowLocal(p, brow);
    local.x += index === 0 || index === 9 ? -0.08 : index === 4 || index === 5 ? 0.12 : 0;
    local.y += index < 5 ? 0.27 : -0.02;
    return fromBrowLocal(local, brow);
  });
}

export type RepairPatch = {
  pixels: ImageData;
  brows: Brow[];
  left: number; top: number; width: number; height: number;
  captured: number;
  anchors?: SkinAnchor[];
};

type SkinAnchor = { side: BrowSide; local: Point; color: number[] };

function sampleSkin(image: ImageData, p: Point): number[] | null {
  const x = Math.round(p.x), y = Math.round(p.y);
  if (x < 1 || y < 1 || x >= image.width - 1 || y >= image.height - 1) return null;
  const color = [0, 0, 0];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const at = ((y + dy) * image.width + x + dx) * 4;
    for (let c = 0; c < 3; c++) color[c] += image.data[at + c] / 9;
  }
  return color.reduce((a, b) => a + b, 0) > 60 ? color : null;
}

function captureAnchors(image: ImageData, brows: Brow[]): SkinAnchor[] {
  const anchors: SkinAnchor[] = [];
  for (const brow of brows) {
    const columns = previewPolygon(brow).map(p => {
      const local = toBrowLocal(p, brow);
      return { x: local.y, y: local.x };
    });
    for (const u of [0.25, 0.5, 0.75]) {
      const spans = rowSpans(columns, u);
      if (!spans.length) continue;
      for (const v of [spans[0] - 0.06, spans[spans.length - 1] + 0.06]) {
        const local = { x: u, y: v }, point = fromBrowLocal(local, brow);
        if (brows.some(b => b.eyePolygon && pointInPolygon(point, b.eyePolygon))) continue;
        const color = sampleSkin(image, point);
        if (color) anchors.push({ side: brow.side, local, color });
      }
    }
  }
  return anchors;
}

function exposureGain(image: ImageData, brow: Brow, anchors: SkinAnchor[]): number[] {
  const ratios: number[][] = [[], [], []];
  for (const anchor of anchors) {
    if (anchor.side !== brow.side) continue;
    const color = sampleSkin(image, fromBrowLocal(anchor.local, brow));
    if (!color) continue;
    for (let c = 0; c < 3; c++)
      if (anchor.color[c] > 8) ratios[c].push(color[c] / anchor.color[c]);
  }
  return ratios.map(values => {
    if (!values.length) return 1;
    values.sort((a, b) => a - b);
    return clamp(values[Math.floor(values.length / 2)], 0.6, 1.5);
  });
}

// Called only for pixels already outside the protected scanline spans. Work in
// squared distances so the feather does not repeat square roots for every edge.
function outlineDistance(x: number, y: number, brows: Brow[]): number {
  let squared = Infinity;
  for (const brow of brows) {
    const points = brow.polygon;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const a = points[j], b = points[i];
      const dx = b.x - a.x, dy = b.y - a.y;
      const length = dx * dx + dy * dy;
      const t = length ? clamp(((x - a.x) * dx + (y - a.y) * dy) / length, 0, 1) : 0;
      const ex = x - a.x - t * dx, ey = y - a.y - t * dy;
      squared = Math.min(squared, ex * ex + ey * ey);
    }
  }
  return Math.sqrt(squared);
}

export class LiveStylePreview {
  private patch: RepairPatch | null = null;
  private request: AbortController | null = null;
  private key = "";
  private generation = 0;
  private started = -Infinity;
  private unavailable = false;

  reset() {
    this.generation++;
    this.request?.abort();
    this.request = null;
    this.patch = null;
    this.started = -Infinity;
    this.unavailable = false;
  }

  private async submit(image: ImageData, brows: Brow[], now: number) {
    const generation = this.generation;
    const request = new AbortController();
    this.request = request;
    this.started = now;
    const timeout = setTimeout(() => request.abort(), 15000);
    try {
      const anchors = captureAnchors(image, brows);
      const points = brows.flatMap(previewPolygon);
      const margin = Math.max(...brows.map(b => b.length)) * 0.25;
      const left = Math.max(0, Math.floor(Math.min(...points.map(p => p.x)) - margin));
      const top = Math.max(0, Math.floor(Math.min(...points.map(p => p.y)) - margin));
      const width = Math.min(image.width - left, Math.ceil(Math.max(...points.map(p => p.x)) + margin - left));
      const height = Math.min(image.height - top, Math.ceil(Math.max(...points.map(p => p.y)) + margin - top));
      const raw = document.createElement("canvas");
      raw.width = image.width; raw.height = image.height;
      raw.getContext("2d")!.putImageData(image, 0, 0);
      const crop = document.createElement("canvas");
      crop.width = 256;
      crop.height = clamp(Math.ceil(height / width * 256 / 8) * 8, 64, 256);
      crop.getContext("2d")!.drawImage(raw, left, top, width, height, 0, 0, crop.width, crop.height);
      const mask = document.createElement("canvas");
      mask.width = crop.width; mask.height = crop.height;
      const ctx = mask.getContext("2d")!;
      ctx.fillStyle = "black"; ctx.fillRect(0, 0, mask.width, mask.height);
      ctx.setTransform(mask.width / width, 0, 0, mask.height / height, -left * mask.width / width, -top * mask.height / height);
      const fill = (polygon: Point[], color: string) => {
        ctx.fillStyle = color; ctx.beginPath();
        polygon.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
        ctx.closePath(); ctx.fill();
      };
      // Remove the whole natural brow internally so retained hairs cannot
      // contaminate the skin repair. The live composite restores the interior.
      brows.forEach(b => fill(previewPolygon(b), "white"));
      brows.forEach(b => b.eyePolygon && fill(b.eyePolygon, "black"));
      const response = await fetch("/api/live-preview", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ image: crop.toDataURL("image/png").split(",")[1], mask: mask.toDataURL("image/png").split(",")[1] }),
        signal: request.signal,
      });
      if (!response.ok) {
        if (response.status !== 409) this.unavailable = true;
        return;
      }
      const bitmap = await createImageBitmap(await response.blob());
      if (generation !== this.generation) { bitmap.close(); return; }
      crop.width = bitmap.width; crop.height = bitmap.height;
      crop.getContext("2d")!.drawImage(bitmap, 0, 0); bitmap.close();
      const pixels = crop.getContext("2d")!.getImageData(0, 0, crop.width, crop.height);
      this.patch = { pixels, brows: structuredClone(brows), left, top, width, height, captured: now, anchors };
      this.unavailable = false;
    } catch {
      if (generation === this.generation) this.unavailable = true;
    } finally {
      clearTimeout(timeout);
      if (generation === this.generation) this.request = null;
    }
  }

  render(image: ImageData, brows: Brow[], now: number, key: string): { changed: number; status: PreviewStatus } {
    if (key !== this.key) { this.reset(); this.key = key; }
    if (browsObstructed(image, brows)) {
      this.reset();
      return { changed: 0, status: "obstructed" };
    }
    // Rendering never waits for inference. A single repair refreshes in the
    // background while the current camera, brow interiors and guides stay live.
    if (!this.request && now - this.started > (this.unavailable ? 3000 : 250))
      void this.submit(image, brows, now);
    const patch = this.patch;
    if (!patch || now - patch.captured > 4000)
      return { changed: 0, status: this.unavailable ? "unavailable" : "preparing" };
    const changed = applyLiveRepair(image, brows, patch);
    return { changed, status: changed ? "changed" : "preparing" };
  }
}

const luminance = (r: number, g: number, b: number) =>
  r * 0.2126 + g * 0.7152 + b * 0.0722;

// Sample live skin just outside the hair so plucked pixels keep the current
// camera tone instead of a stamped model shade.
function localSkin(image: ImageData, x: number, y: number, brow: Brow, protectedRows: number[][], eyeRows: number[][]): number[] | null {
  const samples: number[][] = [];
  for (const sign of [1, -1])
    for (const offset of [0.1, 0.15, 0.2, 0.26]) {
      const sx = Math.round(x + brow.normal.x * brow.length * offset * sign);
      const sy = Math.round(y + brow.normal.y * brow.length * offset * sign);
      if (sx < 1 || sy < 1 || sx >= image.width - 1 || sy >= image.height - 1) continue;
      if (protectedRows.some(row => inSpans(sx, row, 1.5)) || eyeRows.some(row => inSpans(sx, row, 0.5))) continue;
      const at = (sy * image.width + sx) * 4;
      const color = [image.data[at], image.data[at + 1], image.data[at + 2]];
      if (luminance(color[0], color[1], color[2]) < 55) continue;
      samples.push(color);
    }
  if (samples.length < 2) return null;
  samples.sort((a, b) => luminance(a[0], a[1], a[2]) - luminance(b[0], b[1], b[2]));
  return samples[Math.floor(samples.length * 0.65)];
}

// Pure per-frame composite: the model result is only a skin texture; every
// protected interior and eye pixel comes from this current camera frame.
export function applyLiveRepair(image: ImageData, brows: Brow[], patch: RepairPatch): number {
    let changed = 0;
    // Measure both brows before changing any pixels. Exposure/white balance
    // then follows the current frame even while the next model job is pending.
    const gains = new Map(brows.map(b => [b.side, exposureGain(image, b, patch.anchors || [])]));
    for (const brow of brows) {
      const captured = patch.brows.find(b => b.side === brow.side);
      if (!captured || Math.abs(brow.axis.x * captured.axis.y - brow.axis.y * captured.axis.x) > 0.3 || brow.length / captured.length < 0.75 || brow.length / captured.length > 1.35) continue;
      const region = previewPolygon(brow);
      const columns = region.map(p => { const local = toBrowLocal(p, brow); return { x: local.y, y: local.x }; });
      const spans = new Map<number, number[]>();
      const minY = Math.max(0, Math.floor(Math.min(...region.map(p => p.y))));
      const maxY = Math.min(image.height - 1, Math.ceil(Math.max(...region.map(p => p.y))));
      const inverseLength = 1 / brow.length;
      const gain = gains.get(brow.side)!;
      const { width: textureWidth, height: textureHeight, data: texture } = patch.pixels;
      // Keep the cut sharp next to the guide so hairs look plucked, then soften
      // only toward the outer repair edge so the patch does not read as a stamp.
      const outerFeather = Math.max(2.5, brow.length * 0.028);
      for (let y = minY; y <= maxY; y++) {
        const source = rowSpans(region, y);
        const protectedRows = brows.flatMap(b => [-0.001, 0, 0.001].map(dy => rowSpans(b.polygon, y + dy)));
        const nearRows = brows.flatMap(b => [-2, 2].map(dy => rowSpans(b.polygon, y + dy)));
        const eyeRows = brows.flatMap(b => b.eyePolygon
          ? [-0.001, 0, 0.001].map(dy => rowSpans(b.eyePolygon!, y + dy)) : []);
        const dy = y - brow.origin.y;
        for (let span = 0; span < source.length; span += 2)
          for (let x = Math.max(0, Math.ceil(source[span])); x <= Math.min(image.width - 1, Math.floor(source[span + 1])); x++) {
            if (protectedRows.some(row => inSpans(x, row, 0.3)) || eyeRows.some(row => inSpans(x, row, 0.001))) continue;
            const dx = x - brow.origin.x;
            const u = (dx * brow.axis.x + dy * brow.axis.y) * inverseLength;
            const v = (dx * brow.normal.x + dy * brow.normal.y) * inverseLength;
            const oldX = captured.origin.x + captured.length * (u * captured.axis.x + v * captured.normal.x);
            const oldY = captured.origin.y + captured.length * (u * captured.axis.y + v * captured.normal.y);
            const sx = (oldX - patch.left) / patch.width * textureWidth;
            const sy = (oldY - patch.top) / patch.height * textureHeight;
            if (sx < 0 || sy < 0 || sx >= textureWidth - 1 || sy >= textureHeight - 1) continue;
            const column = Math.round(u * brow.length);
            let vertical = spans.get(column);
            if (!vertical) {
              vertical = rowSpans(columns, column / brow.length);
              spans.set(column, vertical);
            }
            if (!vertical.length) continue;
            const edge = Math.min(x - source[span], source[span + 1] - x, (v - vertical[0]) * brow.length, (vertical[vertical.length - 1] - v) * brow.length);
            const distance = [...protectedRows, ...nearRows].some(row => inSpans(x, row, 2))
              ? outlineDistance(x, y, brows) : 2;
            // Hard cut beside the red guide; soft only at the far outer rim.
            const guideCut = clamp((distance - 0.15) / 0.85, 0, 1);
            const outer = clamp(edge / outerFeather, 0, 1);
            const cover = guideCut * outer * outer;
            if (!cover) continue;
            const ix = Math.floor(sx), iy = Math.floor(sy), fx = sx - ix, fy = sy - iy;
            const at = (y * image.width + x) * 4;
            const model = [0, 1, 2].map(c =>
              (texture[(iy * textureWidth + ix) * 4 + c] * (1 - fx) * (1 - fy) +
                texture[(iy * textureWidth + ix + 1) * 4 + c] * fx * (1 - fy) +
                texture[((iy + 1) * textureWidth + ix) * 4 + c] * (1 - fx) * fy +
                texture[((iy + 1) * textureWidth + ix + 1) * 4 + c] * fx * fy) * gain[c]);
            const nearby = localSkin(image, x, y, brow, protectedRows, eyeRows);
            // Lean on live nearby skin first; the model only fills gaps so the
            // result looks plucked rather than stamped.
            const skin = nearby
              ? [0, 1, 2].map(c => nearby[c] * 0.72 + model[c] * 0.28)
              : model;
            const cameraLum = luminance(image.data[at], image.data[at + 1], image.data[at + 2]);
            const skinLum = luminance(skin[0], skin[1], skin[2]);
            const hairness = clamp((skinLum - cameraLum - 6) / 36, 0, 1);
            // Skip skin-toned camera pixels entirely — that shaded stamp look
            // came from filling areas that were already skin.
            const alpha = cover * hairness;
            if (alpha < 0.08) continue;
            let differs = false;
            for (let c = 0; c < 3; c++) {
              const value = Math.round(image.data[at + c] * (1 - alpha) + skin[c] * alpha);
              differs ||= value !== image.data[at + c];
              image.data[at + c] = value;
            }
            if (differs) changed++;
          }
      }
    }
    return changed;
}

import { clamp, fromBrowLocal, pointInPolygon, toBrowLocal } from "./geometry";
import { browsObstructed, inSpans, rowSpans } from "./render";
import type { Brow, BrowSide, Point } from "./types";

export type PreviewStatus = "waiting" | "preparing" | "unavailable" | "obstructed" | "changed";

// The repair needs context beyond the landmark band, including outer tails.
function browBand(brow: Brow, above: number, head: number, tail: number): Point[] {
  return brow.sourcePolygon.map((p, index) => {
    const local = toBrowLocal(p, brow);
    local.x += index === 0 || index === 9 ? -head : index === 4 || index === 5 ? tail : 0;
    // Lower landmark estimates can sit well inside dense brow hair. Include
    // the full lower fringe; the separately tracked eyelid clips the repair.
    local.y += index < 5 ? above : -0.12;
    return fromBrowLocal(local, brow);
  });
}

export function previewPolygon(brow: Brow): Point[] {
  return browBand(brow, 0.27, 0.08, 0.12);
}

export type RepairPatch = {
  pixels: ImageData;
  brows: Brow[];
  left: number; top: number; width: number; height: number;
  captured: number;
  anchors?: SkinAnchor[];
};

type SkinAnchor = { side: BrowSide; local: Point; color: number[] };

// Saturated green tools must never become skin-color references or disappear
// beneath a cached repair. Test chroma rather than a fixed camera brightness.
function isGreenTool(r: number, g: number, b: number): boolean {
  return g > r * 1.12 && g > b * 1.08 && g - Math.min(r, b) > 12;
}

function sampleSkin(image: ImageData, p: Point): number[] | null {
  const x = Math.round(p.x), y = Math.round(p.y);
  if (x < 1 || y < 1 || x >= image.width - 1 || y >= image.height - 1) return null;
  const color = [0, 0, 0];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const at = ((y + dy) * image.width + x + dx) * 4;
    if (isGreenTool(image.data[at], image.data[at + 1], image.data[at + 2])) return null;
    for (let c = 0; c < 3; c++) color[c] += image.data[at + c] / 9;
  }
  // Dim skin is still a useful exposure reference. Only reject black or
  // clipped channels, whose ratios cannot reliably describe camera color.
  return color.every(value => value > 4 && value < 251) ? color : null;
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

function exposureGain(image: ImageData, brow: Brow, anchors?: SkinAnchor[]): number[] | null {
  // Pure/offline composites may omit photometric metadata. Live repairs
  // always provide it, including an empty array when no sample was usable.
  if (!anchors) return [1, 1, 1];
  const ratios: number[][] = [[], [], []];
  for (const anchor of anchors) {
    if (anchor.side !== brow.side) continue;
    const point = fromBrowLocal(anchor.local, brow);
    if (brow.eyePolygon && pointInPolygon(point, brow.eyePolygon)) continue;
    const color = sampleSkin(image, point);
    if (!color) continue;
    for (let c = 0; c < 3; c++)
      if (anchor.color[c] > 4 && anchor.color[c] < 251) ratios[c].push(color[c] / anchor.color[c]);
  }
  if (ratios.some(values => !values.length)) return null;
  const gain = ratios.map(values => {
    values.sort((a, b) => a - b);
    return values[Math.floor(values.length / 2)];
  });
  // Never silently cap a large exposure change: that leaves a bright/dark
  // stamp. If the measurement is implausible, leave the camera untouched.
  return gain.every(value => Number.isFinite(value) && value >= 0.08 && value <= 8) ? gain : null;
}

// Use this frame's nearby skin as the color envelope. A model may invent
// texture, but it cannot supply a foreign background or an old shadow color.
function currentSkin(image: ImageData, brow: Brow, gain: number[], anchors?: SkinAnchor[]): { u: number; color: number[] }[] {
  return (anchors || []).filter(a => a.side === brow.side).flatMap(anchor => {
    const color = sampleSkin(image, fromBrowLocal(anchor.local, brow));
    // Reject a tool/shadow crossing one anchor instead of dragging the whole
    // repair toward that outlier. Exposure was measured robustly above.
    const consistent = color && color.every((value, c) => {
      const expected = anchor.color[c] * gain[c];
      return value >= expected * 0.6 && value <= expected * 1.6;
    });
    return consistent ? [{ u: anchor.local.x, color }] : [];
  });
}

function toolMask(image: CameraPixels, brows: Brow[]): Uint8Array {
  const mask = new Uint8Array(image.width * image.height);
  const points = brows.flatMap(previewPolygon);
  const minX = Math.max(0, Math.floor(Math.min(...points.map(p => p.x))) - 2);
  const maxX = Math.min(image.width - 1, Math.ceil(Math.max(...points.map(p => p.x))) + 2);
  const minY = Math.max(0, Math.floor(Math.min(...points.map(p => p.y))) - 2);
  const maxY = Math.min(image.height - 1, Math.ceil(Math.max(...points.map(p => p.y))) + 2);
  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
    const at = (y * image.width + x) * 4;
    if (!isGreenTool(image.data[at], image.data[at + 1], image.data[at + 2])) continue;
    // Include the antialiased rim so it cannot acquire a skin-colored halo.
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++)
      if (x + dx >= 0 && x + dx < image.width && y + dy >= 0 && y + dy < image.height)
        mask[(y + dy) * image.width + x + dx] = 1;
  }
  return mask;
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

type CameraPixels = Pick<ImageData, "width" | "height" | "data">;

// Keep only fine, two-sided ridges near the outline. A dense dark band has a
// dark neighbor on one side and therefore cannot masquerade as a hair tip.
function strandStrength(image: CameraPixels, x: number, y: number, cameraLum: number, skinLum: number, exposure: number): number {
  if (Math.abs(skinLum - cameraLum) < 18 * exposure || x < 2 || y < 2 || x >= image.width - 2 || y >= image.height - 2) return 0;
  let ridge = 0;
  const dark = cameraLum < skinLum;
  for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]])
    for (const radius of [1, 2]) {
      const a = ((y + dy * radius) * image.width + x + dx * radius) * 4;
      const b = ((y - dy * radius) * image.width + x - dx * radius) * 4;
      const first = luminance(image.data[a], image.data[a + 1], image.data[a + 2]);
      const second = luminance(image.data[b], image.data[b + 1], image.data[b + 2]);
      ridge = Math.max(ridge, dark ? Math.min(first, second) - cameraLum : cameraLum - Math.max(first, second));
    }
  return clamp((ridge / exposure - 6) / 20, 0, 1);
}

// Borrow only fine skin detail, never a neighboring patch's color or shadow.
function skinDetail(image: CameraPixels, point: Point): number {
  const x = Math.round(point.x), y = Math.round(point.y);
  if (x < 1 || y < 1 || x >= image.width - 1 || y >= image.height - 1) return 0;
  let sum = 0, low = 255, high = 0;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const at = ((y + dy) * image.width + x + dx) * 4;
    const value = luminance(image.data[at], image.data[at + 1], image.data[at + 2]);
    sum += value; low = Math.min(low, value); high = Math.max(high, value);
  }
  if (low < 20 || high - low > 30) return 0;
  const at = (y * image.width + x) * 4;
  return clamp(luminance(image.data[at], image.data[at + 1], image.data[at + 2]) - sum / 9, -4.5, 4.5);
}

const smoothstep = (value: number) => { const t = clamp(value, 0, 1); return t * t * (3 - 2 * t); };

// Pure per-frame composite: the model result is only a skin texture; every
// protected interior and eye pixel comes from this current camera frame.
export function applyLiveRepair(image: ImageData, brows: Brow[], patch: RepairPatch): number {
    let changed = 0;
    const camera: CameraPixels = { width: image.width, height: image.height, data: new Uint8ClampedArray(image.data) };
    // Measure both brows before changing any pixels. Exposure/white balance
    // then follows the current frame even while the next model job is pending.
    const tools = toolMask(camera, brows);
    const gains = new Map(brows.map(b => [b.side, exposureGain(image, b, patch.anchors)]));
    for (const brow of brows) {
      const gain = gains.get(brow.side);
      if (!gain) continue;
      const skinSamples = currentSkin(image, brow, gain, patch.anchors);
      const captured = patch.brows.find(b => b.side === brow.side);
      if (!captured || Math.abs(brow.axis.x * captured.axis.y - brow.axis.y * captured.axis.x) > 0.3 || brow.length / captured.length < 0.75 || brow.length / captured.length > 1.35) continue;
      // The model needs a wide context mask, but only the natural hair band
      // belongs in the live composite. Keep forehead texture outside it live.
      const region = browBand(brow, 0.07, 0.06, 0.08);
      const columns = region.map(p => { const local = toBrowLocal(p, brow); return { x: local.y, y: local.x }; });
      const spans = new Map<number, number[]>();
      const minY = Math.max(0, Math.floor(Math.min(...region.map(p => p.y))));
      const maxY = Math.min(image.height - 1, Math.ceil(Math.max(...region.map(p => p.y))));
      const inverseLength = 1 / brow.length;
      const { width: textureWidth, height: textureHeight, data: texture } = patch.pixels;
      const outerFeather = Math.max(2.5, brow.length * 0.035);
      const tipWidth = clamp(brow.length * 0.014, 1.8, 2.5);
      const detailStrip = new Map<number, number>();
      const skinColumns = new Map<number, number[]>();
      for (let y = minY; y <= maxY; y++) {
        const source = rowSpans(region, y);
        const protectedRows = brows.flatMap(b => [-0.001, 0, 0.001].map(dy => rowSpans(b.polygon, y + dy)));
        const nearRows = brows.flatMap(b => [-2, 2].map(dy => rowSpans(b.polygon, y + dy)));
        const eyeRows = brows.flatMap(b => b.eyePolygon
          ? [-0.001, 0, 0.001].map(dy => rowSpans(b.eyePolygon!, y + dy)) : []);
        const dy = y - brow.origin.y;
        for (let span = 0; span < source.length; span += 2)
          for (let x = Math.max(0, Math.ceil(source[span])); x <= Math.min(image.width - 1, Math.floor(source[span + 1])); x++) {
            if (tools[y * image.width + x]) continue;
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
            const guideCut = smoothstep((distance - 0.25) / 1.2);
            const cover = guideCut * smoothstep(edge / outerFeather);
            if (!cover) continue;
            const ix = Math.floor(sx), iy = Math.floor(sy), fx = sx - ix, fy = sy - iy;
            const at = (y * image.width + x) * 4;
            const a = (iy * textureWidth + ix) * 4, b = a + 4;
            const c = a + textureWidth * 4, d = c + 4;
            const wa = (1 - fx) * (1 - fy), wb = fx * (1 - fy), wc = (1 - fx) * fy, wd = fx * fy;
            let modelR = (texture[a] * wa + texture[b] * wb + texture[c] * wc + texture[d] * wd) * gain[0];
            let modelG = (texture[a + 1] * wa + texture[b + 1] * wb + texture[c + 1] * wc + texture[d + 1] * wd) * gain[1];
            let modelB = (texture[a + 2] * wa + texture[b + 2] * wb + texture[c + 2] * wc + texture[d + 2] * wd) * gain[2];
            if (skinSamples.length) {
              let localSkin = skinColumns.get(column);
              if (!localSkin) {
                const weights = skinSamples.map(s => 1 / (0.025 + (s.u - column / brow.length) ** 2));
                const total = weights.reduce((a, b) => a + b, 0);
                localSkin = [0, 1, 2].map(c => skinSamples.reduce((sum, s, i) => sum + s.color[c] * weights[i], 0) / total);
                skinColumns.set(column, localSkin);
              }
              const constrain = (value: number, c: number) => clamp(value, localSkin[c] - 18 * gain[c], localSkin[c] + 18 * gain[c]);
              modelR = constrain(modelR, 0); modelG = constrain(modelG, 1); modelB = constrain(modelB, 2);
            }
            const cameraLum = luminance(camera.data[at], camera.data[at + 1], camera.data[at + 2]);
            const skinLum = luminance(modelR, modelG, modelB);
            // Compare every color channel: repaired skin can have the same
            // luminance as a grey hair halo. A brightness-only gate leaves a
            // jagged shadow behind and also misses light-colored stray hairs.
            // Compare in the captured exposure so dimming does not weaken
            // removal and bring a faint hair halo back between model updates.
            const difference = Math.max(Math.abs(modelR - camera.data[at]) / gain[0],
              Math.abs(modelG - camera.data[at + 1]) / gain[1], Math.abs(modelB - camera.data[at + 2]) / gain[2]);
            const removal = smoothstep((difference - 4) / 10);
            if (removal < 0.01) continue;
            const capturedSkinLum = luminance(modelR / gain[0], modelG / gain[1], modelB / gain[2]);
            const tipExposure = capturedSkinLum > 1 ? skinLum / capturedSkinLum : 1;
            const strand = distance < tipWidth ? strandStrength(camera, x, y, cameraLum, skinLum, tipExposure) : 0;
            const keepTip = strand * Math.pow(clamp(1 - distance / tipWidth, 0, 1), 2) * 0.8;
            const alpha = cover * removal * (1 - keepTip);
            if (alpha < 0.01) continue;
            const phase = ((Math.floor(v * brow.length) % 4) + 4) % 4;
            const detailKey = column * 4 + phase;
            let detail = detailStrip.get(detailKey);
            if (detail === undefined) {
              detail = skinDetail(camera, fromBrowLocal({
                x: column / brow.length,
                y: vertical[vertical.length - 1] + 0.04 + phase / brow.length,
              }, brow));
              detailStrip.set(detailKey, detail);
            }
            let differs = false;
            for (let c = 0; c < 3; c++) {
              const skin = (c === 0 ? modelR : c === 1 ? modelG : modelB) + detail;
              const value = Math.round(camera.data[at + c] * (1 - alpha) + skin * alpha);
              differs ||= value !== image.data[at + c];
              image.data[at + c] = value;
            }
            if (differs) changed++;
          }
      }
    }
    return changed;
}

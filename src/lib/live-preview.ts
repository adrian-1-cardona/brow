import { clamp, fromBrowLocal, pointInPolygon, polygonDistance, toBrowLocal } from "./geometry";
import { browsObstructed, inSpans, rowSpans } from "./render";
import type { Brow, Point } from "./types";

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
};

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
      this.patch = { pixels, brows: structuredClone(brows), left, top, width, height, captured: now };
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

// Pure per-frame composite: the model result is only a skin texture; every
// protected interior and eye pixel comes from this current camera frame.
export function applyLiveRepair(image: ImageData, brows: Brow[], patch: RepairPatch): number {
    let changed = 0;
    for (const brow of brows) {
      const captured = patch.brows.find(b => b.side === brow.side);
      if (!captured || Math.abs(brow.axis.x * captured.axis.y - brow.axis.y * captured.axis.x) > 0.3 || brow.length / captured.length < 0.75 || brow.length / captured.length > 1.35) continue;
      const region = previewPolygon(brow);
      const columns = region.map(p => { const local = toBrowLocal(p, brow); return { x: local.y, y: local.x }; });
      const spans = new Map<number, number[]>();
      const minY = Math.max(0, Math.floor(Math.min(...region.map(p => p.y))));
      const maxY = Math.min(image.height - 1, Math.ceil(Math.max(...region.map(p => p.y))));
      for (let y = minY; y <= maxY; y++) {
        const source = rowSpans(region, y);
        const protectedRows = brows.flatMap(b => [-0.001, 0, 0.001].map(dy => rowSpans(b.polygon, y + dy)));
        const nearRows = brows.flatMap(b => [-2, 2].map(dy => rowSpans(b.polygon, y + dy)));
        for (let span = 0; span < source.length; span += 2)
          for (let x = Math.max(0, Math.ceil(source[span])); x <= Math.min(image.width - 1, Math.floor(source[span + 1])); x++) {
            if (protectedRows.some(row => inSpans(x, row, 0.3)) || brows.some(b => b.eyePolygon && pointInPolygon({ x, y }, b.eyePolygon))) continue;
            const local = toBrowLocal({ x, y }, brow);
            const old = fromBrowLocal(local, captured);
            const sx = (old.x - patch.left) / patch.width * patch.pixels.width;
            const sy = (old.y - patch.top) / patch.height * patch.pixels.height;
            if (sx < 0 || sy < 0 || sx >= patch.pixels.width - 1 || sy >= patch.pixels.height - 1) continue;
            const column = Math.round(local.x * brow.length);
            let vertical = spans.get(column);
            if (!vertical) {
              vertical = rowSpans(columns, column / brow.length);
              spans.set(column, vertical);
            }
            if (!vertical.length) continue;
            const edge = Math.min(x - source[span], source[span + 1] - x, (local.y - vertical[0]) * brow.length, (vertical[vertical.length - 1] - local.y) * brow.length);
            const distance = [...protectedRows, ...nearRows].some(row => inSpans(x, row, 2))
              ? Math.min(...brows.map(b => polygonDistance({ x, y }, b.polygon))) : 2;
            const alpha = clamp(edge / Math.max(2, brow.length * 0.035), 0, 1) * clamp((distance - 0.3) / 1.5, 0, 1);
            if (!alpha) continue;
            const ix = Math.floor(sx), iy = Math.floor(sy), fx = sx - ix, fy = sy - iy;
            const at = (y * image.width + x) * 4;
            let differs = false;
            for (let c = 0; c < 3; c++) {
              const p = patch.pixels, w = p.width, data = p.data;
              const skin = data[(iy * w + ix) * 4 + c] * (1 - fx) * (1 - fy) + data[(iy * w + ix + 1) * 4 + c] * fx * (1 - fy) + data[((iy + 1) * w + ix) * 4 + c] * (1 - fx) * fy + data[((iy + 1) * w + ix + 1) * 4 + c] * fx * fy;
              const value = Math.round(image.data[at + c] * (1 - alpha) + skin * alpha);
              differs ||= value !== image.data[at + c];
              image.data[at + c] = value;
            }
            if (differs) changed++;
          }
      }
    }
    return changed;
}

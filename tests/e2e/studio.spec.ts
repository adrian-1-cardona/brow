import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import {
  makeBrows,
  EYE_CONTOURS,
  sourceToDisplay,
  fromBrowLocal,
  toBrowLocal,
  polygonDistance,
  isProtected,
} from "../../src/lib/geometry";
import { defaultCalibration, type Point } from "../../src/lib/types";
import { previewPolygon } from "../../src/lib/live-preview";

async function streamFixture(page: Page, face?: string, size = { width: 640, height: 480 }) {
  await page.addInitScript(
    ({ face, size }) => {
      const state = window as unknown as {
        fixtureTracks: MediaStreamTrack[];
        fixtureFace: Point[];
        fixtureWorkerErrors: string[];
        fixtureDark: boolean;
        fixtureStray: Point | null;
        fixtureHandReady: boolean;
        fixtureWorkerCount: number;
        fixtureShift: number;
        fixtureBrightness: number;
        fixtureZoom: number;
        fixtureTurn: number;
        fixtureTool: Point | null;
      };
      state.fixtureTracks = [];
      state.fixtureWorkerErrors = [];
      state.fixtureDark = false;
      state.fixtureStray = null;
      state.fixtureHandReady = false;
      state.fixtureWorkerCount = 0;
      state.fixtureShift = 0;
      state.fixtureBrightness = 1;
      state.fixtureZoom = 1;
      state.fixtureTurn = 0;
      state.fixtureTool = null;
      const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker {
        constructor(url: string | URL, options?: WorkerOptions) {
          super(url, options);
          state.fixtureWorkerCount++;
          this.addEventListener("message", (event) => {
            if (event.data.type === "result") {
              if (event.data.face.length && state.fixtureTurn) event.data.face[1].x += state.fixtureTurn;
              state.fixtureFace = event.data.face;
            }
            if (event.data.type === "error")
              state.fixtureWorkerErrors.push(event.data.message);
            if (event.data.type === "hands" && event.data.status === "ready")
              state.fixtureHandReady = true;
          });
        }
      };
      Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
        configurable: true,
        value: async () => {
          const canvas = document.createElement("canvas");
          canvas.width = size.width;
          canvas.height = size.height;
          const ctx = canvas.getContext("2d")!;
          const image = new Image();
          if (face) {
            image.src = face;
            await image.decode();
          }
          let counter = 0;
          const draw = () => {
            if (face) {
              ctx.fillStyle = "#baad8b";
              ctx.fillRect(0, 0, canvas.width, canvas.height);
              const scale = state.fixtureZoom * Math.min(
                canvas.width / image.width,
                canvas.height / image.height,
              );
              ctx.save();
              ctx.filter = `brightness(${state.fixtureBrightness})`;
              ctx.drawImage(
                image,
                (canvas.width - image.width * scale) / 2 + state.fixtureShift,
                (canvas.height - image.height * scale) / 2,
                image.width * scale,
                image.height * scale,
              );
              ctx.restore();
            } else {
              ctx.fillStyle = "#baad8b";
              ctx.fillRect(0, 0, 640, 480);
            }
            // change the corner so we can check both views stay live.
            ctx.fillStyle = counter++ % 2 ? "#c0a080" : "#8090a0";
            ctx.fillRect(0, 0, 40, 40);
            if (state.fixtureStray) {
              ctx.fillStyle = "#15110e";
              ctx.fillRect(
                Math.round(state.fixtureStray.x) - 1,
                Math.round(state.fixtureStray.y) - 2,
                3,
                5,
              );
            }
            if (state.fixtureTool) {
              ctx.fillStyle = "#19af41";
              ctx.fillRect(state.fixtureTool.x - 2, state.fixtureTool.y - 6, 5, 13);
            }
            if (state.fixtureDark) {
              ctx.fillStyle = "black";
              ctx.fillRect(0, 0, 640, 480);
            }
          };
          draw();
          const timer = setInterval(draw, 100);
          const stream = canvas.captureStream(10);
          const track = stream.getVideoTracks()[0],
            nativeStop = track.stop.bind(track);
          track.stop = () => {
            clearInterval(timer);
            nativeStop();
          };
          state.fixtureTracks.push(track);
          return stream;
        },
      });
    },
    { face, size },
  );
}

test("starts without a style, keeps advanced controls in settings, and fits the viewport", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.getByRole("button", { name: "Enable camera" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: /Hunter/ })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(
    page.getByRole("button", { name: "View proposed result" }),
  ).toBeDisabled();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `/tmp/brow-studio-${test.info().project.name}.png`,
    fullPage: true,
  });
  await page.getByRole("button", { name: "Open settings" }).click();
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  await expect(
    page.getByRole("slider", { name: "Length", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await page.getByRole("button", { name: /Hunter/ }).click();
  await expect(page.getByRole("button", { name: /Hunter/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: /Soft Arch/ }).click();
  await expect(page.getByRole("button", { name: /Hunter/ })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
});

test("provides an installable manifest and reloads the cached shell offline", async ({
  page,
  context,
}) => {
  await page.goto("/");
  const manifest = await (
    await page.request.get("/manifest.webmanifest")
  ).json();
  expect(manifest.display).toBe("standalone");
  expect(manifest.icons).toHaveLength(3);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller)
      await new Promise<void>((resolve) =>
        navigator.serviceWorker.addEventListener(
          "controllerchange",
          () => resolve(),
          { once: true },
        ),
      );
  });
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Enable camera" }),
  ).toBeVisible();
  await context.setOffline(true);
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Enable camera" }),
  ).toBeVisible();
  await context.setOffline(false);
});

test("handles permission denial with actionable recovery", async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
      value: async () => {
        throw new DOMException("Denied", "NotAllowedError");
      },
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByText(/Camera access was denied/)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Try camera again" }),
  ).toBeVisible();
});

test("runs the real vision worker, compares synchronized live frames, drags by pointer and releases camera tracks", async ({
  page,
  isMobile,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await streamFixture(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.locator(".tracking-status")).toHaveText(
    "Looking for your face…",
    { timeout: 45000 },
  );
  await page.getByRole("button", { name: /Hunter/ }).click();
  await page.getByRole("button", { name: /Soft Arch/ }).click();
  await page.getByRole("button", { name: /Hunter/ }).click();
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { fixtureWorkerCount: number })
          .fixtureWorkerCount,
    ),
  ).toBe(1);
  await page.getByRole("button", { name: "View proposed result" }).click();
  const divider = page.getByRole("slider", {
    name: "Live and proposed comparison divider",
  });
  await expect(divider).toBeVisible();
  const before = await divider.boundingBox();
  await page.mouse.move(
    before!.x + before!.width / 2,
    before!.y + before!.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(before!.x + 70, before!.y + 20);
  await page.mouse.up();
  expect(Number(await divider.getAttribute("aria-valuenow"))).toBeGreaterThan(
    50,
  );
  await divider.focus();
  await page.keyboard.press("Home");
  await expect(divider).toHaveAttribute("aria-valuenow", "8");
  if (isMobile) {
    const session = await page.context().newCDPSession(page);
    const handle = await divider.boundingBox(),
      stage = await page.getByTestId("camera-stage").boundingBox();
    const y = handle!.y + handle!.height / 2;
    await session.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: handle!.x + handle!.width / 2, y }],
    });
    await session.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x: stage!.x + stage!.width * 0.8, y }],
    });
    await session.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await expect
      .poll(async () => Number(await divider.getAttribute("aria-valuenow")))
      .toBeGreaterThan(65);
  }
  // both views should match when there are no guides or edits.
  const synchronized = await page.evaluate(() => {
    const a = document.querySelector<HTMLCanvasElement>(
      '[data-testid="original-canvas"]',
    )!;
    const b = document.querySelector<HTMLCanvasElement>(
      '[data-testid="proposed-canvas"]',
    )!;
    return a.width > 0 && a.toDataURL() === b.toDataURL();
  });
  expect(synchronized).toBe(true);
  await expect(page.getByRole("button", { name: "Finished look", exact: true })).toHaveCount(0);
  await expect(divider).toBeVisible();
  const first = await page
    .getByTestId("original-canvas")
    .evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL());
  await expect
    .poll(() =>
      page
        .getByTestId("original-canvas")
        .evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL()),
    )
    .not.toBe(first);
  await page.getByRole("button", { name: "Stop camera" }).click();
  expect(
    await page.evaluate(() =>
      (
        window as unknown as { fixtureTracks: MediaStreamTrack[] }
      ).fixtureTracks.every((track) => track.readyState === "ended"),
    ),
  ).toBe(true);
  expect(
    await page.evaluate(() => document.querySelectorAll("video").length),
  ).toBe(0);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { fixtureWorkerErrors: string[] })
          .fixtureWorkerErrors,
    ),
  ).toEqual([]);
  expect(errors).toEqual([]);
});

for (const [style, label] of [["straight", "Hunter"], ["soft-arch", "Soft Arch"]] as const) {
test(`automatically trims an additional camera frame in ${style} while preserving both protected brows and eye areas`, async ({ page }) => {
  test.skip(
    !process.env.BROW_TEST_PREVIEW,
    "Supply BROW_TEST_PREVIEW to replay a local camera frame without portrait-specific manual touch-ups.",
  );
  const data = await readFile(process.env.BROW_TEST_PREVIEW!);
  await streamFixture(page, "data:image/png;base64," + data.toString("base64"));
  await page.goto("/");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.locator(".tracking-status")).toHaveText("Face tracking active", { timeout: 45000 });
  await page.getByRole("button", { name: new RegExp(label) }).click();
  await page.getByRole("button", { name: "View proposed result" }).click();
  await expect(page.getByText("Virtual preview · estimate", { exact: true })).toBeVisible();
  await expect(page.locator(".review-instruction")).not.toBeVisible();
  const result = await page.getByTestId("proposed-canvas").evaluate((canvas: HTMLCanvasElement) => {
    const width = canvas.width, height = canvas.height;
    const after = canvas.getContext("2d")!.getImageData(0, 0, width, height).data;
    const mirror = document.querySelector<HTMLCanvasElement>('[data-testid="original-canvas"]')!;
    const guided = mirror.getContext("2d")!.getImageData(0, 0, width, height).data;
    const raw = document.createElement("canvas"); raw.width = width; raw.height = height;
    const ctx = raw.getContext("2d")!;
    ctx.drawImage(document.querySelector<HTMLVideoElement>(".camera-source")!, 0, 0, width, height);
    const camera = ctx.getImageData(0, 0, width, height).data;
    const ink = new Uint8Array(width * height);
    for (let pixel = 0; pixel < ink.length; pixel++) {
      const at = pixel * 4, alpha = (guided[at] - camera[at]) / (255 - camera[at]);
      // A thin antialiased red line need not contain a fully opaque red pixel.
      if (Number.isFinite(alpha) && alpha > 0.15 && alpha <= 1.01 &&
        Math.abs(guided[at + 1] - (camera[at + 1] * (1 - alpha) + 64 * alpha)) < 3 &&
        Math.abs(guided[at + 2] - (camera[at + 2] * (1 - alpha) + 78 * alpha)) < 3) ink[pixel] = 1;
    }
    let protectedSamples = 0, protectedChanges = 0;
    // Read the actual red contour, including its skin deformation. Rebuilding
    // a static profile from the worker's unsmoothed landmarks checks a
    // different boundary than the one the user is currently seeing.
    for (let x = 0; x < width; x++) {
      const edges: number[] = [];
      for (let y = 100; y < height; y++) {
        if (ink[y * width + x]) edges.push(y);
      }
      if (edges.length < 2) continue;
      const top = edges[0], bottom = edges[edges.length - 1];
      if (bottom - top > height * 0.2) continue;
      for (let y = top + 3; y <= bottom - 3; y++) {
        let nearInk = false;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++)
          if (x + dx >= 0 && x + dx < width && ink[(y + dy) * width + x + dx]) nearInk = true;
        if (nearInk) continue;
        const at = (y * width + x) * 4;
        protectedSamples++;
        if ([0, 1, 2].some(c => guided[at + c] !== after[at + c])) protectedChanges++;
      }
    }
    const changes: Point[] = [];
    // Both displayed frames carry the same guide. Comparing them excludes
    // the red drawing itself from the set of virtually removed hair pixels.
    for (let y = 100; y < height; y++)
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        if ([0, 1, 2].some(c => guided[i + c] !== after[i + c])) changes.push({ x, y });
      }
    return { changes, protectedSamples, protectedChanges, width, height,
      face: (window as unknown as { fixtureFace: Point[] }).fixtureFace };
  });
  const brows = makeBrows(result.face, style, defaultCalibration(), result.width, result.height);
  // Check the visible eyelids plus a small buffer independently of the
  // renderer's larger protection polygon. A corner rectangle includes brow
  // fringe above the lids and used to classify that necessary trim as an edit
  // to an eye.
  const eyes = Object.values(EYE_CONTOURS).map(ids => ids.map(id => ({
    x: result.face[id].x * result.width, y: result.face[id].y * result.height,
  })));
  expect(result.changes.length).toBeGreaterThan(20);
  expect(result.protectedSamples).toBeGreaterThan(200);
  expect(result.protectedChanges).toBe(0);
  const bands = brows.map(previewPolygon);
  expect(result.changes.filter(point => !bands.some(band => polygonDistance(point, band) < 2)).slice(0, 10)).toEqual([]);
  expect(result.changes.filter(point => eyes.some(eye => polygonDistance(point, eye) <= 2)).slice(0, 10)).toEqual([]);
  await page.screenshot({ path: `/tmp/brow-studio-camera-regression-${style}-${test.info().project.name}.png`, fullPage: true });
  await page.getByRole("button", { name: "Stop camera" }).click();
});

}

test("automatically previews real eyebrow pixels, protects the outline, supports reviewed touch-ups, and pauses on lighting loss", async ({
  page,
}) => {
  test.skip(
    !process.env.BROW_TEST_FACE,
    "Set BROW_TEST_FACE to a local, consented face image for opt-in real-model verification.",
  );
  const data = await readFile(process.env.BROW_TEST_FACE!);
  await streamFixture(
    page,
    "data:image/jpeg;base64," + data.toString("base64"),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(
    page.getByText("Face tracking active", { exact: true }),
  ).toBeVisible({ timeout: 45000 });
  // keep the guide hidden until a style is chosen.
  const outlinePixels = () =>
    page
      .getByTestId("original-canvas")
      .evaluate((canvas: HTMLCanvasElement) => {
        const proposed = document.querySelector<HTMLCanvasElement>(
          '[data-testid="proposed-canvas"]',
        )!;
        const data = canvas
          .getContext("2d")!
          .getImageData(0, 0, canvas.width, canvas.height).data;
        const other = proposed
          .getContext("2d")!
          .getImageData(0, 0, canvas.width, canvas.height).data;
        let n = 0;
        for (let i = 0; i < data.length; i += 4)
          if (data[i] !== other[i] || data[i + 1] !== other[i + 1]) n++;
        return n;
      });
  expect(await outlinePixels()).toBe(0);
  await page.getByRole("button", { name: /Hunter/ }).click();
  await expect.poll(outlinePixels).toBeGreaterThan(20);
  await page.screenshot({
    path: `/tmp/brow-studio-live-${test.info().project.name}.png`,
    fullPage: true,
  });
  await page.getByRole("button", { name: /Soft Arch/ }).click();
  await expect.poll(outlinePixels).toBeGreaterThan(20);
  await page.screenshot({
    path: `/tmp/brow-studio-soft-arch-${test.info().project.name}.png`,
    fullPage: true,
  });
  await page.getByRole("button", { name: /Hunter/ }).click();
  await page.getByRole("button", { name: "Open settings" }).click();
  await page.getByRole("switch", { name: /Detect nearby fingertips/ }).check();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { fixtureHandReady: boolean }).fixtureHandReady,
      ),
    )
    .toBe(true);
  await page
    .getByRole("switch", { name: /Detect nearby fingertips/ })
    .uncheck();
  await page.keyboard.press("Escape");
  await expect(page.locator(".tracking-status")).toHaveText(
    "Face tracking active",
  );
  const face = await page.evaluate(
    () => (window as unknown as { fixtureFace: Point[] }).fixtureFace,
  );
  const dimensions = await page
    .getByTestId("original-canvas")
    .evaluate((canvas: HTMLCanvasElement) => [canvas.width, canvas.height]);
  const brows = makeBrows(
    face,
    "straight",
    defaultCalibration(),
    dimensions[0],
    dimensions[1],
  );
  await page.getByRole("button", { name: "View proposed result" }).click();
  await expect(
    page.getByText("Virtual preview · estimate", { exact: true }),
  ).toBeVisible();
  await expect(page.locator(".review-instruction")).not.toBeVisible();
  const changes = await page
    .getByTestId("proposed-canvas")
    .evaluate((canvas: HTMLCanvasElement) => {
      const raw = document.createElement("canvas");
      raw.width = canvas.width;
      raw.height = canvas.height;
      const ctx = raw.getContext("2d")!;
      ctx.drawImage(
        document.querySelector<HTMLVideoElement>(".camera-source")!,
        0,
        0,
        raw.width,
        raw.height,
      );
      const before = ctx.getImageData(0, 0, raw.width, raw.height).data;
      const after = canvas
        .getContext("2d")!
        .getImageData(0, 0, raw.width, raw.height).data;
      const points: Point[] = [];
      for (let y = 100; y < raw.height; y++)
        for (let x = 0; x < raw.width; x++) {
          const i = (y * raw.width + x) * 4;
          if (Math.abs(before[i] - after[i]) > 3) points.push({ x, y });
        }
      return points;
    });
  expect(changes.length).toBeGreaterThan(20);
  for (const point of changes) {
    expect(
      brows.some((brow) => polygonDistance(point, previewPolygon(brow)) < 2),
    ).toBe(true);
    expect(isProtected(point, brows)).toBe(false);
  }
  await page.screenshot({
    path: `/tmp/brow-studio-auto-${test.info().project.name}.png`,
    fullPage: true,
  });
  await expect(page.getByRole("button", { name: "Finished look", exact: true })).toHaveCount(0);
  await expect(page.getByRole("slider", { name: "Live and proposed comparison divider" })).toBeVisible();
  await page.getByRole("button", { name: /Soft Arch/ }).click();
  await expect(
    page.getByRole("button", { name: "Close comparison" }),
  ).toBeVisible();
  await expect(
    page.getByText("Virtual preview · estimate", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Hunter/ }).click();
  await page.getByRole("button", { name: "Open settings" }).click();
  await page.getByRole("button", { name: "Mark areas on live mirror" }).click();
  const stage = page.getByTestId("camera-stage"),
    rect = await stage.boundingBox();
  const clickLocal = async (u: number, v: number) => {
    const source = fromBrowLocal({ x: u, y: v }, brows[0]);
    const display = sourceToDisplay(
      source,
      dimensions[0],
      dimensions[1],
      rect!.width,
      rect!.height,
    );
    await page.mouse.click(rect!.x + display.x, rect!.y + display.y);
  };
  await clickLocal(0.4, 0.1);
  await expect(
    page.getByText("This area is protected. Stay outside the red outline.", {
      exact: true,
    }),
  ).toBeVisible();
  const stray = fromBrowLocal({ x: 0.4, y: -0.18 }, brows[0]);
  await page.evaluate((point) => {
    (window as unknown as { fixtureStray: Point | null }).fixtureStray = point;
  }, stray);
  const pixel = (panel: "original" | "proposed") =>
    page
      .getByTestId(`${panel}-canvas`)
      .evaluate((canvas: HTMLCanvasElement, point) => {
        const data = canvas
          .getContext("2d")!
          .getImageData(Math.round(point.x), Math.round(point.y), 1, 1).data;
        return (data[0] + data[1] + data[2]) / 3;
      }, stray);
  await expect.poll(() => pixel("original")).toBeLessThan(35);
  await clickLocal(0.4, -0.18);
  await expect(
    page.getByRole("button", { name: "I checked these — apply" }),
  ).toBeVisible();
  expect(await pixel("proposed")).toBeLessThan(35);
  await page.getByRole("button", { name: "I checked these — apply" }).click();
  await expect(
    page.getByText("Virtual preview · estimate", { exact: true }),
  ).toBeVisible();
  await expect.poll(() => pixel("proposed")).toBeGreaterThan(40);
  expect(await pixel("original")).toBeLessThan(35);
  await page.getByRole("button", { name: "Open settings" }).click();
  await page.getByRole("button", { name: "Mark tweezer tip" }).click();
  await clickLocal(0.4, -0.18);
  await expect(
    page.getByText(
      "Tip marked. Assisted tracking can lose small or reflective tools; verify its position yourself.",
      { exact: true },
    ),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "View proposed result", exact: true })
    .click();
  await page.evaluate(() => {
    (window as unknown as { fixtureDark: boolean }).fixtureDark = true;
  });
  await expect(page.locator(".tracking-status")).toHaveText(
    "More light needed",
  );
  await expect(page.getByText("Preview paused", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Stop camera" }).click();
});

test("shows an explicit pause for brows obscured by glasses", async ({
  page,
}) => {
  test.skip(
    !process.env.BROW_TEST_OBSTRUCTION,
    "Supply BROW_TEST_OBSTRUCTION for opt-in obstruction verification.",
  );
  const data = await readFile(process.env.BROW_TEST_OBSTRUCTION!);
  await streamFixture(page, "data:image/png;base64," + data.toString("base64"));
  await page.goto("/");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.locator(".tracking-status")).toHaveText(
    "Face tracking active",
    { timeout: 45000 },
  );
  await page.getByRole("button", { name: /Hunter/ }).click();
  await page.getByRole("button", { name: "View proposed result" }).click();
  await expect(
    page.getByText("Preview paused · brows obscured", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Clear glasses or hair from your brows to preview."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Stop camera" }).click();
});

test("can restart the actual camera tracker offline after loading local vision assets", async ({
  page,
  context,
}) => {
  await streamFixture(page);
  await page.goto("/");
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller)
      await new Promise<void>((resolve) =>
        navigator.serviceWorker.addEventListener(
          "controllerchange",
          () => resolve(),
          { once: true },
        ),
      );
  });
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.locator(".tracking-status")).toHaveText(
    "Looking for your face…",
    { timeout: 45000 },
  );
  await expect
    .poll(() =>
      page.evaluate(async () => {
        return Boolean(await caches.match("/vision/face_landmarker.task"));
      }),
    )
    .toBe(true);
  await page.getByRole("button", { name: "Stop camera" }).click();
  await context.setOffline(true);
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.locator(".tracking-status")).toHaveText(
    "Looking for your face…",
    { timeout: 45000 },
  );
  await page.getByRole("button", { name: "Stop camera" }).click();
  await context.setOffline(false);
});

test("keeps the camera and proposed view moving while a repair is pending, with only one request in flight", async ({ page }) => {
  test.skip(!process.env.BROW_TEST_FACE, "Supply BROW_TEST_FACE for the live pending-repair check.");
  const data = await readFile(process.env.BROW_TEST_FACE!);
  await streamFixture(page, "data:image/jpeg;base64," + data.toString("base64"));
  let requests = 0;
  let release: (() => void) | undefined;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/live-preview", async route => {
    requests++;
    await gate;
    try { await route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"test unavailable"}' }); } catch { /* Camera stop aborts the request. */ }
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByText("Face tracking active", { exact: true })).toBeVisible({ timeout: 45000 });
  await page.getByRole("button", { name: /Soft Arch/ }).click();
  await page.getByRole("button", { name: "View proposed result" }).click();
  await expect(page.getByText("Preparing live preview…", { exact: true })).toBeVisible();
  const pixels = () => page.getByTestId("proposed-canvas").evaluate((canvas: HTMLCanvasElement) =>
    Array.from(canvas.getContext("2d")!.getImageData(10, 10, 1, 1).data).join(","));
  const first = await pixels();
  await expect.poll(pixels).not.toBe(first);
  const second = await pixels();
  await expect.poll(pixels).not.toBe(second);
  expect(requests).toBe(1);
  await page.getByRole("button", { name: "Stop camera" }).click();
  release!();
  await expect(page.getByRole("button", { name: "Enable camera" })).toBeVisible();
});

test("moves the repaired brow with the face between model updates and discards it on style change", async ({ page }) => {
  test.skip(!process.env.BROW_TEST_FACE, "Supply BROW_TEST_FACE for live repair motion verification.");
  await streamFixture(page, "data:image/jpeg;base64," + (await readFile(process.env.BROW_TEST_FACE!)).toString("base64"));
  await page.goto("/");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByText("Face tracking active", { exact: true })).toBeVisible({ timeout: 45000 });
  await page.getByRole("button", { name: /Hunter/ }).click();
  await page.getByRole("button", { name: "View proposed result" }).click();
  await expect(page.getByText("Virtual preview · estimate", { exact: true })).toBeVisible();
  let release: (() => void) | undefined;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/live-preview", async route => {
    await gate;
    try { await route.fulfill({ status: 503, body: "unavailable" }); } catch { /* Aborted by style change/stop. */ }
  });
  type RepairSample = { x: number; y: number; color: number[] };
  const measure = (previous: RepairSample[] = []) => page.getByTestId("proposed-canvas").evaluate((canvas: HTMLCanvasElement, previous) => {
    const raw = document.createElement("canvas"); raw.width = canvas.width; raw.height = canvas.height;
    const ctx = raw.getContext("2d")!;
    ctx.drawImage(document.querySelector<HTMLVideoElement>(".camera-source")!, 0, 0, raw.width, raw.height);
    const camera = ctx.getImageData(0, 0, raw.width, raw.height).data;
    const mirror = document.querySelector<HTMLCanvasElement>('[data-testid="original-canvas"]')!;
    const original = mirror.getContext("2d")!.getImageData(0, 0, raw.width, raw.height).data;
    const after = canvas.getContext("2d")!.getImageData(0, 0, raw.width, raw.height).data;
    const samples: RepairSample[] = [];
    let sum = 0, count = 0;
    for (let y = 100; y < raw.height; y++) for (let x = 0; x < raw.width; x++) {
      const at = (y * raw.width + x) * 4;
      if (original[at] > camera[at] + 20 && original[at] > original[at + 1] * 1.5 && original[at] > original[at + 2] * 1.5) {
        sum += x; count++;
      }
      if (x % 2 === 0 && y % 2 === 0 && Math.abs(original[at] - after[at]) > 20)
        samples.push({ x, y, color: [after[at], after[at + 1], after[at + 2]] });
    }
    let followed = 0;
    for (const p of previous) {
      let found = false;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const x = p.x + 18 + dx, y = p.y + dy;
        if (x < 0 || y < 0 || x >= raw.width || y >= raw.height) continue;
        const at = (y * raw.width + x) * 4;
        if (Math.abs(original[at] - after[at]) > 10 &&
          p.color.every((value, c) => Math.abs(value - after[at + c]) < 20)) found = true;
      }
      if (found) followed++;
    }
    return { guideX: sum / count,
      samples: samples.filter((_, i) => i % Math.max(1, Math.floor(samples.length / 100)) === 0),
      followed: previous.length ? followed / previous.length : 0 };
  }, previous);
  // A personalized contour can change how many pixels each brow removes.
  // Follow the visible guide and translated repaired pixels, not a centroid
  // whose position changes just because the two edit counts differ.
  const before = await measure();
  expect(before.samples.length).toBeGreaterThan(20);
  const originalX = await page.evaluate(() => (window as unknown as { fixtureFace: Point[] }).fixtureFace[33].x);
  await page.evaluate(() => { (window as unknown as { fixtureShift: number }).fixtureShift = 18; });
  await expect.poll(() => page.evaluate(() => (window as unknown as { fixtureFace: Point[] }).fixtureFace[33].x)).toBeGreaterThan(originalX + 0.015);
  await expect.poll(async () => Math.abs((await measure()).guideX - before.guideX - 18), { timeout: 1500 }).toBeLessThan(6);
  await expect.poll(async () => (await measure(before.samples)).followed, { timeout: 1500 }).toBeGreaterThan(0.5);
  await expect(page.getByText("Virtual preview · estimate", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /Soft Arch/ }).click();
  await expect(page.getByText("Preparing live preview…", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Stop camera" }).click();
  release!();
});

test("matches changing camera exposure before the next repair returns", async ({ page }) => {
  test.skip(!process.env.BROW_TEST_FACE, "Supply BROW_TEST_FACE for the live exposure check.");
  await streamFixture(page, "data:image/jpeg;base64," + (await readFile(process.env.BROW_TEST_FACE!)).toString("base64"));
  await page.goto("/");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByText("Face tracking active", { exact: true })).toBeVisible({ timeout: 45000 });
  await page.getByRole("button", { name: /Soft Arch/ }).click();
  await page.getByRole("button", { name: "View proposed result" }).click();
  await expect(page.getByText("Virtual preview · estimate", { exact: true })).toBeVisible();
  const frame = await page.getByTestId("proposed-canvas").evaluate((canvas: HTMLCanvasElement) => ({
    width: canvas.width, height: canvas.height,
    face: (window as unknown as { fixtureFace: Point[] }).fixtureFace,
  }));
  const brows = makeBrows(frame.face, "soft-arch", defaultCalibration(), frame.width, frame.height);
  let release: (() => void) | undefined, blocked = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/live-preview", async route => {
    blocked++;
    await gate;
    try { await route.fulfill({ status: 503, body: "unavailable" }); } catch { /* Stop cancels it. */ }
  });
  await expect.poll(() => blocked).toBe(1);
  // Measure pixels that were actually repaired. A fixed forehead coordinate
  // can pass by measuring only unmodified camera skin outside the trim band.
  const candidates = await page.getByTestId("proposed-canvas").evaluate((canvas: HTMLCanvasElement) => {
    const raw = document.createElement("canvas"); raw.width = canvas.width; raw.height = canvas.height;
    const ctx = raw.getContext("2d")!;
    ctx.drawImage(document.querySelector<HTMLVideoElement>(".camera-source")!, 0, 0, raw.width, raw.height);
    const before = ctx.getImageData(0, 0, raw.width, raw.height).data;
    const after = canvas.getContext("2d")!.getImageData(0, 0, raw.width, raw.height).data;
    const points: { x: number; y: number; red: number }[] = [];
    for (let y = 100; y < raw.height; y += 2) for (let x = 0; x < raw.width; x += 2) {
      const at = (y * raw.width + x) * 4;
      if (after[at] > 70 && Math.abs(after[at] - before[at]) > 15)
        points.push({ x, y, red: after[at] });
    }
    return points;
  });
  const repaired = candidates.filter(p => !isProtected(p, brows, 3) &&
    brows.some(b => polygonDistance(p, previewPolygon(b)) < 1));
  expect(repaired.length).toBeGreaterThan(10);
  const samples = repaired.filter((_, i) => i % Math.max(1, Math.floor(repaired.length / 100)) === 0);
  const ratio = () => page.getByTestId("proposed-canvas").evaluate((canvas: HTMLCanvasElement, points) => {
    const data = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
    const values = points.map(p => data[(p.y * canvas.width + p.x) * 4] / p.red).sort((a, b) => a - b);
    return values[Math.floor(values.length / 2)];
  }, samples);
  for (const exposure of [0.5, 1]) {
    await page.evaluate(value => { (window as unknown as { fixtureBrightness: number }).fixtureBrightness = value; }, exposure);
    await expect.poll(async () => Math.abs(await ratio() - exposure), { timeout: 1500 }).toBeLessThan(0.055);
  }
  await expect(page.getByText("Virtual preview · estimate", { exact: true })).toBeVisible();
  expect(blocked).toBe(1);
  await page.getByRole("button", { name: "Stop camera" }).click();
  release!();
});


test("keeps the Hunter guide during gradual real-model close-up zoom", async ({ page }) => {
  test.skip(!process.env.BROW_TEST_FACE, "Supply BROW_TEST_FACE for close-up tracking.");
  await streamFixture(page, "data:image/png;base64," + (await readFile(process.env.BROW_TEST_FACE!)).toString("base64"));
  await page.goto("/");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByText("Face tracking active", { exact: true })).toBeVisible({ timeout: 45000 });
  await page.getByRole("button", { name: /Hunter/ }).click();
  const span = () => page.evaluate(() => {
    const f = (window as unknown as { fixtureFace: Point[] }).fixtureFace;
    return f?.length ? Math.abs(f[263].x - f[33].x) : 0;
  });
  const initial = await span();
  for (const zoom of [1.1, 1.25, 1.4, 1.5, 1.65, 1.8]) {
    await page.evaluate(z => {
      const state = window as unknown as { fixtureZoom: number; fixtureShift: number };
      state.fixtureZoom = z; state.fixtureShift = Math.max(0, z - 1.4) * 160;
    }, zoom);
    await expect.poll(span, { timeout: 5000 }).toBeGreaterThan(initial * zoom * 0.92);
    await expect(page.getByText("Face tracking active", { exact: true })).toBeVisible();
    await expect.poll(() => page.getByTestId("original-canvas").evaluate((canvas: HTMLCanvasElement) => {
      const other = document.querySelector<HTMLCanvasElement>('[data-testid="proposed-canvas"]')!;
      const a = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
      const b = other.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
      let count = 0;
      for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i] || a[i + 1] !== b[i + 1]) count++;
      return count;
    }), { timeout: 5000 }).toBeGreaterThan(20);
  }
  await page.getByRole("button", { name: "Stop camera" }).click();
});


test("keeps automatic trim active for a tracked turned pose", async ({ page }) => {
  test.skip(!process.env.BROW_TEST_FACE, "Supply BROW_TEST_FACE for turned-pose preview.");
  await streamFixture(page, "data:image/png;base64," + (await readFile(process.env.BROW_TEST_FACE!)).toString("base64"));
  await page.goto("/");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByText("Face tracking active", { exact: true })).toBeVisible({ timeout: 45000 });
  await page.getByRole("button", { name: /Hunter/ }).click();
  await page.evaluate(() => { (window as unknown as { fixtureTurn: number }).fixtureTurn = 0.35; });
  await page.getByRole("button", { name: "View proposed result" }).click();
  await expect(page.getByText("Virtual preview · estimate", { exact: true })).toBeVisible();
  await expect(page.getByText("Face tracking active", { exact: true })).toBeVisible();
  await expect(page.locator(".tracking-hint")).not.toBeVisible();
  await page.getByRole("button", { name: "Stop camera" }).click();
});


test("preserves a full HD camera frame on every viewport while tracking brows", async ({ page }) => {
  test.skip(!process.env.BROW_TEST_FACE, "Supply BROW_TEST_FACE for full HD camera verification.");
  await streamFixture(page, "data:image/png;base64," + (await readFile(process.env.BROW_TEST_FACE!)).toString("base64"), { width: 1920, height: 1080 });
  await page.goto("/");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByText("Face tracking active", { exact: true })).toBeVisible({ timeout: 45000 });
  for (const id of ["original-canvas", "proposed-canvas"]) {
    const size = await page.getByTestId(id).evaluate((canvas: HTMLCanvasElement) => ({ width: canvas.width, height: canvas.height }));
    expect(size).toEqual({ width: 1920, height: 1080 });
  }
  await page.getByRole("button", { name: /Hunter/ }).click();
  await expect(page.getByText("Face tracking active", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Stop camera" }).click();
});


test("removes an outside-guide stray through turns and close-up zoom beside a green tool", async ({ page }) => {
  test.skip(!process.env.BROW_TEST_FACE, "Supply BROW_TEST_FACE for combined trim and zoom verification.");
  await streamFixture(page, "data:image/png;base64," + (await readFile(process.env.BROW_TEST_FACE!)).toString("base64"));
  await page.goto("/");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByText("Face tracking active", { exact: true })).toBeVisible({ timeout: 45000 });
  await page.getByRole("button", { name: /Hunter/ }).click();
  const face = await page.evaluate(() => (window as unknown as { fixtureFace: Point[] }).fixtureFace);
  const brow = makeBrows(face, "straight", defaultCalibration(), 640, 480).find(b => b.side === "right")!;
  const lower = Math.min(...brow.polygon.map(p => toBrowLocal(p, brow)).filter(p => Math.abs(p.x - 0.45) < 0.07).map(p => p.y));
  const mark = fromBrowLocal({ x: 0.45, y: lower - 0.07 }, brow);
  expect(polygonDistance(mark, brow.polygon)).toBeGreaterThan(5);
  expect(polygonDistance(mark, brow.eyePolygon!)).toBeGreaterThan(3);
  await page.getByRole("button", { name: "View proposed result" }).click();
  for (const zoom of [1, 1.2, 1.4, 1.6, 1.8]) {
    const shift = Math.max(0, zoom - 1.4) * 160;
    const point = { x: Math.round(320 + (mark.x - 320) * zoom + shift), y: Math.round(240 + (mark.y - 240) * zoom) };
    await page.evaluate(({zoom, shift, point}) => {
      const state = window as unknown as { fixtureZoom: number; fixtureShift: number; fixtureStray: Point; fixtureTurn: number; fixtureTool: Point };
      state.fixtureZoom = zoom; state.fixtureShift = shift; state.fixtureStray = point;
      // Exercise the old pose gate independently of image scale. This is a
      // landmark regression, not a substitute for a real sideways recording.
      state.fixtureTurn = zoom < 1.4 ? 0.25 : -0.25;
      state.fixtureTool = { x: point.x + 18, y: point.y };
    }, { zoom, shift, point });
    await expect.poll(() => page.getByTestId("proposed-canvas").evaluate((canvas: HTMLCanvasElement, point) => {
      const original = document.querySelector<HTMLCanvasElement>('[data-testid="original-canvas"]')!;
      const a = original.getContext("2d")!.getImageData(point.x, point.y, 1, 1).data;
      const b = canvas.getContext("2d")!.getImageData(point.x, point.y, 1, 1).data;
      return a[0] < 40 && b[0] - a[0] > 35;
    }, point), { timeout: 10000 }).toBe(true);
    await expect(page.getByText("Virtual preview · estimate", { exact: true })).toBeVisible();
    const tool = await page.getByTestId("proposed-canvas").evaluate((canvas: HTMLCanvasElement, point) =>
      Array.from(canvas.getContext("2d")!.getImageData(point.x + 18, point.y, 1, 1).data), point);
    expect(tool).toEqual([25, 175, 65, 255]);
  }
  await page.getByRole("button", { name: "Stop camera" }).click();
});

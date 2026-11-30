# Brow Studio

A private, camera-first eyebrow guide built with Next.js, React, TypeScript, Canvas and MediaPipe. The supplied sketches and Hunter / Soft Arch photographs informed the layout and conservative shape geometry. Reference photographs are not shipped in the application.

## Install and run

For the latest published code on this Mac or Linux checkout, run:

```sh
python run.py
```

The local `run.py` launcher stays in the project folder when you switch branches. It fetches **GitHub's latest `main` commit**, prints its ID and title, and installs, builds and opens that exact version in a separate temporary cache. Your selected branch, edits and uncommitted files stay untouched. Subsequent launches reuse the build if that commit and Node version are unchanged. Internet access and access to the GitHub repository are required; a failed update stops instead of silently showing an older version. Press Ctrl+C to stop the server. If port 3000 is busy, it prints and opens another available port.

The launcher source is committed as `scripts/run_latest.py`. On a fresh clone, or to update the local launcher after pulling changes, install it once with:

```sh
cp scripts/run_latest.py run.py
```

`run.py` is deliberately ignored by Git so even checking out an older branch will leave the command available. It requires Python 3.10+ (3.12 recommended), Node.js 22.20+ and npm 10+. The first run also prepares a local Python environment when needed and downloads the pinned 197 MB repair model; later runs reuse it. Both the app and local repair service stop with Ctrl+C. On systems without a `python` command, use `python3 run.py`. Temporary caches may be removed by the operating system; the next launch rebuilds them.

For UI development on the current branch instead (the red guides work without the repair process; the finished preview requires the local service):

Use Node.js 22.20+ (Node 24 recommended) and npm 10+.

```sh
npm ci
npm run dev
```

Open <http://localhost:3000> and enable the camera. Camera permission is requested only after a click. Microphone access is never requested.

The install step copies the vendored Wasm runtime, builds the classic vision worker and checks the included models against their pinned hashes. Icons and models are stored in the repository. No model download or external service is needed. `npm run assets` rebuilds the worker and copies the runtime. Use a normal development dependency install: the asset builder needs esbuild.

## Using the mirror

1. Enable the camera in soft, even light and face it directly with a relaxed expression.
2. Explicitly select Hunter (recommended) or Soft Arch. No outline appears before selection; click the selected style again to clear it.
3. Check the thin red, unfilled outline. Everything inside it is protected. Select and calibrate the shape with your brows relaxed. The outline then scales as you move closer and bends with local brow movement, including a lowered brow with an eyelid closed. Its upper edge is the top boundary of the selected shape. Calibrate each brow’s position, length, thickness, angle and arch in Settings. Changes are deliberately bounded. If face tracking is lost, the guide disappears until tracking returns.
4. Choose **Finished look** for an automatic, filter-style full-face virtual trim with the red outlines visible. **Show comparison** opens the slider; **View proposed result** opens that comparison directly. No manual marks are needed. Switch styles while comparing. The label identifies this as an estimate; the camera continues moving while the local repair prepares. Check every hair yourself before actual grooming.
5. Drag the divider with a mouse or finger. Arrow keys move the focused divider; Home and End move it to the limits. Both sides use exactly the same captured camera frame. Optional extra touch-ups live in Settings: mark an area, inspect it, then choose **I checked these — apply**. Unverified marks add no extra changes.
6. Stop the camera when finished. Switching tabs, backgrounding the browser or leaving the page also releases all camera tracks and terminates the worker. Return and enable the camera again to resume.

Automatic edits stay outside the protected outline and inside the brow repair region. Extra reviewed marks clear on tracking interruption, poor light, unsuitable head angle, stopping the camera, changing style or editing calibration. If the obstruction check detects a dark object beneath the brow, the preview pauses and asks you to clear glasses or hair. Cropped brow frames are processed in memory by a private loopback-only Python service on this computer. They are never written to disk or sent to an external service. Face landmarks and calibration stay in the browser.

## Verification

```sh
npm run lint
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
python3 -m unittest discover -s tests/launcher
```

`npm run check` runs lint, types, unit tests and the production build. Browser tests start the production server, so build first. The suite covers desktop, iPhone-sized and iPad-sized Chromium views, permission denial, the actual local vision worker, synchronized moving camera frames, pointer and keyboard comparison, and camera-track release.

The real-face integration test is opt-in to avoid committing personal face data. Supply a local, consented portrait:

```sh
BROW_TEST_FACE=/absolute/path/to/portrait.jpg npm run test:e2e
```

That test uses the portrait only in an animated temporary test `MediaStream`, runs the actual landmark model and checks automatic pixel changes without marks, eyebrow-only edit boundaries, protected-area rejection, optional manual approval and lighting-loss recovery. Set `BROW_TEST_OBSTRUCTION=/absolute/path/to/obscured-brows.png` to also run the obstruction integration check. Set `BROW_TEST_PREVIEW=/absolute/path/to/camera-frame.png` for an additional automatic Soft Arch preview check that preserves both protected brows and the eye areas, without the portrait-specific manual touch-up coordinates. These test fixtures are not part of the application. Unit tests cover geometry, brow movement independent of the eyes, polygon collision and border inclusion, mirrored/cropped coordinate transforms, smoothing, automatic and verified edit boundaries, live skin-patch motion, protected-eye boundaries, local-service privacy, obstruction pauses, fingertip proximity and assisted-tip confidence/loss.

## Architecture

| Part                             | Responsibility                                                                                                                 |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `src/app`                        | Next App Router page, responsive layout, manifest and metadata                                                                 |
| `src/components/brow-studio.tsx` | Minimal mirror controls, settings, manual review and accessible comparison divider                                             |
| `src/hooks/use-brow-camera.ts`   | Single camera lifecycle, frame capture, adaptive inference scheduling, lighting/pose/tracking gates, warning state and cleanup |
| `src/lib/vision.worker.ts`       | One face model in a classic worker; lazily initialized optional hand model; only one frame in flight                           |
| `src/lib/geometry.ts`            | MediaPipe topology indices, face-relative shape construction, calibration, collision, stabilization and coordinate transforms  |
| `src/lib/brow-profiles.ts`       | Full contours traced from the two personal references, stored as proportions of the tracked eyebrow frame                      |
| `src/lib/render.ts`              | Thin red strokes, obstruction checks and optional reviewed touch-ups                                                        |
| `src/lib/live-preview.ts`        | Serialized background repairs and continuous face-aligned skin compositing outside protected brows and eyes                  |
| `scripts/preview_server.py`      | Private loopback-only LaMa inference, in-memory image handling and verified model download                                      |
| `src/lib/tip-tracker.ts`         | User-seeded normalized template correlation with contrast, ambiguity and timeout rejection                                     |
| `scripts/prepare-assets.mjs`     | Local worker build, runtime copying and model integrity checks                                                                 |
| `public/sw.js`                   | Same-origin app-shell and asset caching for installed/offline use                                                              |

Hunter uses a fixed contour traced from the selected Hunter reference photo. Its proportions stay constant while detected brow landmarks position, rotate and scale it; changes in detected fullness do not redesign the target. Soft Arch retains the supplied photographic contour. Both styles follow brow height, head movement, scale and roll without fixed screen coordinates. Anchoring to brows rather than eye corners avoids drifting down toward glasses when the brows move independently of the eyes. A movement-adaptive filter attenuates jitter. MediaPipe is configured for one face and conservative presence thresholds. Overlays and edits require four consecutive detections, recent results, adequate light and a forward-facing pose. Delayed results and stale hand detections are rejected.

One invisible, inline-playing video is the source. Each submitted camera frame is retained until its tracking result returns. While tracking is reliable, both display canvases and their guides use that matched frame, so an older outline is never placed over a newer camera image. This adds the model's processing delay to the whole mirror rather than allowing the guide to trail behind the face. Smoothing follows whole-face translation, scale and roll using nose and cheek anchors, with eye corners only as a fallback. Coherent movement of each brow follows immediately while residual landmark noise is filtered. Five normalized skin stations along each brow deform the selected guide relative to its initial shape; both edges move together to preserve its thickness. The reference survives temporary tracking loss and resets on style or calibration changes or camera restart. Both display canvases use identical mirror and cover transforms. The original shows the outline; Finished look also draws it on the full-face proposed result. Pointer positions invert that same transform before calibration/review interactions. The clipping wrapper stays in display coordinates so mirroring cannot reverse the comparison divider.

The finished preview stays live. A single cropped brow frame is repaired by the local LaMa model in the background, removing the natural brow internally to reconstruct continuous skin rather than a narrow copied strip. Every display frame uses the current camera image and current protected brow interiors. The repaired skin is mapped from the captured brow coordinates to the current tracked brows, then composited only outside both red outlines and outside protected eye areas. Updates are serialized, not queued; style/calibration changes, tracking loss, camera stop and obstructions discard pending or old results. Large pose/scale changes and stale repairs pause the effect while the camera continues moving. The first result briefly says **Preparing live preview…**. If the local service is missing, the app says to restart with `python run.py` instead of silently using the old strip effect.

Repair speed depends on the computer. The local test machine refreshes a small repair in roughly half a second; the face, guides and repaired-area placement continue updating between repairs. This is a generated estimate and can still leave artifacts. It does not add missing hairs or alter the original pixels inside the protected outlines. Optional reviewed touch-ups still apply after the repair. Camera stop/backgrounding cancels browser requests, releases camera tracks and clears repaired patches; the launcher owns and closes the Python process when it exits.

Each displayed frame measures per-channel camera exposure against skin samples captured with the repair, before modifying either brow. Large dimming, brightening and white balance changes update the existing repair immediately. Removal strength uses the captured exposure so faint stray hairs do not return as the scene darkens. If a brow's lighting samples are missing, black or clipped, its repair pauses and the current camera pixels remain; red guides still follow normal face tracking.

The repair band extends below the lower brow landmarks to include dense lower fringes. Eye protection follows the tracked upper and lower eyelids with padding, including closed lids; unavailable or implausible lid points use conservative protection. A masked skin-texture cleanup removes narrow dark structures the inpainting model can generate, without changing unmasked eye pixels or the camera hairs inside the selected guide.

The backend route only forwards same-origin requests on loopback hosts to the launcher-configured loopback service. Requests are size-limited, authenticated between the two local processes, processed one at a time, and returned with `Cache-Control: no-store`. The model download is verified against its pinned SHA-256. Public/remote deployments keep the face guide but do not forward camera frames for this local-only finished preview. Running `npm run start` alone does not start the Python repair service.


## Experimental proximity warnings

Warnings are optional and disabled initially. Enable fingertip detection in Settings to load the hand model once per camera session. Fingertip proximity is measured in camera pixel space against both protected polygons. The visible warning text is exactly **“Stay outside the red outline.”**

Automatic tweezer recognition is **not implemented**: the provided models detect faces and hands, not tweezers. The functioning experimental alternative lets the user mark a visible tip, then follows its small image patch using normalized correlation. It rejects low contrast, low or ambiguous matches and expires after 12 seconds. It does not infer that the marked object is a tweezer. The tracking status says when the tip is unavailable or unreliable; re-marking is necessary after loss. Do not rely on either warning to decide whether a hair is safe to remove.

## PWA and deployment

```sh
npm ci
npm run check
npm run start -- --hostname 0.0.0.0
```

Deploy to a Node-compatible Next.js host (for example Vercel) with `npm ci` as the install command and `npm run build` as the build command. Keep `public/vision`, generated `public/vision/wasm`, the worker and icons in the deployment. No API keys, database or account are required. The local launcher configures its private repair-service environment automatically; a public deployment does not enable local neural repair. Serve over HTTPS. Do not add a restrictive cross-origin isolation policy without testing the Wasm runtime. The application sets camera-only permission policy, content type protection and same-origin referrers.

For physical mobile development, use a trusted HTTPS development certificate or an HTTPS preview deployment. Plain `http://192.168…` is not a secure context and will not provide camera access. Desktop localhost is allowed by browsers.

On iPhone/iPad, use Safari’s Share → Add to Home Screen. On supported desktop/Android browsers, use the browser’s install action. The app caches the shell and same-origin assets after they have loaded; the hand model is cached only after enabling hand tracking. Complete the first online load before expecting offline operation. Browser storage eviction can remove cached assets; offline camera permissions and installed-app behavior remain browser-controlled. The service worker is registered only in production builds. Updates activate when older app windows have closed.

## Devices and performance

Target devices are iPhone 12 or newer and current iPads on iOS/iPadOS 17+, current desktop Chrome/Edge, and Safari 17+. A camera, WebAssembly, Worker, OffscreenCanvas and `createImageBitmap` support are required. Canvas output is capped at 640 pixels wide on smaller screens and 960 on desktop. Face inference adapts to processing time and can use each frame of the 30 fps camera; optional hand detection is throttled near 6 Hz. Camera rendering uses new video frames and there is no overlapping inference queue. Stop/background/unmount releases tracks, video resources, models and animation callbacks.

Desktop, iPhone-sized and iPad-sized browser automation do not replace physical iPhone/iPad validation. Actual Apple-device camera orientation, heat, battery use, tracking quality and Safari/PWA performance require hands-on testing before a production release. Firefox and embedded/in-app browsers are not verified. Unsupported devices receive a recoverable error instead of a simulated feed.

## Known limitations

- The preview uses local generative inpainting for the surrounding skin, with the current brow interiors preserved. It is not a guaranteed prediction of actual grooming. Dense hair, uneven light, model refresh delay and reflective skin can leave visible artifacts. It does not add missing hairs.
- Face landmarks locate a brow region; they do not segment individual hairs. The automatic preview is a virtual estimate, not permission to remove hair. Every physical grooming decision requires the user’s own visual verification. Two-dimensional guides cannot establish safe physical tool depth.
- Fast head motion, hand occlusion, extreme pose, multiple faces, backlighting or camera autofocus can reduce accuracy. Guides/edits pause when reliability gates fail. Global light estimation cannot identify every difficult lighting condition.
- Assisted tip tracking can lose thin or reflective tweezers, follow the wrong detail or fail abruptly. No dedicated tweezer detector or reliable depth estimation is included.
- Calibration and review are session-only. Backgrounding intentionally stops the stream and clears review marks. Camera switching/zoom recording and cloud synchronization are outside this implementation.
- The preview cannot guarantee the reference-photo result, add missing hair or relocate a brow. If the natural brow already fits the target, changes can be small. Obstruction checks are heuristic and can miss glasses, hair or hands, or pause for a shadow; use an unobstructed, well-lit view and inspect the guide before grooming.

## Model provenance and third-party code

MediaPipe Tasks Vision 0.10.32 is pinned in `vendor/tasks-vision`. It was retrieved from the package CDN because registry metadata was unavailable in the build environment. Files were checked against the CDN’s SHA-256 manifest; the runtime is bundled locally. See `vendor/tasks-vision/LICENSE`, its upstream README and `THIRD_PARTY_NOTICES.md`. The models are Google’s pinned float16 v1 bundles. `public/vision/models.json` records their official source URLs and SHA-256 hashes.

References: [MediaPipe Face Landmarker](https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker), [MediaPipe Hand Landmarker](https://developers.google.com/edge/mediapipe/solutions/vision/hand_landmarker), [Next.js installation](https://nextjs.org/docs/app/getting-started/installation).


Red guides can remain active at oblique angles while the brow landmarks are fresh and visible. The finished repair separately requires a forward-facing pose; turning the face pauses only the repair, with a compact status message. Cropped-out brows are rejected individually. Large or temporarily undetected faces get a padded detector-input retry, with landmarks transformed back into the unchanged camera frame; this improves close-up recovery but cannot recover a brow the detector cannot see.


The camera requests 1920×1080 at up to 30 fps where supported. Both display canvases retain up to 1920 pixels of source width on every viewport; only the worker's inference bitmap is reduced to 960 pixels wide. Normalized landmarks map back onto the retained full-resolution camera frame. Lower-resolution cameras retain their available native resolution without artificial upscaling.

"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  displayToSource,
  inBrowRegion,
  isFrontFacing,
  isProtected,
  LandmarkSmoother,
  makeBrows,
  toBrowLocal,
} from "@/lib/geometry";
import {
  applyVerifiedPatches,
  drawPatchMarkers,
  handNearBrows,
  lightLevel,
  outline,
} from "@/lib/render";
import { TipTracker } from "@/lib/tip-tracker";
import { BrowGuideTracker } from "@/lib/brow-guide";
import { LiveStylePreview, type PreviewStatus } from "@/lib/live-preview";
import {
  type Brow,
  type BrowStyle,
  type Calibration,
  type Point,
  type TrackingMessage,
  type VerifiedPatch,
} from "@/lib/types";

type CameraOptions = {
  style: BrowStyle | null;
  calibration: Calibration;
  stability: number;
  hands: boolean;
  preview: boolean;
  previewOutline: boolean;
  review: boolean;
  brush: number;
  patches: VerifiedPatch[];
  clearPatches: () => void;
  addPatch: (patch: VerifiedPatch) => void;
};
type CameraStatus =
  "off" | "starting" | "searching" | "tracking" | "dim" | "pose" | "error";

export function useBrowCamera(options: CameraOptions) {
  const originalRef = useRef<HTMLCanvasElement>(null);
  const proposedRef = useRef<HTMLCanvasElement>(null);
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  }, [options]);
  const [status, setStatus] = useState<CameraStatus>("off");
  const [error, setError] = useState("");
  const [warning, setWarning] = useState(false);
  const [previewStatus, setPreviewStatus] = useState<PreviewStatus>("waiting");
  const [handStatus, setHandStatus] = useState("Off");
  const [tipStatus, setTipStatus] = useState(
    "Unavailable · mark the tip to try",
  );
  const [markTip, setMarkTip] = useState(false);
  const [tipAttempted, setTipAttempted] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  const generation = useRef(0);
  const active = useRef(false);
  const browsRef = useRef<Brow[]>([]);
  const frameRef = useRef<HTMLCanvasElement | null>(null);
  const [tipTracker] = useState(() => new TipTracker());
  const faceGood = useRef(false);

  const stop = useCallback(
    (update = true) => {
      generation.current++;
      active.current = false;
      cleanupRef.current?.();
      cleanupRef.current = null;
      browsRef.current = [];
      frameRef.current = null;
      faceGood.current = false;
      tipTracker.clear();
      for (const canvas of [originalRef.current, proposedRef.current])
        canvas?.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
      optionsRef.current.clearPatches();
      if (update) {
        setStatus("off");
        setWarning(false);
        setPreviewStatus("waiting");
        setMarkTip(false);
        setTipAttempted(false);
        setHandStatus("Off");
        setTipStatus("Unavailable · mark the tip to try");
      }
    },
    [tipTracker],
  );

  const start = useCallback(async () => {
    if (active.current) return;
    active.current = true;
    const token = ++generation.current;
    setStatus("starting");
    setError("");
    let stream: MediaStream | null = null,
      video: HTMLVideoElement | null = null,
      worker: Worker | null = null,
      raf = 0;
    let cancelled = false,
      initTimeout: ReturnType<typeof setTimeout> | undefined;
    const livePreview = new LiveStylePreview();
    const cleanup = () => {
      livePreview.reset();
      cancelled = true;
      clearTimeout(initTimeout);
      cancelAnimationFrame(raf);
      worker?.terminate();
      stream?.getTracks().forEach((track) => track.stop());
      if (video) {
        video.pause();
        video.srcObject = null;
        video.remove();
      }
    };
    cleanupRef.current = cleanup;
    const fail = (message: string) => {
      if (cancelled) return;
      stop();
      setStatus("error");
      setError(message);
    };
    try {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
        throw new Error(
          "Camera access needs HTTPS or localhost. Open this app in Safari or Chrome over a secure connection.",
        );
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: "user",
          width: { ideal: 1920 },
          height: { ideal: 1080 },
          frameRate: { ideal: 30, max: 30 },
        },
      });
      if (token !== generation.current) {
        cleanup();
        return;
      }
      video = document.createElement("video");
      video.muted = true;
      video.autoplay = true;
      video.playsInline = true;
      video.setAttribute("playsinline", "");
      video.setAttribute("aria-hidden", "true");
      video.className = "camera-source";
      document.body.appendChild(video);
      video.srcObject = stream;
      await video.play();
      if (token !== generation.current) {
        cleanup();
        return;
      }
      stream.getVideoTracks()[0].addEventListener("ended", () => {
        if (!cancelled)
          fail("The camera disconnected. Reconnect it and try again.");
      });
      stream.getVideoTracks()[0].addEventListener("mute", () => {
        if (!cancelled)
          fail(
            "The camera was interrupted. Enable it again when it is available.",
          );
      });
      // Preserve camera detail on phones as well as desktop displays.
      const maxWidth = 1920;
      const frame = document.createElement("canvas");
      frame.width = Math.min(video.videoWidth, maxWidth);
      frame.height = Math.round(
        (frame.width * video.videoHeight) / video.videoWidth,
      );
      const context = frame.getContext("2d", { willReadFrequently: true });
      const original = originalRef.current,
        proposed = proposedRef.current;
      if (!context || !original || !proposed)
        throw new Error("This browser could not create the camera preview.");
      frameRef.current = frame;
      // Keep each tracking result with the exact image the worker analyzed.
      const submittedFrame = document.createElement("canvas");
      const trackedFrame = document.createElement("canvas");
      const submittedCtx = submittedFrame.getContext("2d")!;
      const trackedCtx = trackedFrame.getContext("2d")!;
      for (const canvas of [original, proposed]) {
        canvas.width = frame.width;
        canvas.height = frame.height;
      }
      const originalCtx = original.getContext("2d"),
        proposedCtx = proposed.getContext("2d");
      if (!originalCtx || !proposedCtx)
        throw new Error("Canvas rendering is unavailable.");
      // use a classic worker so MediaPipe can load its wasm scripts.
      worker = new Worker("/vision/worker.js");
      const smoother = new LandmarkSmoother();
      const guideTracker = new BrowGuideTracker();
      let ready = false,
        busy = false,
        face: Point[] = [],
        hands: Point[][] = [],
        faceTime = 0,
        handTime = 0;
      let goodFrames = 0,
        lastSubmit = 0,
        lastVideoTime = -1,
        lastLight = 0,
        light = 100,
        lastUi = 0,
        elapsed = 60,
        lastTip = 0;
      let tip: Point | null = null,
        tipConfidence = 0,
        trackingWasGood = false;
      worker.onmessage = (event: MessageEvent<TrackingMessage>) => {
        if (cancelled) return;
        const message = event.data;
        if (message.type === "ready") {
          clearTimeout(initTimeout);
          ready = true;
          setStatus("searching");
        }
        if (message.type === "hands")
          setHandStatus(
            message.status === "ready"
              ? "Searching for hands"
              : "Unavailable on this browser",
          );
        if (message.type === "error") {
          fail(
            "Face tracking is unavailable. Try a current Safari or Chrome browser, then restart the camera. " +
              message.message,
          );
          return;
        }
        if (message.type === "result") {
          busy = false;
          elapsed = message.elapsed;
          // skip stale results so the outline stays with the live frame.
          if (performance.now() - message.timestamp > 280 ||
            submittedFrame.width !== frame.width || submittedFrame.height !== frame.height) {
            face = [];
            goodFrames = 0;
            return;
          }
          trackedFrame.width = submittedFrame.width;
          trackedFrame.height = submittedFrame.height;
          trackedCtx.drawImage(submittedFrame, 0, 0);
          face = smoother.update(message.face, optionsRef.current.stability, frame.width / frame.height);
          faceTime = message.timestamp;
          goodFrames = face.length ? goodFrames + 1 : 0;
          if (message.hands.length) {
            hands = message.hands;
            handTime = performance.now();
          }
        }
      };
      worker.onerror = () =>
        fail(
          "Tracking could not load in this browser. Check that the local vision files are installed and try again.",
        );
      worker.postMessage({ type: "init" });
      initTimeout = setTimeout(() => {
        if (!cancelled && !ready)
          fail(
            "Local face tracking took too long to start. Reload the app online once, then try again.",
          );
      }, 45000);
      const draw = (now: number) => {
        if (cancelled || !video || !worker) return;
        raf = requestAnimationFrame(draw);
        if (video.readyState < 2 || video.currentTime === lastVideoTime) return;
        lastVideoTime = video.currentTime;
        const nextWidth = Math.min(video.videoWidth, maxWidth);
        const nextHeight = Math.round(
          (nextWidth * video.videoHeight) / video.videoWidth,
        );
        if (
          nextWidth &&
          nextHeight &&
          (frame.width !== nextWidth || frame.height !== nextHeight)
        ) {
          frame.width = nextWidth;
          frame.height = nextHeight;
          for (const canvas of [original, proposed]) {
            canvas.width = nextWidth;
            canvas.height = nextHeight;
          }
          face = [];
          goodFrames = 0;
          smoother.reset();
          optionsRef.current.clearPatches();
          tipTracker.clear();
          tip = null;
        }
        context.drawImage(video, 0, 0, frame.width, frame.height);
        const settings = optionsRef.current;
        let pixels: ImageData | null = null;
        const getPixels = () =>
          (pixels ??= context.getImageData(0, 0, frame.width, frame.height));
        if (now - lastLight > 700) {
          light = lightLevel(getPixels());
          lastLight = now;
        }
        const fresh =
          ready && face.length > 0 && now - faceTime < 280 && goodFrames >= 4;
        // Cheeks/nose keep the red guide when an eye is shut or a finger
        // pulls the brow down during close-up plucking.
        const frontFacing = fresh && isFrontFacing(face);
        const safe = fresh && light >= 42;
        if (safe) {
          context.drawImage(trackedFrame, 0, 0);
          pixels = null;
        }
        faceGood.current = safe;
        if (!safe && trackingWasGood) {
          settings.clearPatches();
          tipTracker.clear();
          tip = null;
        }
        trackingWasGood = safe;
        const guideKey = JSON.stringify([settings.style, settings.calibration]);
        const brows = guideTracker.update(safe
          ? makeBrows(
              face,
              settings.style,
              settings.calibration,
              frame.width,
              frame.height,
            )
          : [], guideKey);
        browsRef.current = brows;
        originalCtx.drawImage(frame, 0, 0);
        proposedCtx.drawImage(frame, 0, 0);
        let changed = 0;
        let livePreviewStatus: PreviewStatus = frontFacing ? "waiting" : "angle";
        if (safe && frontFacing && settings.preview && brows.length > 0) {
          const image = context.getImageData(0, 0, frame.width, frame.height);
          const preview = livePreview.render(image, brows, now, guideKey);
          changed = preview.changed;
          livePreviewStatus = preview.status;
          if (preview.status === "changed" && settings.patches.some((p) => p.verified))
            changed += applyVerifiedPatches(image, brows, settings.patches);
          proposedCtx.putImageData(image, 0, 0);
        } else livePreview.reset();
        // Keep individual hairs visible when leaning close to the camera.
        const guideWidth = Math.max(1, frame.width / 800);
        outline(originalCtx, brows, guideWidth);
        if (settings.previewOutline) outline(proposedCtx, brows, guideWidth);
        if (settings.review)
          drawPatchMarkers(originalCtx, brows, settings.patches);
        if (now - lastTip > 85) {
          if (tipTracker.active) {
            const result = tipTracker.update(getPixels(), now);
            tip = result.point;
            tipConfidence = result.confidence;
          } else {
            tip = null;
          }
          lastTip = now;
        }
        if (tip && safe) {
          originalCtx.beginPath();
          originalCtx.arc(tip.x, tip.y, 6, 0, Math.PI * 2);
          originalCtx.strokeStyle = "#fff";
          originalCtx.lineWidth = 1.5;
          originalCtx.stroke();
        }
        const handFresh = settings.hands && now - handTime < 250;
        const near =
          safe &&
          brows.length > 0 &&
          ((tip !== null && isProtected(tip, brows, frame.width * 0.008)) ||
            (handFresh &&
              handNearBrows(hands, brows, frame.width, frame.height)));
        if (now - lastUi > 220) {
          setPreviewStatus(
            !safe || brows.length === 0
              ? "waiting"
              : changed > 0 ? "changed" : livePreviewStatus,
          );
          setWarning(Boolean(near));
          setStatus(
            !ready
              ? "starting"
              : light < 42
                ? "dim"
                : safe
                    ? "tracking"
                    : "searching",
          );
          if (settings.hands)
            setHandStatus((previous) =>
              previous.includes("Unavailable")
                ? previous
                : handFresh
                  ? "Hand detected · experimental"
                  : "No hand detected · experimental",
            );
          setTipStatus(
            tip
              ? `Assisted tip · ${Math.round(tipConfidence * 100)}% match · experimental`
              : "Unavailable / unreliable · mark the tip again",
          );
          lastUi = now;
        }
        // At a 30 fps camera, a 40 ms minimum skips alternate frames. Leave
        // enough room to submit every camera frame when inference can keep up.
        const interval = Math.max(settings.hands ? 85 : 28, elapsed * 1.1);
        if (ready && !busy && now - lastSubmit >= interval) {
          busy = true;
          lastSubmit = now;
          if (submittedFrame.width !== frame.width || submittedFrame.height !== frame.height) {
            submittedFrame.width = frame.width;
            submittedFrame.height = frame.height;
          }
          submittedCtx.drawImage(video, 0, 0, frame.width, frame.height);
          // Landmarks are normalized: inference can use a smaller bitmap
          // while the retained, matched display frame stays in full HD.
          createImageBitmap(submittedFrame, {
            resizeWidth: Math.min(960, submittedFrame.width),
            resizeHeight: Math.round(submittedFrame.height * Math.min(960, submittedFrame.width) / submittedFrame.width),
            resizeQuality: "high",
          })
            .then((bitmap) => {
              if (cancelled) {
                bitmap.close();
                return;
              }
              worker?.postMessage(
                {
                  type: "frame",
                  bitmap,
                  timestamp: now,
                  hands: settings.hands,
                },
                [bitmap],
              );
            })
            .catch(() => {
              busy = false;
              fail(
                "This browser cannot send camera frames to the local tracker.",
              );
            });
        }
      };
      raf = requestAnimationFrame(draw);
    } catch (err) {
      if (token !== generation.current) {
        cleanup();
        return;
      }
      const name = err instanceof Error ? err.name : "";
      fail(
        name === "NotAllowedError"
          ? "Camera access was denied. Allow camera access in your browser’s site settings, then try again."
          : name === "NotFoundError"
            ? "No camera was found. Connect a camera and try again."
            : name === "NotReadableError"
              ? "The camera is in use by another app. Close that app and try again."
              : err instanceof Error
                ? err.message
                : "The camera could not start.",
      );
    }
  }, [stop, tipTracker]);

  useEffect(() => {
    const hidden = () => {
      if (document.hidden && active.current) stop();
    };
    document.addEventListener("visibilitychange", hidden);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      stop(false);
    };
  }, [stop]);

  const selectPoint = useCallback(
    (clientX: number, clientY: number, rect: DOMRect) => {
      const canvas = originalRef.current;
      if (!canvas || !faceGood.current) return "Wait for stable face tracking.";
      const p = displayToSource(
        { x: clientX - rect.left, y: clientY - rect.top },
        canvas.width,
        canvas.height,
        rect.width,
        rect.height,
      );
      if (markTip) {
        setTipAttempted(true);
        setMarkTip(false);
        const frame = frameRef.current;
        const image = frame
          ?.getContext("2d")
          ?.getImageData(0, 0, frame.width, frame.height);
        if (!image || !tipTracker.seed(image, p, performance.now()))
          return "The tip has too little visual detail. Try brighter light and mark it again.";
        return "Tip marked. Assisted tracking can lose small or reflective tools; verify its position yourself.";
      }
      const settings = optionsRef.current;
      if (!settings.review) return "";
      if (isProtected(p, browsRef.current, 3))
        return "This area is protected. Stay outside the red outline.";
      const brow = browsRef.current.find((b) => inBrowRegion(p, b));
      if (!brow)
        return "Mark only a stray area immediately next to an eyebrow.";
      if (settings.patches.length >= 30)
        return "Review or clear the existing marks first (30 maximum).";
      const local = toBrowLocal(p, brow);
      settings.addPatch({
        id: crypto.randomUUID(),
        side: brow.side,
        u: local.x,
        v: local.y,
        radius: settings.brush,
        verified: false,
      });
      return "Mark added. Inspect it closely, then verify before applying to the live preview.";
    },
    [markTip, tipTracker],
  );

  return {
    originalRef,
    proposedRef,
    status,
    error,
    warning,
    previewStatus,
    handStatus,
    tipStatus,
    markTip,
    setMarkTip,
    tipAttempted,
    start,
    stop,
    selectPoint,
  };
}

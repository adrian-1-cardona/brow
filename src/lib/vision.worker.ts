/// <reference lib="webworker" />
import {
  FaceLandmarker,
  FilesetResolver,
  HandLandmarker,
} from "@mediapipe/tasks-vision";
import type { Point, TrackingMessage } from "./types";
const ctx = self as unknown as DedicatedWorkerGlobalScope;
let face: FaceLandmarker | null = null;
let hands: HandLandmarker | null = null;
let files: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>;
let handFailed = false;
let lastHands = 0;
let closeUp = false;
let padded: OffscreenCanvas | null = null;
const send = (message: TrackingMessage) => ctx.postMessage(message);
ctx.onmessage = async (event: MessageEvent) => {
  const data = event.data;
  try {
    if (data.type === "init") {
      if (!face) {
        files = await FilesetResolver.forVisionTasks("/vision/wasm");
        face = await FaceLandmarker.createFromOptions(files, {
          baseOptions: {
            modelAssetPath: "/vision/face_landmarker.task",
            delegate: "CPU",
          },
          runningMode: "VIDEO",
          numFaces: 1,
          minFaceDetectionConfidence: 0.65,
          minFacePresenceConfidence: 0.65,
          minTrackingConfidence: 0.65,
        });
      }
      send({ type: "ready" });
    }
    if (data.type === "frame" && face) {
      const start = performance.now();
      const bitmap: ImageBitmap = data.bitmap;
      try {
        const detectPadded = (timestamp: number) => {
          padded ??= new OffscreenCanvas(bitmap.width, bitmap.height);
          if (padded.width !== bitmap.width || padded.height !== bitmap.height) {
            padded.width = bitmap.width; padded.height = bitmap.height;
          }
          const drawing = padded.getContext("2d")!;
          // Reduce an oversized face within the detector input without
          // inventing landmarks or changing the displayed camera frame.
          drawing.fillStyle = "#808080";
          drawing.fillRect(0, 0, padded.width, padded.height);
          drawing.drawImage(bitmap, padded.width * 0.2, padded.height * 0.2, padded.width * 0.6, padded.height * 0.6);
          const result = face!.detectForVideo(padded, timestamp);
          return (result.faceLandmarks[0] ?? []).map(p => ({ ...p, x: (p.x - 0.2) / 0.6, y: (p.y - 0.2) / 0.6, z: p.z / 0.6 }));
        };
        let landmarks = closeUp ? detectPadded(data.timestamp) : face.detectForVideo(bitmap, data.timestamp).faceLandmarks[0] ?? [];
        if (!landmarks.length) landmarks = closeUp
          ? face.detectForVideo(bitmap, data.timestamp + 0.01).faceLandmarks[0] ?? []
          : detectPadded(data.timestamp + 0.01);
        closeUp = landmarks.length > 454 && Math.abs(landmarks[454].x - landmarks[234].x) > 0.85;
        let handPoints: Point[][] = [];
        if (data.hands && !handFailed && !hands) {
          try {
            hands = await HandLandmarker.createFromOptions(files, {
              baseOptions: {
                modelAssetPath: "/vision/hand_landmarker.task",
                delegate: "CPU",
              },
              runningMode: "VIDEO",
              numHands: 2,
              minHandDetectionConfidence: 0.65,
              minTrackingConfidence: 0.65,
            });
            send({ type: "hands", status: "ready" });
          } catch {
            handFailed = true;
            send({ type: "hands", status: "unavailable" });
          }
        }
        if (data.hands && hands && data.timestamp - lastHands > 150) {
          handPoints = hands.detectForVideo(bitmap, data.timestamp).landmarks;
          lastHands = data.timestamp;
        }
        send({
          type: "result",
          face: landmarks,
          hands: handPoints,
          timestamp: data.timestamp,
          elapsed: performance.now() - start,
        });
      } finally {
        bitmap.close();
      }
    }
  } catch (error) {
    send({
      type: "error",
      message:
        error instanceof Error
          ? error.message
          : "Vision tracking could not start.",
    });
  }
};

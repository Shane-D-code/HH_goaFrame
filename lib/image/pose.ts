/**
 * MediaPipe Pose landmark detection for the STAMP person pipeline.
 *
 * The pose model (pose_landmarker_lite.task, self-hosted in /public/models)
 * provides ANATOMICAL landmarks — eye, shoulder, nose, elbow, wrist, hip —
 * that lock the stamp auto-fit to the person's actual body proportions instead
 * of the silhouette bounding box. A far-away photo has a small silhouette but
 * the SAME body measurements as a close-up (relative to the person), so scaling
 * the cutout so a rendered body-span hits a fixed target keeps the HEAD SIZE
 * and HEAD POSITION constant regardless of photo distance.
 *
 *   eyePx (mask px)      ->  scale = targetEyeWidth / eyePx      (PRIMARY —
 *                            inter-ocular distance, pose-independent: it is the
 *                            same whether the arms hang down or are crossed)
 *   shoulderPx (mask px) ->  scale = targetShoulderWidth / shoulderPx
 *                            (FALLBACK — used ONLY when arm landmarks confirm
 *                            the arms hang down/uncrossed. Crossed arms pull the
 *                            folded forearms past the shoulder line and the
 *                            model's "shoulder-to-shoulder" span then over-
 *                            measures the real bone span, shrinking the photo.)
 *   nose / hip / eyes    ->  diagnostic + sanity readouts
 *
 * `detectPose` NEVER throws and returns null when the model is unavailable,
 * timed out, or produced no usable pose — the caller then falls back to the
 * existing silhouette-width fit (flagged as a visible fallback, never silent).
 *
 * Landmark indices are the BlazePose GHUM 3D 33-landmark convention.
 */

import { loadVisionWasm } from "./analyze";
import { diag, diagError } from "@/lib/diag";

/** Self-hosted pose model (bundled .task asset, ~5.6 MB). */
export const POSE_MODEL_PATH = "/models/pose_landmarker_lite.task";

/** Model asset fetch is bounded so a slow network degrades to the fallback. */
const MODEL_LOAD_TIMEOUT_MS = 15_000;

/** A shoulder span below this (canvas px) is noise, not a person anchor. */
const MIN_SHOULDER_PX = 24;

/** An inter-ocular distance below this (canvas px) is noise, not a head. */
const MIN_EYE_PX = 10;

/** Pose landmarks must be at least this visible to count as reliable. */
const MIN_LANDMARK_VISIBILITY = 0.3;

/**
 * BlazePose GHUM 3D landmark indices.
 *
 * The eye landmarks (1..6) give the inter-ocular distance — the pose-
 * independent scale anchor. The elbow/wrist landmarks (13..16) let us tell
 * whether the arms hang down (shoulder span trustworthy) or are crossed
 * (shoulder span inflated by the folded forearms and must not drive scale).
 */
const LM = {
  NOSE: 0,
  LEFT_EYE_INNER: 1,
  LEFT_EYE: 2,
  LEFT_EYE_OUTER: 3,
  RIGHT_EYE_INNER: 4,
  RIGHT_EYE: 5,
  RIGHT_EYE_OUTER: 6,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
  LEFT_ELBOW: 13,
  RIGHT_ELBOW: 14,
  LEFT_WRIST: 15,
  RIGHT_WRIST: 16,
  LEFT_HIP: 23,
  RIGHT_HIP: 24,
} as const;

export interface PoseLandmark {
  /** Normalized 0..1 coordinate (relative to the analysed image). */
  x: number;
  y: number;
  /** Raw visibility 0..1 from the model (may be absent). */
  visibility?: number;
}

/**
 * Pose readout used by the person auto-fit. All pixel values are in
 * analysis-canvas px, which equals mask px (the cutout and the analysis canvas
 * share the exact same dimensions).
 */
export interface PoseGeometry {
  /** Normalized landmark positions (0..1 on the analysis canvas). */
  landmarks: {
    nose: PoseLandmark;
    leftShoulder: PoseLandmark;
    rightShoulder: PoseLandmark;
    leftElbow: PoseLandmark | null;
    rightElbow: PoseLandmark | null;
    leftWrist: PoseLandmark | null;
    rightWrist: PoseLandmark | null;
    leftHip: PoseLandmark;
    rightHip: PoseLandmark;
  };
  /** Horizontal shoulder span in analysis-canvas px. */
  shoulderPx: number;
  /**
   * Inter-ocular distance (left-eye-centre ↔ right-eye-centre) in
   * analysis-canvas px. The PRIMARY, pose-independent scale anchor — it does
   * not change with arm pose. NaN when the eye landmarks are missing.
   */
  eyePx: number;
  /** True when the eye landmarks are visible enough to drive the scale. */
  eyesReliable: boolean;
  /**
   * True when the arm landmarks indicate BOTH arms hang down/uncrossed (wrist
   * below elbow on each side, and neither wrist crosses the torso centreline).
   * Shoulder-span scale is ONLY trustworthy in this state.
   */
  armsDown: boolean;
  /** True when a wrist landmark crosses the torso centreline (crossed arms). */
  armsCrossed: boolean;
  /**
   * True when the pose is trustworthy enough to drive the auto-fit scale via
   * at least one driver (eyes, or shoulders with arms down). When false the
   * editor shows a visible fallback badge and the old width-fit is used
   * (never silently).
   */
  reliable: boolean;
  /** Human-readable reason when `reliable` is false (badge + diag). */
  reason?: string;
}

type PoseLandmarker = import("@mediapipe/tasks-vision").PoseLandmarker;

let posePromise: Promise<PoseLandmarker | null> | null = null;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(null), ms);
    promise.then(
      (v) => {
        window.clearTimeout(timer);
        resolve(v);
      },
      () => {
        window.clearTimeout(timer);
        resolve(null);
      }
    );
  });
}

async function loadPoseLandmarker(): Promise<PoseLandmarker | null> {
  if (!posePromise) {
    posePromise = (async () => {
      const wasm = await loadVisionWasm();
      if (!wasm) {
        diagError("3 Pose landmarker NOT initialized (no wasm fileset)");
        return null;
      }
      const { PoseLandmarker } = await import("@mediapipe/tasks-vision");
      for (const delegate of ["GPU", "CPU"] as const) {
        try {
          const landmarker = await PoseLandmarker.createFromOptions(wasm, {
            baseOptions: {
              modelAssetPath: POSE_MODEL_PATH,
              delegate,
            },
            runningMode: "IMAGE",
            numPoses: 1,
            minPoseDetectionConfidence: 0.4,
            minPosePresenceConfidence: 0.4,
          });
          diag("3 Vision task/model initialized", {
            task: "PoseLandmarker",
            model: POSE_MODEL_PATH,
            delegate,
          });
          return landmarker;
        } catch (err) {
          diagError(
            `3 PoseLandmarker.createFromOptions delegate=${delegate} FAILED`,
            err
          );
        }
      }
      diagError("3 Pose landmarker NOT initialized (all delegates failed)");
      return null;
    })();
  }
  return posePromise;
}

/**
 * Warm the MediaPipe pose landmarker before any upload so the first detection
 * is fast. Idempotent (the loader is memoized) and safe to call at page mount —
 * degrades to null on failure, never throws.
 */
export function preloadPoseModel(): Promise<boolean> {
  return loadPoseLandmarker().then((lm) => lm !== null);
}

function visibilityOf(p: PoseLandmark | undefined): number {
  return p?.visibility ?? 0;
}

/**
 * Detect the dominant person's pose on the analysis canvas.
 *
 * Returns a PoseGeometry when a usable pose exists; null when the model is
 * missing/timed out/failed, or the pose carries no trustworthy shoulders. When
 * shoulders are unreliable the geometry is still returned (with
 * `reliable: false` + reason) so the caller surfaces the fallback visibly and
 * logs the landmarks per photo.
 */
export async function detectPose(
  canvas: HTMLCanvasElement
): Promise<PoseGeometry | null> {
  const landmarker = await withTimeout(
    loadPoseLandmarker(),
    MODEL_LOAD_TIMEOUT_MS
  );
  if (!landmarker) {
    diag(
      "Pose detection SKIPPED: pose model unavailable after timeout (falling back to width fit)"
    );
    return null;
  }

  diag("5 Pose detection executed", {
    passCanvasW: canvas.width,
    passCanvasH: canvas.height,
  });

  let landmarks: import("@mediapipe/tasks-vision").NormalizedLandmark[] | null =
    null;
  try {
    const result = landmarker.detect(canvas);
    landmarks = result.landmarks?.[0] ?? null;
  } catch (err) {
    diagError("Pose detection inference FAILED", err);
    return null;
  }
  diag("6 Pose detection result received", {
    poses: landmarks ? 1 : 0,
  });
  if (!landmarks) return null;

  const nose = landmarks[LM.NOSE];
  const leftShoulder = landmarks[LM.LEFT_SHOULDER];
  const rightShoulder = landmarks[LM.RIGHT_SHOULDER];
  const leftElbow = landmarks[LM.LEFT_ELBOW];
  const rightElbow = landmarks[LM.RIGHT_ELBOW];
  const leftWrist = landmarks[LM.LEFT_WRIST];
  const rightWrist = landmarks[LM.RIGHT_WRIST];
  const leftHip = landmarks[LM.LEFT_HIP];
  const rightHip = landmarks[LM.RIGHT_HIP];

  const shoulderPx = Math.abs(rightShoulder.x - leftShoulder.x) * canvas.width;
  const shoulderY = ((leftShoulder.y + rightShoulder.y) / 2) * canvas.height;

  // Inter-ocular distance — the PRIMARY scale anchor. Averages the three eye
  // landmarks per side so a single jittered point cannot skew the measure, and
  // it is identical whether the arms are down or crossed.
  const leftEye = meanLandmark([
    landmarks[LM.LEFT_EYE_INNER],
    landmarks[LM.LEFT_EYE],
    landmarks[LM.LEFT_EYE_OUTER],
  ]);
  const rightEye = meanLandmark([
    landmarks[LM.RIGHT_EYE_INNER],
    landmarks[LM.RIGHT_EYE],
    landmarks[LM.RIGHT_EYE_OUTER],
  ]);
  const eyePx = leftEye && rightEye
    ? Math.abs(rightEye.x - leftEye.x) * canvas.width
    : NaN;
  const eyeVis = meanVisibility([
    landmarks[LM.LEFT_EYE_INNER],
    landmarks[LM.LEFT_EYE],
    landmarks[LM.LEFT_EYE_OUTER],
    landmarks[LM.RIGHT_EYE_INNER],
    landmarks[LM.RIGHT_EYE],
    landmarks[LM.RIGHT_EYE_OUTER],
  ]);
  const eyesReliable =
    isFinite(eyePx) &&
    eyePx >= MIN_EYE_PX &&
    eyePx <= canvas.width &&
    eyeVis >= MIN_LANDMARK_VISIBILITY;

  // Arm-pose sanity: the shoulder span is only trustworthy when the arms hang
  // down/uncrossed. Crossed arms pull the folded forearms past the shoulder
  // line, so the model's "shoulder-to-shoulder" span over-measures the bone
  // span. A wrist on the opposite side of the torso centreline = crossed;
  // a wrist above its own elbow = not hanging down.
  const armsLandmarksOk =
    !!leftElbow &&
    !!rightElbow &&
    !!leftWrist &&
    !!rightWrist &&
    visibilityOf(leftElbow) >= MIN_LANDMARK_VISIBILITY &&
    visibilityOf(rightElbow) >= MIN_LANDMARK_VISIBILITY &&
    visibilityOf(leftWrist) >= MIN_LANDMARK_VISIBILITY &&
    visibilityOf(rightWrist) >= MIN_LANDMARK_VISIBILITY;
  const torsoCx = (leftShoulder.x + rightShoulder.x) / 2;
  const leftWristCrossed = armsLandmarksOk && leftWrist.x > torsoCx;
  const rightWristCrossed = armsLandmarksOk && rightWrist.x < torsoCx;
  const armsCrossed = leftWristCrossed || rightWristCrossed;
  const armsHanging =
    armsLandmarksOk && leftWrist.y > leftElbow.y && rightWrist.y > rightElbow.y;
  const armsDown = armsLandmarksOk && !armsCrossed && armsHanging;

  let shoulderReliable = true;
  let shoulderReason: string | undefined;
  if (!nose || !leftShoulder || !rightShoulder) {
    shoulderReliable = false;
    shoulderReason = "pose model returned incomplete landmarks (no nose/shoulders)";
  } else if (
    visibilityOf(leftShoulder) < MIN_LANDMARK_VISIBILITY ||
    visibilityOf(rightShoulder) < MIN_LANDMARK_VISIBILITY
  ) {
    shoulderReliable = false;
    shoulderReason = `shoulder visibility too low (L=${visibilityOf(leftShoulder).toFixed(
      2
    )} R=${visibilityOf(rightShoulder).toFixed(2)})`;
  } else if (shoulderPx < MIN_SHOULDER_PX) {
    shoulderReliable = false;
    shoulderReason = `shoulder span ${Math.round(shoulderPx)}px too small for a stable anchor`;
  } else if (shoulderPx > canvas.width) {
    shoulderReliable = false;
    shoulderReason = "shoulder span exceeds the image width (bad detection)";
  }

  // The pose drives the fit when EITHER driver is usable: eyes (primary) or
  // shoulders-with-arms-down (fallback). `reliable` feeds the visible fallback
  // badge; the actual driver chosen is surfaced via `scaleDriver` on the fit.
  const reliable = shoulderReliable || eyesReliable;
  let reason: string | undefined;
  if (reliable) {
    reason = undefined;
  } else if (!shoulderReliable && eyesReliable) {
    reason = shoulderReason ?? "shoulder landmarks unreliable";
  } else if (shoulderReliable && !eyesReliable) {
    reason = "eye landmarks not visible enough for the primary scale anchor";
  } else {
    reason = `${shoulderReason ?? "shoulder landmarks unreliable"} · eye landmarks not visible enough`;
  }

  const geometry: PoseGeometry = {
    landmarks: {
      nose: { x: nose.x, y: nose.y, visibility: visibilityOf(nose) },
      leftShoulder: {
        x: leftShoulder.x,
        y: leftShoulder.y,
        visibility: visibilityOf(leftShoulder),
      },
      rightShoulder: {
        x: rightShoulder.x,
        y: rightShoulder.y,
        visibility: visibilityOf(rightShoulder),
      },
      leftElbow: leftElbow
        ? { x: leftElbow.x, y: leftElbow.y, visibility: visibilityOf(leftElbow) }
        : null,
      rightElbow: rightElbow
        ? { x: rightElbow.x, y: rightElbow.y, visibility: visibilityOf(rightElbow) }
        : null,
      leftWrist: leftWrist
        ? { x: leftWrist.x, y: leftWrist.y, visibility: visibilityOf(leftWrist) }
        : null,
      rightWrist: rightWrist
        ? { x: rightWrist.x, y: rightWrist.y, visibility: visibilityOf(rightWrist) }
        : null,
      leftHip: leftHip
        ? { x: leftHip.x, y: leftHip.y, visibility: visibilityOf(leftHip) }
        : { x: NaN, y: NaN, visibility: 0 },
      rightHip: rightHip
        ? { x: rightHip.x, y: rightHip.y, visibility: visibilityOf(rightHip) }
        : { x: NaN, y: NaN, visibility: 0 },
    },
    shoulderPx,
    eyePx,
    eyesReliable,
    armsDown,
    armsCrossed,
    reliable,
    reason,
  };

  diag("POSE DETECTED", {
    landmarks: {
      nose: {
        x: round3(nose.x * canvas.width),
        y: round3(nose.y * canvas.height),
        vis: round3(visibilityOf(nose)),
      },
      leftShoulder: {
        x: round3(leftShoulder.x * canvas.width),
        y: round3(leftShoulder.y * canvas.height),
        vis: round3(visibilityOf(leftShoulder)),
      },
      rightShoulder: {
        x: round3(rightShoulder.x * canvas.width),
        y: round3(rightShoulder.y * canvas.height),
        vis: round3(visibilityOf(rightShoulder)),
      },
      leftElbow: leftElbow
        ? { x: round3(leftElbow.x * canvas.width), y: round3(leftElbow.y * canvas.height), vis: round3(visibilityOf(leftElbow)) }
        : null,
      rightElbow: rightElbow
        ? { x: round3(rightElbow.x * canvas.width), y: round3(rightElbow.y * canvas.height), vis: round3(visibilityOf(rightElbow)) }
        : null,
      leftWrist: leftWrist
        ? { x: round3(leftWrist.x * canvas.width), y: round3(leftWrist.y * canvas.height), vis: round3(visibilityOf(leftWrist)) }
        : null,
      rightWrist: rightWrist
        ? { x: round3(rightWrist.x * canvas.width), y: round3(rightWrist.y * canvas.height), vis: round3(visibilityOf(rightWrist)) }
        : null,
      hipMid: {
        x: round3(
          ((leftHip?.x ?? NaN) + (rightHip?.x ?? NaN)) / 2 * canvas.width
        ),
        y: round3(
          ((leftHip?.y ?? NaN) + (rightHip?.y ?? NaN)) / 2 * canvas.height
        ),
      },
    },
    shoulderPx: round3(shoulderPx),
    shoulderMidY: round3(shoulderY),
    eyePx: isFinite(eyePx) ? round3(eyePx) : null,
    eyesReliable,
    armsDown,
    armsCrossed,
    reliable,
    reason: reason ?? null,
  });

  return geometry;
}

function meanLandmark(
  ps: (PoseLandmark | undefined)[]
): PoseLandmark | null {
  const present = ps.filter((p): p is PoseLandmark => !!p);
  if (!present.length) return null;
  return {
    x: present.reduce((s, p) => s + p.x, 0) / present.length,
    y: present.reduce((s, p) => s + p.y, 0) / present.length,
    visibility: present.reduce((s, p) => s + (p.visibility ?? 0), 0) / present.length,
  };
}

function meanVisibility(ps: (PoseLandmark | undefined)[]): number {
  const present = ps.filter((p): p is PoseLandmark => !!p);
  if (!present.length) return 0;
  return present.reduce((s, p) => s + (p.visibility ?? 0), 0) / present.length;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

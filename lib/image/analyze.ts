/**
 * Local subject analysis.
 *
 * Runs the required fallback chain entirely on-device:
 *
 *   PERSON SEGMENTATION  ->  FACE DETECTION  ->  null (caller falls back)
 *
 * The result is a rich `SubjectAnalysis` that always carries the actual
 * detected coordinates so the crop can be DATA-DRIVEN:
 *
 *   - `subjects`  every detected person region / face box (normalized 0..1)
 *   - `combined`  the union of all subjects (single person OR group bounds)
 *   - `method`    "segmentation" | "group" | "face"
 *
 * Models are self-hosted in /public (loaded lazily, cached for the session).
 * No image data ever leaves the browser — inference runs on a downscaled
 * working copy (<=1024px) so mobile memory stays flat.
 */

import type { DrawSource } from "./resize";
import { diag, diagError } from "@/lib/diag";

export type SubjectKind = "person" | "face";

export interface SubjectBox {
  /** Normalized 0..1 coordinates relative to the source image. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export type AnalysisMethod = "segmentation" | "group" | "face";

export interface SubjectAnalysis {
  method: AnalysisMethod;
  /** Every detected subject box (1 for a single person, N for a group). */
  subjects: SubjectBox[];
  /** Union of all subjects — the crop keeps this region in frame. */
  combined: SubjectBox;
  /** Where the head / group-centre is expected to be (normalized). */
  headAnchor: { x: number; y: number };
  confidence: number;
}

const ANALYSIS_MAX = 1024;

/** Model asset fetch is bounded so a slow network degrades to a fallback. */
const MODEL_LOAD_TIMEOUT_MS = 15_000;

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

const MODEL_PATHS = {
  wasm: "/mediapipe/wasm",
  segmenter: "/models/selfie_segmenter.tflite",
  face: "/models/blaze_face_full_range.tflite",
} as const;

type ImageSegmenter = import("@mediapipe/tasks-vision").ImageSegmenter;
type FaceDetector = import("@mediapipe/tasks-vision").FaceDetector;

/** Structural type for the loader result (the lib's WasmFileset is not exported). */
interface WasmFileset {
  wasmLoaderPath: string;
  wasmBinaryPath: string;
  assetLoaderPath?: string;
}

let wasmPromise: Promise<WasmFileset | null> | null = null;
let segmenterPromise: Promise<ImageSegmenter | null> | null = null;
let facePromise: Promise<FaceDetector | null> | null = null;

/**
 * Why the most recent `runSegmentation` returned null (surfaced by the STAMP
 * person pipeline so a photo fallback is never silent). Read via
 * `lastSegmentationFailureReason()` right after a null result.
 */
let lastSegFailureReason: string | null = null;

export function lastSegmentationFailureReason(): string | null {
  return lastSegFailureReason;
}

/**
 * Load (once) and cache the MediaPipe WASM fileset. Shared by every vision
 * task (segmenter, face detector, pose landmarker) so the WASM files are never
 * fetched twice and every task reuses the same GPU/CPU runtime.
 */
export async function loadVisionWasm(): Promise<WasmFileset | null> {
  if (!wasmPromise) {
    wasmPromise = (async () => {
      diag("1 MediaPipe initialization started", { wasmPath: MODEL_PATHS.wasm });
      try {
        const { FilesetResolver } = await import("@mediapipe/tasks-vision");
        const wasm = await FilesetResolver.forVisionTasks(MODEL_PATHS.wasm);
        diag("2 WASM files loaded", {
          wasmLoaderPath: wasm.wasmLoaderPath,
          wasmBinaryPath: wasm.wasmBinaryPath,
          assetLoaderPath: wasm.assetLoaderPath ?? null,
        });
        return wasm;
      } catch (err) {
        // Exact exception — MediaPipe init must never fail silently.
        diagError("MediaPipe initialization FAILED (wasm load)", err);
        return null;
      }
    })();
  }
  return wasmPromise;
}

async function loadSegmenter(): Promise<ImageSegmenter | null> {
  if (!segmenterPromise) {
    segmenterPromise = (async () => {
      const wasm = await loadVisionWasm();
      if (!wasm) {
        diagError("3 Segmentation model NOT initialized (no wasm fileset)");
        return null;
      }
      const { ImageSegmenter } = await import("@mediapipe/tasks-vision");
      // GPU first; fall back to CPU when WebGL is unavailable or creation fails.
      // NOTE: the console warning "OpenGL error checking is disabled" is a
      // MediaPipe/WebGL diagnostic, NOT a failure — it does not reject the
      // promise and must not be treated as a segmentation failure.
      for (const delegate of ["GPU", "CPU"] as const) {
        try {
          const segmenter = await ImageSegmenter.createFromOptions(wasm, {
            baseOptions: {
              modelAssetPath: MODEL_PATHS.segmenter,
              delegate,
            },
            outputCategoryMask: true,
            outputConfidenceMasks: false,
          });
          diag("3 Vision task/model initialized", {
            task: "ImageSegmenter",
            model: MODEL_PATHS.segmenter,
            delegate,
          });
          return segmenter;
        } catch (err) {
          diagError(
            `3 ImageSegmenter.createFromOptions delegate=${delegate} FAILED`,
            err
          );
        }
      }
      diagError("3 Segmentation model NOT initialized (all delegates failed)");
      return null;
    })();
  }
  return segmenterPromise;
}

async function loadFaceDetector(): Promise<FaceDetector | null> {
  if (!facePromise) {
    facePromise = (async () => {
      const wasm = await loadVisionWasm();
      if (!wasm) {
        diagError("3 Face detector NOT initialized (no wasm fileset)");
        return null;
      }
      const { FaceDetector } = await import("@mediapipe/tasks-vision");
      for (const delegate of ["GPU", "CPU"] as const) {
        try {
          const detector = await FaceDetector.createFromOptions(wasm, {
            baseOptions: {
              modelAssetPath: MODEL_PATHS.face,
              delegate,
            },
            runningMode: "IMAGE",
            minDetectionConfidence: 0.4,
          });
          diag("3 Vision task/model initialized", {
            task: "FaceDetector",
            model: MODEL_PATHS.face,
            delegate,
            minDetectionConfidence: 0.4,
          });
          return detector;
        } catch (err) {
          diagError(
            `3 FaceDetector.createFromOptions delegate=${delegate} FAILED`,
            err
          );
        }
      }
      diagError("3 Face detector NOT initialized (all delegates failed)");
      return null;
    })();
  }
  return facePromise;
}

/**
 * Warm the MediaPipe wasm fileset + face detector before any upload so the
 * first detection is fast. Idempotent (loaders are memoized) and safe to call
 * at page mount — every loader degrades to null on failure, never throws.
 */
export function preloadVisionModels(): Promise<boolean> {
  return Promise.all([loadVisionWasm(), loadFaceDetector()]).then(
    (results) => results.every((r) => r !== null)
  );
}

/** Decode a DrawSource into a canvas bounded to maxDim (analysis working copy). */
export function makeAnalysisCanvas(
  source: DrawSource,
  maxDim: number = ANALYSIS_MAX
): HTMLCanvasElement {
  const longest = Math.max(source.width, source.height);
  const scale = longest > maxDim ? maxDim / longest : 1;
  const w = Math.max(1, Math.round(source.width * scale));
  const h = Math.max(1, Math.round(source.height * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas-unavailable");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "medium";
  ctx.drawImage(source, 0, 0, w, h);
  return canvas;
}

interface MaskRegion {
  x: number;
  y: number;
  w: number;
  h: number;
  blockCount: number;
}

/**
 * Connected-component extraction on a coarse block grid.
 *
 * Raw min/max over thresholded mask pixels is fragile: a single false-positive
 * "person" speckle at the image corner inflates the box to the whole frame.
 * Instead we cluster foreground blocks and keep only coherent regions, which
 * tolerates scattered noise while still combining the members of a group.
 */
function extractMaskRegions(
  data: Float32Array,
  width: number,
  height: number,
  threshold: number
): MaskRegion[] {
  const BS = 16;
  const gw = Math.max(1, Math.ceil(width / BS));
  const gh = Math.max(1, Math.ceil(height / BS));
  const total = gw * gh;

  // Per-block person coverage.
  const cov = new Float32Array(total);
  for (let y = 0; y < height; y++) {
    const by = Math.min(gh - 1, Math.floor(y / BS));
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (data[row + x] >= threshold) {
        cov[by * gw + Math.min(gw - 1, Math.floor(x / BS))] += 1;
      }
    }
  }

  // Foreground blocks: a meaningful fraction of the block must be person.
  const fg = new Uint8Array(total);
  for (let by = 0; by < gh; by++) {
    const blockH = Math.min(BS, height - by * BS);
    for (let bx = 0; bx < gw; bx++) {
      const blockW = Math.min(BS, width - bx * BS);
      const area = blockW * blockH;
      if (area > 0 && cov[by * gw + bx] / area >= 0.35) fg[by * gw + bx] = 1;
    }
  }

  // BFS connected components (4-connectivity) on the block grid.
  const labelOf = new Int32Array(total).fill(-1);
  const regions: MaskRegion[] = [];
  for (let i = 0; i < total; i++) {
    if (!fg[i] || labelOf[i] !== -1) continue;
    let minX = gw;
    let minY = gh;
    let maxX = -1;
    let maxY = -1;
    let blockCount = 0;
    const stack = [i];
    labelOf[i] = regions.length;
    while (stack.length) {
      const idx = stack.pop()!;
      const bx = idx % gw;
      const by = (idx / gw) | 0;
      blockCount++;
      if (bx < minX) minX = bx;
      if (bx > maxX) maxX = bx;
      if (by < minY) minY = by;
      if (by > maxY) maxY = by;
      if (bx > 0 && fg[idx - 1] && labelOf[idx - 1] === -1) {
        labelOf[idx - 1] = labelOf[i];
        stack.push(idx - 1);
      }
      if (bx < gw - 1 && fg[idx + 1] && labelOf[idx + 1] === -1) {
        labelOf[idx + 1] = labelOf[i];
        stack.push(idx + 1);
      }
      if (by > 0 && fg[idx - gw] && labelOf[idx - gw] === -1) {
        labelOf[idx - gw] = labelOf[i];
        stack.push(idx - gw);
      }
      if (by < gh - 1 && fg[idx + gw] && labelOf[idx + gw] === -1) {
        labelOf[idx + gw] = labelOf[i];
        stack.push(idx + gw);
      }
    }
    regions.push({
      x: (minX * BS) / width,
      y: (minY * BS) / height,
      w: ((maxX - minX + 1) * BS) / width,
      h: ((maxY - minY + 1) * BS) / height,
      blockCount,
    });
  }

  if (!regions.length) return [];

  // Drop speckle regions, keep members of a group: any region at least 2.5% of
  // the mask, or >= 30% of the largest region, is a real subject.
  const largest = Math.max(...regions.map((r) => r.blockCount));
  const minBlocks = Math.max(0.025 * total, largest * 0.3);
  return regions
    .filter((r) => r.blockCount >= minBlocks)
    .sort((a, b) => b.blockCount - a.blockCount);
}

function unionBoxes(boxes: { x: number; y: number; w: number; h: number }[]): SubjectBox {
  if (!boxes.length) return { x: 0, y: 0, w: 0, h: 0 };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of boxes) {
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.w);
    maxY = Math.max(maxY, b.y + b.h);
  }
  minX = clamp01(minX);
  minY = clamp01(minY);
  maxX = clamp01(maxX);
  maxY = clamp01(maxY);
  return { x: minX, y: minY, w: Math.max(0, maxX - minX), h: Math.max(0, maxY - minY) };
}

function clamp01(v: number): number {
  return Math.min(Math.max(v, 0), 1);
}

/** A box that spans (almost) the whole frame carries no positional signal. */
function isDegenerate(box: SubjectBox): boolean {
  return box.w > 0.85 && box.h > 0.85;
}

/**
 * Trim edge "slab" bands from the person mask.
 *
 * The selfie_segmenter frequently merges a dark floor (or a uniform ceiling)
 * into the person: the mask then has a fully-saturated horizontal band at its
 * top or bottom edge that is NOT part of the subject. The band is detected as
 * contiguous rows (from the frame edge) where >= 97% of the row is person.
 *
 * Only localized edge bands are removed — if the saturated region dominates
 * the frame (e.g. a true full-frame photo) the mask is left untouched so the
 * `isDegenerate`/cutout-validation guards reject it and the caller falls back.
 */
function cleanPersonMask(data: Float32Array, width: number, height: number): void {
  const SAT = 0.97;
  const rowW = new Int32Array(height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let w = 0;
    for (let x = 0; x < width; x++) if (data[row + x] >= 0.5) w++;
    rowW[y] = w;
  }

  let topEnd = -1;
  for (let y = 0; y < height; y++) {
    if (rowW[y] >= SAT * width) topEnd = y;
    else break;
  }
  let bottomStart = height;
  for (let y = height - 1; y >= 0; y--) {
    if (rowW[y] >= SAT * width) bottomStart = y;
    else break;
  }

  const topH = topEnd + 1;
  const bottomH = height - bottomStart;
  if (height - (topH + bottomH) < Math.max(2, Math.round(height * 0.2))) {
    return;
  }

  for (let y = 0; y < topH; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) data[row + x] = 0;
  }
  for (let y = bottomStart; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) data[row + x] = 0;
  }
}

export interface SegmentationResult {
  /** Subject analysis derived from the mask (same shape as `analyzeSubject`). */
  analysis: SubjectAnalysis;
  /** Raw category-mask confidence values (one per mask pixel). */
  data: Float32Array;
  /** Same as `data`, BEFORE cleanPersonMask trimmed edge bands (debug only). */
  rawData?: Float32Array;
  maskWidth: number;
  maskHeight: number;
  /**
   * True when the mask's combined bounds span >85% of the frame. The CROP
   * path discards such masks (no positional signal; faces anchor better) but
   * the STAMP cutout path MUST keep the mask so refinement / structural
   * validation can still extract a person — `allowDegenerate` controls this.
   */
  degenerate?: boolean;
}

/**
 * Run person segmentation and keep the raw mask data.
 *
 * The analysis path only needs the detected regions, but the STAMP person
 * cutout needs the actual per-pixel mask to build a transparent cutout. This
 * returns both from a SINGLE inference — the app never runs the model twice
 * for the same photo. Callers must not rely on the mask existing after they
 * stop holding `data` (the GPU mask object is closed before returning).
 */
export async function runSegmentation(
  canvas: HTMLCanvasElement,
  opts: { keepRaw?: boolean; allowDegenerate?: boolean } = {}
): Promise<SegmentationResult | null> {
  const segmenter = await withTimeout(loadSegmenter(), MODEL_LOAD_TIMEOUT_MS);
  if (!segmenter) {
    lastSegFailureReason =
      "person segmentation model unavailable (mediapipe/segmenter failed to initialize within 15s)";
    diag("Segmentation SKIPPED: segmenter unavailable after timeout (falling through to faces)");
    return null;
  }

  diag("5 Segmentation executed", { canvasW: canvas.width, canvasH: canvas.height });
  try {
    const result = segmenter.segment(canvas);
    const mask = result.categoryMask;
    diag("6 Segmentation result received", {
      resultType: typeof result,
      hasCategoryMask: !!mask,
      maskWidth: mask?.width ?? null,
      maskHeight: mask?.height ?? null,
      maskCanvas: mask?.canvas ? "webgl-texture-backed" : "cpu-array-backed",
      hasConfidenceMasks: Array.isArray(result.confidenceMasks) && result.confidenceMasks.length > 0,
      qualityScores: result.qualityScores ?? null,
    });
    if (!mask) {
      lastSegFailureReason = "person segmentation ran but produced no category mask";
      diag("Segmentation: result exists but categoryMask is empty (no usable mask)");
      return null;
    }

    const data = mask.getAsFloat32Array();
    // The selfie_segmenter category mask is INVERTED vs the app's convention:
    // background scores HIGH and the person scores LOW (its single category is
    // "selfie"). Flip it once here so EVERY consumer (region extraction, the
    // cutout builder, the debug mask viz) can assume HIGH = person.
    for (let i = 0; i < data.length; i++) data[i] = 1 - data[i];
    // Keep a pristine copy for the ?debugPerson raw-mask panel so the trimmed
    // band removal can be inspected instead of guessed at.
    const rawData =
      opts.keepRaw && data.length ? new Float32Array(data) : undefined;
    cleanPersonMask(data, mask.width, mask.height);
    const regions = extractMaskRegions(data, mask.width, mask.height, 0.5);
    diag("7 Segmentation detected person regions", {
      estimatedPersonCount: regions.length,
      maskPixels: data.length,
    });
    try {
      mask.close();
    } catch (err) {
      diagError("Segmentation mask.close() (GPU resource release) FAILED", err);
    }

    if (!regions.length) {
      lastSegFailureReason =
        "person segmentation returned a mask but zero coherent person regions survived cleaning";
      diag("Segmentation: mask exists but zero coherent person regions");
      return null;
    }

    const combined = unionBoxes(regions);
    diag("8 Segmentation person bounding boxes (normalized)", {
      regions: regions.map((r) => ({
        x: round4(r.x),
        y: round4(r.y),
        w: round4(r.w),
        h: round4(r.h),
      })),
      combined: roundBox(combined),
    });
    // A person that truly fills the frame is a legit selfie — but then any crop
    // is ~centered, and face detection is the more precise anchor. The CROP
    // path rejects the uninformative full-frame case so the chain falls through
    // to faces. The STAMP cutout path opts in (`allowDegenerate`) because it
    // needs the per-pixel mask for refinement/validation — a near-full-frame
    // mask is frequently a person whose wall/floor/chair background was merged
    // in by the segmenter, and that IS refinable into a real person.
    const degenerate = isDegenerate(combined);
    if (degenerate && !opts.allowDegenerate) {
      diag("Segmentation: combined bounds fill >85% of frame (degenerate selfie) — falling through to faces");
      return null;
    }
    if (degenerate) {
      diag("Segmentation: combined bounds fill >85% of frame (degenerate) — mask KEPT for STAMP cutout refinement");
    }

    // Head sits in the top portion of the person/group box.
    const headY = Math.min(1, combined.y + combined.h * 0.22);
    return {
      analysis: {
        method: "segmentation",
        subjects: regions,
        combined,
        headAnchor: { x: combined.x + combined.w / 2, y: headY },
        confidence: 1,
      },
      data,
      rawData,
      maskWidth: mask.width,
      maskHeight: mask.height,
      degenerate,
    };
  } catch (err) {
    // Exact exception from the actual MediaPipe inference call.
    diagError("Segmentation inference FAILED", err);
    return null;
  }
}

async function segmentPerson(canvas: HTMLCanvasElement): Promise<SubjectAnalysis | null> {
  const result = await runSegmentation(canvas);
  return result?.analysis ?? null;
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function roundBox(b: { x: number; y: number; w: number; h: number }): {
  x: number;
  y: number;
  w: number;
  h: number;
} {
  return { x: round4(b.x), y: round4(b.y), w: round4(b.w), h: round4(b.h) };
}

export async function detectFaces(canvas: HTMLCanvasElement): Promise<SubjectAnalysis | null> {
  const detector = await withTimeout(loadFaceDetector(), MODEL_LOAD_TIMEOUT_MS);
  if (!detector) {
    diag("Face detection SKIPPED: detector unavailable after timeout (falling through to smart/center crop)");
    return null;
  }

  const runDetector = (source: HTMLCanvasElement, sx: number, sy: number, scale: number) => {
    diag("5 Face detection executed", {
      passCanvasW: source.width,
      passCanvasH: source.height,
    });
    let out;
    try {
      out = detector.detect(source);
    } catch (err) {
      diagError("Face detection inference FAILED", err);
      throw err;
    }
    const rawCount = out.detections.length;
    const mapped = out.detections
      .filter((d) => d.boundingBox && d.categories[0]?.score >= 0.4)
      .map((d) => ({
        x: (d.boundingBox!.originX / scale + sx) / canvas.width,
        y: (d.boundingBox!.originY / scale + sy) / canvas.height,
        w: d.boundingBox!.width / scale / canvas.width,
        h: d.boundingBox!.height / scale / canvas.height,
        score: d.categories[0]?.score ?? 0,
      }));
    diag("6 Face detection result received", {
      rawDetections: rawCount,
      passingConfidenceThreshold: mapped.length,
      minConfidence: 0.4,
    });
    return mapped;
  };

  try {
    // Pass 1 at the analysis resolution (<=1024px).
    let faces = runDetector(canvas, 0, 0, 1);

    // Pass 2 (only when the first pass found nothing): re-run on an upscaled
    // copy so small/weak faces are not missed. Bounded to ~1600px. When pass 1
    // already saw a face, more recall only risks duplicating it as noise.
    if (faces.length === 0) {
      const long = Math.max(canvas.width, canvas.height);
      const scale = Math.min(1600 / long, 1.6);
      if (scale > 1.01) {
        const big = makeAnalysisCanvas(canvas, 1600);
        try {
          faces = faces.concat(runDetector(big, 0, 0, scale));
        } finally {
          big.width = 0;
          big.height = 0;
        }
        // De-duplicate overlapping detections from the two passes.
        faces = dedupeFaces(faces);
      }
    }

    faces.sort((a, b) => b.score - a.score);
    diag("7 Detected faces", {
      countAfterMerge: faces.length,
    });
    if (!faces.length) {
      diag("Face detection: detector returned results but zero faces passed confidence");
      return null;
    }

    faces = mergeFaces(faces);
    diag("7 Detected faces (after merge)", { countAfterMerge: faces.length });
    const boxes = faces.map((f) => ({ x: f.x, y: f.y, w: f.w, h: f.h }));
    const combined = unionBoxes(boxes);
    const primary = faces[0];

    diag("8 Face bounding boxes (normalized)", {
      faces: faces.map((f) => ({
        x: round4(f.x),
        y: round4(f.y),
        w: round4(f.w),
        h: round4(f.h),
        confidence: round4(f.score),
      })),
      combined: roundBox(combined),
    });

    if (faces.length === 1) {
      return {
        method: "face",
        subjects: boxes,
        combined,
        headAnchor: { x: primary.x + primary.w / 2, y: primary.y + primary.h / 2 },
        confidence: primary.score,
      };
    }

    // Multiple faces -> treat them as a group: crop around ALL of them.
    return {
      method: "group",
      subjects: boxes,
      combined,
      headAnchor: { x: combined.x + combined.w / 2, y: combined.y + combined.h / 2 },
      confidence: primary.score,
    };
  } catch (err) {
    diagError("Face detection pipeline FAILED", err);
    return null;
  }
}

/**
 * Merge heavily-overlapping detections (the same face seen twice, or a face
 * plus a body-sized false positive) into a single subject. Only spatially
 * distinct faces survive as separate subjects -> "group" means real groups.
 */
function mergeFaces(
  faces: { x: number; y: number; w: number; h: number; score: number }[]
): typeof faces {
  const merged = [...faces];
  let changed = true;
  while (changed) {
    changed = false;
    outer: for (let i = 0; i < merged.length; i++) {
      for (let j = i + 1; j < merged.length; j++) {
        const a = merged[i];
        const b = merged[j];
        const iou = boxIoU(a, b);
        const aArea = a.w * a.h;
        const bArea = b.w * b.h;
        const overlap =
          Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
          Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
        // Merge duplicates AND containment pairs (head box vs head+body box).
        const contained = overlap / Math.min(aArea, bArea) > 0.6;
        if (iou > 0.2 || contained) {
          merged[i] = {
            x: Math.min(a.x, b.x),
            y: Math.min(a.y, b.y),
            w: Math.max(a.x + a.w, b.x + b.w) - Math.min(a.x, b.x),
            h: Math.max(a.y + a.h, b.y + b.h) - Math.min(a.y, b.y),
            score: Math.max(a.score, b.score),
          };
          merged.splice(j, 1);
          changed = true;
          break outer;
        }
      }
    }
  }
  return merged;
}

function boxIoU(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number }
): number {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/** Remove overlapping duplicate detections (same face seen at two scales). */
function dedupeFaces(
  faces: { x: number; y: number; w: number; h: number; score: number }[]
): typeof faces {
  const out: typeof faces = [];
  for (const f of faces) {
    const dup = out.some((o) => boxIoU(f, o) > 0.5);
    if (!dup) out.push(f);
  }
  return out;
}

/**
 * Best-effort subject analysis.
 *
 * Level 1 person segmentation -> Level 2 face detection -> null.
 * Never throws: every failure collapses to the caller's smart/center crop.
 * Runs synchronously-ish on a 1024px working copy; model assets are loaded
 * lazily on first call and cached for the rest of the session.
 */
export async function analyzeSubject(
  source: DrawSource
): Promise<SubjectAnalysis | null> {
  diag("4 Image analysis started", {
    sourceW: source.width,
    sourceH: source.height,
  });
  let canvas: HTMLCanvasElement;
  try {
    canvas = makeAnalysisCanvas(source, ANALYSIS_MAX);
  } catch (err) {
    diagError("Analysis working-canvas creation FAILED", err);
    return null;
  }

  const person = await segmentPerson(canvas);
  if (person) return person;

  return await detectFaces(canvas);
}

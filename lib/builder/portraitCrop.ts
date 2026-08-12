/**
 * Builder ID portrait crop — ISOLATED from the Stamp pipeline.
 *
 * The Builder ID is a rectangular, stylised portrait. There is intentionally
 * NO background removal, segmentation or alpha extraction here: the uploaded
 * photograph stays a rectangle and the whole image is cropped to the Builder
 * ID's fixed portrait window.
 *
 * Face detection is reused as-is from the shared vision utilities
 * (`detectFaces` / `makeAnalysisCanvas` — the existing MediaPipe face detector,
 * NOT segmentation). When no face is available the feature falls back to a
 * center-weighted portrait crop and never falls back to the Stamp's
 * background-removal pipeline.
 *
 * The portrait window is the Builder ID's EXISTING photo region (the source of
 * truth is `lib/renderer/photoWindow.ts`); nothing about the card geometry is
 * invented here.
 */

import type { DrawSource } from "@/lib/image/resize";
import type { CropResult } from "@/lib/image/crop";
import { coverRect } from "@/lib/image/crop";
import {
  detectFaces,
  makeAnalysisCanvas,
  type SubjectAnalysis,
} from "@/lib/image/analyze";
import { getPhotoWindow } from "@/lib/renderer/photoWindow";

/**
 * The Builder ID portrait region — the card's existing photo window
 * (1440 × 1800 card, photo window x:72 y:306 w:1296 h:774). Single source of
 * truth, shared with the renderer so the crop can never drift from the window.
 */
export const BUILDER_PORTRAIT = getPhotoWindow("builder");

/**
 * Best-effort face detection for the Builder ID portrait.
 *
 * Uses the EXISTING face detector (MediaPipe blaze_face_full_range) without
 * modifying it. Never runs segmentation. Every failure collapses to null so
 * the caller falls back to a center-weighted crop.
 */
export async function detectBuilderFace(
  source: DrawSource
): Promise<SubjectAnalysis | null> {
  try {
    const canvas = makeAnalysisCanvas(source);
    return await detectFaces(canvas);
  } catch {
    return null;
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), Math.max(min, max));
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

/**
 * Automatic portrait crop for the Builder ID window (1296 × 774 landscape).
 *
 * Composition: the detected face sits slightly above vertical centre with
 * headroom above (the top of the head is never cropped) and shoulders / upper
 * torso below. The framing adapts to the source:
 *
 *   - normal portrait   -> balanced head + shoulders
 *   - close-up selfie   -> zooms out as far as the source allows
 *   - distant photo     -> zooms in so the face is readable
 *   - off-center photo  -> the window shifts toward the face
 *   - landscape photo   -> a sensible crop is built around the face
 *   - no face detected  -> center-weighted portrait crop (never the Stamp
 *                          background-removal pipeline)
 *
 * The result is always a crop rect with EXACTLY the window's aspect ratio,
 * fully inside the source (the photo always covers the window).
 */
export function computeBuilderPortraitCrop(
  source: DrawSource,
  analysis: SubjectAnalysis | null
): CropResult {
  const iw = source.width;
  const ih = source.height;
  if (iw <= 0 || ih <= 0) {
    throw new Error("empty-image");
  }

  const W = BUILDER_PORTRAIT.w;
  const H = BUILDER_PORTRAIT.h;
  const aspect = W / H;

  // Base full-window cover rect (the guaranteed fallback geometry).
  const base = coverRect(iw, ih, W, H);

  // ---- No face / no usable analysis: center-weighted portrait crop -------
  if (!analysis) {
    // Slight upward bias so a standing subject reads as a portrait, not a
    // dead-centre ID photo.
    const sh = base.sh;
    const sy = clamp(base.sy - sh * 0.06, 0, Math.max(0, ih - base.sh));
    return {
      ...base,
      sy,
      method: "center",
      subjectCenterX: 0.5,
      subjectCenterY: clamp01((sy + base.sh / 2) / ih),
      subjectBounds: null,
    };
  }

  const anchorX = analysis.headAnchor.x * iw;
  const anchorY = analysis.headAnchor.y * ih;
  const faceH = Math.max(1, analysis.combined.h * ih);

  // Adaptive framing: how much of the window height the face box should occupy.
  // Normal portraits ~ 45%, distant shots zoom in (larger), close-ups zoom out
  // (smaller, as far as the source allows).
  const faceHfrac = clamp(faceH / ih, 0.04, 1);
  const faceFrac = clamp(0.56 - 0.36 * faceHfrac, 0.34, 0.6);

  // Crop height = face + shoulders/headroom. Never smaller than 1.45× the face
  // box so the whole face (hair to chin) always fits.
  let cropH = Math.max(faceH / faceFrac, faceH * 1.45);
  let cropW = cropH * aspect;

  // Uniform fit: the window must always stay inside the source (cover
  // invariant — no empty gaps, no distortion).
  const k = Math.max(cropW / iw, cropH / ih);
  if (k > 1) {
    cropW /= k;
    cropH /= k;
  }

  // The face sits slightly above vertical centre — except when the source is
  // too tight to keep headroom, in which case the face is centred so eyes and
  // mouth are never pushed out of frame.
  const fy = cropH >= faceH * 1.45 ? 0.44 : 0.5;
  const fx = 0.5;

  const sx = clamp(anchorX - fx * cropW, 0, Math.max(0, iw - cropW));
  const sy = clamp(anchorY - fy * cropH, 0, Math.max(0, ih - cropH));

  return {
    sx,
    sy,
    sw: cropW,
    sh: cropH,
    method: analysis.method,
    subjectCenterX: clamp01(anchorX / iw),
    subjectCenterY: clamp01(anchorY / ih),
    subjectBounds: analysis.combined,
  };
}

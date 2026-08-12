/**
 * Interactive crop transform — the SINGLE source of truth for how the user's
 * manual positioning maps onto the source image.
 *
 *   SMART CROP (calculateSmartCrop)  ->  INITIAL TRANSFORM (identity)
 *   USER DRAG / ZOOM                  ->  TRANSFORM (scale + offsetX/Y)
 *   transformToRect()                 ->  FINAL CropRect  (preview AND PNG)
 *
 * The transform is always relative to the smart crop:
 *   - scale    1 = the smart cover crop exactly (never below 1: the photo
 *              must always cover the crop window, so there is no zoom-out).
 *   - offsetX  source-px shift of the crop centre away from the smart crop
 *              centre (horizontal).
 *   - offsetY  same, vertical.
 *
 * `transformToRect` clamps the result so the crop window is ALWAYS fully
 * covered by the image — no empty gaps can ever appear inside the frame.
 *
 * The preview renderer and the PNG export BOTH consume the rect produced
 * here, so what the user sees is exactly what downloads.
 */

import type { CropRect } from "./crop";

export interface CropTransform {
  /** Zoom relative to the smart cover crop. 1 = smart crop. */
  scale: number;
  /** Crop-centre shift in source pixels (horizontal). */
  offsetX: number;
  /** Crop-centre shift in source pixels (vertical). */
  offsetY: number;
}

export interface CropTransformState {
  /** The smart crop the editor starts from. */
  base: CropRect;
  /** Source image dimensions. */
  sourceW: number;
  sourceH: number;
  /** The user's current adjustment (identity = smart crop). */
  transform: CropTransform;
}

export const MIN_SCALE = 1;
export const MAX_SCALE = 4;

export function identityTransform(): CropTransform {
  return { scale: MIN_SCALE, offsetX: 0, offsetY: 0 };
}

export function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), Math.max(min, max));
}

/**
 * Map the transform to the final crop rectangle.
 * Clamps the crop centre so the window always sits fully inside the image.
 */
export function transformToRect(cs: CropTransformState): CropRect {
  const { base, sourceW, sourceH, transform } = cs;
  const sw = base.sw / transform.scale;
  const sh = base.sh / transform.scale;
  const cx = clamp(
    base.sx + base.sw / 2 + transform.offsetX,
    sw / 2,
    sourceW - sw / 2
  );
  const cy = clamp(
    base.sy + base.sh / 2 + transform.offsetY,
    sh / 2,
    sourceH - sh / 2
  );
  return { sx: cx - sw / 2, sy: cy - sh / 2, sw, sh };
}

/** Identity transform state: the crop equals the smart crop exactly. */
export function makeInitialState(
  base: CropRect,
  sourceW: number,
  sourceH: number
): CropTransformState {
  return { base, sourceW, sourceH, transform: identityTransform() };
}

/**
 * Pan by a delta expressed in source pixels. Dragging the image right moves
 * the visible region left, so the crop centre moves LEFT (negative dx).
 */
export function panBySource(
  cs: CropTransformState,
  dxSource: number,
  dySource: number
): CropTransform {
  return {
    scale: cs.transform.scale,
    offsetX: cs.transform.offsetX + dxSource,
    offsetY: cs.transform.offsetY + dySource,
  };
}

/**
 * Zoom by `factor` keeping the source point under window-relative anchor
 * `(anchorU, anchorV)` (0..1) stationary. Used by pinch, wheel and buttons.
 */
export function zoomAt(
  cs: CropTransformState,
  factor: number,
  anchorU = 0.5,
  anchorV = 0.5
): CropTransform {
  const scale = clampScale(cs.transform.scale * factor);
  const rect = transformToRect(cs);
  const px = rect.sx + anchorU * rect.sw;
  const py = rect.sy + anchorV * rect.sh;
  const newSw = cs.base.sw / scale;
  const newSh = cs.base.sh / scale;
  // New rect top-left such that the source point under the anchor stays
  // stationary, then derive the centre shift from the smart-crop centre.
  const topLeftX = px - anchorU * newSw;
  const topLeftY = py - anchorV * newSh;
  const cx = topLeftX + newSw / 2;
  const cy = topLeftY + newSh / 2;
  return {
    scale,
    offsetX: cx - (cs.base.sx + cs.base.sw / 2),
    offsetY: cy - (cs.base.sy + cs.base.sh / 2),
  };
}

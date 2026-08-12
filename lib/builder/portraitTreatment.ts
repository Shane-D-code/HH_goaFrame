/**
 * Builder portrait treatment — ISOLATED from the Stamp pipeline.
 *
 * The uploaded photograph stays a rectangle and KEEPS ITS ORIGINAL COLOURS.
 * This module does NOT recolour the photo into any palette; it only applies a
 * gentle luminance pass that keeps the portrait crisp on the printed card:
 *
 *   - local-contrast enhancement (the pixel vs. its local mean) that keeps
 *     eyes, brows, nose, mouth and jaw edges clear
 *   - very subtle seeded grain for the printed-poster feel
 *
 * Both operate on LUMINANCE ONLY — each pixel's RGB ratios are preserved, so
 * hues never shift and the portrait always reads in the photo's own colours.
 *
 * The output is a same-dimensions canvas of the input, so every downstream
 * consumer (preview + export) draws the exact same treated pixels.
 */

import type { DrawSource } from "@/lib/image/resize";
import { createCanvas } from "@/lib/renderer/canvas";

/** Local-contrast boost applied to preserve facial structure (luminance only). */
const CONTRAST = 1.28;
/** Seeded-grain amplitude in luminance units (very subtle). */
const GRAIN = 4;
/** Blur radius for the local mean, relative to the shortest edge. */
const BLUR_DIVISOR = 280;

function clampByte(v: number): number {
  v = Math.round(v);
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

/** Deterministic PRNG so preview and export always produce the same grain. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Separable box blur (edge-correct, O(n)). Returns a per-pixel local mean of
 * the luminance field, used to drive local-contrast enhancement.
 */
function boxBlurMean(
  src: Float64Array,
  w: number,
  h: number,
  radius: number
): Float64Array {
  const tmp = new Float64Array(w * h);
  const out = new Float64Array(w * h);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    let lo = 0;
    let hi = Math.min(radius, w - 1);
    let sum = 0;
    for (let x = lo; x <= hi; x++) sum += src[row + x];
    let count = hi - lo + 1;
    tmp[row] = sum / count;
    for (let x = 1; x < w; x++) {
      const newHi = Math.min(x + radius, w - 1);
      if (newHi > hi) {
        sum += src[row + newHi];
        hi = newHi;
      }
      const newLo = Math.max(x - radius, 0);
      if (newLo > lo) {
        sum -= src[row + lo];
        lo = newLo;
      }
      count = hi - lo + 1;
      tmp[row + x] = sum / count;
    }
  }

  for (let x = 0; x < w; x++) {
    let lo = 0;
    let hi = Math.min(radius, h - 1);
    let sum = 0;
    for (let y = lo; y <= hi; y++) sum += tmp[y * w + x];
    let count = hi - lo + 1;
    out[x] = sum / count;
    for (let y = 1; y < h; y++) {
      const newHi = Math.min(y + radius, h - 1);
      if (newHi > hi) {
        sum += tmp[newHi * w + x];
        hi = newHi;
      }
      const newLo = Math.max(y - radius, 0);
      if (newLo > lo) {
        sum -= tmp[lo * w + x];
        lo = newLo;
      }
      count = hi - lo + 1;
      out[y * w + x] = sum / count;
    }
  }

  return out;
}

/**
 * Transform a DrawSource into the colour-preserving portrait source.
 *
 * The returned canvas has the SAME dimensions as the input, so the existing
 * shared crop rects and renderers consume it unchanged. The photo's original
 * colours are preserved (luminance-only contrast + grain, RGB ratios kept).
 * Never throws unless the canvas is genuinely unavailable.
 */
export function treatBuilderPortraitSource(
  source: DrawSource
): HTMLCanvasElement {
  const w = source.width;
  const h = source.height;
  if (!w || !h) throw new Error("empty-image");

  const canvas = createCanvas(w, h);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas-unavailable");
  ctx.drawImage(source, 0, 0, w, h);

  const imageData = ctx.getImageData(0, 0, w, h);
  const data = imageData.data;
  const n = w * h;

  const lum = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    lum[i] = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
  }

  const radius = Math.max(2, Math.round(Math.min(w, h) / BLUR_DIVISOR));
  const mean = boxBlurMean(lum, w, h, radius);

  const rng = mulberry32(0x4848474d);

  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const l = lum[i];
    // Luminance-only local contrast + subtle seeded grain. Scaling every
    // channel by the same factor preserves RGB ratios exactly, so the photo
    // keeps its original colours — only brightness/texture change.
    const target = mean[i] + (l - mean[i]) * CONTRAST + (rng() - 0.5) * GRAIN;
    const scale = (target + 1) / (l + 1);
    data[o] = clampByte(data[o] * scale);
    data[o + 1] = clampByte(data[o + 1] * scale);
    data[o + 2] = clampByte(data[o + 2] * scale);
  }

  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

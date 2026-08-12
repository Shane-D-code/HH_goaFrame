/**
 * Flat-bottom slab refinement for the person mask.
 *
 * The selfie_segmenter frequently merges a dark floor / table / desk surface
 * into the person: the mask then carries a solid near-full-width band at its
 * bottom edge that is NOT part of the subject and fails structural validation.
 *
 * `cleanPersonMask` (analyze.ts) already trims fully-saturated bands from the
 * frame edge, but a slab that is merely high-occupancy (e.g. the desk top
 * between the legs and the floor) survives it. `refineMaskSlab` re-classifies
 * those slab pixels by COLOUR:
 *
 *   - person histogram   colours of mask-positive pixels above the slab
 *   - background histogram  colours of everything else (mask-negative pixels
 *                           and the trimmed band below the mask's bottom)
 *
 * A slab pixel is kept only when its colour is statistically at least as
 * likely to be the person as the background (likelihood ratio >= 1). This is
 * deterministic, browser-compatible (pure typed-array arithmetic, no ML) and
 * only ever REMOVES pixels — the mask is returned unchanged when no flat-bottom
 * slab is detected.
 */

/** Slab classification: the mask must hold this fraction of a row. */
const SLAB_OCC = 0.85;
/** A slab must be at least this tall to be worth re-classifying. */
const SLAB_MIN_H_FRACTION = 0.05;
/** Mask value above which a pixel counts as foreground. */
const MASK_FG = 0.5;
/** Histogram resolution per channel (8 → 512 buckets). */
const BINS = 8;

export interface MaskSlabRefineInfo {
  /** First row of the detected slab (inclusive). */
  slabStart: number;
  /** Last foreground row (slab end, inclusive). */
  slabEnd: number;
  /** Number of mask-positive pixels inside the slab. */
  slabPixels: number;
  /** Number of slab pixels the colour classification kept. */
  keptPixels: number;
}

/**
 * Re-classify a flat-bottom slab of the person mask by colour.
 *
 * `rgba` must hold width*height*4 source pixels (RGBA, 0..255) aligned with
 * the mask — the analysis canvas drawn at mask resolution.
 */
export function refineMaskSlab(
  data: Float32Array,
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): { data: Float32Array; info: MaskSlabRefineInfo | null } {
  // Row occupancy.
  const rowW = new Int32Array(height);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let w = 0;
    for (let x = 0; x < width; x++) if (data[row + x] >= MASK_FG) w++;
    rowW[y] = w;
  }

  // Bottom-most foreground row, then walk up while the row is slab-saturated.
  let maxY = -1;
  for (let y = height - 1; y >= 0; y--) {
    if (rowW[y] > 0) {
      maxY = y;
      break;
    }
  }
  if (maxY < 0) return { data, info: null };

  let slabStart = maxY;
  while (slabStart > 0 && rowW[slabStart] >= SLAB_OCC * width) slabStart--;
  slabStart++;

  const slabH = maxY - slabStart + 1;
  if (slabH < Math.max(4, Math.round(height * SLAB_MIN_H_FRACTION))) {
    return { data, info: null };
  }

  // Colour histograms (8×8×8). Person = mask-positive above the slab;
  // background = the trimmed band below the mask's bottom + mask-negative.
  const personHist = new Float32Array(BINS * BINS * BINS);
  const bgHist = new Float32Array(BINS * BINS * BINS);
  let personTotal = 0;
  let bgTotal = 0;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      const o = i * 4;
      const isPerson = data[i] >= MASK_FG;
      if (isPerson && y < slabStart - 3) {
        personHist[binIndex(rgba[o], rgba[o + 1], rgba[o + 2])]++;
        personTotal++;
      } else if (y > maxY || !isPerson) {
        bgHist[binIndex(rgba[o], rgba[o + 1], rgba[o + 2])]++;
        bgTotal++;
      }
    }
  }

  // Classify mask-positive slab pixels by person/bg likelihood ratio.
  const out = new Float32Array(data);
  let slabPixels = 0;
  let keptPixels = 0;
  for (let y = slabStart; y <= maxY; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      if (out[i] < MASK_FG) continue;
      slabPixels++;
      const o = i * 4;
      const bin = binIndex(rgba[o], rgba[o + 1], rgba[o + 2]);
      const pw = personHist[bin] / Math.max(1, personTotal);
      const bw = bgHist[bin] / Math.max(1, bgTotal);
      const ratio = pw / (bw + 1e-6);
      if (ratio < 1.0) {
        out[i] = 0;
      } else {
        keptPixels++;
      }
    }
  }

  return {
    data: out,
    info: { slabStart, slabEnd: maxY, slabPixels, keptPixels },
  };
}

function binIndex(r: number, g: number, b: number): number {
  const ri = Math.min(BINS - 1, Math.floor(r * BINS / 256));
  const gi = Math.min(BINS - 1, Math.floor(g * BINS / 256));
  const bi = Math.min(BINS - 1, Math.floor(b * BINS / 256));
  return (ri << 6) | (gi << 3) | bi;
}

/**
 * Structural person-mask quality validation.
 *
 * A segmentation "person" mask can be corrupted in ways that a simple
 * opaque/transparent ratio never notices: the selfie_segmenter frequently
 * merges a dark floor / uniform background into the subject, producing a
 * near-full-width slab with a perfectly flat bottom instead of a person
 * silhouette. That mask, once converted to a transparent cutout, renders as a
 * giant rectangle over the stamp artwork.
 *
 * This module is the STRICT gate for that failure. It derives a set of
 * deterministic structural metrics straight from the raw segmentation mask
 * (HIGH = person, 0..1) and rejects the mask when several independent
 * indicators agree that the foreground is actually a background slab.
 *
 * PRINCIPLES (see the extraction-hardening brief):
 *
 *   1. No single metric ever rejects a mask on its own — flat bottoms are a
 *      QUALITY SIGNAL, not automatically a crop coordinate. A real person may
 *      legitimately touch the image bottom (a close-up whose body is cut by
 *      the frame edges can be full-width with a near-perfectly flat bottom).
 *   2. The slab rules therefore require SOLIDITY (a high boundsFillRatio): a
 *      wall/floor slab is an opaque surface, a person silhouette is not. The
 *      old real-portrait slab mask was a solid rectangle (fill ~1.0); the
 *      imgly person cutout of the same photo is shaped (fill ~0.7).
 *   3. The face is kept SEPARATE. A valid face never approves a corrupted body
 *      mask — it can only ADD a rejection (the cutout must actually cover the
 *      detected face).
 *   4. This module is pure (no DOM, no app imports) so the SAME code that
 *      gates the real pipeline can run deterministically in the mask-quality
 *      fixture tests (app/api/mask-quality-test + scripts/test-mask-quality.js).
 */

/** Person mask value at or above which a pixel counts as foreground. */
const MASK_FG = 0.5;
/** A mask must carry at least this fraction of foreground to be a subject. */
const MIN_FG_RATIO = 0.004;
/** Bottom-edge flatness tolerance (px): columns ending this close to the
 *  foreground's bottom row are "flat". */
const FLAT_TOL_PX = 3;
/** Fraction of the foreground height used for the bottom-edge band probe. */
const BAND_FRACTION = 0.05;
/** Fraction of the foreground height used for the head-band probe. */
const HEAD_BAND_FRACTION = 0.3;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface MaskQualityMetrics {
  maskWidth: number;
  maskHeight: number;
  /** Foreground bounding box (mask px, tight, no margin). */
  bounds: Rect;
  /** Foreground pixels / total pixels. */
  foregroundRatio: number;
  /** bounds.w / maskWidth. */
  foregroundWidthRatio: number;
  /** bounds.h / maskHeight. */
  foregroundHeightRatio: number;
  /** Foreground pixels / bounds area (1.0 = solid rectangle). */
  boundsFillRatio: number;
  /** Occupied fraction of the foreground's bottom-most row. */
  bottomEdgeOccupancy: number;
  /** Occupied fraction of the bottom band (last 5% of the bounds height). */
  bottomBandOccupancy: number;
  /** Fraction of occupied columns whose bottom-most pixel is flat vs bounds. */
  flatBottomRatio: number;
  /** Occupied fraction of the foreground's left-most column. */
  leftEdgeOccupancy: number;
  /** Occupied fraction of the foreground's right-most column. */
  rightEdgeOccupancy: number;
  /** Occupied fraction of the foreground's top-most row. */
  topEdgeOccupancy: number;
  /** Foreground pixels on the mask FRAME borders / total border pixels. */
  edgeTouchRatio: number;
  /** Largest connected foreground component / foreground pixels. */
  largestConnectedComponentRatio: number;
  /**
   * Fraction of the detected face box that the foreground covers (null when
   * no face box was supplied). < 0.5 means the cutout would drop the head.
   */
  faceToForegroundRatio: number | null;
}

export interface MaskQualityAssessment {
  valid: boolean;
  /** 0..1 person-likeness (1 = clean silhouette, 0 = definite slab/noise). */
  quality: number;
  /** Human-readable reasons for rejection (empty when valid). */
  reasons: string[];
}

function clampInt(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), Math.max(min, max));
}

/** An all-zero metrics object, used when no mask exists to measure at all. */
export function emptyMaskQualityMetrics(
  maskWidth = 0,
  maskHeight = 0
): MaskQualityMetrics {
  return {
    maskWidth,
    maskHeight,
    bounds: { x: 0, y: 0, w: 0, h: 0 },
    foregroundRatio: 0,
    foregroundWidthRatio: 0,
    foregroundHeightRatio: 0,
    boundsFillRatio: 0,
    bottomEdgeOccupancy: 0,
    bottomBandOccupancy: 0,
    flatBottomRatio: 0,
    leftEdgeOccupancy: 0,
    rightEdgeOccupancy: 0,
    topEdgeOccupancy: 0,
    edgeTouchRatio: 0,
    largestConnectedComponentRatio: 0,
    faceToForegroundRatio: null,
  };
}

/** Compute every structural metric from a raw person mask (HIGH = person). */
export function computeMaskMetrics(
  data: Float32Array,
  width: number,
  height: number,
  opts: { faceBox?: Rect } = {}
): MaskQualityMetrics {
  const total = width * height;

  // ---- single pass: foreground count, tight bounds, frame-border touch ----
  let fgCount = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (data[row + x] >= MASK_FG) {
        fgCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const noPerson = maxX < 0 || total <= 0;
  const empty: MaskQualityMetrics = {
    maskWidth: width,
    maskHeight: height,
    bounds: { x: 0, y: 0, w: 0, h: 0 },
    foregroundRatio: total > 0 ? fgCount / total : 0,
    foregroundWidthRatio: 0,
    foregroundHeightRatio: 0,
    boundsFillRatio: 0,
    bottomEdgeOccupancy: 0,
    bottomBandOccupancy: 0,
    flatBottomRatio: 0,
    leftEdgeOccupancy: 0,
    rightEdgeOccupancy: 0,
    topEdgeOccupancy: 0,
    edgeTouchRatio: 0,
    largestConnectedComponentRatio: 0,
    faceToForegroundRatio: null,
  };

  if (noPerson) return empty;

  const x0 = minX;
  const y0 = minY;
  const x1 = maxX;
  const y1 = maxY;
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  const boundsArea = bw * bh;

  const isFg = (x: number, y: number): boolean => data[y * width + x] >= MASK_FG;

  // ---- frame-border touch ratio ----
  let borderFg = 0;
  for (let x = 0; x < width; x++) {
    if (data[x] >= MASK_FG) borderFg++;
    if (data[(height - 1) * width + x] >= MASK_FG) borderFg++;
  }
  for (let y = 0; y < height; y++) {
    if (data[y * width] >= MASK_FG) borderFg++;
    if (data[y * width + width - 1] >= MASK_FG) borderFg++;
  }
  const totalBorder = 2 * width + 2 * height - 4;
  const edgeTouchRatio = totalBorder > 0 ? borderFg / totalBorder : 0;

  // ---- edge occupancy (foreground bounds edges) ----
  let bottomEdge = 0;
  let topEdge = 0;
  for (let x = x0; x <= x1; x++) {
    if (isFg(x, y1)) bottomEdge++;
    if (isFg(x, y0)) topEdge++;
  }
  let leftEdge = 0;
  let rightEdge = 0;
  for (let y = y0; y <= y1; y++) {
    if (isFg(x0, y)) leftEdge++;
    if (isFg(x1, y)) rightEdge++;
  }

  // ---- bottom band occupancy ----
  const bandH = Math.max(1, Math.round(bh * BAND_FRACTION));
  let bandFg = 0;
  for (let y = y1 - bandH + 1; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) if (isFg(x, y)) bandFg++;
  }

  // ---- flat bottom: columns ending within tolerance of the bounds bottom ----
  const tol = Math.max(FLAT_TOL_PX, Math.round(bh * 0.01));
  let flat = 0;
  let cols = 0;
  for (let x = x0; x <= x1; x++) {
    let bottom = -1;
    for (let y = y1; y >= y0; y--) {
      if (isFg(x, y)) {
        bottom = y;
        break;
      }
    }
    if (bottom >= 0) {
      cols++;
      if (Math.abs(bottom - y1) <= tol) flat++;
    }
  }

  // ---- head band (used as the alpha-free face proxy in diagnostics) ----
  const headH = Math.max(1, Math.round(bh * HEAD_BAND_FRACTION));
  let headFg = 0;
  for (let y = y0; y < Math.min(y1 + 1, y0 + headH); y++) {
    for (let x = x0; x <= x1; x++) if (isFg(x, y)) headFg++;
  }

  const largest = largestComponentSize(data, width, height);

  // ---- face coverage ----
  let faceToForegroundRatio: number | null = null;
  if (opts.faceBox) {
    const fx0 = clampInt(Math.floor(opts.faceBox.x), 0, width - 1);
    const fy0 = clampInt(Math.floor(opts.faceBox.y), 0, height - 1);
    const fx1 = clampInt(Math.ceil(opts.faceBox.x + opts.faceBox.w) - 1, 0, width - 1);
    const fy1 = clampInt(Math.ceil(opts.faceBox.y + opts.faceBox.h) - 1, 0, height - 1);
    if (fx1 >= fx0 && fy1 >= fy0) {
      let faceArea = 0;
      let faceCovered = 0;
      for (let y = fy0; y <= fy1; y++) {
        for (let x = fx0; x <= fx1; x++) {
          faceArea++;
          if (isFg(x, y)) faceCovered++;
        }
      }
      faceToForegroundRatio = faceArea > 0 ? faceCovered / faceArea : 0;
    } else {
      faceToForegroundRatio = 0;
    }
  }

  return {
    maskWidth: width,
    maskHeight: height,
    bounds: { x: x0, y: y0, w: bw, h: bh },
    foregroundRatio: total > 0 ? fgCount / total : 0,
    foregroundWidthRatio: bw / width,
    foregroundHeightRatio: bh / height,
    boundsFillRatio: boundsArea > 0 ? fgCount / boundsArea : 0,
    bottomEdgeOccupancy: bottomEdge / bw,
    bottomBandOccupancy: bandFg / (bw * bandH),
    flatBottomRatio: cols > 0 ? flat / cols : 0,
    leftEdgeOccupancy: leftEdge / bh,
    rightEdgeOccupancy: rightEdge / bh,
    topEdgeOccupancy: topEdge / bw,
    edgeTouchRatio,
    largestConnectedComponentRatio: fgCount > 0 ? largest / fgCount : 0,
    faceToForegroundRatio,
  };
}

/**
 * Largest 4-connected foreground component (mask px). Explicit stack so a
 * full-frame region can never overflow the call stack.
 */
function largestComponentSize(data: Float32Array, width: number, height: number): number {
  const n = data.length;
  const visited = new Uint8Array(n);
  const stack = new Uint32Array(n);
  let largest = 0;
  for (let start = 0; start < n; start++) {
    if (data[start] < MASK_FG || visited[start]) continue;
    let size = 0;
    let head = 0;
    stack[head++] = start;
    visited[start] = 1;
    while (head > 0) {
      const p = stack[--head];
      size++;
      const x = p % width;
      const y = (p / width) | 0;
      if (x > 0) {
        const q = p - 1;
        if (data[q] >= MASK_FG && !visited[q]) {
          visited[q] = 1;
          stack[head++] = q;
        }
      }
      if (x < width - 1) {
        const q = p + 1;
        if (data[q] >= MASK_FG && !visited[q]) {
          visited[q] = 1;
          stack[head++] = q;
        }
      }
      if (y > 0) {
        const q = p - width;
        if (data[q] >= MASK_FG && !visited[q]) {
          visited[q] = 1;
          stack[head++] = q;
        }
      }
      if (y < height - 1) {
        const q = p + width;
        if (data[q] >= MASK_FG && !visited[q]) {
          visited[q] = 1;
          stack[head++] = q;
        }
      }
    }
    if (size > largest) largest = size;
  }
  return largest;
}

/**
 * Assess the structural quality of a person mask.
 *
 * Every rejection below requires MULTIPLE independent indicators — a single
 * anomaly (e.g. a full-width bottom) is a quality signal, never an automatic
 * rejection on its own. The face-coverage check is optional and can only ADD
 * a rejection; it can never make a slab valid.
 */
export function assessMaskQuality(metrics: MaskQualityMetrics): MaskQualityAssessment {
  const reasons: string[] = [];
  let penalty = 0;

  const add = (p: number, reason: string): void => {
    penalty += p;
    reasons.push(reason);
  };

  if (metrics.foregroundRatio < MIN_FG_RATIO) {
    add(1, "no coherent foreground");
  } else {
    // 1. Near-full-width foreground with a near-perfectly flat bottom and a
    //    fully occupied bottom row: the classic background-slab signature.
    //    A SLAB is SOLID (the wall/floor surface is uniformly opaque), so this
    //    only fires when the foreground is also near-solid. A shaped person
    //    silhouette that legitimately fills the frame (a close-up where the
    //    body is cut by the frame edges) has boundsFillRatio well below 0.85.
    if (
      metrics.bottomEdgeOccupancy >= 0.85 &&
      metrics.flatBottomRatio >= 0.85 &&
      metrics.foregroundWidthRatio >= 0.75 &&
      metrics.boundsFillRatio >= 0.85
    ) {
      add(0.35, "foreground mask contains a near-full-width flat-bottom slab");
    }

    // 2. A large connected component that touches the image edge(s) and is
    //    shaped like a solid rectangle, not a person silhouette.
    if (
      metrics.boundsFillRatio >= 0.9 &&
      metrics.largestConnectedComponentRatio >= 0.9 &&
      (metrics.leftEdgeOccupancy >= 0.7 ||
        metrics.rightEdgeOccupancy >= 0.7 ||
        metrics.bottomEdgeOccupancy >= 0.7 ||
        metrics.edgeTouchRatio >= 0.25)
    ) {
      add(0.3, "foreground forms a near-rectangular region touching the image edge");
    }

    // 3. Full-width band whose bottom is fully occupied — the slab taken to
    //    its extreme, even when the width is just shy of the 0.75 rule.
    //    Same solidity requirement as rule 1: a near-solid foreground is a
    //    background surface, a shaped person silhouette is not.
    if (
      metrics.foregroundWidthRatio >= 0.8 &&
      metrics.bottomBandOccupancy >= 0.85 &&
      metrics.bottomEdgeOccupancy >= 0.85 &&
      metrics.boundsFillRatio >= 0.75
    ) {
      add(0.2, "foreground is a full-width band with a fully occupied bottom");
    }

    // 4. Edge-to-edge horizontal band (touches both the left and right frame
    //    edges) that is mostly solid — a floor/wall strip, never a person.
    if (
      (metrics.leftEdgeOccupancy >= 0.85 || metrics.rightEdgeOccupancy >= 0.85) &&
      metrics.foregroundWidthRatio >= 0.6 &&
      metrics.boundsFillRatio >= 0.7
    ) {
      add(0.15, "foreground spans the image width as an edge-to-edge slab");
    }

    // 5. A near-full-frame solid rectangle (photo, not person).
    if (
      metrics.boundsFillRatio >= 0.95 &&
      metrics.foregroundWidthRatio >= 0.95 &&
      metrics.foregroundHeightRatio >= 0.95
    ) {
      add(0.4, "foreground is a near-full-frame rectangle");
    }

    // 6. Optional face cross-check (kept SEPARATE from mask validity): a mask
    //    that does not cover the detected face would render a headless
    //    person. Can only reject, never approve.
    if (metrics.faceToForegroundRatio !== null && metrics.faceToForegroundRatio < 0.5) {
      add(0.25, "cutout does not cover the detected face");
    }
  }

  const quality = Math.max(0, Math.round((1 - penalty) * 1000) / 1000);
  return { valid: reasons.length === 0, quality, reasons };
}

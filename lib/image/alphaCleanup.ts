/**
 * Structural alpha cleanup for the STAMP person cutout.
 *
 * The isnet foreground segmenter frequently merges a bed / desk / floor
 * surface into the person: the cutout then carries a solid near-full-width
 * band at its bottom edge that renders as a big flat rectangle (pink bedding,
 * a table, a floor) over the stamp scene. Colour-only re-classification fails
 * whenever the surface shares the person's palette (real-portrait: pink/white
 * bedding ≈ the person's clothing tones), so this pass removes the surface
 * STRUCTURALLY, straight from the alpha geometry:
 *
 *   1. PERSON ENVELOPE — the horizontal span of the silhouette in the reliable
 *      upper band (head → shoulders → torso, before any surface flare).
 *      Estimated from the alpha alone, so it never depends on face detection.
 *   2. SLAB DETECTION — scanning UP from the bottom of the mask, the contiguous
 *      run of rows whose occupancy is surface-like (>= 85%) AND whose left/right
 *      extent breaks OUT of the person envelope. A person's own silhouette stays
 *      width-bounded (a body never flares to both frame edges); a bed/wall/floor
 *      surface spans (almost) the full frame.
 *   3. CUT — every pixel from the slab start down is zeroed (alpha 0), so the
 *      cutout ends exactly where the person ends.
 *   4. FLARE TRIMMING — the rows immediately above the cut (the transition
 *      where the surface creeps in at the sides) have only the out-of-envelope
 *      columns zeroed, keeping the person's centre (lap / hands) intact.
 *   5. SPECK REMOVAL — small disconnected blobs below a tiny area threshold
 *      are dropped (model noise). The main components (head/arms/hands/hair)
 *      are never touched, even when a hand or hair tuft is momentarily
 *      disconnected from the body.
 *
 * Soft anti-aliased edges are preserved everywhere the person actually is:
 * pixels are only ever SET to alpha 0, never quantized to a binary ramp.
 * The pass is a NO-OP for clean cutouts (a normal person silhouette never
 * matches the slab signature), so standing full-body photos pass through
 * unchanged.
 */

import { diag } from "@/lib/diag";

/** Alpha at/above which a pixel counts as solid person for the structure scan. */
const ALPHA_SOLID = 128;
/** Row occupancy at/above which a row can be a surface (bed/floor/wall). */
const SLAB_ROW_OCC = 0.85;
/** A slab row's foreground must span at least this fraction of the width. */
const SLAB_ROW_MIN_SPAN = 0.8;
/** A bottom-anchored slab run must be at least this tall (fraction of H). */
const SLAB_MIN_H_FRACTION = 0.04;
/** Fraction of the person's height used as the reliable envelope band. */
const ENV_BAND_FRACTION = 0.5;
/** Side tolerance around the person envelope (fraction of the person width). */
const ENV_TOL_FRACTION = 0.08;
/** Flare rows at/above this occupancy get out-of-envelope columns trimmed. */
const FLARE_ROW_OCC = 0.5;
/** Disconnected blobs smaller than this are specks (fraction of W*H). */
const SPECK_AREA_FRACTION = 0.0008;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Structural cleanup readout, surfaced in the ?debugPerson panel. */
export interface AlphaCleanupInfo {
  /** Person bounds in the RAW imgly cutout (pre-clean, full frame). */
  rawBounds: Rect;
  /** Person bounds after the cleanup (full frame, pre-trim). */
  cleanBounds: Rect;
  /** First row of the bottom slab that was fully removed (null = none). */
  slabCutFromY: number | null;
  /** Number of rows that had only out-of-envelope columns trimmed. */
  flareTrimmedRows: number;
  /** Number of small disconnected blobs removed (model noise). */
  blobsRemoved: number;
  /** Number of alpha pixels changed (informational). */
  changedPixels: number;
  /** The estimated person horizontal envelope (mask px). */
  envelope: { left: number; right: number } | null;
}

/**
 * Clean the person alpha in place on `cutout` and return the same canvas plus
 * the cleanup readout. `cutout` is mutated: slab/speck pixels become alpha 0,
 * the person's own pixels (including soft edges) are untouched.
 */
export function cleanPersonAlpha(cutout: HTMLCanvasElement): {
  canvas: HTMLCanvasElement;
  info: AlphaCleanupInfo;
} {
  const W = cutout.width;
  const H = cutout.height;
  const ctx = cutout.getContext("2d");
  if (!ctx || W <= 0 || H <= 0) {
    return { canvas: cutout, info: emptyInfo(W, H) };
  }

  const img = ctx.getImageData(0, 0, W, H);
  const alpha = new Uint8ClampedArray(W * H);
  for (let i = 0; i < W * H; i++) alpha[i] = img.data[i * 4 + 3];

  const { out, info } = cleanAlphaStructure(alpha, W, H);

  if (info.changedPixels > 0) {
    for (let i = 0; i < W * H; i++) img.data[i * 4 + 3] = out[i];
    ctx.putImageData(img, 0, 0);
  }

  diag("STAMP PERSON ALPHA CLEANUP", {
    rawBounds: info.rawBounds,
    cleanBounds: info.cleanBounds,
    slabCutFromY: info.slabCutFromY,
    flareTrimmedRows: info.flareTrimmedRows,
    blobsRemoved: info.blobsRemoved,
    changedPixels: info.changedPixels,
    envelope: info.envelope,
  });
  return { canvas: cutout, info };
}

function emptyInfo(W: number, H: number): AlphaCleanupInfo {
  return {
    rawBounds: { x: 0, y: 0, w: W, h: H },
    cleanBounds: { x: 0, y: 0, w: W, h: H },
    slabCutFromY: null,
    flareTrimmedRows: 0,
    blobsRemoved: 0,
    changedPixels: 0,
    envelope: null,
  };
}

/** Per-row scan of the raw alpha (fg = alpha >= ALPHA_SOLID). */
interface RowProfile {
  occ: Float32Array;
  left: Int32Array;
  right: Int32Array;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function rowProfile(alpha: Uint8ClampedArray, W: number, H: number): RowProfile {
  const occ = new Float32Array(H);
  const left = new Int32Array(H);
  const right = new Int32Array(H);
  let minX = W;
  let minY = H;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < H; y++) {
    const row = y * W;
    let l = W;
    let r = -1;
    let c = 0;
    for (let x = 0; x < W; x++) {
      if (alpha[row + x] >= ALPHA_SOLID) {
        c++;
        if (x < l) l = x;
        if (x > r) r = x;
      }
    }
    left[y] = l;
    right[y] = r;
    occ[y] = W > 0 ? c / W : 0;
    if (c > 0) {
      if (l < minX) minX = l;
      if (r > maxX) maxX = r;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return { occ, left, right, minX, minY, maxX, maxY };
}

function boundsFromProfile(p: RowProfile): Rect {
  if (p.maxY < 0 || p.maxX < 0) return { x: 0, y: 0, w: 0, h: 0 };
  return {
    x: p.minX,
    y: p.minY,
    w: p.maxX - p.minX + 1,
    h: p.maxY - p.minY + 1,
  };
}

/** Bounds of the CLEANED alpha (fg = alpha > 16, same as analyzeCutout). */
function boundsFromAlpha(alpha: Uint8ClampedArray, W: number, H: number): Rect {
  let minX = W;
  let minY = H;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      if (alpha[row + x] > 16) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/**
 * Person horizontal envelope over the reliable upper band. Rows that already
 * look like surface (high occupancy + near-full-width span) are excluded so an
 * early slab cannot widen the envelope into itself.
 */
function estimateEnvelope(
  p: RowProfile,
  W: number,
  headTop: number,
  limitY: number
): { left: number; right: number } | null {
  const bandEnd = Math.min(
    limitY,
    headTop + Math.max(8, Math.round((p.maxY - headTop + 1) * ENV_BAND_FRACTION))
  );
  let l = Infinity;
  let r = -Infinity;
  let saw = false;
  for (let y = headTop; y < bandEnd; y++) {
    if (p.right[y] < 0) continue;
    const span = p.right[y] - p.left[y] + 1;
    if (p.occ[y] >= SLAB_ROW_OCC && span >= SLAB_ROW_MIN_SPAN * W) continue;
    saw = true;
    if (p.left[y] < l) l = p.left[y];
    if (p.right[y] > r) r = p.right[y];
  }
  return saw ? { left: l, right: r } : null;
}

/** Bottom-anchored contiguous run of slab rows, or null when too short/small. */
function detectSlab(
  p: RowProfile,
  W: number,
  H: number,
  env: { left: number; right: number }
): number | null {
  const tol = Math.max(2, Math.round((env.right - env.left) * ENV_TOL_FRACTION));
  const lTol = env.left - tol;
  const rTol = env.right + tol;
  const isSlab = (y: number): boolean =>
    p.occ[y] >= SLAB_ROW_OCC && (p.left[y] <= lTol || p.right[y] >= rTol);

  let y = H - 1;
  while (y >= 0 && !isSlab(y)) y--;
  if (y < 0) return null;
  const slabEnd = y;
  while (y >= 0 && isSlab(y)) y--;
  const start = y + 1;
  const runH = slabEnd - start + 1;
  if (runH < Math.max(8, Math.round(H * SLAB_MIN_H_FRACTION))) return null;
  return start;
}

/** Pure structural cleanup over the alpha channel (0..255 per pixel). */
function cleanAlphaStructure(
  alpha: Uint8ClampedArray,
  W: number,
  H: number
): { out: Uint8ClampedArray; info: AlphaCleanupInfo } {
  const out = new Uint8ClampedArray(alpha);
  const p = rowProfile(alpha, W, H);
  const rawBounds = boundsFromProfile(p);
  if (p.maxY < 0 || rawBounds.w <= 0 || rawBounds.h <= 0) {
    return { out, info: { ...emptyInfo(W, H), rawBounds, cleanBounds: rawBounds } };
  }

  const headTop = p.minY;

  // Two passes: detect a slab, then re-estimate the envelope ABOVE the slab
  // (now guaranteed person-only) and re-detect, so an early slab cannot bias
  // the envelope.
  let env = estimateEnvelope(p, W, headTop, H);
  let slabStart: number | null = null;
  if (env) {
    const first = detectSlab(p, W, H, env);
    if (first !== null) {
      const tight = estimateEnvelope(p, W, headTop, first);
      if (tight) env = tight;
      slabStart = detectSlab(p, W, H, env) ?? first;
    }
  }

  let changed = 0;
  let flareTrimmed = 0;

  if (env && slabStart !== null) {
    const tol = Math.max(2, Math.round((env.right - env.left) * ENV_TOL_FRACTION));
    const lTol = env.left - tol;
    const rTol = env.right + tol;

    // Full cut: everything from the slab start down is background.
    for (let y = slabStart; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) {
        const i = row + x;
        if (out[i] !== 0) {
          out[i] = 0;
          changed++;
        }
      }
    }

    // Flare trimming: transition rows above the cut keep their centre (the
    // person's lap / hands) but lose the out-of-envelope columns.
    for (let y = headTop; y < slabStart; y++) {
      if (p.right[y] < 0 || p.occ[y] < FLARE_ROW_OCC) continue;
      if (p.left[y] < lTol || p.right[y] > rTol) {
        const row = y * W;
        for (let x = 0; x < W; x++) {
          if (x < lTol || x > rTol) {
            const i = row + x;
            if (out[i] !== 0) {
              out[i] = 0;
              changed++;
            }
          }
        }
        flareTrimmed++;
      }
    }
  }

  // ---- speck removal (small disconnected blobs) ----
  const speckArea = Math.max(24, Math.round(W * H * SPECK_AREA_FRACTION));
  const blobsRemoved = removeSpecks(out, W, H, speckArea);
  changed += blobsRemoved;

  const cleanBounds = boundsFromAlpha(out, W, H);

  const info: AlphaCleanupInfo = {
    rawBounds,
    cleanBounds,
    slabCutFromY: slabStart,
    flareTrimmedRows: flareTrimmed,
    blobsRemoved,
    changedPixels: changed,
    envelope: env,
  };
  return { out, info };
}

/**
 * Zero out small disconnected foreground blobs (4-connected). Returns the
 * number of pixels removed. The main components (head/arms/hands/hair) are
 * far above `minArea`, so only true specks get dropped. Explicit stack so a
 * full-frame region can never overflow the call stack.
 */
function removeSpecks(
  alpha: Uint8ClampedArray,
  W: number,
  H: number,
  minArea: number
): number {
  const n = W * H;
  const visited = new Uint8Array(n);
  const stack = new Uint32Array(n);
  let removed = 0;

  for (let start = 0; start < n; start++) {
    if (alpha[start] < ALPHA_SOLID || visited[start]) continue;

    // Collect one 4-connected component (index list + size).
    let size = 0;
    let head = 0;
    stack[head++] = start;
    visited[start] = 1;
    while (head > 0) {
      const pIdx = stack[--head];
      size++;
      const x = pIdx % W;
      const y = (pIdx / W) | 0;
      if (x > 0) {
        const q = pIdx - 1;
        if (alpha[q] >= ALPHA_SOLID && !visited[q]) {
          visited[q] = 1;
          stack[head++] = q;
        }
      }
      if (x < W - 1) {
        const q = pIdx + 1;
        if (alpha[q] >= ALPHA_SOLID && !visited[q]) {
          visited[q] = 1;
          stack[head++] = q;
        }
      }
      if (y > 0) {
        const q = pIdx - W;
        if (alpha[q] >= ALPHA_SOLID && !visited[q]) {
          visited[q] = 1;
          stack[head++] = q;
        }
      }
      if (y < H - 1) {
        const q = pIdx + W;
        if (alpha[q] >= ALPHA_SOLID && !visited[q]) {
          visited[q] = 1;
          stack[head++] = q;
        }
      }
    }

    if (size >= minArea) continue;

    // Speck: walk the collected component again (visited===1 marks exactly
    // this component's pixels) and zero its alpha. Kept components' pixels are
    // never reachable here because components are 4-disconnected.
    head = 0;
    stack[head++] = start;
    visited[start] = 2;
    while (head > 0) {
      const pIdx = stack[--head];
      alpha[pIdx] = 0;
      removed++;
      const x = pIdx % W;
      const y = (pIdx / W) | 0;
      const push = (q: number): void => {
        if (visited[q] === 1) {
          visited[q] = 2;
          stack[head++] = q;
        }
      };
      if (x > 0) push(pIdx - 1);
      if (x < W - 1) push(pIdx + 1);
      if (y > 0) push(pIdx - W);
      if (y < H - 1) push(pIdx + W);
    }
  }
  return removed;
}

/**
 * Smart crop calculation.
 *
 * ONE source of truth for every crop in the app. The preview, the Frame, the
 * Builder ID and the exported PNG all consume the SAME `CropResult` produced
 * here. The crop rectangle is derived from the actual detected subject
 * coordinates (person mask / face / group), never from a fixed centre.
 *
 *   SOURCE  ->  NORMALIZE  ->  ANALYSIS  ->  calculateSmartCrop  ->  CROP
 *
 * Fallback chain inside: segmentation/group/face anchor -> saliency smart
 * crop -> centre crop. Every valid input produces a result.
 */

import type { DrawSource } from "./resize";
import type { SubjectAnalysis, SubjectBox } from "./analyze";
import { diag } from "@/lib/diag";

export type CropMethod = "segmentation" | "group" | "face" | "smart" | "center";

export interface CropRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

export interface CropResult extends CropRect {
  /** Which analysis level drove this crop. */
  method: CropMethod;
  /** Subject position (fraction of the source image). */
  subjectCenterX: number;
  subjectCenterY: number;
  /** The detected subject/group bounds that anchored the crop. */
  subjectBounds: SubjectBox | null;
}

export interface CropOptions {
  /** Horizontal bias in the source-image coordinate space (0..1, default 0.5). */
  centerX?: number;
  /** Vertical bias (0..1). Portraits: ~0.42 (faces live upper-centre). */
  centerY?: number;
  /** How much saliency (vs the centre bias) drives the smart fallback. 0..1 */
  saliencyWeight?: number;
  /**
   * Contextual padding kept around a detected face/group before the crop
   * window is pinned to the subject. Fraction of the crop-window size, so it
   * adapts automatically to the source AND target aspect ratio. The padding
   * widens the subject box that the window is clamped to — the anchor logic
   * is untouched, so the subject-following behaviour is preserved while faces
   * get headroom (hair) and groups get margin.
   */
  subjectPaddingX?: number;
  subjectPaddingTop?: number;
  subjectPaddingBottom?: number;
}

/** Compute an aspect-ratio-preserving "cover" rect that fills tw x th. */
export function coverRect(iw: number, ih: number, tw: number, th: number): CropRect {
  const scale = Math.max(tw / iw, th / ih);
  const sw = tw / scale;
  const sh = th / scale;
  return {
    sx: (iw - sw) / 2,
    sy: (ih - sh) / 2,
    sw,
    sh,
  };
}

function clampWindow(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/** Log the crop outcome and return it unchanged (diagnostics only). */
function logCropResult(r: CropResult): CropResult {
  diag("10 Crop method selected", r.method);
  diag("11 Final crop coordinates", {
    method: r.method,
    sourceX: round2(r.sx),
    sourceY: round2(r.sy),
    sourceWidth: round2(r.sw),
    sourceHeight: round2(r.sh),
    subjectCenterX: round2(r.subjectCenterX),
    subjectCenterY: round2(r.subjectCenterY),
    subjectBounds: r.subjectBounds
      ? roundBox(r.subjectBounds)
      : null,
  });
  return r;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function roundBox(b: SubjectBox): { x: number; y: number; w: number; h: number } {
  return { x: round2(b.x), y: round2(b.y), w: round2(b.w), h: round2(b.h) };
}

/**
 * The single smart-crop entry point.
 *
 * @param source   the prepared source image (used for the saliency fallback)
 * @param targetW  photo-window width in output pixels
 * @param targetH  photo-window height in output pixels
 * @param analysis detected subject(s); null when no person/face was found
 */
export function calculateSmartCrop(
  source: DrawSource,
  targetW: number,
  targetH: number,
  analysis: SubjectAnalysis | null,
  options: CropOptions = {}
): CropResult {
  const iw = source.width;
  const ih = source.height;

  diag("9 Crop calculation started", {
    sourceW: iw,
    sourceH: ih,
    targetW,
    targetH,
    analysisMethod: analysis?.method ?? null,
    detectedSubjects: analysis?.subjects.length ?? 0,
  });

  if (iw <= 0 || ih <= 0) {
    throw new Error("empty-image");
  }

  const base = coverRect(iw, ih, targetW, targetH);

  // No room to slide anywhere — the crop covers the whole source. There is
  // nothing to shift; report it honestly as a center crop.
  if (base.sw >= iw - 0.5 && base.sh >= ih - 0.5) {
    return logCropResult({
      sx: base.sx,
      sy: base.sy,
      sw: base.sw,
      sh: base.sh,
      method: analysis ? analysis.method : "center",
      subjectCenterX: 0.5,
      subjectCenterY: 0.5,
      subjectBounds: analysis?.combined ?? null,
    });
  }

  // No detected subject -> saliency-based geometric fallback.
  if (!analysis) {
    const smart = smartCoverCrop(source, targetW, targetH, {
      centerX: options.centerX ?? 0.5,
      centerY: options.centerY ?? (ih > iw ? 0.45 : 0.5),
      saliencyWeight: options.saliencyWeight,
    });
    return logCropResult({
      ...smart,
      method: "smart",
      subjectCenterX: clamp01((smart.sx + smart.sw / 2) / iw),
      subjectCenterY: clamp01((smart.sy + smart.sh / 2) / ih),
      subjectBounds: null,
    });
  }

  // ---- Data-driven anchor ----------------------------------------------
  // Where the subject's head / group-centre should sit inside the window
  // (fraction of the window, not of the image). The face is kept in the
  // safe upper-middle band instead of being force-centered.
  const fx = 0.5;
  const fy = analysis.method === "group" ? 0.42 : 0.4;

  const anchorX = analysis.headAnchor.x * iw;
  const anchorY = analysis.headAnchor.y * ih;

  let wx = anchorX - fx * base.sw;
  let wy = anchorY - fy * base.sh;

  // Keep the whole subject / group box inside the window wherever it fits.
  // Faces and groups get contextual padding first, so the window keeps
  // headroom (hair), shoulders and background instead of hugging the box.
  // The padding is a fraction of the window size, so it adapts to both the
  // source and target aspect ratios automatically.
  const keep = analysis.combined;
  let bx = keep.x * iw;
  let by = keep.y * ih;
  let bw = keep.w * iw;
  let bh = keep.h * ih;

  const padX = (options.subjectPaddingX ?? 0.1) * base.sw;
  const padTop = (options.subjectPaddingTop ?? 0.14) * base.sh;
  const padBottom = (options.subjectPaddingBottom ?? 0.16) * base.sh;
  if (analysis.method === "face" || analysis.method === "group") {
    bx -= padX;
    by -= padTop;
    bw += padX * 2;
    bh += padTop + padBottom;
  }

  if (bw <= base.sw) {
    wx = clampWindow(wx, bx + bw - base.sw, bx);
  }
  if (bh <= base.sh) {
    wy = clampWindow(wy, by + bh - base.sh, by);
  }

  const sx = clampWindow(wx, 0, iw - base.sw);
  const sy = clampWindow(wy, 0, ih - base.sh);

  return logCropResult({
    sx,
    sy,
    sw: base.sw,
    sh: base.sh,
    method: analysis.method,
    subjectCenterX: clamp01(anchorX / iw),
    subjectCenterY: clamp01(anchorY / ih),
    subjectBounds: keep,
  });
}

function clamp01(v: number): number {
  return Math.min(Math.max(v, 0), 1);
}

function toGrayEnergy(
  img: HTMLImageElement | ImageBitmap | HTMLCanvasElement,
  size: number
): Float32Array {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("canvas-unavailable");

  const cover = coverRect(img.width, img.height, size, size);
  ctx.drawImage(
    img,
    cover.sx,
    cover.sy,
    cover.sw,
    cover.sh,
    0,
    0,
    size,
    size
  );

  const data = ctx.getImageData(0, 0, size, size).data;
  const n = size * size;
  const energy = new Float32Array(n);
  const skin = new Float32Array(n);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const lum = (r + g + b) / 3;
      energy[y * size + x] = lum;

      // Soft skin-tone test: warm pixels where red dominates.
      const isSkin =
        r > 80 && r > g && g > b && r - g > 18 && r - b > 28;
      skin[y * size + x] = isSkin ? 1 : 0;
    }
  }

  // Gradient magnitude ~ edge energy
  const grad = new Float32Array(n);
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      const i = y * size + x;
      const dx = Math.abs(energy[i + 1] - energy[i - 1]);
      const dy = Math.abs(energy[i + size] - energy[i - size]);
      grad[i] = dx + dy;
    }
  }

  // Box blur x2
  const blur = (src: Float32Array): Float32Array => {
    const out = new Float32Array(n);
    const r = 1;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        let sum = 0;
        let count = 0;
        for (let dy = -r; dy <= r; dy++) {
          for (let dx = -r; dx <= r; dx++) {
            const yy = y + dy;
            const xx = x + dx;
            if (yy < 0 || yy >= size || xx < 0 || xx >= size) continue;
            sum += src[yy * size + xx];
            count++;
          }
        }
        out[y * size + x] = sum / count;
      }
    }
    return out;
  };

  const gradBlur = blur(grad);
  const skinBlur = blur(skin);

  // Combine: edge energy + strong skin-tone bonus so faces dominate the
  // saliency map. The bonus is scaled to the local gradient magnitude range.
  const maxGrad = Math.max(1, maxOf(gradBlur));
  const combined = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    combined[i] = gradBlur[i] + skinBlur[i] * maxGrad * 0.85;
  }

  return combined;
}

function maxOf(arr: Float32Array): number {
  let m = 0;
  for (let i = 0; i < arr.length; i++) if (arr[i] > m) m = arr[i];
  return m;
}

/**
 * Saliency-based geometric fallback (no detected subject).
 * Biases toward the most detailed region blended with a centre point.
 */
export function smartCoverCrop(
  img: HTMLImageElement | ImageBitmap | HTMLCanvasElement,
  tw: number,
  th: number,
  options: CropOptions = {}
): CropRect {
  const iw = img.width;
  const ih = img.height;

  if (iw <= 0 || ih <= 0) {
    throw new Error("empty-image");
  }

  const base = coverRect(iw, ih, tw, th);

  // No room to slide — short circuit.
  if (base.sw >= iw - 0.5 && base.sh >= ih - 0.5) return base;

  const centerX = options.centerX ?? 0.5;
  const centerY = options.centerY ?? (ih > iw ? 0.42 : 0.5);
  const saliencyWeight = options.saliencyWeight ?? 0.55;

  const mapSize = 64;
  let energy: Float32Array;
  try {
    energy = toGrayEnergy(img, mapSize);
  } catch {
    return base;
  }

  // Window size in map coordinates
  const msw = Math.max(1, (base.sw / iw) * mapSize);
  const msh = Math.max(1, (base.sh / ih) * mapSize);

  // Candidate window centres (coarse grid)
  const cx = centerX * mapSize;
  const cy = centerY * mapSize;

  let bestScore = -Infinity;
  let bestY = clampWindow(base.sy, 0, ih - base.sh);
  let bestX = clampWindow(base.sx, 0, iw - base.sw);

  const step = Math.max(1, Math.floor(Math.min(msw, msh) / 6));

  for (let wy = 0; wy + msh <= mapSize; wy += step) {
    for (let wx = 0; wx + msw <= mapSize; wx += step) {
      const wxCenter = wx + msw / 2;
      const wyCenter = wy + msh / 2;

      let sum = 0;
      for (let y = Math.floor(wy); y < Math.ceil(wy + msh); y++) {
        for (let x = Math.floor(wx); x < Math.ceil(wx + msw); x++) {
          sum += energy[y * mapSize + Math.min(x, mapSize - 1)];
        }
      }

      const distX = (wxCenter - cx) / msw;
      const distY = (wyCenter - cy) / msh;
      const centerGaussian = Math.exp(-2.5 * (distX * distX + distY * distY));

      const norm = sum / (msw * msh);
      const score = saliencyWeight * norm + (1 - saliencyWeight) * centerGaussian * 255;

      if (score > bestScore) {
        bestScore = score;
        bestX = clampWindow((wx / mapSize) * iw, 0, iw - base.sw);
        bestY = clampWindow((wy / mapSize) * ih, 0, ih - base.sh);
      }
    }
  }

  return {
    sx: bestX,
    sy: bestY,
    sw: base.sw,
    sh: base.sh,
  };
}

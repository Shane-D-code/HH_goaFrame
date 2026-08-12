/**
 * Normalisation: bound image dimensions in memory before rendering.
 * Very large phone photos (48MP+) are downscaled so the canvas pipeline
 * stays fast and does not blow up mobile memory.
 */

export type DrawSource = HTMLImageElement | ImageBitmap | HTMLCanvasElement;

const PROCESSING_MAX = 2048;

export async function prepareSource(
  img: HTMLImageElement,
  maxDim: number = PROCESSING_MAX
): Promise<DrawSource> {
  const { naturalWidth: w, naturalHeight: h } = img;
  const longest = Math.max(w, h);

  if (longest <= maxDim) {
    try {
      return await createImageBitmap(img);
    } catch {
      return img;
    }
  }

  const scale = maxDim / longest;
  const dw = Math.max(1, Math.round(w * scale));
  const dh = Math.max(1, Math.round(h * scale));

  const canvas = document.createElement("canvas");
  canvas.width = dw;
  canvas.height = dh;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas-unavailable");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, dw, dh);

  try {
    return await createImageBitmap(canvas);
  } catch {
    return canvas;
  }
}

/** Uses an <img> as a draw source without any processing. */
export function asDrawSource(img: HTMLImageElement): DrawSource {
  return img;
}

/**
 * Export: high-resolution canvas -> real PNG Blob + download.
 * No HTML screenshot, no server round-trip.
 */

import { diag } from "@/lib/diag";

export async function canvasToPngBlob(
  canvas: HTMLCanvasElement,
  scale = 1
): Promise<Blob> {
  const width = Math.max(1, Math.round(canvas.width * scale));
  const height = Math.max(1, Math.round(canvas.height * scale));

  let out = canvas;
  if (scale !== 1) {
    out = document.createElement("canvas");
    out.width = width;
    out.height = height;
    const ctx = out.getContext("2d");
    if (!ctx) throw new Error("canvas-unavailable");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(canvas, 0, 0, width, height);
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    out.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("png-export-failed"))),
      "image/png"
    );
  });

  diag("13 PNG export completed", {
    canvasW: canvas.width,
    canvasH: canvas.height,
    exportW: width,
    exportH: height,
    scale,
    sizeBytes: blob.size,
  });

  return blob;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Give the browser a beat before revoking.
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * Subtle paper grain. A low-res noise field is overlaid so the final stamp
 * reads as printed paper rather than a flat digital fill. Cheap to run.
 */
export function addPaperGrain(ctx: CanvasRenderingContext2D, size: number): void {
  try {
    const g = document.createElement("canvas");
    const n = 192;
    g.width = n;
    g.height = n;
    const gctx = g.getContext("2d");
    if (!gctx) return;
    const imageData = gctx.createImageData(n, n);
    const data = imageData.data;
    for (let i = 0; i < n * n; i++) {
      const v = 122 + Math.floor(Math.random() * 60 - 30);
      const alpha = Math.floor(Math.random() * 56);
      const o = i * 4;
      data[o] = v;
      data[o + 1] = v;
      data[o + 2] = v;
      data[o + 3] = alpha;
    }
    gctx.putImageData(imageData, 0, 0);

    ctx.save();
    ctx.globalCompositeOperation = "overlay";
    ctx.globalAlpha = 0.22;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(g, 0, 0, size, size);
    ctx.restore();
  } catch {
    // Texture is cosmetic — never block generation on it.
  }
}

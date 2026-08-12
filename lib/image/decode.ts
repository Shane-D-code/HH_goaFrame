/**
 * Decoding: File/Blob -> an <img> element ready for canvas drawing.
 *
 * Everything runs locally. EXIF orientation is applied by the browser for
 * standard JPEG/PNG (all modern browsers honour orientation in <img>).
 * HEIC files are decoded natively when possible, otherwise converted
 * locally via heic2any before being decoded.
 */

import { convertHeicBlob, isHeicBlob } from "./heic";
import { getExifOrientation } from "./exif";

export interface LoadedImage {
  img: HTMLImageElement;
  width: number;
  height: number;
  isHeic: boolean;
}

function loadImageElement(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.decoding = "async";
    const cleanup = () => URL.revokeObjectURL(url);
    img.onload = () => {
      resolve(img);
      cleanup();
    };
    img.onerror = () => {
      cleanup();
      reject(new Error("decode-failed"));
    };
    img.src = url;
  });
}

async function resolveBlob(blob: Blob): Promise<{ blob: Blob; isHeic: boolean }> {
  const heic = isHeicBlob(blob);
  if (!heic) return { blob, isHeic: false };

  try {
    // Fast path: browser decodes HEIC natively (Safari/iOS).
    await loadImageElement(blob);
    return { blob, isHeic: true };
  } catch {
    // Fallback: local conversion, then decode the result.
    const converted = await convertHeicBlob(blob);
    return { blob: converted, isHeic: true };
  }
}

/**
 * Validate that a File looks like an image the pipeline can attempt.
 * Does not reject HEIC (handled separately).
 */
export function looksLikeImage(file: File): boolean {
  if (isHeicBlob(file)) return true;
  if (file.type.startsWith("image/")) return true;
  return /\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(file.name);
}

export async function decodeFile(file: File): Promise<LoadedImage> {
  if (!(file instanceof Blob)) {
    throw new Error("invalid-file");
  }
  if (!looksLikeImage(file)) {
    throw new Error("unsupported-file");
  }

  const { blob, isHeic } = await resolveBlob(file);
  const img = await loadImageElement(blob);

  if (!img.naturalWidth || !img.naturalHeight) {
    throw new Error("decode-failed");
  }

  return { img, width: img.naturalWidth, height: img.naturalHeight, isHeic };
}

export interface OrientationInfo {
  orientation: number;
}

/**
 * Reads EXIF orientation for an already-resolved blob. Used to double-check
 * rotation on browsers that do not auto-orient <img> (rare nowadays).
 * Returns 1 when unknown.
 */
export async function readOrientation(blob: Blob): Promise<OrientationInfo> {
  try {
    const buffer = await blob.arrayBuffer();
    return { orientation: getExifOrientation(buffer) };
  } catch {
    return { orientation: 1 };
  }
}

/**
 * Client-side HEIC/HEIF handling.
 *
 * Strategy:
 *  1. Try native browser decoding first (Safari/iOS decodes HEIC natively).
 *  2. If the browser cannot decode it, convert locally with `heic2any`
 *     (bundled, runs entirely in the browser, no network calls).
 *
 * The user's photo never leaves the device.
 */

export function isHeicName(name: string): boolean {
  return /\.(heic|heif|heics|heifs)$/i.test(name);
}

export function isHeicType(type: string): boolean {
  return /heic|heif/i.test(type);
}

export function isHeicFile(file: File): boolean {
  return isHeicName(file.name) || isHeicType(file.type);
}

export function isHeicBlob(blob: Blob): boolean {
  return /heic|heif/i.test(blob.type) || isHeicName((blob as File).name ?? "");
}

export function fileToHeic(file: File): boolean {
  return isHeicFile(file);
}

/**
 * Convert a HEIC blob to JPEG entirely in the browser.
 * `heic2any` is imported lazily so it is not part of the initial bundle.
 */
export async function convertHeicBlob(blob: Blob): Promise<Blob> {
  const heic2any = (await import("heic2any")).default;
  const result = await heic2any({
    blob,
    toType: "image/jpeg",
    quality: 0.92,
  });
  const single = Array.isArray(result) ? result[0] : result;
  if (!single) {
    throw new Error("HEIC conversion produced no image.");
  }
  return single;
}

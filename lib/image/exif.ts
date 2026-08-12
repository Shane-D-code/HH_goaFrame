/**
 * Minimal EXIF orientation reader.
 * Only extracts the Orientation tag (0x0112) from JPEG APP1/Exif payloads.
 * Used to normalize HEIC->JPEG conversions and older images on browsers
 * that do not auto-apply EXIF rotation.
 */

function readUint16(data: DataView, offset: number, littleEndian: boolean): number {
  return data.getUint16(offset, littleEndian);
}

function readUint32(data: DataView, offset: number, littleEndian: boolean): number {
  return data.getUint32(offset, littleEndian);
}

export function getExifOrientation(buffer: ArrayBuffer): number {
  try {
    const view = new DataView(buffer);
    if (view.byteLength < 16) return 1;
    // JPEG SOI
    if (view.getUint8(0) !== 0xff || view.getUint8(1) !== 0xd8) return 1;

    let offset = 2;
    while (offset + 4 <= view.byteLength) {
      const marker = view.getUint8(offset);
      if (marker !== 0xff) break;
      const markerType = view.getUint8(offset + 1);
      if (markerType === 0xe1) {
        // APP1 — Exif
        const length = view.getUint16(offset + 2, false);
        const exifStart = offset + 4;
        const exifView = new DataView(buffer, exifStart, length - 2);
        if (exifView.byteLength < 8) return 1;
        if (
          exifView.getUint8(0) !== 0x45 ||
          exifView.getUint8(1) !== 0x78 ||
          exifView.getUint8(2) !== 0x69 ||
          exifView.getUint8(3) !== 0x66
        ) {
          offset += length;
          continue;
        }
        // "Exif\0\0"
        const tiffStart = 6;
        if (exifView.byteLength < tiffStart + 8) return 1;
        const littleEndian = exifView.getUint8(tiffStart) === 0x49;
        const ifd0Offset = readUint32(exifView, tiffStart + 4, littleEndian);
        const ifd0 = tiffStart + ifd0Offset;
        if (ifd0 + 2 > exifView.byteLength) return 1;
        const entryCount = readUint16(exifView, ifd0, littleEndian);
        for (let i = 0; i < entryCount; i++) {
          const entry = ifd0 + 2 + i * 12;
          if (entry + 12 > exifView.byteLength) break;
          const tag = readUint16(exifView, entry, littleEndian);
          if (tag === 0x0112) {
            const value = readUint16(exifView, entry + 8, littleEndian);
            return value >= 1 && value <= 8 ? value : 1;
          }
        }
        return 1;
      }
      // Skip segment
      if (markerType >= 0xd0 && markerType <= 0xd9) {
        offset += 2;
        continue;
      }
      const length = view.getUint16(offset + 2, false);
      offset += 2 + length;
    }
  } catch {
    return 1;
  }
  return 1;
}

export const EXIF_DIMENSIONS = {
  1: { w: 1, h: 1 },
  3: { w: -1, h: 1 },
  6: { w: 1, h: -1 },
  8: { w: -1, h: -1 },
} as const;

export function isExifOrientationNeeded(orientation: number): boolean {
  return orientation === 1;
}

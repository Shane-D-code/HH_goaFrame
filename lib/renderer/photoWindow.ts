/**
 * Photo-window geometry — the single source of truth for where the photo
 * sits inside each HH Goa frame. The export renderers, the crop editor and
 * the tests all consume this same representation, so the interactive preview
 * can never drift from the exported PNG.
 *
 *   STAMP    2000 × 2000  DIAMOND window {x:452, y:492, w:1106, h:1106}
 *   BUILDER  1440 × 1800  window {x:72,  y:306, w:1296, h:774} (landscape)
 *
 * The stamp window is the mauve DIAMOND painted in the centre of the artwork
 * (public/assets/stamp-artwork.png, 2000×2000). Its outline is rounded (soft
 * tips, curved sides), so the actual cutout, photo clip and frame all come from
 * `getStampPhotoWindowPath()` — a path traced from the artwork's exact mauve
 * pixels. The rect below is the window's measured BOUNDING BOX
 * (x 452…1557, y 492…1596): it sizes the square photo draw + smart crop and
 * is slightly LARGER than the geometric diamond of the old artwork so the
 * photo fully covers the mauve region at its widest rows.
 */

import { PHOTO, SIZE } from "@/lib/constants";

export type FrameMode = "stamp" | "builder";

export interface PhotoWindow {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Rounded-corner radius of the photo cutout ("rect" shape only). */
  radius: number;
  /** Window cutout shape: a rounded rectangle or a 45° rotated square. */
  shape?: "rect" | "diamond";
}

/** The photo cutout on the stamp artwork (render coords, 2000×2000). */
export const STAMP_WINDOW: PhotoWindow = {
  shape: "diamond",
  x: 452,
  y: 492,
  w: 1106,
  h: 1106,
  radius: 0,
};

export function getCanvasSize(mode: FrameMode): { w: number; h: number } {
  return mode === "stamp"
    ? { w: SIZE.stampW, h: SIZE.stampH }
    : { w: SIZE.cardW, h: SIZE.cardH };
}

/** The photo window for a frame, in that frame's canvas coordinates. */
export function getPhotoWindow(mode: FrameMode): PhotoWindow {
  if (mode === "stamp") {
    return { ...STAMP_WINDOW };
  }
  return {
    x: 72,
    y: 306,
    w: PHOTO.cardW,
    h: PHOTO.cardH,
    radius: 18,
    shape: "rect",
  };
}

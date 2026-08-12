/**
 * stamp-artwork.png — the designed postage-stamp artwork (2000×2000) that now
 * replaces the procedural frame. It carries its own perforation, paper field,
 * HH GOA wordmark, central photo-window, palm scene, red banner, yellow band
 * and printed text, so the renderer draws it once and punches out the photo
 * window.
 *
 * The artwork is drawn 1:1 onto the 2000 × 2000 render canvas (scale 1, no
 * offset), so render coords == native artwork coords.
 *
 * The photo window is EXACTLY the circular window painted in the artwork's
 * centre — measured from the artwork as a circle of radius ≈ 552 centred at
 * (1005, 1045) (bounding box x 452…1557, y 492…1597). The window is built as
 * geometry (`buildWindowPaths`) because its fill is the same cream as the
 * paper field, so it cannot be traced from pixels. The window is punched out
 * of the artwork ONLY in photo-fallback mode. In STAMP person mode the artwork
 * is drawn WHOLE (the central window and its scene stay complete) and the
 * transparent person cutout is composited in front of it — the original
 * photograph is never rendered.
 *
 * The artwork is conceptually split into TWO bands at the measured PERSON SLOT
 * BOTTOM (`STAMP_ARTWORK.sceneBandTop`, render y = 1596 — the window's bottom
 * edge, immediately above the red banner):
 *
 *   upper band  wordmark / window / palms / scene   drawn BEHIND the person
 *   lower band  red banner → bottom text band       drawn ON TOP of the person
 *
 * `drawStampSceneBand` redraws just the lower band after the person cutout, so
 * a person standing in the scene is naturally occluded by the banner from the
 * slot bottom down. The person's raw alpha bottom (a straight crop line) is
 * therefore always hidden — by the lower band (from the slot bottom down) or by
 * the canvas edge (past the bottom).
 *
 * `ensureStampArtwork` must resolve before any canvas that needs the artwork
 * is drawn; `drawStampArtworkBase` throws if it has not been awaited.
 */

import type { PhotoWindow } from "./photoWindow";
import { COLORS } from "@/lib/constants";
import { STAMP_ARTWORK } from "@/lib/image/personCutout";

const ARTWORK_URL = "/assets/stamp-artwork.png";
const ARTWORK_W = 2000;
const ARTWORK_H = 2000;

/** Photo-frame thickness measured PERPENDICULAR to the window outline. */
const FRAME_INSET = 4;

/**
 * The photo window is a circle painted in the artwork's centre. Its geometry
 * is measured from the artwork (centre ≈ (1005, 1045), radius ≈ 552; window
 * bounding box x 452…1557, y 492…1597) and built directly — the window's fill
 * is the same cream as the paper field, so it can't be traced from pixels.
 * The punch, the photo clip and the frame all share this circle, so they stay
 * pixel-consistent.
 */
const WINDOW_CENTER = { x: 1004.5, y: 1044.5 } as const;
const WINDOW_RADIUS = 552.5;

let artworkImage: HTMLImageElement | null = null;
let loading: Promise<void> | null = null;
/** Pixel-exact closed outline of the artwork's photo window (native 2000×2000 coords). */
let windowPath: Path2D | null = null;
/**
 * The window outline eroded a constant FRAME_INSET px perpendicularly inward
 * (a circle of radius `WINDOW_RADIUS − FRAME_INSET`). The photo frame is drawn
 * as the band between the outline and this inset outline, so it stays a
 * uniform thickness everywhere — unlike an 8px stroke, whose converging edges
 * merge into a fat cap at the window's tapered edges.
 */
let windowInsetPath: Path2D | null = null;
/**
 * The dark photo frame pre-rendered onto its own 2000×2000 canvas: the band
 * between the outline and its inset, dark on transparency. Composited over the
 * photo by `drawStampForeground` (and cached so the preview doesn't rebuild it
 * every frame), it stays a uniform thickness everywhere.
 */
let photoFrameCanvas: HTMLCanvasElement | null = null;

/**
 * Build the photo window as geometry: the measured circle outline, its uniform
 * FRAME_INSET inward erosion, and the dark photo-frame band between them
 * pre-rendered to its own canvas so the foreground layer can composite it over
 * the photo without a per-frame rebuild.
 */
function buildWindowPaths(): {
  outline: Path2D;
  inset: Path2D;
  frame: HTMLCanvasElement;
} {
  const outline = new Path2D();
  outline.arc(WINDOW_CENTER.x, WINDOW_CENTER.y, WINDOW_RADIUS, 0, Math.PI * 2);

  const inset = new Path2D();
  inset.arc(WINDOW_CENTER.x, WINDOW_CENTER.y, WINDOW_RADIUS - FRAME_INSET, 0, Math.PI * 2);

  // The frame: dark inside the outline, erased inside the inset, so only the
  // uniform FRAME_INSET-thick band survives. Transparent everywhere else.
  const frame = document.createElement("canvas");
  frame.width = ARTWORK_W;
  frame.height = ARTWORK_H;
  const fctx = frame.getContext("2d");
  if (!fctx) throw new Error("canvas-unavailable");
  fctx.clip(outline);
  fctx.fillStyle = COLORS.dark;
  fctx.fillRect(0, 0, ARTWORK_W, ARTWORK_H);
  fctx.globalCompositeOperation = "destination-out";
  fctx.fill(inset);

  return { outline, inset, frame };
}

/** The photo-window outline (native artwork coords, 2000×2000). */
export function getStampPhotoWindowPath(): Path2D {
  if (!windowPath) {
    throw new Error("stamp artwork not loaded — await ensureStampArtwork() first");
  }
  return windowPath;
}

/**
 * The window outline inset FRAME_INSET px perpendicularly inward. The photo
 * frame is the band between this and `getStampPhotoWindowPath()`.
 */
export function getStampPhotoInsetPath(): Path2D {
  if (!windowInsetPath) {
    throw new Error("stamp artwork not loaded — await ensureStampArtwork() first");
  }
  return windowInsetPath;
}

/**
 * The pre-rendered dark photo frame (native 2000×2000): the FRAME_INSET band
 * between the window outline and its inset, dark on transparency. The
 * foreground layer composites this over the photo.
 */
export function getStampPhotoFrameCanvas(): HTMLCanvasElement {
  if (!photoFrameCanvas) {
    throw new Error("stamp artwork not loaded — await ensureStampArtwork() first");
  }
  return photoFrameCanvas;
}

/** Load (once) and cache the stamp artwork. Safe to call any number of times. */
export function ensureStampArtwork(): Promise<void> {
  if (artworkImage) return Promise.resolve();
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        artworkImage = img;
        try {
          const paths = buildWindowPaths();
          windowPath = paths.outline;
          windowInsetPath = paths.inset;
          photoFrameCanvas = paths.frame;
        } catch (err) {
          loading = null;
          reject(err);
          return;
        }
        resolve();
      };
      img.onerror = () => {
        loading = null;
        reject(new Error("stamp-artwork-load-failed"));
      };
      img.src = ARTWORK_URL;
    });
  }
  return loading;
}

/**
 * Draw the artwork cover-scaled onto W × H. In photo-fallback mode the photo
 * window is punched out to transparency (the caller fills it with the photo).
 * In person mode `punchWindow: false` keeps the artwork whole — the complete
 * Goa illustration becomes the background behind the person cutout.
 * Requires `ensureStampArtwork()` to have resolved first.
 */
export function drawStampArtworkBase(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  win: PhotoWindow,
  opts: { punchWindow?: boolean } = {}
): void {
  const img = artworkImage;
  if (!img) throw new Error("stamp artwork not loaded — await ensureStampArtwork() first");

  const scale = Math.max(W / ARTWORK_W, H / ARTWORK_H);
  const dw = ARTWORK_W * scale;
  const dh = ARTWORK_H * scale;
  const dx = (W - dw) / 2;
  const dy = (H - dh) / 2;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, dx, dy, dw, dh);

  if (opts.punchWindow === false) return;

  // Punch the window out to transparency (the caller fills the hole with the
  // photo). The punch path is the shared window path (`getStampPhotoWindowPath`)
  // and matches the photo clip + frame stroke, so no cream rim can read around
  // the photo. The artwork maps 1:1 to the render canvas (2000×2000), so the
  // path's native coords line up with the draw.
  ctx.save();
  ctx.globalCompositeOperation = "destination-out";
  ctx.fill(getStampPhotoWindowPath());
  ctx.restore();
}

/**
 * Draw ONLY the artwork's lower scene band (measured person slot bottom →
 * artwork bottom), cover-scaled exactly like the base. In STAMP person mode
 * call this AFTER the person cutout so the red banner / bottom text band
 * occludes the person's lower body from the slot bottom down — the person's raw
 * alpha bottom (a straight crop line) can never show below the slot bottom, and
 * past the canvas bottom the canvas clips it.
 *
 * Because the artwork is fully opaque below the slot bottom this redraw paints
 * over the person with no seam at the cut line. Photo-fallback mode must NOT
 * call this — there the photo window already extends past the slot bottom and
 * the band is part of the base. Requires `ensureStampArtwork()` to have
 * resolved first.
 */
export function drawStampSceneBand(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number
): void {
  const img = artworkImage;
  if (!img) throw new Error("stamp artwork not loaded — await ensureStampArtwork() first");

  const scale = Math.max(W / ARTWORK_W, H / ARTWORK_H);
  const dw = ARTWORK_W * scale;
  const dh = ARTWORK_H * scale;
  const dx = (W - dw) / 2;
  const dy = (H - dh) / 2;

  // Render-y of the measured person slot bottom -> artwork-y of the cut.
  const cutAy = (STAMP_ARTWORK.sceneBandTop - dy) / scale;

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(
    img,
    0,
    cutAy,
    ARTWORK_W,
    ARTWORK_H - cutAy,
    dx,
    dy + cutAy * scale,
    dw,
    (ARTWORK_H - cutAy) * scale
  );
  ctx.restore();
}

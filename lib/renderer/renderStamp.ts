/**
 * HH Goa 2026 builder stamp renderer.
 * Draws a square 1:1 postage-stamp composition at 2000x2000.
 *
 * The static frame is the designed artwork `public/assets/stamp-artwork.png`
 * (2000×2000, drawn 1:1 onto the 2000×2000 canvas — it carries its own
 * perforation, cream paper field, HH GOA wordmark, central mauve DIAMOND,
 * palm scene, red banner and printed text). The photo window the user drew over
 * the artwork's mauve diamond is punched out of the base and filled by the
 * photo; the window outline is traced from the artwork pixels
 * (`getStampPhotoWindowPath`) so the punch, the photo clip and the frame all
 * follow the diamond's real rounded shape with no mauve rim around the photo.
 * The frame is the band between that outline and its uniform inward erosion
 * (`getStampPhotoInsetPath`), so it stays a constant thickness even at the
 * diamond's tapered tips.
 *
 * The artwork is split into three layers so the crop editor can composite the
 * interactive photo independently from the static frame:
 *
 *   drawStampFrameBase     the artwork, optionally with the photo window
 *                          punched out to transparency (returns the window)
 *   drawStampPhoto         the photo, clipped to the mauve window (PHOTO mode
 *                          only)
 *   drawStampPerson        the transparent person cutout (PERSON mode only)
 *   drawStampSceneBand     the artwork's lower banner band, re-drawn ON TOP
 *                          of the person (PERSON mode only)
 *   drawStampForeground    everything printed ON TOP of the photo/person
 *
 * `renderStamp` composes base -> (person XOR photo) -> [scene band over the
 * person] -> foreground -> grain. In PHOTO mode (fallback) the artwork window
 * is punched and filled by the photo, identical to what the crop editor
 * previews. In PERSON mode the artwork stays WHOLE — the original photograph
 * is NEVER rendered; only the transparent person cutout is composited over the
 * artwork. Exactly ONE of the two content layers renders, never both.
 *
 * ---- Layer order (PERSON mode) is deliberate, not accidental -------------
 *
 *   base artwork  ->  person cutout  ->  lower scene band  ->  selected
 *   foreground marks
 *
 * The artwork's lower scene band (red banner -> bottom text, below the
 * measured person slot bottom at `STAMP_ARTWORK.sceneBandTop` = 1596, the
 * diamond's bottom vertex) is re-drawn OVER the person so the person stands
 * "in" the scene: the banner occludes the body from the slot bottom down. The
 * postal cancellation ("GOA 2026 · 28—31 OCT") is drawn in the foreground
 * layer, i.e. ON TOP of the person. This is an intentional design choice: the
 * cancellation reads like a real stamp that was cancelled after printing, so a
 * person standing in the scene may pass BEHIND part of the postmark. Both
 * overlaps are known, documented design — not bugs to "fix" by reordering the
 * layers. If the look ever needs to change, adjust it here (and in preview.ts,
 * which must stay in parity), not by shuffling draw calls.
 */

import { COLORS, SIZE } from "@/lib/constants";
import { DrawSource } from "@/lib/image/resize";
import type { CropRect } from "@/lib/image/crop";
import {
  StampPersonState,
  computeStampPersonRect,
} from "@/lib/image/personCutout";
import { createCanvas, CanvasFonts } from "./canvas";
import { drawPostmark } from "./drawDecorations";
import { PhotoWindow, getPhotoWindow } from "./photoWindow";
import {
  ensureStampArtwork,
  drawStampArtworkBase,
  drawStampSceneBand,
  getStampPhotoWindowPath,
  getStampPhotoFrameCanvas,
} from "./stampArtwork";
import { addPaperGrain } from "./exportImage";
import { diag, diagError } from "@/lib/diag";

export interface StampInput {
  source: DrawSource;
  fonts: CanvasFonts;
  /** Shared smart-crop rectangle (the single source of truth). */
  crop: CropRect;
  /**
   * Optional transparent person cutout (STAMP mode). Composited between the
   * base artwork and the foreground, so the photo frame / postmark always
   * render in front. Absent for the fallback smart-crop path.
   */
  person?: StampPersonState | null;
}

/**
 * Static frame: the artwork with the photo window punched out (transparent)
 * so the photo layer shows through it. In person mode (`personMode: true`)
 * the artwork is drawn WHOLE — no window is punched and no photo is expected.
 * Returns the photo window geometry regardless (used by the foreground layer).
 */
export function drawStampFrameBase(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  _fonts: CanvasFonts,
  opts: { personMode?: boolean } = {}
): PhotoWindow {
  const win = getPhotoWindow("stamp");
  drawStampArtworkBase(ctx, W, H, win, { punchWindow: !opts.personMode });
  return win;
}

/** The photo, clipped to the window and drawn with the shared crop rect. */
export function drawStampPhoto(
  ctx: CanvasRenderingContext2D,
  win: PhotoWindow,
  source: DrawSource,
  crop: CropRect
): void {
  if (stampPersonDrawCount > 0) {
    diagError("BUG: drawStampPhoto() called while personMode=true");
    throw new Error("photo-drawn-in-person-mode");
  }
  ctx.save();
  ctx.clip(getStampPhotoWindowPath());
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, crop.sx, crop.sy, crop.sw, crop.sh, win.x, win.y, win.w, win.h);
  ctx.restore();
}

/**
 * Person-draw tally for the current render (reset by `renderStamp` and by the
 * preview's photo layer). Guards `drawStampPhoto` against being called in
 * person mode and feeds the [STAMP-RENDER] diagnostics.
 */
let stampPersonDrawCount = 0;

/** Reset the person-draw tally (exported for the preview's photo layer). */
export function resetStampPersonDrawCount(): void {
  stampPersonDrawCount = 0;
}

/**
 * The transparent person cutout, placed via the shared stamp-person transform.
 *
 * FREE-BLEND PATH — the person cutout is drawn full-canvas with NO rectangular
 * clip, exactly like the `clipToSlot: false` rule: the artwork's own organic
 * alpha (and the cutout's irregular silhouette) is what masks the scene. The
 * photo-window clip in `drawStampPhoto` is the BOX-INSERT path only and must
 * never be applied here — a hard straight edge over the cutout is the "seam"
 * bug. The artwork was drawn WHOLE (`punchWindow: false`), so no photo-window
 * rectangle exists behind this layer to clip against.
 */
export function drawStampPerson(
  ctx: CanvasRenderingContext2D,
  person: StampPersonState
): void {
  stampPersonDrawCount++;
  const r = computeStampPersonRect(person);
  diag("STAMP PERSON RENDER", {
    rect: {
      x: Math.round(r.x),
      y: Math.round(r.y),
      w: Math.round(r.w),
      h: Math.round(r.h),
    },
  });
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(
    person.cutout,
    person.bounds.x,
    person.bounds.y,
    person.bounds.w,
    person.bounds.h,
    r.x,
    r.y,
    r.w,
    r.h
  );
  ctx.restore();
}

/**
 * Everything printed ON TOP of the photo/person. In person mode the dark photo
 * frame is skipped — there is no photo window to frame, so no shape may appear
 * over the scene.
 *
 * The postmark below is drawn over BOTH content layers on purpose: it behaves
 * like a postal cancellation applied after the stamp was printed, so in person
 * mode the cutout can legitimately pass behind part of it. Deliberate overlap,
 * see the module header.
 */
export function drawStampForeground(
  ctx: CanvasRenderingContext2D,
  win: PhotoWindow,
  _fonts: CanvasFonts,
  personMode = false
): void {
  if (!personMode) {
    // Dark photo frame composited over the photo edge. The frame is the band
    // BETWEEN the traced window outline and its exact FRAME_INSET inward
    // erosion, pre-rendered to a cached canvas so it stays a uniform thickness
    // even at the diamond's tapered tips, where an 8px stroke's converging
    // edges would merge into a fat dark cap.
    ctx.save();
    ctx.drawImage(getStampPhotoFrameCanvas(), 0, 0);
    ctx.restore();
  }

  // Postal cancellation mark over the diamond's lower-right area.
  drawPostmark(
    ctx,
    1200,
    1200,
    84,
    "GOA 2026",
    "28—31 OCT",
    { color: COLORS.deepForest, alpha: 0.8, rotation: -0.18 },
    { mono: _fonts.mono }
  );
}

export async function renderStamp({ source, fonts, crop, person }: StampInput): Promise<HTMLCanvasElement> {
  await ensureStampArtwork();
  const personMode = !!person;
  resetStampPersonDrawCount();
  diag("12 Canvas rendering started", {
    mode: personMode ? "STAMP_PERSON_MODE" : "STAMP_PHOTO_FALLBACK_MODE",
    canvasW: SIZE.stampW,
    canvasH: SIZE.stampH,
    crop: { sx: crop.sx, sy: crop.sy, sw: crop.sw, sh: crop.sh },
    person: personMode,
  });
  const W = SIZE.stampW;
  const H = SIZE.stampH;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas-unavailable");

  // Exactly ONE content layer renders: the transparent person cutout (person
  // mode) OR the original photo in the window (photo fallback). Never both.
  const win = drawStampFrameBase(ctx, W, H, fonts, { personMode });
  let personDraws = 0;
  let photoDraws = 0;
  if (personMode && person) {
    drawStampPerson(ctx, person);
    personDraws++;
    // The artwork's lower scene band is re-drawn OVER the person so the sea /
    // sand / 2026 badge occludes the body from the measured slot bottom down.
    drawStampSceneBand(ctx, W, H);
  } else {
    drawStampPhoto(ctx, win, source, crop);
    photoDraws++;
  }
  drawStampForeground(ctx, win, fonts, personMode);

  // ---- Hard render-state assertions ---------------------------------------
  // These guarantee the user can never be fooled by a UI that claims person
  // mode while the export quietly composites the original photograph.
  if (personMode) {
    if (!person) {
      diagError("BUG: personMode=true but person layer was not rendered");
      throw new Error("person-layer-not-rendered");
    }
    if (personDraws < 1) {
      diagError("BUG: personMode=true but person layer was not rendered");
      throw new Error("person-layer-not-rendered");
    }
    if (photoDraws !== 0 || stampPersonDrawCount === 0) {
      diagError("BUG: drawStampPhoto() called while personMode=true");
      throw new Error("photo-drawn-in-person-mode");
    }
  } else {
    if (personDraws !== 0 || photoDraws < 1) {
      diagError("BUG: photo fallback rendered without the photo layer");
      throw new Error("photo-layer-not-rendered");
    }
  }

  diag("[STAMP-RENDER]", {
    personMode,
    photoMode: !personMode,
    hasPersonCutout: personMode,
    hasPhoto: !personMode,
    personDraws,
    photoDraws,
    personTransform: personMode && person
      ? (() => {
          const r = computeStampPersonRect(person);
          return { scale: r.w / person.bounds.w, x: r.x, y: r.y, width: r.w, height: r.h };
        })()
      : null,
  });

  // ---- Finish ------------------------------------------------------------
  addPaperGrain(ctx, W);

  return canvas;
}

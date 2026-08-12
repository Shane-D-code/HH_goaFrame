/**
 * Preview renderer.
 *
 * Renders the interactive crop editor's canvases with EXACTLY the same
 * artwork and photo transform as the exported PNG:
 *
 *   - frame base layer  = the renderer's static base, photo window punched
 *                         transparent
 *   - person layer      = the transparent person cutout (STAMP only), placed
 *                         via the shared stamp-person transform
 *   - scene band layer  = the artwork's lower wave/sand band drawn OVER the
 *                         person (STAMP person mode only)
 *   - foreground layer  = everything printed ON TOP of the photo
 *   - photo layer       = the photo drawn via `transformToRect(cropState)`
 *                         through the SAME draw<Mode>Photo the export uses
 *
 * There is no second crop algorithm here. The editor and the PNG both end at
 * `transformToRect(cropState)` (photo) + `computeStampPersonRect(personState)`
 * (cutout), so whatever the user sees is what downloads.
 */

import type { DrawSource } from "@/lib/image/resize";
import {
  CropTransformState,
  transformToRect,
} from "@/lib/image/cropTransform";
import type { StampPersonState } from "@/lib/image/personCutout";
import type { CanvasFonts } from "./canvas";
import {
  FrameMode,
  PhotoWindow,
  getCanvasSize,
  getPhotoWindow,
} from "./photoWindow";
import {
  drawStampFrameBase,
  drawStampPhoto,
  drawStampForeground,
  drawStampPerson,
  resetStampPersonDrawCount,
} from "./renderStamp";
import { drawStampSceneBand } from "./stampArtwork";
import {
  drawBuilderCardFrameBase,
  drawBuilderCardPhoto,
  drawBuilderCardForeground,
} from "./renderBuilderCard";

export interface BuilderFrameInput {
  name: string;
  stack: string;
  builderClass: string;
}

/**
 * Draw the static frame BASE layer. In stamp person mode the artwork is drawn
 * WHOLE (photo window NOT punched out — the scene stays complete behind the
 * person); otherwise the photo window is punched transparent.
 */
export function drawFrameBaseLayer(
  ctx: CanvasRenderingContext2D,
  mode: FrameMode,
  scale: number,
  fonts: CanvasFonts,
  builder?: BuilderFrameInput,
  opts: { personMode?: boolean } = {}
): void {
  const { w: cw, h: ch } = getCanvasSize(mode);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.scale(scale, scale);
  if (mode === "stamp") {
    drawStampFrameBase(ctx, cw, ch, fonts, { personMode: opts.personMode });
  } else {
    drawBuilderCardFrameBase(
      ctx,
      cw,
      ch,
      fonts,
      builder?.name ?? "",
      builder?.stack ?? "",
      builder?.builderClass ?? ""
    );
  }
  ctx.restore();
}

/** Draw the foreground layer (everything printed ON TOP of the photo/person). */
export function drawFrameForegroundLayer(
  ctx: CanvasRenderingContext2D,
  mode: FrameMode,
  scale: number,
  fonts: CanvasFonts,
  personMode = false
): void {
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.scale(scale, scale);
  if (mode === "stamp") {
    drawStampForeground(ctx, getPhotoWindow(mode), fonts, personMode);
  } else {
    drawBuilderCardForeground(ctx, getPhotoWindow(mode));
  }
  ctx.restore();
}

/** Draw the transparent person cutout layer (clears first; STAMP only). */
export function drawPersonLayer(
  ctx: CanvasRenderingContext2D,
  scale: number,
  person: StampPersonState
): void {
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.scale(scale, scale);
  drawStampPerson(ctx, person);
  ctx.restore();
}

/**
 * Draw the artwork's lower scene band OVER the person (STAMP person mode
 * only): the wave/sand/2026 strip that occludes the person from the measured
 * slot bottom down. Mirrors the export's layer order (base -> person -> scene
 * band). No-op for the builder card and photo-fallback paths, which must stay
 * unchanged.
 */
export function drawSceneBandLayer(
  ctx: CanvasRenderingContext2D,
  mode: FrameMode,
  scale: number
): void {
  if (mode !== "stamp") return;
  const { w: cw, h: ch } = getCanvasSize(mode);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.scale(scale, scale);
  drawStampSceneBand(ctx, cw, ch);
  ctx.restore();
}

/** Draw the static frame layer (base + foreground) onto `ctx`. */
export function drawFrameLayer(
  ctx: CanvasRenderingContext2D,
  mode: FrameMode,
  scale: number,
  fonts: CanvasFonts,
  builder?: BuilderFrameInput
): void {
  drawFrameBaseLayer(ctx, mode, scale, fonts, builder);
  drawFrameForegroundLayer(ctx, mode, scale, fonts);
}

/** Draw the photo layer from a crop state onto `ctx` (clears first). */
export function drawPhotoLayer(
  ctx: CanvasRenderingContext2D,
  mode: FrameMode,
  scale: number,
  source: DrawSource,
  cropState: CropTransformState
): void {
  const rect = transformToRect(cropState);
  const win = getPhotoWindow(mode);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  resetStampPersonDrawCount(); // photo mode by definition here
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.scale(scale, scale);
  if (mode === "stamp") drawStampPhoto(ctx, win, source, rect);
  else drawBuilderCardPhoto(ctx, win, source, rect);
  ctx.restore();
}

export type { FrameMode, PhotoWindow };

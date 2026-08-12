/**
 * HH Goa 2026 Builder ID card renderer (1440 x 1800 portrait).
 * A collectible event identity card — not a corporate badge.
 *
 * Split into the same three layers as the stamp renderer so the crop editor
 * can composite the interactive photo independently from the static frame:
 *
 *   drawBuilderCardFrameBase   static card, photo window punched transparent
 *   drawBuilderCardPhoto       the photo, clipped to the window
 *   drawBuilderCardForeground  everything printed ON TOP of the photo
 *
 * `renderBuilderCard` composes base -> photo -> foreground -> grain, pixel
 * identical to the original single-pass renderer.
 */

import { COLORS, EVENT_META, PHOTO, SIZE } from "@/lib/constants";
import { DrawSource } from "@/lib/image/resize";
import type { CropRect } from "@/lib/image/crop";
import { createCanvas, CanvasFonts } from "./canvas";
import { roundedRectPath, punchPerforation } from "./drawFrame";
import { drawText, wrapText } from "./drawText";
import {
  drawPalmTree,
  drawSun,
  drawWave,
  drawTechnicalLine,
  drawRegistrationMark,
  drawPostmark,
} from "./drawDecorations";
import { PhotoWindow } from "./photoWindow";
import { addPaperGrain } from "./exportImage";
import { diag } from "@/lib/diag";

export interface BuilderCardInput {
  source: DrawSource;
  name: string;
  stack: string;
  builderClass: string;
  fonts: CanvasFonts;
  /** Shared smart-crop rectangle (the single source of truth). */
  crop: CropRect;
}

/**
 * Static card: paper, header, identity zone, footer and the yellow keyline
 * behind the photo. The photo window is cut out (transparent). Returns the
 * photo window geometry.
 */
export function drawBuilderCardFrameBase(
  ctx: CanvasRenderingContext2D,
  W: number,
  H: number,
  fonts: CanvasFonts,
  name: string,
  stack: string,
  builderClass: string
): PhotoWindow {
  const win: PhotoWindow = { x: 72, y: 306, w: PHOTO.cardW, h: PHOTO.cardH, radius: 18 };

  // Cream paper
  ctx.fillStyle = COLORS.cream;
  ctx.fillRect(0, 0, W, H);

  // ---- Forest header band (scalloped bottom) ----------------------------
  const headerH = 262;
  ctx.fillStyle = COLORS.forest;
  ctx.fillRect(0, 0, W, headerH);
  punchPerforation(ctx, 0, headerH, W, 0, COLORS.cream, {
    holeRadius: 20,
    pitch: 48,
    cornerRadius: 0,
  });

  ctx.save();
  ctx.strokeStyle = COLORS.dark;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(0, headerH + 30);
  ctx.lineTo(W, headerH + 30);
  ctx.stroke();
  ctx.restore();

  // Header text
  const w1 = measure(ctx, "HH GOA ", fonts, 104, 800);
  drawText(ctx, "HH GOA ", 72, 120, {
    fonts,
    size: 104,
    color: COLORS.cream,
    weight: 800,
    baseline: "middle",
  });
  drawText(ctx, "’26", 72 + w1, 128, {
    fonts,
    size: 96,
    color: COLORS.yellow,
    weight: 800,
    italic: true,
    baseline: "middle",
  });

  drawText(ctx, "HACKER HOUSE · GOA · BUILDER ID", 72, 178, {
    fonts,
    size: 24,
    color: COLORS.cream,
    mono: true,
    weight: 700,
    tracking: 4,
  });
  drawText(ctx, "गोवा", 72, 232, {
    fonts,
    size: 26,
    color: COLORS.yellow,
    mono: true,
    weight: 700,
    tracking: 6,
  });

  // Header decoration (right)
  drawSun(ctx, W - 116, 96, 40, { color: COLORS.yellow, rays: 8 });
  drawPalmTree(ctx, W - 70, 240, 120, { leafColor: COLORS.yellow, trunkColor: COLORS.dark, lean: 0.08 });

  // Yellow keyline behind the photo (only the ring outside the window
  // survives the punch-out below).
  ctx.save();
  ctx.fillStyle = COLORS.yellow;
  roundedRectPath(ctx, win.x - 12, win.y - 12, win.w + 24, win.h + 24, 22);
  ctx.fill();
  ctx.restore();

  // ---- Identity zone -----------------------------------------------------
  const idTop = win.y + win.h + 56; // 1136
  const nameLine1 = idTop + 30; // 1166
  const maxNameWidth = W - 144;

  const nameLines = wrapText(ctx, name.toUpperCase() || "HH GOA BUILDER", maxNameWidth, {
    fonts,
    size: 84,
    weight: 900,
    lineHeight: 96,
  }).lines.slice(0, 2);

  nameLines.forEach((line, i) => {
    drawText(ctx, line, 72, nameLine1 + i * 96, {
      fonts,
      size: 84,
      color: COLORS.dark,
      weight: 900,
      baseline: "middle",
    });
  });

  const nameBlockBottom = nameLine1 + Math.max(1, nameLines.length) * 96;

  // ROLE — directly below the name
  drawText(ctx, `ROLE · ${stack || "BUILDING IN GOA"}`, 72, nameBlockBottom + 20, {
    fonts,
    size: 44,
    color: COLORS.dark,
    mono: true,
    weight: 700,
    tracking: 1,
  });

  drawTechnicalLine(ctx, 72, nameBlockBottom + 60, 320, { color: COLORS.pink, tickHeight: 14 });

  // Builder class chip
  const chipY = nameBlockBottom + 114;
  const chipText = builderClass;
  const chipFontSize = 38;
  const chipTextW = measure(ctx, chipText, fonts, chipFontSize, 700, true);
  const chipX = 72;
  const chipW = chipTextW + 72;
  const chipH = 64;

  ctx.save();
  ctx.fillStyle = COLORS.dark;
  roundedRectPath(ctx, chipX + 9, chipY + 9, chipW, chipH, 14);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.fillStyle = COLORS.yellow;
  ctx.strokeStyle = COLORS.dark;
  ctx.lineWidth = 4;
  roundedRectPath(ctx, chipX, chipY, chipW, chipH, 14);
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  drawText(ctx, chipText, chipX + 34, chipY + chipH / 2, {
    fonts,
    size: chipFontSize,
    color: COLORS.dark,
    mono: true,
    weight: 700,
    baseline: "middle",
  });

  drawText(ctx, "BUILDER CLASS", chipX + 4, chipY - 30, {
    fonts,
    size: 22,
    color: COLORS.pink,
    mono: true,
    weight: 700,
    tracking: 4,
  });

  // Small wave divider + deco at right of identity zone
  drawWave(ctx, W - 190, nameBlockBottom + 80, 110, { color: COLORS.deepForest, amplitude: 12, lineWidth: 4 });
  drawPalmTree(ctx, W - 100, nameBlockBottom + 58, 120, { leafColor: COLORS.forest, lean: 0.1 });

  // ---- Forest footer band (scalloped top) --------------------------------
  const footerTop = 1536;
  ctx.fillStyle = COLORS.forest;
  ctx.fillRect(0, footerTop, W, H - footerTop);
  punchPerforation(ctx, 0, footerTop, W, 0, COLORS.cream, {
    holeRadius: 20,
    pitch: 48,
    cornerRadius: 0,
  });

  ctx.save();
  ctx.strokeStyle = COLORS.dark;
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(0, footerTop - 30);
  ctx.lineTo(W, footerTop - 30);
  ctx.stroke();
  ctx.restore();

  drawText(ctx, EVENT_META.dateLine, 72, footerTop + 52, {
    fonts,
    size: 28,
    color: COLORS.cream,
    mono: true,
    weight: 700,
    tracking: 3,
  });

  drawText(ctx, "#FrameInGoa", 72, footerTop + 104, {
    fonts,
    size: 38,
    color: COLORS.yellow,
    mono: true,
    weight: 700,
    tracking: 4,
  });

  drawText(ctx, `${EVENT_META.builderTag} · ${builderClass}`, 72, footerTop + 164, {
    fonts,
    size: 24,
    color: COLORS.cream,
    mono: true,
    weight: 700,
    tracking: 3,
  });

  // Micro barcode (footer, left-bottom)
  const barWidths = [5, 2, 5, 2, 5, 3, 2, 5, 3, 2, 5];
  let bxc = 72;
  ctx.fillStyle = COLORS.cream;
  for (const bw of barWidths) {
    ctx.fillRect(bxc, footerTop + 196, bw, 22);
    bxc += bw + 2.5;
  }

  // Postmark (footer, right)
  drawPostmark(
    ctx,
    W - 120,
    footerTop + 104,
    78,
    "GOA 2026",
    "28—31 OCT",
    { color: COLORS.cream, alpha: 0.9 },
    { mono: fonts.mono }
  );

  // Punch the photo window to transparency (photo layer fills it; foreground
  // layer paints everything printed on top of the photo).
  ctx.save();
  roundedRectPath(ctx, win.x, win.y, win.w, win.h, win.radius);
  ctx.clip();
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillRect(win.x, win.y, win.w, win.h);
  ctx.restore();

  return win;
}

/** The photo, clipped to the window and drawn with the shared crop rect. */
export function drawBuilderCardPhoto(
  ctx: CanvasRenderingContext2D,
  win: PhotoWindow,
  source: DrawSource,
  crop: CropRect
): void {
  ctx.save();
  roundedRectPath(ctx, win.x, win.y, win.w, win.h, win.radius);
  ctx.clip();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, crop.sx, crop.sy, crop.sw, crop.sh, win.x, win.y, win.w, win.h);
  ctx.restore();
}

/** Everything printed ON TOP of the photo (dark frame, pink accent, marks). */
export function drawBuilderCardForeground(
  ctx: CanvasRenderingContext2D,
  win: PhotoWindow
): void {
  const x = win.x;
  const y = win.y;
  const w = win.w;
  const h = win.h;

  ctx.save();
  ctx.strokeStyle = COLORS.dark;
  ctx.lineWidth = 7;
  roundedRectPath(ctx, x, y, w, h, 18);
  ctx.stroke();
  ctx.restore();

  // Pink mis-register accent
  ctx.save();
  ctx.strokeStyle = COLORS.pink;
  ctx.globalAlpha = 0.85;
  ctx.lineWidth = 5;
  roundedRectPath(ctx, x + 14, y + 14, w + 10, h + 10, 18);
  ctx.stroke();
  ctx.restore();

  drawRegistrationMark(ctx, x + 14, y + 14, 36, { color: COLORS.dark, lineWidth: 4 });
  drawRegistrationMark(ctx, x + w - 50, y + 14, 36, { color: COLORS.dark, lineWidth: 4 });
  drawRegistrationMark(ctx, x + 14, y + h - 50, 36, { color: COLORS.dark, lineWidth: 4 });
  drawRegistrationMark(ctx, x + w - 50, y + h - 50, 36, { color: COLORS.dark, lineWidth: 4 });
}

export function renderBuilderCard({
  source,
  name,
  stack,
  builderClass,
  fonts,
  crop,
}: BuilderCardInput): HTMLCanvasElement {
  diag("12 Canvas rendering started", {
    mode: "builder-card",
    canvasW: SIZE.cardW,
    canvasH: SIZE.cardH,
    crop: { sx: crop.sx, sy: crop.sy, sw: crop.sw, sh: crop.sh },
  });
  const W = SIZE.cardW;
  const H = SIZE.cardH;
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas-unavailable");

  const win = drawBuilderCardFrameBase(ctx, W, H, fonts, name, stack, builderClass);
  drawBuilderCardPhoto(ctx, win, source, crop);
  drawBuilderCardForeground(ctx, win);

  // ---- Finish ------------------------------------------------------------
  addPaperGrain(ctx, W);

  return canvas;
}

function measure(
  ctx: CanvasRenderingContext2D,
  text: string,
  fonts: CanvasFonts,
  size: number,
  weight: number | string,
  mono = false
): number {
  ctx.save();
  ctx.font = `${weight} ${size}px ${mono ? fonts.mono : fonts.display}`;
  const w = ctx.measureText(text).width;
  ctx.restore();
  return w;
}

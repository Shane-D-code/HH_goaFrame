/**
 * Frame geometry: rounded rectangles and real postage-style perforations.
 * Perforation is drawn as repeated circle geometry (not a simple CSS border).
 *
 * The stamp's own frame (perforation, paper field, wordmark, printed text) is
 * now baked into public/assets/stamp-artwork.png; the stamp renderer draws
 * that artwork instead of the procedural border that used to live here.
 */

import { COLORS } from "@/lib/constants";
import type { PhotoWindow } from "./photoWindow";

export function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

/**
 * A 45°-rotated square path (diamond) inscribed in the rect (x, y, w, h).
 * Vertices are the rect's top/right/bottom/left edge midpoints.
 */
export function diamondPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number
): void {
  const cx = x + w / 2;
  const cy = y + h / 2;
  ctx.beginPath();
  ctx.moveTo(cx, y); // top
  ctx.lineTo(x + w, cy); // right
  ctx.lineTo(cx, y + h); // bottom
  ctx.lineTo(x, cy); // left
  ctx.closePath();
}

/** Trace the photo-window cutout path (diamond for the stamp, rect otherwise). */
export function photoWindowPath(ctx: CanvasRenderingContext2D, win: PhotoWindow): void {
  if (win.shape === "diamond") {
    diamondPath(ctx, win.x, win.y, win.w, win.h);
  } else {
    roundedRectPath(ctx, win.x, win.y, win.w, win.h, win.radius);
  }
}

export interface PerforationOptions {
  holeRadius?: number;
  pitch?: number;
  cornerRadius?: number;
}

/**
 * Punch circles of `punchColor` centred on the boundary of the rect.
 * The result is a scalloped edge exactly like a postage stamp.
 */
export function punchPerforation(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  punchColor: string,
  opts: PerforationOptions = {}
): void {
  const holeR = opts.holeRadius ?? 26;
  const pitch = opts.pitch ?? 62;
  const cr = opts.cornerRadius ?? 64;

  ctx.save();
  ctx.fillStyle = punchColor;

  const place = (cx: number, cy: number) => {
    ctx.beginPath();
    ctx.arc(cx, cy, holeR, 0, Math.PI * 2);
    ctx.fill();
  };

  const distribute = (runLen: number): number[] => {
    const n = Math.max(1, Math.round(runLen / pitch));
    const step = runLen / n;
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(step * i + step / 2);
    return out;
  };

  // Straight edges (the straight portions of a rounded rect)
  const runX = w - 2 * cr;
  const runY = h - 2 * cr;

  const tops = distribute(runX);
  for (const p of tops) place(x + cr + p, y);

  const bottoms = distribute(runX);
  for (const p of bottoms) place(x + cr + p, y + h);

  const lefts = distribute(runY);
  for (const p of lefts) place(x, y + cr + p);

  const rights = distribute(runY);
  for (const p of rights) place(x + w, y + cr + p);

  // Corner holes on the rounded corner arcs (45 deg points)
  const d = cr * 0.7071;
  place(x + cr - d, y + cr - d); // top-left
  place(x + w - cr + d, y + cr - d); // top-right
  place(x + cr - d, y + h - cr + d); // bottom-left
  place(x + w - cr + d, y + h - cr + d); // bottom-right

  ctx.restore();
}

export interface BorderBandOptions {
  color: string;
  thickness: number;
  outlineColor: string;
  outlineWidth: number;
  cornerRadius: number;
  inset: number;
}

/**
 * A rounded-rect band (e.g. the yellow stamp border) with a dark outline.
 */
export function drawBand(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  opts: BorderBandOptions
): void {
  ctx.save();
  ctx.lineJoin = "round";
  ctx.fillStyle = opts.color;
  ctx.strokeStyle = opts.outlineColor;
  ctx.lineWidth = opts.outlineWidth;

  const rect = {
    x: x + opts.inset,
    y: y + opts.inset,
    w: w - opts.inset * 2,
    h: h - opts.inset * 2,
  };

  roundedRectPath(ctx, rect.x, rect.y, rect.w, rect.h, opts.cornerRadius);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/** Tiny square accent placed at band corners. */
export function drawCornerDots(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
  size: number,
  inset: number
): void {
  ctx.save();
  ctx.fillStyle = color;
  const points = [
    [x + inset, y + inset],
    [x + w - inset - size, y + inset],
    [x + inset, y + h - inset - size],
    [x + w - inset - size, y + h - inset - size],
  ];
  for (const [px, py] of points) {
    ctx.fillRect(px, py, size, size);
  }
  ctx.restore();
}

export { COLORS };

/**
 * Text helpers for the canvas renderer.
 */

import { CanvasFonts } from "./canvas";

export interface TextOpts {
  fonts: CanvasFonts;
  size: number;
  color?: string;
  weight?: number | string;
  italic?: boolean;
  mono?: boolean;
  align?: CanvasTextAlign;
  baseline?: CanvasTextBaseline;
  letterSpacing?: number;
  tracking?: number; // fractional tracking in em units (0 = normal)
}

export function buildFont(o: TextOpts): string {
  const weight = o.weight ?? 700;
  const style = o.italic ? "italic" : "normal";
  const family = o.mono ? o.fonts.mono : o.fonts.display;
  return `${style} ${weight} ${o.size}px ${family}`;
}

export function applyTracking(ctx: CanvasRenderingContext2D, tracking: number): void {
  if (tracking && "letterSpacing" in ctx) {
    try {
      ctx.letterSpacing = `${tracking}px`;
    } catch {
      // unsupported
    }
  }
}

export function drawText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  o: TextOpts
): void {
  ctx.save();
  ctx.font = buildFont(o);
  ctx.fillStyle = o.color ?? "#000000";
  ctx.textAlign = o.align ?? "left";
  ctx.textBaseline = o.baseline ?? "alphabetic";
  applyTracking(ctx, o.tracking ?? 0);
  ctx.fillText(text, x, y);
  ctx.restore();
}

export function measureText(
  ctx: CanvasRenderingContext2D,
  text: string,
  o: TextOpts
): number {
  ctx.save();
  ctx.font = buildFont(o);
  applyTracking(ctx, o.tracking ?? 0);
  const w = ctx.measureText(text).width;
  ctx.restore();
  return w;
}

export interface LineOpts extends Omit<TextOpts, "align" | "baseline"> {
  lineHeight?: number;
  letterSpacing?: number;
}

/**
 * Draw multiline text; each line centred on x.
 */
export function drawCenteredMultiline(
  ctx: CanvasRenderingContext2D,
  lines: string[],
  x: number,
  y: number,
  o: LineOpts
): void {
  const lineHeight = o.lineHeight ?? o.size * 1.12;
  const startY = y - ((lines.length - 1) * lineHeight) / 2;
  lines.forEach((line, i) => {
    drawText(ctx, line, x, startY + i * lineHeight, { ...o, align: "center", baseline: "middle" });
  });
}

export interface WrapResult {
  lines: string[];
  height: number;
}

/**
 * Wrap text to a maximum width and return lines + measured height.
 */
export function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  o: LineOpts
): WrapResult {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    const trial = current ? `${current} ${word}` : word;
    const w = measureText(ctx, trial, o);
    if (w <= maxWidth || !current) {
      current = trial;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);

  const lineHeight = o.lineHeight ?? o.size * 1.12;
  return { lines, height: lines.length * lineHeight };
}

/**
 * Flat, hand-drawn style decorative Goa motifs drawn programmatically.
 * No photographs, no gradients, no 3D — screen-print flat vector look.
 */

import { COLORS } from "@/lib/constants";
import { drawText, measureText, TextOpts } from "./drawText";

export interface DecoColors {
  dark: string;
  yellow: string;
  pink: string;
  green: string;
  cream: string;
}

const D: DecoColors = {
  dark: COLORS.dark,
  yellow: COLORS.yellow,
  pink: COLORS.pink,
  green: COLORS.deepForest,
  cream: COLORS.cream,
};

/** A single stylised palm frond. */
export function drawPalmLeaf(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  length: number,
  angle: number, // radians, 0 = pointing right
  color: string = D.green
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);

  ctx.fillStyle = color;
  ctx.strokeStyle = D.dark;
  ctx.lineWidth = Math.max(2, length * 0.03);
  ctx.lineJoin = "round";

  // Leaf body (teardrop curving outward)
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(length * 0.5, -length * 0.28, length, -length * 0.06);
  ctx.quadraticCurveTo(length * 0.55, length * 0.22, 0, 0);
  ctx.fill();
  ctx.stroke();

  // Centre vein
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(length * 0.5, -length * 0.08, length * 0.94, -length * 0.06);
  ctx.stroke();

  ctx.restore();
}

/** A full stylised palm tree. */
export function drawPalmTree(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number, // base of trunk
  height: number,
  opts: { trunkColor?: string; leafColor?: string; lean?: number } = {}
): void {
  ctx.save();
  const lean = opts.lean ?? 0.12;
  ctx.strokeStyle = opts.trunkColor ?? D.dark;
  ctx.lineWidth = Math.max(3, height * 0.05);
  ctx.lineCap = "round";

  const topX = x + height * lean;
  const topY = y - height;

  // Curved trunk
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.quadraticCurveTo(x + height * lean * 0.6, y - height * 0.55, topX, topY);
  ctx.stroke();

  // Trunk rings
  ctx.lineWidth = Math.max(2, height * 0.02);
  for (let i = 1; i <= 3; i++) {
    const t = i / 4;
    const px = x + height * lean * (0.6 * t * 1.6 - 0.4 * t * 0.6);
    const py = y - height * t;
    ctx.beginPath();
    ctx.moveTo(px - height * 0.05, py);
    ctx.lineTo(px + height * 0.05, py);
    ctx.stroke();
  }

  const leafLen = height * 0.5;
  const leafColor = opts.leafColor ?? D.green;
  drawPalmLeaf(ctx, topX, topY, leafLen, -0.1, leafColor);
  drawPalmLeaf(ctx, topX, topY, leafLen * 1.15, -0.75, leafColor);
  drawPalmLeaf(ctx, topX, topY, leafLen * 1.15, 0.6, leafColor);
  drawPalmLeaf(ctx, topX, topY, leafLen * 0.95, -1.45, leafColor);
  drawPalmLeaf(ctx, topX, topY, leafLen * 0.95, 1.35, leafColor);

  // Coconuts
  ctx.fillStyle = D.dark;
  ctx.beginPath();
  ctx.arc(topX - 6, topY - 6, Math.max(3, height * 0.035), 0, Math.PI * 2);
  ctx.arc(topX + 6, topY - 5, Math.max(3, height * 0.035), 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

/** A sun with radiating ticks. */
export function drawSun(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  opts: { color?: string; rayColor?: string; rays?: number } = {}
): void {
  ctx.save();
  const color = opts.color ?? D.yellow;
  const rays = opts.rays ?? 10;

  ctx.strokeStyle = opts.rayColor ?? D.dark;
  ctx.lineWidth = Math.max(2, r * 0.07);
  for (let i = 0; i < rays; i++) {
    const a = (i / rays) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(a) * r * 1.25, y + Math.sin(a) * r * 1.25);
    ctx.lineTo(x + Math.cos(a) * r * 1.6, y + Math.sin(a) * r * 1.6);
    ctx.stroke();
  }

  ctx.fillStyle = color;
  ctx.strokeStyle = D.dark;
  ctx.lineWidth = Math.max(2, r * 0.08);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  ctx.restore();
}

/** A small wave motif (three crests). */
export function drawWave(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  opts: { color?: string; amplitude?: number; lineWidth?: number } = {}
): void {
  ctx.save();
  ctx.strokeStyle = opts.color ?? D.green;
  ctx.lineWidth = opts.lineWidth ?? 6;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  const amp = opts.amplitude ?? w * 0.1;
  const crests = 3;
  const cw = w / crests;

  ctx.beginPath();
  ctx.moveTo(x, y);
  for (let i = 0; i < crests; i++) {
    const x0 = x + i * cw;
    ctx.quadraticCurveTo(x0 + cw / 2, y - amp, x0 + cw, y);
  }
  ctx.stroke();
  ctx.restore();
}

/** Small hand-drawn 4-point star. */
export function drawStar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  color: string = D.yellow
): void {
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.quadraticCurveTo(x + r * 0.18, y - r * 0.18, x + r, y);
  ctx.quadraticCurveTo(x + r * 0.18, y + r * 0.18, x, y + r);
  ctx.quadraticCurveTo(x - r * 0.18, y + r * 0.18, x - r, y);
  ctx.quadraticCurveTo(x - r * 0.18, y - r * 0.18, x, y - r);
  ctx.fill();
  ctx.restore();
}

/** Technical dashed line with end ticks — "blueprint" flavour. */
export function drawTechnicalLine(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  opts: { color?: string; tickHeight?: number; dash?: number } = {}
): void {
  ctx.save();
  ctx.strokeStyle = opts.color ?? D.dark;
  ctx.lineWidth = 3;
  ctx.setLineDash([opts.dash ?? 10, 6]);
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + w, y);
  ctx.stroke();
  ctx.setLineDash([]);
  const tick = opts.tickHeight ?? 14;
  ctx.beginPath();
  ctx.moveTo(x, y - tick / 2);
  ctx.lineTo(x, y + tick / 2);
  ctx.moveTo(x + w, y - tick / 2);
  ctx.lineTo(x + w, y + tick / 2);
  ctx.stroke();
  ctx.restore();
}

/** Small registration / crop mark in a corner. */
export function drawRegistrationMark(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  opts: { color?: string; lineWidth?: number } = {}
): void {
  ctx.save();
  ctx.strokeStyle = opts.color ?? D.dark;
  ctx.lineWidth = opts.lineWidth ?? 4;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + size, y);
  ctx.moveTo(x, y);
  ctx.lineTo(x, y + size);
  ctx.stroke();
  ctx.restore();
}

export interface PostmarkOpts {
  color?: string;
  alpha?: number;
  rotation?: number;
}

/** Circular postal cancellation mark. */
export function drawPostmark(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  topText: string,
  bottomText: string,
  opts: PostmarkOpts = {},
  fonts?: { mono: string }
): void {
  ctx.save();
  ctx.globalAlpha = opts.alpha ?? 0.85;
  ctx.rotate(opts.rotation ?? 0);
  const ink = opts.color ?? COLORS.dark;
  ctx.strokeStyle = ink;
  ctx.lineWidth = Math.max(2, r * 0.04);

  // Outer + inner ring
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x, y, r * 0.72, 0, Math.PI * 2);
  ctx.stroke();

  // Tick marks
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(a) * r * 0.78, y + Math.sin(a) * r * 0.78);
    ctx.lineTo(x + Math.cos(a) * r * 0.9, y + Math.sin(a) * r * 0.9);
    ctx.stroke();
  }

  // Dashed inner ring
  ctx.setLineDash([r * 0.06, r * 0.05]);
  ctx.beginPath();
  ctx.arc(x, y, r * 0.55, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  // Text lines
  const family = fonts?.mono ?? '"Space Mono", ui-monospace, monospace';
  const size = Math.max(10, r * 0.15);
  const textOpts: TextOpts = {
    fonts: { display: family, mono: family },
    size,
    color: ink,
    weight: 700,
    mono: true,
    align: "center",
    baseline: "middle",
  };
  drawText(ctx, topText, x, y - r * 0.32, textOpts);
  drawText(ctx, bottomText, x, y + r * 0.12, textOpts);
  drawText(ctx, "◆", x, y + r * 0.42, { ...textOpts, size: size * 0.7, weight: 400 });

  ctx.restore();
}

/** Thin dotted divider row. */
export function drawDotRow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  gap: number,
  color: string = D.pink,
  r: number = 5
): void {
  ctx.save();
  ctx.fillStyle = color;
  for (let px = x; px < x + w; px += gap) {
    ctx.beginPath();
    ctx.arc(px, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

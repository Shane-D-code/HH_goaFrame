import {
  MaskQualityMetrics,
  Rect,
  assessMaskQuality,
  computeMaskMetrics,
} from "@/lib/image/maskQuality";

/**
 * DETERMINISTIC mask-quality fixtures.
 *
 * Runs the SAME structural validation that gates the real person-cutout
 * pipeline against hand-built masks (no models, no browser, no randomness):
 *
 *   A. valid centered person      -> VALID
 *   B. valid left person          -> VALID
 *   C. valid right person         -> VALID
 *   D. valid group                -> VALID
 *   E. full-frame rectangle       -> INVALID
 *   F. flat-bottom slab           -> INVALID  (the real-portrait signature)
 *   G. left/right edge slab       -> INVALID
 *   H. no-person                  -> INVALID
 *   I. real-portrait.jpg replica  -> INVALID  (full-width slab, flat bottom at ~72%)
 *   J. clean torso                -> VALID    (the cleaned real-portrait shape:
 *     shaped silhouette, width < 75% of the frame, flat full-width bottom row)
 *
 * Consumed by scripts/test-mask-quality.js.
 */
export async function GET() {
  const results = buildFixtures().map((f) => {
    const metrics = computeMaskMetrics(f.data, f.width, f.height, {
      faceBox: f.faceBox,
    });
    const assessment = assessMaskQuality(metrics);
    return {
      id: f.id,
      label: f.label,
      expectedValid: f.expectedValid,
      valid: assessment.valid,
      quality: assessment.quality,
      reasons: assessment.reasons,
      metrics: round(metrics),
    };
  });

  const ok = results.every((r) => r.valid === r.expectedValid);
  return Response.json({ ok, results });
}

// ---------------------------------------------------------------------------
// Fixture builders (pure, deterministic)
// ---------------------------------------------------------------------------

type MaskFn = (x: number, y: number) => boolean;

function makeMask(width: number, height: number, fn: MaskFn): Float32Array {
  const d = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      d[y * width + x] = fn(x, y) ? 1 : 0;
    }
  }
  return d;
}

function rect(x0: number, y0: number, x1: number, y1: number): MaskFn {
  return (x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1;
}

function ellipse(cx: number, cy: number, rx: number, ry: number): MaskFn {
  return (x, y) => {
    const dx = (x - cx) / rx;
    const dy = (y - cy) / ry;
    return dx * dx + dy * dy <= 1;
  };
}

function or(...fns: MaskFn[]): MaskFn {
  return (x, y) => fns.some((f) => f(x, y));
}

interface Fixture {
  id: string;
  label: string;
  width: number;
  height: number;
  data: Float32Array;
  faceBox?: Rect;
  expectedValid: boolean;
}

/**
 * A realistic single-person silhouette. `cx` is the head centre; the body
 * spans ~168px wide and reaches the ground. Arms/legs are separate shapes so
 * the bounds fill stays ~0.5 (a person, not a rectangle).
 */
function personMask(cx: number): MaskFn {
  const head = ellipse(cx, 80, 34, 40);
  const neck = rect(cx - 12, 112, cx + 12, 132);
  const torso = (x: number, y: number) => {
    if (y < 130 || y > 250) return false;
    const half = 70 - ((y - 130) / 120) * 30;
    return Math.abs(x - cx) <= half;
  };
  const arms = rect(cx - 84, 138, cx - 44, 240);
  const arms2 = rect(cx + 44, 138, cx + 84, 240);
  const legs = rect(cx - 52, 246, cx - 18, 330);
  const legs2 = rect(cx + 18, 246, cx + 52, 330);
  const feet = rect(cx - 58, 326, cx - 8, 344);
  const feet2 = rect(cx + 8, 326, cx + 58, 344);
  return or(head, neck, torso, arms, arms2, legs, legs2, feet, feet2);
}

function headFaceBox(cx: number): Rect {
  return { x: cx - 24, y: 48, w: 48, h: 60 };
}

function buildFixtures(): Fixture[] {
  const PERSONS_W: number = 320;
  const PERSONS_H: number = 400;

  // A. valid centered person.
  const center = personMask(160);
  const centerBox = headFaceBox(160);

  // B. valid left person (head at x=110 — left of frame but body fully inside).
  const left = personMask(110);
  const leftBox = headFaceBox(110);

  // C. valid right person.
  const right = personMask(210);
  const rightBox = headFaceBox(210);

  // D. valid group: two people, two connected components.
  const group = or(personMask(110), personMask(210));

  // E. full-frame rectangle.
  const fullRect = makeMask(200, 256, rect(0, 0, 199, 255));

  // F. flat-bottom slab: full-width foreground, flat bottom at ~72% height
  //    (mirrors the observed real-portrait.jpg mask: x=0 y=19 w=779 h=719
  //    on 804x1024). The face sits INSIDE the slab, so a valid face must not
  //    rescue it.
  const flatSlab = makeMask(
    200,
    256,
    rect(0, 6, 199, 184)
  );

  // G. left/right edge slab: a full-width horizontal band (touches both frame
  //    edges) — a floor/wall strip, never a person.
  const edgeSlab = makeMask(200, 256, rect(0, 100, 199, 180));

  // H. no-person: empty mask.
  const noPerson = makeMask(200, 256, () => false);

  // I. real-portrait.jpg replica at the real mask resolution (804x1024):
  //    full-width slab from y=19 to y=736 (flat bottom at ~72%).
  const realPortrait = makeMask(
    804,
    1024,
    rect(0, 19, 803, 736)
  );

  // J. clean torso — the CLEANED real-portrait shape: head + neck + torso
  //    block with arms down the sides, and a flat FULL-width-of-bounds bottom
  //    row (the cut line). Bounds ~193x161 (60% x 40% of the frame) so every
  //    slab rule's width/solidity gate stays silent even though the bottom row
  //    is fully occupied and perfectly flat. Must be VALID.
  const cleanTorso = or(
    ellipse(160, 55, 30, 35),
    rect(150, 88, 170, 106),
    rect(85, 106, 235, 180),
    rect(64, 112, 94, 180),
    rect(226, 112, 256, 180)
  );

  return [
    {
      id: "A-valid-centered",
      label: "valid centered person",
      width: PERSONS_W,
      height: PERSONS_H,
      data: makeMask(PERSONS_W, PERSONS_H, center),
      faceBox: centerBox,
      expectedValid: true,
    },
    {
      id: "B-valid-left",
      label: "valid left person",
      width: PERSONS_W,
      height: PERSONS_H,
      data: makeMask(PERSONS_W, PERSONS_H, left),
      faceBox: leftBox,
      expectedValid: true,
    },
    {
      id: "C-valid-right",
      label: "valid right person",
      width: PERSONS_W,
      height: PERSONS_H,
      data: makeMask(PERSONS_W, PERSONS_H, right),
      faceBox: rightBox,
      expectedValid: true,
    },
    {
      id: "D-valid-group",
      label: "valid group",
      width: PERSONS_W,
      height: PERSONS_H,
      data: makeMask(PERSONS_W, PERSONS_H, group),
      expectedValid: true,
    },
    {
      id: "E-full-frame-rect",
      label: "full-frame rectangle",
      width: 200,
      height: 256,
      data: fullRect,
      expectedValid: false,
    },
    {
      id: "F-flat-bottom-slab",
      label: "flat-bottom slab",
      width: 200,
      height: 256,
      data: flatSlab,
      faceBox: { x: 88, y: 48, w: 24, h: 28 },
      expectedValid: false,
    },
    {
      id: "G-edge-slab",
      label: "left/right edge slab",
      width: 200,
      height: 256,
      data: edgeSlab,
      expectedValid: false,
    },
    {
      id: "H-no-person",
      label: "no-person",
      width: 200,
      height: 256,
      data: noPerson,
      expectedValid: false,
    },
    {
      id: "I-real-portrait",
      label: "real-portrait.jpg replica",
      width: 804,
      height: 1024,
      data: realPortrait,
      faceBox: { x: 370, y: 90, w: 50, h: 60 },
      expectedValid: false,
    },
    {
      id: "J-clean-torso",
      label: "clean torso (slab cut away)",
      width: PERSONS_W,
      height: PERSONS_H,
      data: makeMask(PERSONS_W, PERSONS_H, cleanTorso),
      faceBox: { x: 145, y: 30, w: 30, h: 40 },
      expectedValid: true,
    },
  ];
}

function round(m: MaskQualityMetrics): Record<string, unknown> {
  return {
    bounds: m.bounds,
    foregroundRatio: r(m.foregroundRatio),
    foregroundWidthRatio: r(m.foregroundWidthRatio),
    foregroundHeightRatio: r(m.foregroundHeightRatio),
    boundsFillRatio: r(m.boundsFillRatio),
    bottomEdgeOccupancy: r(m.bottomEdgeOccupancy),
    bottomBandOccupancy: r(m.bottomBandOccupancy),
    flatBottomRatio: r(m.flatBottomRatio),
    leftEdgeOccupancy: r(m.leftEdgeOccupancy),
    rightEdgeOccupancy: r(m.rightEdgeOccupancy),
    topEdgeOccupancy: r(m.topEdgeOccupancy),
    edgeTouchRatio: r(m.edgeTouchRatio),
    largestConnectedComponentRatio: r(m.largestConnectedComponentRatio),
    faceToForegroundRatio:
      m.faceToForegroundRatio === null ? null : r(m.faceToForegroundRatio),
  };
}

function r(v: number): number {
  return Math.round(v * 1000) / 1000;
}

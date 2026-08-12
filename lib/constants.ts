export const COLORS = {
  forest: "#08713F",
  deepForest: "#056033",
  cream: "#FFF8E8",
  creamSoft: "#F7EBCF",
  yellow: "#FFD400",
  pink: "#FF007A",
  dark: "#062D22",
  white: "#FFFFFF",
} as const;

/**
 * Render resolutions and canonical export.
 *
 * The stamp renders and exports at 2000 × 2000 (square) — the artwork
 * (public/assets/stamp-artwork.png, 2000×2000) maps 1:1 to the render canvas.
 * The builder ID card stays 4:5: renders at 1440 × 1800 and exports at
 * 1080 × 1350 (scale 0.75).
 */
export const SIZE = {
  stampW: 2000,
  stampH: 2000,
  cardW: 1440,
  cardH: 1800,
  exportStampW: 2000,
  exportStampH: 2000,
  exportCardW: 1080,
  exportCardH: 1350,
} as const;

/**
 * Photo windows inside each composition. THE crop engine and the renderers
 * share these exact numbers so the preview, Frame, Builder ID and PNG can
 * never drift apart.
 *
 * The stamp photo area is the DIAMOND in the centre of the artwork, measured
 * at x 452…1557, y 492…1596 (2000 × 2000 canvas) — the square crop matches the
 * diamond's bounding box (1106 × 1106). The cutout shape itself is traced from
 * the artwork's mauve pixels (`getStampPhotoWindowPath`), so the 1106 box is
 * the draw/crop region, not the visible outline.
 */
export const PHOTO = {
  stamp: { w: 1106, h: 1106 },
  cardW: 1296,
  cardH: 774,
} as const;

export const EVENT_META = {
  headline: "HH GOA ’26",
  wordmark: "HH GOA",
  devanagari: "गोवा",
  dateLine: "GOA, INDIA · 28—31 OCT 2026",
  shortDate: "GOA · 2026",
  builderTag: "BUILDER / HHG26",
  statement: "LESS NOISE. MORE SIGNAL.",
  cardStatement: "BUILD. SHIP. GOA.",
  hashtag: "#FrameInGoa",
} as const;

export const STAMP_DOWNLOAD_NAME = "HH-Goa-2026-Builder-Stamp.png";
export const CARD_DOWNLOAD_NAME = "HH-Goa-2026-Builder-ID.png";

export const SHARE_CAPTION =
  "I just framed my build for HH Goa 2026. Building in Goa. See you there. #FrameInGoa";

export const X_INTENT_URL = "https://twitter.com/intent/tweet";

export const TITLE_THEMES = [
  "AI + ML",
  "Backend + Systems",
  "Frontend + Design",
  "Security",
  "Full Stack",
  "DevOps",
  "Robotics",
] as const;

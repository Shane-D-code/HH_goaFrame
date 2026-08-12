/**
 * STAMP person cutout.
 *
 * Extracts a transparent person cutout from the source via the self-hosted
 * @imgly/background-removal isnet model (ONNX + WASM, all on-device — see
 * stampBackgroundRemoval.ts), then manages its placement inside the stamp's
 * central scene. MediaPipe face detection still refines the horizontal anchor.
 *
 *   BACKGROUND REMOVAL  ->  RGBA CUTOUT  ->  VALIDATE  ->  GEOMETRY  ->  AUTO-FIT
 *                          ->  DRAG/SCALE
 *
 * The cutout is a REAL alpha cutout: person pixels keep their colour with a
 * soft edge, background pixels are alpha 0. The person bounding box is
 * computed from the actual non-transparent pixels of that cutout (NOT the
 * source dimensions, NOT the segmentation grid box) and is the single source
 * of truth for auto-fit / centering / drag / scale.
 *
 * Person mode NEVER renders the original photograph. The stamp artwork is the
 * complete background (the photo window is NOT punched out) and the transparent
 * person is composited in front of it, behind the foreground elements. When
 * segmentation is missing or the cutout fails validation (full-frame mask, no
 * transparency, no coherent person), the caller falls back to the existing
 * smart-crop photo pipeline — never blank/crash, never both.
 *
 * The person transform is the SINGLE source of truth for both the editor
 * preview and the exported PNG: whatever `computeStampPersonRect` produces in
 * the editor is exactly what renders.
 *
 * ---- Composition ---------------------------------------------------------
 *
 * Positioning NEVER uses the source photograph's rectangle. After background
 * removal the only geometry that matters is:
 *
 *   TRANSPARENT CUTOUT
 *         |
 *   ACTUAL ALPHA BOUNDS   (the visible person silhouette)
 *         |
 *   HEAD / FACE POSITION  (primary visual anchor)
 *         |
 *   VISUAL CENTER         (alpha-weighted centroid)
 *         |
 *   COMPOSITION           (head dead-centre of the frame / in the sun, body
 *                          through the scene, bottom ALWAYS reaching the
 *                          measured person slot bottom so no white gap can
 *                          ever show between the cutout and the lower band art)
 *
 * `autoFitStampPerson` is the deterministic fitter: it scales the cutout so
 * the head reaches a target position in the render, the body extends into the
 * illustrated scene, and the opaque bottom NEVER stops above the measured
 * person slot bottom (render y ≈ 1482) — the person is always scaled enough to
 * reach it (a HARD floor). The badge is never used to clip the person; the
 * person is scaled / moved so the silhouette ends naturally inside the
 * re-drawn scene band or off the canvas.
 *
 * ---- Scale anchor ------------------------------------------------------
 *
 * The scale is anchored to the person's ACTUAL body measurements when pose is
 * usable:
 *
 *   PRIMARY  inter-ocular distance (eyePx)  — pose-independent: the SAME whether
 *            the arms are down or crossed, so a crossed-arms photo cannot
 *            shrink the person the way an over-wide shoulder span would.
 *   FALLBACK shoulder span (shoulderPx)     — used ONLY when the arm landmarks
 *            confirm the arms hang down/uncrossed. When arms are crossed the
 *            folded forearms sit past the shoulder line, the model measures a
 *            wider "shoulder-to-shoulder" span than the real bones, and
 *            scale = targetShoulderWidth / shoulderPx over-shrinks the photo.
 *   LAST     silhouette width (bounds.w)    — pose unavailable/unreliable.
 *
 * Whatever measurement produces the scale, the BAND FLOOR is a hard invariant
 * applied LAST: the person's raw alpha bottom must reach the measured person
 * slot bottom (`sceneBandTop` ≈ 1482). No constraint (including the
 * canvas-width guard) may leave a white gap between the cutout bottom and the
 * re-drawn lower scene band — if the floor and a cap conflict, the floor wins
 * and the canvas clips the overflow.
 */

import type { DrawSource } from "./resize";
import { SubjectAnalysis, makeAnalysisCanvas, detectFaces } from "./analyze";
import { detectPose, PoseGeometry, PoseLandmark } from "./pose";
import {
  MaskQualityAssessment,
  MaskQualityMetrics,
  emptyMaskQualityMetrics,
  computeMaskMetrics,
  assessMaskQuality,
} from "./maskQuality";
import { refineMaskSlab } from "./maskRefine";
import { cleanPersonAlpha, AlphaCleanupInfo } from "./alphaCleanup";
import {
  STAMP_IMGLAY_CONFIG,
  preloadStampPersonModel,
  removeStampPersonBackground,
  lastImglyFailureReason,
} from "./stampBackgroundRemoval";
import { diag } from "@/lib/diag";

export interface StampPersonTransform {
  /** Scale relative to the auto-fit (1 = auto-fit exactly). */
  scale: number;
  /** Render-px shift of the person centre away from the auto-fit centre. */
  offsetX: number;
  /** Render-px shift of the person centre away from the auto-fit centre. */
  offsetY: number;
}

export interface StampPersonRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface StampPersonDebug {
  /** Mask/cutout pixel dimensions. */
  maskWidth: number;
  maskHeight: number;
  /** Fraction of cutout pixels that are fully opaque person. */
  opaqueRatio: number;
  /** Fraction of cutout pixels with alpha exactly 0 (true background). */
  transparentRatio: number;
  /** Fraction of cutout pixels on the soft alpha ramp. */
  midRatio: number;
  /** opaqueRatio + midRatio. */
  foregroundRatio: number;
  /**
   * Whether the cutout passed ALL validation. A rendered person state is
   * always `true` — an invalid cutout never reaches a person state (the
   * caller receives a `StampPersonRejection` + photo fallback instead).
   */
  cutoutValid: boolean;
  /** Structural mask-quality score 0..1 (1 = clean person silhouette). */
  maskQuality: number;
  /** Human-readable validation outcome ("valid" on a rendered cutout). */
  invalidReason: string;
  /** Data URL of the transparent cutout (debug only). */
  cutoutDataUrl: string;
  /** Data URL of the RAW imgly cutout BEFORE structural cleanup (debug only). */
  rawCutoutDataUrl?: string;
  /** Data URL of the raw mask visualization (debug only). */
  maskDataUrl?: string;
  /** Data URL of the PRE-CLEAN segmentation mask (debug only). */
  rawMaskDataUrl?: string;
  /** Structural cleanup readout (slab cut, flare trim, specks). */
  cleanup?: AlphaCleanupInfo | null;
}

export interface StampPersonGeometry {
  /** Cutout canvas dimensions (mask px) — the TRIMMED cutout. */
  maskWidth: number;
  maskHeight: number;
  /** True alpha bounds of the visible person (mask px). After trimming this
   *  is the full cutout rect `{0,0,maskWidth,maskHeight}`. */
  bounds: StampPersonRect;
  /** The detected person rect in the FULL frame (pre-trim) — where in the
   *  source photo the person actually is. */
  detectedBounds: StampPersonRect;
  /** Top-left of the trimmed region in full-frame mask px. */
  trimOrigin: { x: number; y: number };
  /** Number of coherent person regions (1 = single, >1 = group). */
  personCount: number;
  /** Alpha-weighted visual centroid (mask px). */
  visualCenter: { x: number; y: number };
  /** Detected face rect in mask px (best face, single person) or null. */
  face: StampPersonRect | null;
  /**
   * Head anchor in mask px — ALWAYS the alpha-derived head centre. The face's
   * Y is not trusted (detector boxes can reach below the neck), so the face
   * never replaces this; it only nudges the horizontal anchor in autoFit.
   */
  head: { x: number; y: number };
  /** Head span width in mask px (prominence check). */
  headWidth: number;
  /**
   * MediaPipe pose readout (eye/shoulder/elbow/wrist landmarks in mask px)
   * used to lock the auto-fit scale to the person's actual body proportions —
   * inter-ocular distance (PRIMARY, pose-independent) and shoulder span (only
   * when arm landmarks confirm the arms hang down/uncrossed). Null when the
   * pose model is unavailable/timed out; `reliable: false` when detected but
   * no scale driver is usable.
   */
  pose?: PoseGeometry | null;
}

/**
 * Everything the auto-fit produced. `rect` is the person's "home" position;
 * the rest is the geometry readout the developer tunes against.
 */
export interface StampPersonFit {
  rect: StampPersonRect;
  /** Absolute scale applied to the alpha bounds. */
  scale: number;
  /** Head centre in render coords. */
  headRender: { x: number; y: number };
  /** Visual centre in render coords. */
  visualCenterRender: { x: number; y: number };
  /** Person rect centre in render coords. */
  personCenter: { x: number; y: number };
  /** Render top/bottom of the person rect. */
  personTop: number;
  personBottom: number;
  /** Gap (render px) below the person bottom to the badge exclusion line. */
  badgeDistance: number;
  /** Gap (render px) above the person top to the header exclusion line. */
  headerDistance: number;
  /** Person visible width as a fraction of the full 1440 stamp width. */
  widthFrac: number;
  /**
   * Which measurement produced the scale: the pose inter-ocular distance
   * ("eye" — primary, pose-independent), the pose shoulder span ("shoulder" —
   * only when arm landmarks confirm the arms hang down/uncrossed), or the
   * silhouette width ("width"). px is the measured mask-px value; target is
   * the render-px goal it was fit to.
   */
  scaleDriver: { kind: "eye" | "shoulder" | "width"; px: number; target: number };
  /** Which constraint bound the scale (for tuning diagnostics). */
  boundBy: "eye" | "pose" | "width" | "header" | "band" | "none";
}

export interface StampPersonState {
  /** Transparent RGBA cutout (person alpha, background cleared). */
  cutout: HTMLCanvasElement;
  /** Detected person bounding box in cutout-pixel coordinates. */
  bounds: StampPersonRect;
  /** Geometry derived from the actual cutout alpha (single source of truth). */
  geometry: StampPersonGeometry;
  /** Auto-fit rect in render coordinates (the person's "home" position). */
  fit: StampPersonRect;
  /** Full auto-fit geometry readout (reset restores this exactly). */
  fitReport: StampPersonFit;
  /** The user's current adjustment (identity = auto-fit). */
  transform: StampPersonTransform;
  /** Development diagnostics for ?debugPerson (absent in production). */
  debug?: StampPersonDebug | null;
}

export interface StampPersonPrepared {
  /** Subject analysis used for the smart-crop photo window. */
  analysis: SubjectAnalysis | null;
  /** The cutout + placement state, or null when segmentation failed. */
  person: StampPersonState | null;
  /**
   * Present only when segmentation returned a mask but the cutout FAILED
   * structural validation — the pipeline then uses the photo fallback and
   * this explains why (for ?debugPerson). Never present on a valid cutout.
   */
  rejection?: StampPersonRejection | null;
}

/**
 * Why a person cutout was rejected. A bad segmentation must never become a
 * cutout — the caller renders the photo fallback and surfaces this to the
 * ?debugPerson panel.
 */
export interface StampPersonRejection {
  /** Always false — a rejection object only exists for invalid cutouts. */
  cutoutValid: false;
  /** Structural mask-quality score 0..1 (low = background slab / noise). */
  maskQuality: number;
  /** Human-readable structural reasons, e.g.
   *  "foreground mask contains a near-full-width flat-bottom slab". */
  invalidReason: string;
  maskWidth: number;
  maskHeight: number;
  /** Every structural metric used by the assessment (for the debug panel). */
  metrics: MaskQualityMetrics;
  /** Transparent cutout of the rejected mask (debug only). */
  cutoutDataUrl?: string;
  /** Raw imgly cutout BEFORE structural cleanup (debug only). */
  rawCutoutDataUrl?: string;
  /** Cleaned mask visualization (debug only). */
  maskDataUrl?: string;
  /** PRE-clean segmentation mask visualization (debug only). */
  rawMaskDataUrl?: string;
  /** Structural cleanup readout (slab cut, flare trim, specks). */
  cleanup?: AlphaCleanupInfo | null;
}

export interface PrepareStampPersonOptions {
  /** Build mask visualization + data URLs for the ?debugPerson panel. */
  debug?: boolean;
}

/**
 * Person-mode vs photo-fallback-mode. `renderStamp` and the editor consume
 * this to guarantee EXACTLY ONE of the two layers ever renders.
 */
export type StampRenderMode = "person" | "photo";

export function stampRenderMode(person: StampPersonState | null): StampRenderMode {
  return person ? "person" : "photo";
}

/** Zoom limits relative to the auto-fit. */
export const PERSON_MIN_SCALE = 0.5;
export const PERSON_MAX_SCALE = 2.5;

/**
 * The central scene band (render coords, 2000×2000) the person must stay
 * inside during drag/zoom. It is a POSITIONING/clamping region only — it never
 * clips or renders the photograph. Kept for backward compatibility; the real
 * composition geometry lives in STAMP_PERSON_COMPOSITION.
 */
export const STAMP_PERSON_SAFE = { x: 454, y: 494, w: 1102, h: 1102 };

/**
 * The exact measured PERSON SLOT in the artwork (render coords, 2000×2000).
 *
 * Measured directly from the new square stamp artwork (`public/assets/
 * stamp-artwork.png`, native 2000×2000 — the artwork maps 1:1 to the render
 * canvas):
 *
 *   the mauve DIAMOND in the centre of the design:
 *   bbox x 454 … 1556, y 494 … 1596  →  1102 × 1102 rotated square,
 *   centre ≈ (1005, 1045), vertices top (1005,494) right (1556,1045)
 *   bottom (1005,1596) left (454,1045).
 *
 * The slot bottom (1596) is the diamond's bottom vertex, immediately above the
 * red banner (banner top ≈ 1624).
 *
 * The slot is the AVAILABLE COMPOSITION REGION — a positioning/scaling target,
 * NEVER a clip rectangle. The person's alpha may extend slightly outside it
 * (head, hair, arms); the artwork provides the visual framing. It is the
 * single source of truth for the auto-fit band floor, the drag/zoom clamp, the
 * editor overlay and the ?debugPerson readout.
 */
export const STAMP_PERSON_SLOT = {
  x: 454,
  y: 494,
  w: 1102,
  h: 1102,
  right: 454 + 1102, // 1556
  bottom: 494 + 1102, // 1596
} as const;

/**
 * Measured stamp-artwork geometry at render scale (2000 × 2000).
 *
 * The artwork (2000×2000) is drawn 1:1 onto the canvas. The numbers below were
 * probed from `public/assets/stamp-artwork.png`:
 *
 *   HH GOA wordmark (red text):      render y ≈ 160 … 446, x ≈ 533 … 1490
 *   Mauve diamond (photo window):    render y ≈ 494 … 1596, x ≈ 454 … 1556
 *   Red banner band:                 render y ≈ 1624 … 1800
 *   Pink pill + bottom text band:    render y ≈ 1623 … 1915, x ≈ 553 … 1599
 *
 * The artwork is conceptually split into TWO bands at the measured person
 * SLOT bottom (`sceneBandTop`, render y = 1596 — the diamond's bottom vertex,
 * immediately above the red banner). In STAMP person mode the lower band
 * (red banner → bottom text) is re-drawn ON TOP of the person cutout, so a
 * person standing in the scene is naturally occluded by the banner from the
 * slot bottom down. The upper band (wordmark / diamond / palm scene) stays
 * BEHIND the person. See `stampArtwork.drawStampSceneBand`.
 */
export const STAMP_ARTWORK = {
  headerRect: { x: 533, y: 160, w: 957, h: 286 },
  /** The central mauve diamond (the photo window region). */
  diamond: { x: 454, y: 494, w: 1102, h: 1102 },
  diamondCenter: { x: 1005, y: 1045 },
  sceneTop: 494,
  /** Red banner + pink pill + bottom text band (readout/info only). */
  badgeRect: { x: 400, y: 1600, w: 1200, h: 320 },
  /** The exact measured person composition slot (render coords). */
  personSlot: {
    x: STAMP_PERSON_SLOT.x,
    y: STAMP_PERSON_SLOT.y,
    w: STAMP_PERSON_SLOT.w,
    h: STAMP_PERSON_SLOT.h,
    right: STAMP_PERSON_SLOT.right,
    bottom: STAMP_PERSON_SLOT.bottom,
  },
  /**
   * Render y of the measured person SLOT bottom — the artwork's lower scene
   * band starts here (the diamond's bottom vertex, native y = 1596). In person
   * mode everything from this line down is re-drawn over the person, so the
   * person's raw alpha bottom (a straight crop line) never shows: the band
   * covers it (or the canvas clips it past the bottom edge). Derived from
   * STAMP_PERSON_SLOT so there is no second, stale person-lower-boundary
   * constant to drift out of sync.
   */
  sceneBandTop: STAMP_PERSON_SLOT.bottom,
} as const;

/**
 * USER-TUNABLE composition knobs for the stamp person.
 *
 * Edit any of these and re-build — the auto-fit, the editor overlay and the
 * ?debugPerson readout all consume the resolved STAMP_PERSON_COMPOSITION below,
 * so the numbers on screen always match what renders. While ?debugPerson=true
 * is active the readout reports the ACTUAL result (head render, person bottom,
 * badge/header distance, width) against these targets.
 *
 * The person is a FOREGROUND character standing INSIDE the illustration:
 * head in / around the sun, body through ocean–huts–boats, and — since the
 * lower scene band (waves → 2026 badge) is drawn OVER the person — the body
 * disappears into the sea at the measured slot bottom and the badge prints
 * over the legs.
 *
 * The scale is locked to the person's ACTUAL body measurements when pose is
 * usable. The PRIMARY anchor is the inter-ocular distance (`targetEyeWidth`) —
 * it is pose-independent, so a crossed-arms photo (whose "shoulder span" is
 * inflated by the folded forearms) scales exactly like the same person with
 * arms down. The shoulder span (`targetShoulderWidth`) is the FALLBACK and is
 * only used when the arm landmarks confirm the arms hang down/uncrossed.
 * `targetWidth` is the last-resort silhouette width fit used when pose is
 * unavailable or unreliable (always flagged, never silent). `scaleMultiplier`
 * is a fine nudge on top of any of these (1 = the target is exact).
 *
 * An adult's inter-ocular distance is ~6.3 cm vs a ~40 cm biacromial span, so
 * `targetEyeWidth` ≈ targetShoulderWidth × 0.16 keeps the person the same size
 * whether the eye or the shoulder driver is active.
 */
export const STAMP_PERSON_TUNING = {
  /**
   * Horizontal anchor for the head / person (render px) — the diamond's centre
   * (1005). Anchoring the head there keeps a symmetric person centred inside
   * the mauve diamond photo window.
   */
  targetHeadX: 1005,
  /**
   * Target head/face centre Y (render px). The head sits in the DIAMOND's
   * upper area (diamond top ≈ 494, centre ≈ 1045): the face target lands
   * around 700, well clear of the HH GOA wordmark bottom (≈ 446) and inside
   * the diamond. The band floor stretches the body down to the measured slot
   * bottom (1596), so a lower head target renders a LARGER, more prominent
   * person. Face render target ≈ 660…780.
   */
  targetHeadY: 700,
  /**
   * PERSON_VISUAL_FACTOR — prominence knob. The person should read at ~90% of
   * the maximum prominence. Implemented as:
   *   - targetWidth = round(1222 × 0.90) ≈ 1100 render px (the pose-fallback
   *     width — just under the 1102 px diamond so the silhouette frames within
   *     the diamond), and
   *   - a mild composition-scale nudge on the eye/shoulder drivers.
   * 1.0 = the exact target.
   */
  personVisualFactor: 0.9,
  /**
   * Rendered inter-ocular width (render px) the person is scaled to match —
   * the PRIMARY scale anchor. Pose-independent: identical for arms-down and
   * crossed-arms photos, so head size stays constant across photo distances
   * AND arm poses. ~0.16 × targetShoulderWidth for an adult (~6.3 cm eyes vs
   * ~40 cm shoulders). Set so a typical photo's person renders ~55% of the
   * canvas width (target: 1100 of 2000): 196 → head ≈ 460px on the
   * 2000-wide canvas.
   */
  targetEyeWidth: 196,
  /**
   * Rendered shoulder width (render px) the person is scaled to match — a
   * FALLBACK anchor used ONLY when the arm landmarks confirm the arms hang
   * down/uncrossed. Crossed arms inflate the measured span, so this driver is
   * disabled for crossed arms.
   */
  targetShoulderWidth: 1030,
  /** Desired rendered person width (render px) — POSE FALLBACK only. */
  targetWidth: 1100,
  /** Visual gap kept between the person bottom and the 2026 badge top. */
  bottomGap: 30,
  /**
   * Extra render px the person's bottom is pushed BELOW the measured slot
   * bottom when the band floor binds, so the straight cutout edge is fully
   * buried under the re-drawn scene band (anti-aliasing can otherwise leave a
   * 1px sliver).
   */
  bandFloorOvershoot: 12,
  /** Width-scale nudge (1.0 = exact target; >1 makes the person bigger). */
  scaleMultiplier: 1.0,
  /** Extra horizontal shift applied to the auto-fit (render px). */
  offsetX: 0,
  /** Extra vertical shift applied to the auto-fit (render px). */
  offsetY: 0,
} as const;

/**
 * RESOLVED composition geometry — derived from STAMP_PERSON_TUNING and the
 * measured artwork. Read-only effective values; edit STAMP_PERSON_TUNING (or
 * the artwork probe) to change behaviour. Kept exported so the editor overlay
 * and the ?debugPerson readout display exactly what the fitter uses.
 *
 * The old badge exclusion cap (`personBottomLimit`) is gone: the person now
 * extends freely downward. Its lower edge is hidden by the re-drawn lower
 * scene band from `sceneBandTop` (the measured person SLOT bottom = 1596, the
 * diamond's bottom vertex) to the canvas bottom, so a straight cutout bottom
 * edge can never appear in the composition — the auto-fit only enforces a
 * FLOOR that the person must REACH the slot bottom.
 */
export const STAMP_PERSON_COMPOSITION = {
  /** The measured person composition slot (render px) — single source of truth. */
  slot: STAMP_PERSON_SLOT,
  /** Slot right edge (render px). */
  slotRight: STAMP_PERSON_SLOT.right,
  /** Slot bottom edge (render px) — the person's lower boundary target. */
  slotBottom: STAMP_PERSON_SLOT.bottom,
  /** Horizontal anchor for the head / person (render px) — the diamond centre. */
  centerX: STAMP_PERSON_TUNING.targetHeadX + STAMP_PERSON_TUNING.offsetX,
  /** Target head/face centre Y (render px) — inside the diamond's upper area. */
  headTargetY: STAMP_PERSON_TUNING.targetHeadY + STAMP_PERSON_TUNING.offsetY,
  /** HH GOA wordmark bottom boundary (render px). */
  headerBottom: STAMP_ARTWORK.headerRect.y + STAMP_ARTWORK.headerRect.h,
  /** Min clearance above the header exclusion line (render px). */
  headerClearance: 30,
  /** Red banner / bottom text band top edge (render px) — readout only, no longer a scale cap. */
  badgeTop: STAMP_ARTWORK.badgeRect.y,
  /** Visual gap kept between the person bottom and the badge top. */
  badgeGap: STAMP_PERSON_TUNING.bottomGap,
  /**
   * Measured person SLOT bottom (render px = 1596, the diamond's bottom
   * vertex). The artwork's lower scene band is re-drawn over the person from
   * here down. The auto-fit's BAND FLOOR is the HARD final constraint: the
   * person's raw alpha bottom must always reach `sceneBandTop` (+
   * `bandFloorOvershoot`) — a white gap between the cutout and the lower band
   * art is never acceptable, and no cap may overrule the floor.
   */
  sceneBandTop: STAMP_ARTWORK.sceneBandTop,
  /** Extra bury depth when the band floor binds (see STAMP_PERSON_TUNING). */
  bandFloorOvershoot: STAMP_PERSON_TUNING.bandFloorOvershoot,
  /** Canvas bottom (render px) — the person may extend past it; it is clipped. */
  canvasBottom: 2000,
  /** Recommended horizontal region for the person (render px). */
  leftLimit: 500,
  rightLimit: 1510,
  /** Desired rendered inter-ocular width (render px) — PRIMARY pose anchor. */
  targetEyeWidth: STAMP_PERSON_TUNING.targetEyeWidth,
  /** Desired rendered shoulder width (render px) — arms-down fallback only. */
  targetShoulderWidth: STAMP_PERSON_TUNING.targetShoulderWidth,
  /** Desired rendered person width (render px) — pose FALLBACK only. */
  targetWidth: STAMP_PERSON_TUNING.targetWidth,
  /** Validation band for the resulting person width. */
  minWidthFrac: 0.45,
  maxWidthFrac: 0.65,
  /** Width-scale nudge factor (tuning → resolved). */
  compositionScale:
    STAMP_PERSON_TUNING.scaleMultiplier *
    (1 + (1 - STAMP_PERSON_TUNING.personVisualFactor) * 0.5),
  /** Vertical target for a GROUP's visual centroid (render px). */
  groupTargetY: 1000 + STAMP_PERSON_TUNING.offsetY,
  /** Render width the silhouette is never allowed to exceed (canvas width). */
  maxRenderWidth: 2000,
};

/**
 * Hard drag/zoom clamp region — the measured person slot. The clamp constrains
 * the person's HEAD centre to the slot (the auto-fit's head anchor), so the
 * head stays inside the measured composition region while the person's alpha
 * (hair, arms, body) is free to extend past it — POSITIONING only, never alpha
 * clipping. The lower scene band re-draws over the body from the slot bottom
 * down, so no region-based scale cap is needed.
 */
export const STAMP_PERSON_CLAMP = {
  x: STAMP_PERSON_SLOT.x,
  y: STAMP_PERSON_SLOT.y,
  w: STAMP_PERSON_SLOT.w,
  h: STAMP_PERSON_SLOT.h,
} as const;

function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), Math.max(min, max));
}

/** Identity transform: the person sits exactly at its auto-fit. */
export function identityPersonTransform(): StampPersonTransform {
  return { scale: 1, offsetX: 0, offsetY: 0 };
}

/**
 * Auto-fit the person cutout into the stamp scene, anchored on the HEAD.
 *
 * Deterministic, source-dimension-independent algorithm:
 *
 *   1. alpha bounds                          (the visible silhouette)
 *   2. face/head bounds                      (detected face or alpha estimate)
 *   3. pose landmarks                        (eye/shoulder/elbow/wrist, when reliable)
 *   4. visual centre                         (alpha-weighted centroid)
 *   5. EYE SCALE = targetEyeWidth / eyePx    (PRIMARY — pose-independent)
 *         ... else SHOULDER SCALE = targetShoulderWidth / shoulderPx
 *              (ONLY when arm landmarks confirm arms hang down/uncrossed)
 *         ... else WIDTH SCALE = targetWidth / bounds.w  (visible fallback)
 *   6. cap by the header constraint          (head must clear the HH GOA wordmark)
 *   7. cap so the silhouette never exceeds the canvas width
 *   8. HARD FLOOR (applied LAST — overrides every cap above): the person's raw
 *      alpha bottom must always reach the measured person slot bottom
 *      (+ overshoot), so a white gap between the cutout and the re-drawn
 *      lower scene band is impossible
 *   9. place the head at headTargetY         (body follows naturally)
 *  10. horizontal anchor = the HEAD's own centre (single person), so the head
 *      renders exactly at the frame centre regardless of where the detected
 *      landmark average (visual centroid / face box) happens to fall
 *  11. soft clamp into the recommended horizontal region — when the silhouette
 *      is wider than the region the head anchor stays at the target and the
 *      body overflows the region edges (the region never clips or re-centers
 *      the head)
 *  12. return rect + full geometry readout
 *
 * The PRIMARY scale is anchored to the person's ACTUAL inter-ocular distance:
 * a far-away photo has a small silhouette but the SAME eye distance as a
 * close-up, so the rendered head size + position stay constant regardless of
 * photo distance — AND regardless of arm pose (crossed arms do not move the
 * eyes, so they cannot inflate the measurement and shrink the photo). The
 * shoulder span is only trusted when the arm landmarks confirm the arms hang
 * down/uncrossed, because crossed arms pull the folded forearms past the
 * shoulder line and the model then over-measures the bone span. When pose is
 * unavailable or unreliable the old width fit is used — always surfaced via
 * `boundBy`, `scaleDriver` and the editor's visible fallback badge, never
 * silently.
 *
 * There is no badge exclusion cap: the person extends freely downward and its
 * lower edge is always hidden by the re-drawn lower scene band (measured slot
 * bottom → canvas bottom) or clipped by the canvas. The band floor is the LAST
 * constraint, so even a pathological cutout (e.g. crossed arms inflating the
 * silhouette width) can never leave white space above the lower band art.
 */
export function autoFitStampPerson(
  bounds: StampPersonRect,
  geometry: Pick<
    StampPersonGeometry,
    "visualCenter" | "head" | "face" | "personCount" | "pose"
  >
): StampPersonFit {
  const comp = STAMP_PERSON_COMPOSITION;

  // Anchor offsets inside the alpha bounds (bounds-relative, in mask px).
  //
  // The VERTICAL anchor is ALWAYS the alpha-derived head centre (the top mass
  // of the silhouette). The detected face box's centre is NOT trusted for Y:
  // a face detector can return a generous neck/shoulder box whose centre sits
  // far below the real head (probed on real-portrait: face cy=378 vs alpha
  // head cy=136) — anchoring on it would push the whole person up into the
  // header.
  //
  // The HORIZONTAL anchor for a single person is the HEAD's own centre. The
  // old 70% visual-centroid + 30% face-centre blend was a "raw landmark
  // average" that drifted with pose and left the head off the frame centre /
  // off the sun circle. Locking the head's centre to `comp.centerX` puts the
  // head dead-centre of the frame no matter where the silhouette mass is.
  const headCy = geometry.head.y - bounds.y;
  const headCx = geometry.head.x - bounds.x;
  const visCx = geometry.visualCenter.x - bounds.x;
  const visCy = geometry.visualCenter.y - bounds.y;

  // Group: anchor the visual centroid, not a head.
  const anchorCx = geometry.personCount > 1 ? visCx : headCx;
  const anchorCy = geometry.personCount > 1 ? visCy : headCy;

  const headY = geometry.personCount > 1 ? comp.groupTargetY : comp.headTargetY;

  // ---- Scale drivers -----------------------------------------------------
  // EYE path (PRIMARY): scale so the RENDERED inter-ocular distance hits the
  // fixed target — pose-independent, so crossed arms cannot shrink the person.
  const pose = geometry.personCount <= 1 ? (geometry.pose ?? null) : null;
  const eyeUsable =
    !!pose &&
    pose.eyesReliable &&
    isFinite(pose.eyePx) &&
    pose.eyePx > 0;
  const eyeScale = eyeUsable
    ? (comp.targetEyeWidth / pose.eyePx) * comp.compositionScale
    : NaN;
  // SHOULDER path (fallback): same idea, but ONLY when the arm landmarks
  // confirm the arms hang down/uncrossed — crossed arms inflate shoulderPx.
  const shoulderUsable =
    !!pose &&
    pose.reliable &&
    pose.armsDown &&
    isFinite(pose.shoulderPx) &&
    pose.shoulderPx > 0;
  const poseScale = shoulderUsable
    ? (comp.targetShoulderWidth / pose.shoulderPx) * comp.compositionScale
    : NaN;
  // WIDTH path (fallback, flagged): scale the whole silhouette to a target
  // width. Only used when no pose driver is usable or for groups.
  const widthScale =
    (comp.targetWidth / bounds.w) * comp.compositionScale;

  // Header constraint: the person must stay below the HH GOA wordmark.
  const headerScale =
    (headY - comp.headerBottom - comp.headerClearance) / anchorCy;
  // Width guard: the rendered silhouette never exceeds the canvas width.
  const widthGuardScale = comp.maxRenderWidth / bounds.w;
  // HARD FLOOR: the person must REACH the measured person slot bottom
  // (+ overshoot) so its raw alpha bottom (a straight crop line) is always
  // hidden by the re-drawn lower scene band (or the canvas, past the bottom
  // edge). Applied LAST, so no cap can ever leave a white gap between the
  // cutout and the lower band art.
  const bandScale =
    (comp.sceneBandTop + comp.bandFloorOvershoot - headY) /
    (bounds.h - anchorCy);

  let scale: number;
  let boundBy: StampPersonFit["boundBy"];
  if (eyeUsable) {
    scale = eyeScale;
    boundBy = "eye";
  } else if (shoulderUsable) {
    scale = poseScale;
    boundBy = "pose";
  } else {
    scale = widthScale;
    boundBy = "width";
  }
  if (headerScale < scale) {
    scale = headerScale;
    boundBy = "header";
  }
  if (scale <= 0 || !isFinite(scale)) {
    scale = Math.max(0.5, widthScale * 0.5);
    boundBy = "none";
  }
  if (widthGuardScale < scale) {
    scale = widthGuardScale;
    boundBy = "width";
  }
  // The band floor is the FINAL, hard constraint — it wins over the width
  // guard (and everything else): a white gap is a hard visual bug, a person
  // wider than the canvas is merely clipped.
  if (bandScale > scale) {
    scale = bandScale;
    boundBy = "band";
  }

  const w = bounds.w * scale;
  const h = bounds.h * scale;

  let destX = comp.centerX - anchorCx * scale;
  // Keep the person inside the recommended horizontal region (soft clamp). When
  // the silhouette is wider than the region (maxX < minX) the RECT cannot fit,
  // so keep the HEAD anchor at the target instead of re-centering the rect —
  // the head stays dead-centre of the frame and the body simply overflows the
  // region edges (the region is a positioning guide, never a clip).
  const minX = comp.leftLimit;
  const maxX = comp.rightLimit - w;
  if (maxX >= minX) {
    destX = clamp(destX, minX, maxX);
  }
  const destY = headY - anchorCy * scale;

  const rect: StampPersonRect = { x: destX, y: destY, w, h };
  const headRender = { x: destX + headCx * scale, y: destY + headCy * scale };
  const visualCenterRender = {
    x: destX + visCx * scale,
    y: destY + (geometry.visualCenter.y - bounds.y) * scale,
  };
  const personBottom = destY + h;
  const personTop = destY;
  const badgeDistance = comp.badgeTop - personBottom;
  const headerDistance = personTop - (comp.headerBottom + comp.headerClearance);

  const scaleDriver: StampPersonFit["scaleDriver"] = eyeUsable
    ? { kind: "eye", px: pose.eyePx, target: comp.targetEyeWidth }
    : shoulderUsable
      ? { kind: "shoulder", px: pose.shoulderPx, target: comp.targetShoulderWidth }
      : { kind: "width", px: bounds.w, target: comp.targetWidth };

  const fit: StampPersonFit = {
    rect,
    scale,
    headRender,
    visualCenterRender,
    personCenter: { x: destX + w / 2, y: destY + h / 2 },
    personTop,
    personBottom,
    badgeDistance,
    headerDistance,
    widthFrac: w / 2000,
    scaleDriver,
    boundBy,
  };

  diag("STAMP PERSON AUTO FIT", {
    bounds,
    pose: pose
      ? {
          reliable: pose.reliable,
          eyePx: isFinite(pose.eyePx) ? round3(pose.eyePx) : null,
          eyesReliable: pose.eyesReliable,
          shoulderPx: round3(pose.shoulderPx),
          armsDown: pose.armsDown,
          armsCrossed: pose.armsCrossed,
          reason: pose.reason ?? null,
        }
      : null,
    anchor: {
      head: { x: round3(headCx), y: round3(headCy) },
      visual: { x: round3(visCx), y: round3(anchorCy) },
      group: geometry.personCount > 1,
    },
    scaleDrivers: {
      eye: eyeUsable ? round3(eyeScale) : null,
      shoulder: shoulderUsable ? round3(poseScale) : null,
      width: round3(widthScale),
      header: round3(headerScale),
      band: round3(bandScale),
      widthGuard: round3(widthGuardScale),
      compositionScale: comp.compositionScale,
    },
    scaleDriver,
    boundBy,
    fit: {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      w: Math.round(w),
      h: Math.round(h),
      head: { x: Math.round(headRender.x), y: Math.round(headRender.y) },
      bottom: Math.round(personBottom),
      bandReach: Math.round(personBottom) - comp.sceneBandTop,
      badgeDistance: Math.round(badgeDistance),
      headerDistance: Math.round(headerDistance),
      widthFrac: round3(w / 2000),
    },
  });
  return fit;
}

/** Map the transform to the final render rect (single source of truth). */
export function computeStampPersonRect(state: StampPersonState): StampPersonRect {
  const s = state.fit.w / state.bounds.w;
  const scale = s * state.transform.scale;
  const w = state.bounds.w * scale;
  const h = state.bounds.h * scale;
  const cx = state.fit.x + state.fit.w / 2 + state.transform.offsetX;
  const cy = state.fit.y + state.fit.h / 2 + state.transform.offsetY;
  return { x: cx - w / 2, y: cy - h / 2, w, h };
}

/**
 * The max zoom scale for the person. The head-centred slot clamp (see
 * `clampStampPersonTransform`) already keeps the head inside the measured slot
 * at every scale, and the lower scene band re-draws over the body below the
 * slot bottom — so no region-based scale cap is needed and zooming can never
 * push the person over the header or the 2026 badge.
 */
export function personMaxScale(state: StampPersonState): number {
  void state;
  return PERSON_MAX_SCALE;
}

/**
 * Clamp a transform so the person's HEAD centre stays inside the measured
 * person slot (uniform scale). The slot is a POSITIONING region, not a clip
 * rect: the person's alpha (hair, arms, body) may extend past it, and the
 * lower scene band occludes the body below the slot bottom.
 */
export function clampStampPersonTransform(
  state: StampPersonState,
  transform: StampPersonTransform
): StampPersonTransform {
  const region = STAMP_PERSON_CLAMP;
  const scale = clamp(transform.scale, PERSON_MIN_SCALE, personMaxScale(state));
  const w = state.fit.w * scale;
  const h = state.fit.h * scale;

  // Head offset inside the FIT rect (the anchor the auto-fit locked to).
  const fitS = state.fit.w / state.bounds.w;
  const headDx = (state.geometry.head.x - state.bounds.x) * fitS;
  const headDy = (state.geometry.head.y - state.bounds.y) * fitS;

  let cx = state.fit.x + state.fit.w / 2 + transform.offsetX;
  let cy = state.fit.y + state.fit.h / 2 + transform.offsetY;

  // Head render centre for the requested centre/scale.
  const hx = clamp(
    cx - w / 2 + headDx * scale,
    region.x,
    region.x + region.w
  );
  const hy = clamp(
    cy - h / 2 + headDy * scale,
    region.y,
    region.y + region.h
  );

  cx = hx + w / 2 - headDx * scale;
  cy = hy + h / 2 - headDy * scale;

  return {
    scale,
    offsetX: cx - (state.fit.x + state.fit.w / 2),
    offsetY: cy - (state.fit.y + state.fit.h / 2),
  };
}

/** Pan the person by a render-px delta (positive dx moves the person right). */
export function panStampPerson(
  state: StampPersonState,
  dx: number,
  dy: number
): StampPersonTransform {
  return clampStampPersonTransform(state, {
    scale: state.transform.scale,
    offsetX: state.transform.offsetX + dx,
    offsetY: state.transform.offsetY + dy,
  });
}

/**
 * Zoom the person by `factor`, keeping the render point under `(anchorU,
 * anchorV)` (0..1, relative to the person rect) stationary.
 */
export function zoomStampPerson(
  state: StampPersonState,
  factor: number,
  anchorU = 0.5,
  anchorV = 0.5
): StampPersonTransform {
  const scale = clamp(
    state.transform.scale * factor,
    PERSON_MIN_SCALE,
    PERSON_MAX_SCALE
  );
  const rect = computeStampPersonRect(state);
  const px = rect.x + anchorU * rect.w;
  const py = rect.y + anchorV * rect.h;
  const w = state.fit.w * scale;
  const h = state.fit.h * scale;
  const cx = px - anchorU * w + w / 2;
  const cy = py - anchorV * h + h / 2;
  return clampStampPersonTransform(state, {
    scale,
    offsetX: cx - (state.fit.x + state.fit.w / 2),
    offsetY: cy - (state.fit.y + state.fit.h / 2),
  });
}

/**
 * Re-run the composition auto-fit for the state and reset the user transform.
 * This is what RESET calls — it always restores the deterministic head-anchored
 * composition, never a generic safe rectangle.
 */
export function resetStampPersonToFit(state: StampPersonState): StampPersonState {
  const fitReport = autoFitStampPerson(state.bounds, state.geometry);
  return {
    ...state,
    fit: fitReport.rect,
    fitReport,
    transform: identityPersonTransform(),
  };
}

/** Statistics + alpha bounds + alpha geometry of a finished cutout. */
export interface CutoutStats {
  maskWidth: number;
  maskHeight: number;
  /** Fraction of pixels that are fully opaque person (alpha > 200). */
  opaqueRatio: number;
  /** Fraction of pixels with alpha exactly 0. */
  transparentRatio: number;
  /** Fraction of pixels on the soft alpha ramp (17..200). */
  midRatio: number;
  /** opaqueRatio + midRatio. */
  foregroundRatio: number;
  /** Person bounds computed from the actual non-transparent pixels. */
  bounds: StampPersonRect;
  /** Alpha-weighted visual centroid (mask px). */
  visualCenter: { x: number; y: number };
  /** Alpha-derived head centre (mask px) — fallback when no face is found. */
  headCenter: { x: number; y: number };
  /** Alpha-derived head span width (mask px). */
  headWidth: number;
  /** Structural mask-quality assessment (from the raw mask, deterministic). */
  maskQuality?: MaskQualityAssessment;
  /** Full structural metrics used by the assessment (debug/tests). */
  metrics?: MaskQualityMetrics;
}

/** Alpha above which a pixel counts as solid person. */
const ALPHA_OPAQUE = 200;
/** Alpha above which a pixel counts as foreground for the bounds scan. */
const ALPHA_FG = 16;
/** Alpha above which a pixel contributes to the visual centroid. */
const ALPHA_CENTROID = 60;
/** Fraction of the person's top used for the alpha head estimate. */
const HEAD_BAND_FRACTION = 0.3;
/** The cutout must keep at least this much of its area transparent. */
const MIN_TRANSPARENT_RATIO = 0.1;
/** The cutout must carry at least this much solid person. */
const MIN_OPAQUE_RATIO = 0.004;
/** A cutout that is ~opaque across the frame is the photo, not the person. */
const MAX_OPAQUE_RATIO = 0.92;
/** Bounds that span (almost) the whole mask carry no person signal — but ONLY
 * when the mask is also near-solid; a genuine close-up portrait legitimately
 * fills the frame edge-to-edge at ~70% opacity. */
const FULL_FRAME_W = 0.98;
const FULL_FRAME_H = 0.98;
/** Alpha ratio above which a full-frame mask is treated as photo passthrough. */
const NEAR_SOLID_RATIO = 0.85;

/**
 * Scan the finished cutout's alpha channel and compute the true person
 * bounding box, the alpha-weighted visual centroid and a top-band head
 * estimate, plus foreground/background statistics. The bounds come from
 * the MASK, never from the source photo dimensions or the segmentation grid.
 */
export function analyzeCutout(cutout: HTMLCanvasElement): CutoutStats {
  const W = cutout.width;
  const H = cutout.height;
  const ctx = cutout.getContext("2d");
  if (!ctx) throw new Error("canvas-unavailable");
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;
  const total = W * H;

  let minX = W;
  let minY = H;
  let maxX = -1;
  let maxY = -1;
  let opaque = 0;
  let transparent = 0;
  let mid = 0;
  let wSum = 0;
  let cxSum = 0;
  let cySum = 0;

  for (let y = 0; y < H; y++) {
    let o = y * W * 4 + 3;
    for (let x = 0; x < W; x++, o += 4) {
      const a = d[o];
      if (a > ALPHA_OPAQUE) {
        opaque++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      } else if (a === 0) {
        transparent++;
      } else if (a > ALPHA_FG) {
        mid++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      if (a > ALPHA_CENTROID) {
        wSum += a;
        cxSum += a * x;
        cySum += a * y;
      }
    }
  }

  const noPerson = maxX < 0 || total <= 0;
  const visualCenter = noPerson
    ? { x: W / 2, y: H / 2 }
    : { x: cxSum / wSum, y: cySum / wSum };

  if (noPerson) {
    return {
      maskWidth: W,
      maskHeight: H,
      opaqueRatio: 0,
      transparentRatio: total > 0 ? transparent / total : 0,
      midRatio: 0,
      foregroundRatio: 0,
      bounds: { x: 0, y: 0, w: 0, h: 0 },
      visualCenter,
      headCenter: { x: W / 2, y: 0 },
      headWidth: 0,
    };
  }

  // Small margin around the tight person box so hair/limbs are never clipped.
  const m = Math.max(2, Math.min(12, Math.round(Math.min(W, H) * 0.02)));
  const x0 = Math.max(0, minX - m);
  const y0 = Math.max(0, minY - m);
  const x1 = Math.min(W, maxX + 1 + m);
  const y1 = Math.min(H, maxY + 1 + m);

  // Alpha-derived head estimate: the top band of the person's alpha.
  const bandH = Math.max(1, Math.round((y1 - y0) * HEAD_BAND_FRACTION));
  let hSum = 0;
  let hxSum = 0;
  let hySum = 0;
  let hMinX = W;
  let hMaxX = -1;
  for (let y = y0; y < Math.min(y1, y0 + bandH); y++) {
    let o = y * W * 4 + 3;
    for (let x = 0; x < W; x++, o += 4) {
      const a = d[o];
      if (a > ALPHA_CENTROID) {
        hSum += a;
        hxSum += a * x;
        hySum += a * y;
        if (x < hMinX) hMinX = x;
        if (x > hMaxX) hMaxX = x;
      }
    }
  }
  const headCenter =
    hSum > 0
      ? { x: hxSum / hSum, y: hySum / hSum }
      : { x: (x0 + x1) / 2, y: y0 };

  return {
    maskWidth: W,
    maskHeight: H,
    opaqueRatio: opaque / total,
    transparentRatio: transparent / total,
    midRatio: mid / total,
    foregroundRatio: (opaque + mid) / total,
    bounds: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 },
    visualCenter,
    headCenter,
    headWidth: hMaxX >= hMinX ? hMaxX - hMinX + 1 : 0,
  };
}

/**
 * Validate the cutout before it is ever allowed to render. A "cutout" that is
 * really the original photo (alpha 255 everywhere / no transparency / near-solid
 * full-frame alpha) must be rejected so the caller falls back to the photo path.
 *
 * A GENUINE imgly cutout always carries true transparency (the silhouette fills
 * ~40-75% of the frame), so a close-up portrait that legitimately spans the
 * whole frame edge-to-edge is accepted — only a full-frame mask that is ALSO
 * near-solid is treated as "no person signal" (photo passthrough / model box).
 */
export function isUsablePersonCutout(stats: CutoutStats): boolean {
  if (stats.opaqueRatio < MIN_OPAQUE_RATIO) return false;
  if (stats.transparentRatio < MIN_TRANSPARENT_RATIO) return false;
  if (stats.opaqueRatio > MAX_OPAQUE_RATIO) return false;
  const bw = stats.bounds.w / stats.maskWidth;
  const bh = stats.bounds.h / stats.maskHeight;
  if (bw > FULL_FRAME_W && bh > FULL_FRAME_H && stats.opaqueRatio > NEAR_SOLID_RATIO) {
    return false;
  }
  // Structural mask-quality gate: a bad segmentation must never become a
  // cutout, even when the face detector "approves" the photo.
  if (stats.maskQuality && !stats.maskQuality.valid) return false;
  return true;
}

/**
 * Human-readable reason a cutout failed structural validation (the ?debugPerson
 * panel + rejection log). Kept in lockstep with `isUsablePersonCutout`.
 */
function cutoutInvalidReason(stats: CutoutStats): string {
  if (stats.opaqueRatio < MIN_OPAQUE_RATIO) {
    return "cutout contains no solid person (background removal emptied the frame)";
  }
  if (stats.transparentRatio < MIN_TRANSPARENT_RATIO) {
    return "cutout has no true transparency (background was kept, not removed)";
  }
  if (stats.opaqueRatio > MAX_OPAQUE_RATIO) {
    return "cutout is ~fully opaque (the original photo was kept, not a person)";
  }
  const bw = stats.bounds.w / stats.maskWidth;
  const bh = stats.bounds.h / stats.maskHeight;
  if (bw > FULL_FRAME_W && bh > FULL_FRAME_H && stats.opaqueRatio > NEAR_SOLID_RATIO) {
    return "alpha bounds span the full frame with ~solid fill (no person signal)";
  }
  if (stats.maskQuality && !stats.maskQuality.valid && stats.maskQuality.reasons.length) {
    return stats.maskQuality.reasons.join(" | ");
  }
  return "invalid person cutout";
}

/**
 * Structural quality score 0..1 for the debug readout. Prefers the deterministic
 * mask-quality assessment (same validator as the fixture tests); falls back to
 * the light alpha heuristic when no structural metrics were computed.
 */
function imglyQualityScore(stats: CutoutStats): number {
  if (stats.maskQuality) return stats.maskQuality.quality;
  const transparency = Math.min(1, stats.transparentRatio / 0.3);
  const opacity = Math.min(1, stats.opaqueRatio / 0.3);
  const bw = stats.bounds.w / Math.max(1, stats.maskWidth);
  const bh = stats.bounds.h / Math.max(1, stats.maskHeight);
  const span = Math.min(1, (bw * bh) / 0.5);
  const q = 0.7 * Math.min(transparency, opacity) + 0.3 * span;
  return Math.round(Math.min(1, q) * 1000) / 1000;
}

/**
 * Greyscale ALPHA visualization of the cutout for the ?debugPerson "mask"
 * panel — each pixel's brightness = the cutout's alpha (person signal).
 */
function cutoutAlphaMaskCanvas(cutout: HTMLCanvasElement): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = cutout.width;
  c.height = cutout.height;
  const ctx = c.getContext("2d");
  if (!ctx) return c;
  const img = ctx.createImageData(cutout.width, cutout.height);
  const srcCtx = cutout.getContext("2d");
  const src = srcCtx
    ? srcCtx.getImageData(0, 0, cutout.width, cutout.height).data
    : new Uint8ClampedArray(cutout.width * cutout.height * 4);
  const d = img.data;
  for (let i = 0; i < cutout.width * cutout.height; i++) {
    const a = src[i * 4 + 3];
    d[i * 4] = a;
    d[i * 4 + 1] = a;
    d[i * 4 + 2] = a;
    d[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/**
 * Re-classify a flat-bottom slab (desk/table/floor merged into the person by
 * the model) by colour, in place on the cutout canvas. Returns the (possibly
 * unchanged) cutout. The source canvas must be the analysis canvas at exactly
 * cutout resolution so mask and colour data align pixel-for-pixel.
 */
function refineCutoutSlab(
  cutout: HTMLCanvasElement,
  source: HTMLCanvasElement
): HTMLCanvasElement {
  const W = cutout.width;
  const H = cutout.height;
  if (W !== source.width || H !== source.height) return cutout;
  const ctx = cutout.getContext("2d");
  const srcCtx = source.getContext("2d");
  if (!ctx || !srcCtx) return cutout;

  const img = ctx.getImageData(0, 0, W, H);
  const src = srcCtx.getImageData(0, 0, W, H);
  const mask = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) mask[i] = img.data[i * 4 + 3] / 255;

  const { data: refined, info } = refineMaskSlab(mask, src.data, W, H);
  if (!info) return cutout;

  let changed = 0;
  for (let i = 0; i < W * H; i++) {
    const a = Math.min(255, Math.round(refined[i] * 255));
    if (a !== img.data[i * 4 + 3]) {
      img.data[i * 4 + 3] = a;
      changed++;
    }
  }
  ctx.putImageData(img, 0, 0);
  diag("STAMP PERSON SLAB REFINED", {
    slabStart: info.slabStart,
    slabEnd: info.slabEnd,
    slabPixels: info.slabPixels,
    keptPixels: info.keptPixels,
    changedPixels: changed,
  });
  return cutout;
}

/** Smart-crop analysis derived from the ACTUAL cutout alpha bounds. */
function analysisFromCutout(stats: CutoutStats): SubjectAnalysis {
  const W = stats.maskWidth || 1;
  const H = stats.maskHeight || 1;
  const b = stats.bounds;
  const box = {
    x: b.x / W,
    y: b.y / H,
    w: b.w / W,
    h: b.h / H,
  };
  const head = stats.headCenter;
  return {
    method: "segmentation",
    subjects: [box],
    combined: box,
    headAnchor: { x: head.x / W, y: head.y / H },
    confidence: 1,
  };
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

/**
 * Map a normalized (0..1) face box to cutout pixel coordinates. Face detection
 * and the cutout share the analysis canvas dimensions, so this is a direct
 * scale.
 */
function faceBoxToMask(
  f: { x: number; y: number; w: number; h: number },
  maskWidth: number,
  maskHeight: number
): StampPersonRect {
  return {
    x: f.x * maskWidth,
    y: f.y * maskHeight,
    w: f.w * maskWidth,
    h: f.h * maskHeight,
  };
}

/** Transparent canvas trim region (5–10 px around the detected person). */
const TRIM_MARGIN_MIN = 5;
const TRIM_MARGIN_MAX = 10;

/**
 * Crop the transparent cutout tightly around the detected alpha bounds with a
 * small transparent margin. Everything downstream then works on the person
 * asset instead of the full source frame, so a low subject-fill photo no longer
 * shrinks the person, and the visual-centre/head anchors ignore the dead space.
 *
 * Returns the trimmed canvas plus the origin of the crop in full-frame mask px
 * (needed to remap face/head/pose anchors into trimmed coordinates).
 */
function trimCutout(
  cutout: HTMLCanvasElement,
  detected: StampPersonRect
): { canvas: HTMLCanvasElement; originX: number; originY: number } {
  const margin = Math.max(
    TRIM_MARGIN_MIN,
    Math.min(TRIM_MARGIN_MAX, Math.round(Math.min(detected.w, detected.h) * 0.01))
  );
  const x0 = Math.max(0, Math.round(detected.x) - margin);
  const y0 = Math.max(0, Math.round(detected.y) - margin);
  const x1 = Math.min(cutout.width, Math.round(detected.x + detected.w) + margin);
  const y1 = Math.min(cutout.height, Math.round(detected.y + detected.h) + margin);
  const w = x1 - x0;
  const h = y1 - y0;
  if (w < 4 || h < 4) return { canvas: cutout, originX: 0, originY: 0 };
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return { canvas: cutout, originX: 0, originY: 0 };
  ctx.drawImage(cutout, x0, y0, w, h, 0, 0, w, h);
  return { canvas, originX: x0, originY: y0 };
}

/**
 * Remap pose landmarks (normalized to the full analysis canvas) into the
 * trimmed cutout's normalized space. Pixel measurements (eyePx/shoulderPx) are
 * 1:1 pixels and are NOT affected by the crop, so they are left untouched.
 */
function remapPose(
  pose: PoseGeometry | null,
  originX: number,
  originY: number,
  oldW: number,
  oldH: number,
  newW: number,
  newH: number
): PoseGeometry | null {
  if (!pose) return null;
  const map = (p: { x: number; y: number; visibility?: number }): PoseLandmark => ({
    x: (p.x * oldW - originX) / newW,
    y: (p.y * oldH - originY) / newH,
    visibility: p.visibility,
  });
  const l = pose.landmarks;
  return {
    ...pose,
    landmarks: {
      nose: map(l.nose),
      leftShoulder: map(l.leftShoulder),
      rightShoulder: map(l.rightShoulder),
      leftElbow: l.leftElbow ? map(l.leftElbow) : null,
      rightElbow: l.rightElbow ? map(l.rightElbow) : null,
      leftWrist: l.leftWrist ? map(l.leftWrist) : null,
      rightWrist: l.rightWrist ? map(l.rightWrist) : null,
      leftHip: map(l.leftHip),
      rightHip: map(l.rightHip),
    },
  };
}

/**
 * Run the deterministic STRUCTURAL mask-quality validator on the imgly alpha
 * cutout: binarize the alpha (alpha >= 128 = person) and feed it to the SAME
 * `computeMaskMetrics` + `assessMaskQuality` that gates the pipeline and runs
 * the mask-quality fixture tests. A SOLID near-full-width flat-bottom slab
 * (wall + floor merged into the subject) is rejected here; a shaped close-up
 * person silhouette that fills the frame passes.
 */
function assessCutoutStructure(
  cutout: HTMLCanvasElement,
  faceBox: StampPersonRect | null
): { metrics: MaskQualityMetrics; assessment: MaskQualityAssessment } {
  const W = cutout.width;
  const H = cutout.height;
  const ctx = cutout.getContext("2d");
  const img = ctx ? ctx.getImageData(0, 0, W, H) : null;
  const d = img?.data ?? new Uint8ClampedArray(W * H * 4);
  const data = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    data[i] = d[i * 4 + 3] / 255;
  }
  const metrics = computeMaskMetrics(data, W, H, faceBox ? { faceBox } : {});
  const assessment = assessMaskQuality(metrics);
  return { metrics, assessment };
}

/**
 * The stamp analysis + cutout entry point. Extracts the transparent person
 * cutout from the source with the self-hosted imgly isnet model, then derives
 * the smart-crop analysis from the ACTUAL cutout alpha bounds (the visible
 * silhouette, never the source rectangle).
 *
 * On success the returned person state carries a validated transparent cutout
 * with alpha-derived bounds, a geometry readout (visual centre, head/face
 * anchor) and a head-anchored auto-fit. When background removal is unavailable
 * OR the cutout fails validation (full-frame, no transparency), it falls back
 * to face detection with no cutout — the existing smart-crop photo pipeline.
 */
export async function prepareStampPerson(
  source: DrawSource,
  opts: PrepareStampPersonOptions = {}
): Promise<StampPersonPrepared> {
  const canvas = makeAnalysisCanvas(source);
  diag("[STAMP-PERSON] prepare start", {
    sourceW: source.width,
    sourceH: source.height,
    canvasW: canvas.width,
    canvasH: canvas.height,
    debug: !!opts.debug,
  });

  // Warm the imgly model (download + ONNX session) while the vision tasks run —
  // the model fetch is the long pole and both are memoized for the session.
  const warm = preloadStampPersonModel();

  // Face detection + pose detection run FIRST so the fallback paths below can
  // reuse them. The face only refines the horizontal anchor and confirms the
  // subject is a person; pose locks the scale to the shoulder span. Neither can
  // ever "approve" a corrupt cutout.
  const [faces, pose] = await Promise.all([
    detectFaces(canvas),
    detectPose(canvas),
  ]);

  // 1) Transparent cutout from the self-hosted imgly model.
  const cutoutRaw = await removeStampPersonBackground(canvas);
  await warm;
  if (!cutoutRaw) {
    const reason =
      lastImglyFailureReason() ?? "person background removal unavailable";
    diag("STAMP PERSON: no cutout — falling back to faces/smart crop", { reason });
    const rejection: StampPersonRejection = {
      cutoutValid: false,
      maskQuality: 0,
      invalidReason: reason,
      maskWidth: canvas.width,
      maskHeight: canvas.height,
      metrics: emptyMaskQualityMetrics(canvas.width, canvas.height),
    };
    diag("[STAMP-PERSON] prepare result", {
      mode: "photo",
      valid: false,
      reason,
      alphaBounds: null,
      maskQuality: 0,
    });
    return { analysis: faces, person: null, rejection };
  }

  // 1b) STRUCTURAL alpha cleanup — remove the bed/desk/floor slab the isnet
  // model merged into the person. Colour-only re-classification (below) fails
  // when the surface shares the person's palette (real-portrait: pink/white
  // bedding ≈ clothing), so the slab is cut STRUCTURALLY from the alpha: a
  // person-envelope + bottom-anchored solid-band detector removes the surface
  // and flares, and small disconnected specks are dropped. The person's own
  // pixels (soft edges, hair, hands) are untouched. No-op for clean cutouts.
  const { canvas: cutout, info: cleanupInfo } = cleanPersonAlpha(cutoutRaw);
  diag("STAMP PERSON CUTOUT CLEANED", {
    rawBounds: cleanupInfo.rawBounds,
    cleanBounds: cleanupInfo.cleanBounds,
    slabCutFromY: cleanupInfo.slabCutFromY,
    flareTrimmedRows: cleanupInfo.flareTrimmedRows,
    blobsRemoved: cleanupInfo.blobsRemoved,
    changedPixels: cleanupInfo.changedPixels,
    envelope: cleanupInfo.envelope,
  });

  // 1c) Flat-bottom slab refinement (desk/table/floor merged into the person
  // by the model) — re-classifies any REMAINING slab by colour, exactly like
  // the old segmentation pipeline, so the cutout ends where the subject ends.
  refineCutoutSlab(cutout, canvas);

  // 2) Alpha analysis of the ACTUAL cutout (single source of truth).
  const stats = analyzeCutout(cutout);

  // 2a) STRUCTURAL gate — the imgly isnet model is a general foreground
  // segmenter, so a wall + floor can come back as a SOLID near-full-width
  // flat-bottom slab. Run the SAME deterministic mask-quality validator as the
  // fixture tests on the alpha-derived binary mask; the face cross-check can
  // only add a rejection (the cutout must cover the head), never approve a
  // slab. `isUsablePersonCutout` below rejects when invalid. A shaped close-up
  // that fills the frame (low boundsFillRatio) passes as a person.
  let faceBoxFull: StampPersonRect | null = null;
  if (faces && faces.subjects.length === 1) {
    faceBoxFull = faceBoxToMask(faces.subjects[0], stats.maskWidth, stats.maskHeight);
  }
  const structure = assessCutoutStructure(cutout, faceBoxFull);
  stats.maskQuality = structure.assessment;
  stats.metrics = structure.metrics;
  diag("STAMP PERSON STRUCTURE", {
    maskQuality: structure.assessment.quality,
    valid: structure.assessment.valid,
    reasons: structure.assessment.reasons,
    metrics: {
      widthFrac: round3(structure.metrics.foregroundWidthRatio),
      heightFrac: round3(structure.metrics.foregroundHeightRatio),
      fill: round3(structure.metrics.boundsFillRatio),
      flatBottom: round3(structure.metrics.flatBottomRatio),
      bottomEdge: round3(structure.metrics.bottomEdgeOccupancy),
      bottomBand: round3(structure.metrics.bottomBandOccupancy),
      leftEdge: round3(structure.metrics.leftEdgeOccupancy),
      rightEdge: round3(structure.metrics.rightEdgeOccupancy),
      edgeTouch: round3(structure.metrics.edgeTouchRatio),
      largestCC: round3(structure.metrics.largestConnectedComponentRatio),
    },
  });

  // 3) Structural validation — a corrupt cutout must never reach the editor.
  if (!isUsablePersonCutout(stats)) {
    const invalidReason = cutoutInvalidReason(stats);
    diag("STAMP PERSON CUTOUT REJECTED — structural alpha validation failed", {
      maskWidth: stats.maskWidth,
      maskHeight: stats.maskHeight,
      cutoutValid: false,
      maskQuality: imglyQualityScore(stats),
      invalidReason,
      bounds: stats.bounds,
    });
    const rejection: StampPersonRejection = {
      cutoutValid: false,
      maskQuality: imglyQualityScore(stats),
      invalidReason,
      maskWidth: stats.maskWidth,
      maskHeight: stats.maskHeight,
      metrics: stats.metrics ?? emptyMaskQualityMetrics(stats.maskWidth, stats.maskHeight),
    };
    if (opts.debug) {
      rejection.cutoutDataUrl = cutout.toDataURL("image/png");
      rejection.maskDataUrl = cutoutAlphaMaskCanvas(cutout).toDataURL("image/png");
      rejection.rawCutoutDataUrl = cutoutRaw.toDataURL("image/png");
      rejection.rawMaskDataUrl = cutoutAlphaMaskCanvas(cutoutRaw).toDataURL("image/png");
      rejection.cleanup = {
        rawBounds: cleanupInfo.rawBounds,
        cleanBounds: cleanupInfo.cleanBounds,
        slabCutFromY: cleanupInfo.slabCutFromY,
        flareTrimmedRows: cleanupInfo.flareTrimmedRows,
        blobsRemoved: cleanupInfo.blobsRemoved,
        changedPixels: cleanupInfo.changedPixels,
        envelope: cleanupInfo.envelope,
      };
    }
    diag("[STAMP-PERSON] prepare result", {
      mode: "photo",
      valid: false,
      reason: invalidReason,
      alphaBounds: stats.bounds,
      maskQuality: rejection.maskQuality,
    });
    diagStampRuntime({
      source,
      stats,
      face: null,
      pose,
      cutoutValid: false,
      invalidReason,
    });
    return { analysis: faces, person: null, rejection };
  }

  // 2b) PERSON gate: the imgly isnet model is a general foreground/background
  // segmenter, NOT a person segmenter — it will happily "cut out" a landscape
  // or object. The only trustworthy person signal is a detected face, so a
  // valid-looking cutout without one still falls back to the photo window.
  if (!faces || faces.subjects.length === 0) {
    const invalidReason = "no face detected — cutout is foreground, not a person";
    diag("STAMP PERSON CUTOUT REJECTED — no face detected (not a person)", {
      maskWidth: stats.maskWidth,
      maskHeight: stats.maskHeight,
      maskQuality: imglyQualityScore(stats),
      invalidReason,
    });
    const rejection: StampPersonRejection = {
      cutoutValid: false,
      maskQuality: imglyQualityScore(stats),
      invalidReason,
      maskWidth: stats.maskWidth,
      maskHeight: stats.maskHeight,
      metrics: stats.metrics ?? emptyMaskQualityMetrics(stats.maskWidth, stats.maskHeight),
    };
    if (opts.debug) {
      rejection.cutoutDataUrl = cutout.toDataURL("image/png");
      rejection.maskDataUrl = cutoutAlphaMaskCanvas(cutout).toDataURL("image/png");
      rejection.rawCutoutDataUrl = cutoutRaw.toDataURL("image/png");
      rejection.rawMaskDataUrl = cutoutAlphaMaskCanvas(cutoutRaw).toDataURL("image/png");
      rejection.cleanup = {
        rawBounds: cleanupInfo.rawBounds,
        cleanBounds: cleanupInfo.cleanBounds,
        slabCutFromY: cleanupInfo.slabCutFromY,
        flareTrimmedRows: cleanupInfo.flareTrimmedRows,
        blobsRemoved: cleanupInfo.blobsRemoved,
        changedPixels: cleanupInfo.changedPixels,
        envelope: cleanupInfo.envelope,
      };
    }
    diag("[STAMP-PERSON] prepare result", {
      mode: "photo",
      valid: false,
      reason: invalidReason,
      alphaBounds: stats.bounds,
      maskQuality: rejection.maskQuality,
    });
    diagStampRuntime({
      source,
      stats,
      face: null,
      pose,
      cutoutValid: false,
      invalidReason,
    });
    return { analysis: faces, person: null, rejection };
  }

  const detectedBounds = stats.bounds;
  diag("STAMP PERSON CUTOUT VALIDATED", {
    maskWidth: stats.maskWidth,
    maskHeight: stats.maskHeight,
    detectedBounds,
    cutoutValid: true,
    maskQuality: imglyQualityScore(stats),
    visualCenter: {
      x: round3(stats.visualCenter.x),
      y: round3(stats.visualCenter.y),
    },
    opaqueRatio: round3(stats.opaqueRatio),
    transparentRatio: round3(stats.transparentRatio),
    midRatio: round3(stats.midRatio),
    foregroundRatio: round3(stats.foregroundRatio),
  });
  diag("STAMP PERSON DETECTED (px from alpha)", detectedBounds);

  // ---- Trim the cutout tightly around the detected person (alpha bounds + a
  // 5-10 px transparent margin). All downstream geometry is remapped into the
  // trimmed cutout's coordinates so the composition anchors to the person
  // ASSET, never to the full source frame (a small person in a big frame no
  // longer renders tiny, and the visual-centre/head anchors ignore dead space).
  const trim = trimCutout(cutout, detectedBounds);
  const trimmedCutout = trim.canvas;
  const trimOrigin = { x: trim.originX, y: trim.originY };
  const tStats = analyzeCutout(trimmedCutout);
  const bounds = tStats.bounds;
  diag("STAMP PERSON CUTOUT TRIMMED", {
    detectedBounds,
    trimmed: { width: trimmedCutout.width, height: trimmedCutout.height },
    margin: {
      x: Math.round(detectedBounds.x - trimOrigin.x),
      y: Math.round(detectedBounds.y - trimOrigin.y),
    },
  });

  // The face (if any) refines the horizontal anchor. The face's Y is NOT
  // trusted (boxes can reach below the neck), so `head` stays the alpha-derived
  // head centre — the face only nudges the horizontal anchor in autoFit.
  let face: StampPersonRect | null = null;
  let personCount = 1;
  if (faces) {
    personCount = Math.max(1, faces.subjects.length);
    if (faces.subjects.length === 1) {
      const f = faceBoxToMask(faces.subjects[0], stats.maskWidth, stats.maskHeight);
      face = { x: f.x - trimOrigin.x, y: f.y - trimOrigin.y, w: f.w, h: f.h };
    }
  }
  const head = tStats.headCenter;

  const geometry: StampPersonGeometry = {
    maskWidth: trimmedCutout.width,
    maskHeight: trimmedCutout.height,
    bounds,
    detectedBounds,
    trimOrigin,
    personCount,
    visualCenter: tStats.visualCenter,
    face,
    head,
    headWidth: face ? face.w : tStats.headWidth,
    pose: remapPose(
      pose,
      trimOrigin.x,
      trimOrigin.y,
      stats.maskWidth,
      stats.maskHeight,
      trimmedCutout.width,
      trimmedCutout.height
    ),
  };

  diag("STAMP PERSON GEOMETRY", {
    personCount: geometry.personCount,
    detectedBounds,
    face: face
      ? { x: Math.round(face.x), y: Math.round(face.y), w: Math.round(face.w), h: Math.round(face.h) }
      : null,
    head: { x: Math.round(head.x), y: Math.round(head.y) },
    visualCenter: {
      x: Math.round(tStats.visualCenter.x),
      y: Math.round(tStats.visualCenter.y),
    },
    headWidth: Math.round(geometry.headWidth),
    pose: pose
      ? {
          reliable: pose.reliable,
          shoulderPx: Math.round(pose.shoulderPx),
          eyePx: isFinite(pose.eyePx) ? Math.round(pose.eyePx) : null,
          eyesReliable: pose.eyesReliable,
          armsDown: pose.armsDown,
          armsCrossed: pose.armsCrossed,
          reason: pose.reason ?? null,
        }
      : null,
  });

  const fitReport = autoFitStampPerson(bounds, geometry);
  const analysis = analysisFromCutout(stats);

  const debug: StampPersonDebug | undefined = opts.debug
    ? {
        maskWidth: trimmedCutout.width,
        maskHeight: trimmedCutout.height,
        opaqueRatio: tStats.opaqueRatio,
        transparentRatio: tStats.transparentRatio,
        midRatio: tStats.midRatio,
        foregroundRatio: tStats.foregroundRatio,
        cutoutValid: true,
        maskQuality: imglyQualityScore(stats),
        invalidReason: "valid",
        cutoutDataUrl: trimmedCutout.toDataURL("image/png"),
        maskDataUrl: cutoutAlphaMaskCanvas(trimmedCutout).toDataURL("image/png"),
        rawCutoutDataUrl: cutoutRaw.toDataURL("image/png"),
        rawMaskDataUrl: cutoutAlphaMaskCanvas(cutoutRaw).toDataURL("image/png"),
        cleanup: {
          rawBounds: cleanupInfo.rawBounds,
          cleanBounds: cleanupInfo.cleanBounds,
          slabCutFromY: cleanupInfo.slabCutFromY,
          flareTrimmedRows: cleanupInfo.flareTrimmedRows,
          blobsRemoved: cleanupInfo.blobsRemoved,
          changedPixels: cleanupInfo.changedPixels,
          envelope: cleanupInfo.envelope,
        },
      }
    : undefined;

  const person: StampPersonState = {
    cutout: trimmedCutout,
    bounds,
    geometry,
    fit: fitReport.rect,
    fitReport,
    transform: identityPersonTransform(),
    debug,
  };
  diag("[STAMP-PERSON] prepare result", {
    mode: "person",
    valid: true,
    reason: "valid",
    detectedBounds,
    trimmedCutout: { width: trimmedCutout.width, height: trimmedCutout.height },
    maskQuality: debug?.maskQuality ?? 1,
  });
  diagStampRuntime({ source, stats, face, pose, cutoutValid: true });
  return { analysis, person };
}

/**
 * The [STAMP-RUNTIME] report — one consolidated block per uploaded stamp photo
 * so the full pipeline (source -> removal -> alpha -> face -> pose -> mode) is
 * verifiable at a glance, including the exact reason a cutout was rejected.
 */
function diagStampRuntime(r: {
  source: DrawSource;
  stats: CutoutStats;
  face: StampPersonRect | null;
  pose: PoseGeometry | null;
  cutoutValid: boolean;
  invalidReason?: string;
}): void {
  diag("[STAMP-RUNTIME]", {
    source: { width: r.source.width, height: r.source.height },
    removal: {
      model: STAMP_IMGLAY_CONFIG.model,
      publicPath: STAMP_IMGLAY_CONFIG.publicPath,
      device: STAMP_IMGLAY_CONFIG.device,
    },
    cutout: {
      exists: r.cutoutValid,
      width: r.stats.maskWidth,
      height: r.stats.maskHeight,
      alphaBounds: r.stats.bounds,
      opaqueRatio: round3(r.stats.opaqueRatio),
      transparentRatio: round3(r.stats.transparentRatio),
      midRatio: round3(r.stats.midRatio),
      foregroundRatio: round3(r.stats.foregroundRatio),
      quality: round3(imglyQualityScore(r.stats)),
      valid: r.cutoutValid,
      invalidReason: r.cutoutValid
        ? "valid"
        : (r.invalidReason ?? "invalid person cutout"),
    },
    face: r.face
      ? { detected: true, bounds: r.face, confidence: null }
      : { detected: false, bounds: null, confidence: null },
    pose: r.pose
      ? {
          detected: true,
          reliable: r.pose.reliable,
          shoulderPx: Math.round(r.pose.shoulderPx),
          eyePx: isFinite(r.pose.eyePx) ? Math.round(r.pose.eyePx) : null,
          eyesReliable: r.pose.eyesReliable,
          armsDown: r.pose.armsDown,
          armsCrossed: r.pose.armsCrossed,
          reason: r.pose.reason ?? null,
        }
      : {
          detected: false,
          reliable: false,
          shoulderPx: null,
          eyePx: null,
          eyesReliable: false,
          armsDown: false,
          armsCrossed: false,
          reason: null,
        },
    renderMode: r.cutoutValid ? "PERSON" : "PHOTO",
  });
}

/**
 * Full developer report of the current person composition. Used by the
 * ?debugPerson=true readout AND the tuning overlay so the numbers on screen
 * always match what the renderer draws.
 */
export interface StampPersonReport {
  /** Original source dimensions (display only — never used for placement). */
  source: { width: number; height: number } | null;
  /** Transparent cutout canvas dimensions (the TRIMMED cutout). */
  cutout: { width: number; height: number };
  /** True alpha bounds of the visible person (mask px). After trimming this
   *  is `{0,0,cutout.width,cutout.height}`. */
  alphaBounds: { x: number; y: number; width: number; height: number };
  /** Detected person rect in the FULL frame (pre-trim, mask px). */
  detectedBounds: { x: number; y: number; width: number; height: number };
  /** Visible person size (the alpha bounds). */
  personVisible: { width: number; height: number };
  /** Detected face rect in mask px (single person) or null. */
  face: { x: number; y: number; width: number; height: number } | null;
  /** Pose shoulder measurement in mask px (when detected). */
  pose: {
    detected: boolean;
    reliable: boolean;
    shoulderPx: number | null;
    eyePx: number | null;
    eyesReliable: boolean;
    armsDown: boolean;
    armsCrossed: boolean;
    reason: string | null;
  };
  /** Which measurement drove the auto-fit scale, and which constraint bound it. */
  scaleDriver: { kind: "eye" | "shoulder" | "width"; px: number; target: number };
  boundBy: "eye" | "pose" | "width" | "header" | "band" | "none";
  /** Current rendered rect + scale. */
  final: {
    scale: number;
    transformScale: number;
    x: number;
    y: number;
    width: number;
    height: number;
  };
  /** Stamp render canvas. */
  stamp: { width: number; height: number };
  /** Current head / person centre / bottom / badge top (render px). */
  target: {
    headCenter: { x: number; y: number };
    personCenter: { x: number; y: number };
    personBottom: number;
    badgeTop: number;
    headerBottom: number;
  };
  /** Visual centre in render px (tuning overlay). */
  visualRender: { x: number; y: number };
  /** Hard exclusion zones (render px). */
  badgeRect: { x: number; y: number; width: number; height: number };
  headerRect: { x: number; y: number; width: number; height: number };
  /** Clearances (render px). */
  distances: { toBadge: number; toHeader: number };
  /** Person count / group mode. */
  personCount: number;
  group: boolean;
  /** The named composition constants in effect. */
  composition: {
    slot: { x: number; y: number; w: number; h: number; right: number; bottom: number };
    slotBottom: number;
    centerX: number;
    headTargetY: number;
    headerBottom: number;
    headerClearance: number;
    badgeTop: number;
    badgeGap: number;
    sceneBandTop: number;
    canvasBottom: number;
    leftLimit: number;
    rightLimit: number;
    targetShoulderWidth: number;
    targetWidth: number;
    minWidthFrac: number;
    maxWidthFrac: number;
    compositionScale: number;
  };
}

/**
 * Build the developer report for the CURRENT person state (reflects live
 * drag/zoom). `source` is the original image dims — informational only.
 */
export function computeStampPersonReport(
  state: StampPersonState,
  source: { width: number; height: number } | null = null
): StampPersonReport {
  const comp = STAMP_PERSON_COMPOSITION;
  const rect = computeStampPersonRect(state);
  const scale = rect.w / state.bounds.w;
  const headRender = {
    x: rect.x + (state.geometry.head.x - state.bounds.x) * scale,
    y: rect.y + (state.geometry.head.y - state.bounds.y) * scale,
  };
  const visualRender = {
    x: rect.x + (state.geometry.visualCenter.x - state.bounds.x) * scale,
    y: rect.y + (state.geometry.visualCenter.y - state.bounds.y) * scale,
  };
  return {
    source,
    cutout: { width: state.bounds.w, height: state.bounds.h },
    alphaBounds: {
      x: state.bounds.x,
      y: state.bounds.y,
      width: state.bounds.w,
      height: state.bounds.h,
    },
    detectedBounds: {
      x: state.geometry.detectedBounds.x,
      y: state.geometry.detectedBounds.y,
      width: state.geometry.detectedBounds.w,
      height: state.geometry.detectedBounds.h,
    },
    personVisible: { width: state.bounds.w, height: state.bounds.h },
    face: state.geometry.face
      ? {
          x: state.geometry.face.x,
          y: state.geometry.face.y,
          width: state.geometry.face.w,
          height: state.geometry.face.h,
        }
      : null,
    pose: state.geometry.pose
      ? {
          detected: true,
          reliable: state.geometry.pose.reliable,
          shoulderPx: Math.round(state.geometry.pose.shoulderPx),
          eyePx: isFinite(state.geometry.pose.eyePx)
            ? Math.round(state.geometry.pose.eyePx)
            : null,
          eyesReliable: state.geometry.pose.eyesReliable,
          armsDown: state.geometry.pose.armsDown,
          armsCrossed: state.geometry.pose.armsCrossed,
          reason: state.geometry.pose.reason ?? null,
        }
      : {
          detected: false,
          reliable: false,
          shoulderPx: null,
          eyePx: null,
          eyesReliable: false,
          armsDown: false,
          armsCrossed: false,
          reason: null,
        },
    scaleDriver: {
      kind: state.fitReport?.scaleDriver.kind ?? "width",
      px: Math.round(state.fitReport?.scaleDriver.px ?? 0),
      target: Math.round(state.fitReport?.scaleDriver.target ?? 0),
    },
    boundBy: state.fitReport?.boundBy ?? "width",
    final: {
      scale,
      transformScale: state.transform.scale,
      x: rect.x,
      y: rect.y,
      width: rect.w,
      height: rect.h,
    },
    stamp: { width: 2000, height: 2000 },
    target: {
      headCenter: {
        x: Math.round(headRender.x),
        y: Math.round(headRender.y),
      },
      personCenter: {
        x: Math.round(rect.x + rect.w / 2),
        y: Math.round(rect.y + rect.h / 2),
      },
      personBottom: Math.round(rect.y + rect.h),
      badgeTop: comp.badgeTop,
      headerBottom: comp.headerBottom,
    },
    badgeRect: {
      x: STAMP_ARTWORK.badgeRect.x,
      y: STAMP_ARTWORK.badgeRect.y,
      width: STAMP_ARTWORK.badgeRect.w,
      height: STAMP_ARTWORK.badgeRect.h,
    },
    headerRect: {
      x: STAMP_ARTWORK.headerRect.x,
      y: STAMP_ARTWORK.headerRect.y,
      width: STAMP_ARTWORK.headerRect.w,
      height: STAMP_ARTWORK.headerRect.h,
    },
    distances: {
      toBadge: Math.round(comp.badgeTop - (rect.y + rect.h)),
      toHeader: Math.round(rect.y - (comp.headerBottom + comp.headerClearance)),
    },
    personCount: state.geometry.personCount,
    group: state.geometry.personCount > 1,
    composition: {
      slot: {
        x: comp.slot.x,
        y: comp.slot.y,
        w: comp.slot.w,
        h: comp.slot.h,
        right: comp.slot.right,
        bottom: comp.slot.bottom,
      },
      slotBottom: comp.slotBottom,
      centerX: comp.centerX,
      headTargetY: comp.headTargetY,
      headerBottom: comp.headerBottom,
      headerClearance: comp.headerClearance,
      badgeTop: comp.badgeTop,
      badgeGap: comp.badgeGap,
      sceneBandTop: comp.sceneBandTop,
      canvasBottom: comp.canvasBottom,
      leftLimit: comp.leftLimit,
      rightLimit: comp.rightLimit,
      targetShoulderWidth: comp.targetShoulderWidth,
      targetWidth: comp.targetWidth,
      minWidthFrac: comp.minWidthFrac,
      maxWidthFrac: comp.maxWidthFrac,
      compositionScale: comp.compositionScale,
    },
    visualRender: {
      x: Math.round(visualRender.x),
      y: Math.round(visualRender.y),
    },
  };
}

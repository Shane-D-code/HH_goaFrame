"use client";

import { ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Mode } from "@/lib/types";
import { DrawSource } from "@/lib/image/resize";
import { SIZE } from "@/lib/constants";
import {
  CropTransformState,
  identityTransform,
  panBySource,
  transformToRect,
  zoomAt,
} from "@/lib/image/cropTransform";
import {
  StampPersonState,
  panStampPerson,
  zoomStampPerson,
  resetStampPersonToFit,
  computeStampPersonRect,
  computeStampPersonReport,
  STAMP_ARTWORK,
  STAMP_PERSON_COMPOSITION,
  STAMP_PERSON_SLOT,
} from "@/lib/image/personCutout";
import { ensureFontsLoaded, CanvasFonts } from "@/lib/renderer/canvas";
import { getCanvasSize, getPhotoWindow } from "@/lib/renderer/photoWindow";
import { ensureStampArtwork } from "@/lib/renderer/stampArtwork";
import {
  BuilderFrameInput,
  drawFrameBaseLayer,
  drawFrameForegroundLayer,
  drawPersonLayer,
  drawSceneBandLayer,
  drawPhotoLayer,
} from "@/lib/renderer/preview";

interface CropEditorProps {
  mode: Mode;
  /** Prepared/normalized source image (null while ML analysis runs). */
  source: DrawSource | null;
  /** Current interactive transform (identity = the smart crop). */
  cropState: CropTransformState | null;
  /** True once `source` and `cropState` are both available. */
  ready: boolean;
  /** True after the user has dragged/zoomed (enables RESET). */
  manualAdjustment?: boolean;
  /** Read-only auto-cropped preview: no drag/zoom, no controls/hint. */
  readOnly?: boolean;
  /** Static card text for the Builder frame layer. */
  builderFrame?: BuilderFrameInput;
  /** STAMP person cutout. When present, drag/zoom manipulate the person. */
  person?: StampPersonState | null;
  /** True after the user has moved/scaled the person (enables RESET). */
  personAdjusted?: boolean;
  /** ?debugPerson=true — draw composition guides + numeric readout. */
  debugPerson?: boolean;
  /** Commits a person reposition/scale from the editor. */
  onPersonChange?: (s: StampPersonState) => void;
  stepLabel?: ReactNode;
  heading?: ReactNode;
  hint?: string;
  /** When false, the editor hides its own step label + heading (host renders them). */
  showHeading?: boolean;
  /** When false, the editor hides its own confirm/back actions (host renders them). */
  showActions?: boolean;
  confirmLabel?: string;
  confirmDisabled?: boolean;
  /** Text shown over the stage while `ready` is false. Default: FRAMING YOUR BUILD… */
  busyLabel?: string;
  onChange: (s: CropTransformState) => void;
  onConfirm?: () => void;
  onBack?: () => void;
  children?: ReactNode;
}

const ZOOM_STEP = 1.25;

function clamp01(v: number): number {
  return Math.min(Math.max(v, 0), 1);
}

/**
 * ?debugPerson=true composition guides, drawn in render (2000×2000) coords on
 * the fit-scaled overlay canvas:
 *   red    = HH GOA wordmark header exclusion zone
 *   yellow = red banner / bottom text band + its top line
 *   orange = the MEASURED person slot (454,494 → 1556,1596, the diamond) +
 *            slot-bottom line
 *   white  = auto-fit "home" rect (dashed)
 *   cyan   = live rect (tracks drag/zoom)
 *   blue   = live head centre (dot) + visual centre (cross)
 *   pink   = head target (1005,700)
 */
function drawPersonDebugLayer(
  ctx: CanvasRenderingContext2D,
  scale: number,
  person: StampPersonState
): void {
  const comp = STAMP_PERSON_COMPOSITION;
  const art = STAMP_ARTWORK;
  const slot = STAMP_PERSON_SLOT;
  const inv = 1 / scale;

  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.save();
  ctx.scale(scale, scale);

  ctx.lineWidth = 2 * inv;
  ctx.strokeStyle = "rgba(255,80,80,0.9)";
  ctx.strokeRect(art.headerRect.x, art.headerRect.y, art.headerRect.w, art.headerRect.h);

  ctx.strokeStyle = "rgba(255,200,40,0.95)";
  ctx.strokeRect(art.badgeRect.x, art.badgeRect.y, art.badgeRect.w, art.badgeRect.h);
  ctx.beginPath();
  ctx.moveTo(0, comp.badgeTop);
  ctx.lineTo(SIZE.stampW, comp.badgeTop);
  ctx.stroke();

  // The measured person slot + its bottom line (the person's composition
  // region and lower boundary — NOT a clip rect).
  ctx.strokeStyle = "rgba(255,140,0,0.95)";
  ctx.setLineDash([10 * inv, 5 * inv]);
  ctx.strokeRect(slot.x, slot.y, slot.w, slot.h);
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(0, slot.bottom);
  ctx.lineTo(SIZE.stampW, slot.bottom);
  ctx.stroke();

  // Head target (1005,700) + slot bottom + badge top labels.
  ctx.font = `${11 * inv}px monospace`;
  ctx.fillStyle = "#FF8C00";
  ctx.fillText(`slot ${slot.x},${slot.y} → ${slot.right},${slot.bottom}`, 8 * inv, slot.bottom - 6 * inv);
  ctx.fillStyle = "#FF3B9C";
  ctx.beginPath();
  ctx.arc(comp.centerX, comp.headTargetY, 6 * inv, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillText(
    `head target (${comp.centerX},${comp.headTargetY})`,
    comp.centerX + 10 * inv,
    comp.headTargetY - 8 * inv
  );
  ctx.fillStyle = "#FFC828";
  ctx.fillText(`badge top ${comp.badgeTop}`, 8 * inv, comp.badgeTop - 4 * inv);

  ctx.strokeStyle = "rgba(60,255,120,0.9)";
  ctx.setLineDash([8 * inv, 6 * inv]);
  ctx.strokeRect(
    comp.leftLimit,
    comp.headerBottom + comp.headerClearance,
    comp.rightLimit - comp.leftLimit,
    comp.canvasBottom - comp.headerBottom - comp.headerClearance
  );
  ctx.setLineDash([]);

  ctx.strokeStyle = "rgba(255,255,255,0.85)";
  ctx.setLineDash([6 * inv, 4 * inv]);
  ctx.strokeRect(person.fit.x, person.fit.y, person.fit.w, person.fit.h);
  ctx.setLineDash([]);

  const rect = computeStampPersonRect(person);
  ctx.strokeStyle = "rgba(0,229,255,0.95)";
  ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);

  const s = rect.w / person.bounds.w;
  const head = {
    x: rect.x + (person.geometry.head.x - person.bounds.x) * s,
    y: rect.y + (person.geometry.head.y - person.bounds.y) * s,
  };
  const vis = {
    x: rect.x + (person.geometry.visualCenter.x - person.bounds.x) * s,
    y: rect.y + (person.geometry.visualCenter.y - person.bounds.y) * s,
  };
  ctx.fillStyle = "#3B9CFF";
  ctx.beginPath();
  ctx.arc(head.x, head.y, 5 * inv, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#3B9CFF";
  ctx.lineWidth = 2 * inv;
  ctx.beginPath();
  ctx.moveTo(vis.x - 6 * inv, vis.y);
  ctx.lineTo(vis.x + 6 * inv, vis.y);
  ctx.moveTo(vis.x, vis.y - 6 * inv);
  ctx.lineTo(vis.x, vis.y + 6 * inv);
  ctx.stroke();

  ctx.restore();
}

export default function CropEditor({
  mode,
  source,
  cropState,
  ready,
  manualAdjustment = false,
  readOnly = false,
  builderFrame,
  person = null,
  personAdjusted = false,
  debugPerson = false,
  onPersonChange,
  stepLabel,
  heading,
  hint = "DRAG TO FRAME · PINCH TO ZOOM",
  showHeading = true,
  showActions = true,
  confirmLabel = "THIS LOOKS GOOD →",
  confirmDisabled = false,
  busyLabel = "FRAMING YOUR BUILD…",
  onChange,
  onConfirm,
  onBack,
  children,
}: CropEditorProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const photoRef = useRef<HTMLCanvasElement>(null);
  const baseRef = useRef<HTMLCanvasElement>(null);
  const personRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<HTMLCanvasElement>(null);
  const debugRef = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef<HTMLCanvasElement>(null);

  // STAMP person mode: the user positions the cutout instead of the photo.
  const personMode = mode === "stamp" && !!person && !!onPersonChange;

  const [fonts, setFonts] = useState<CanvasFonts | null>(null);
  const [fit, setFit] = useState<{ scale: number; width: number; height: number } | null>(null);
  // The stamp base layer is the artwork (stamp-artwork.png); wait for it to
  // load before drawing, or the editor would flash a blank frame. The layer
  // effects gate on `artworkReady`, so a failed load must NOT set it — the
  // draw calls would then throw on the missing window geometry.
  const [artworkReady, setArtworkReady] = useState(false);

  // High-frequency gesture state lives in refs; React state is committed only
  // at gesture boundaries so pointermove never triggers app-wide re-renders.
  const liveRef = useRef<CropTransformState | null>(null);
  const personLiveRef = useRef<StampPersonState | null>(null);
  const gestureRef = useRef<{
    pointers: Map<number, { x: number; y: number }>;
    lastDist: number;
  }>({ pointers: new Map(), lastDist: 0 });
  const rafRef = useRef<number | null>(null);
  // Ghost guard: every async redraw (rAF) is stamped with the current input
  // epoch. If any canvas input changes before the frame fires, that draw is
  // stale and must be discarded — painting it would clear and repaint a canvas
  // a newer frame already owns, leaving a stale ghost frame on top.
  const redrawEpochRef = useRef(0);

  useEffect(() => {
    liveRef.current = cropState;
  }, [cropState]);

  useEffect(() => {
    if (person) personLiveRef.current = person;
  }, [person]);

  // Load the self-hosted display + mono fonts once (same faces the PNG uses).
  useEffect(() => {
    let alive = true;
    void ensureFontsLoaded().then((f) => {
      if (alive) setFonts(f);
    });
    return () => {
      alive = false;
    };
  }, []);

  // Stamp mode: load the artwork once (cached by the module) so the base layer
  // can draw the frame behind the photo. Builder mode needs no artwork. A
  // failed load leaves `artworkReady` false (the layers stay blank instead of
  // throwing), so the page can never crash from a missing artwork.
  useEffect(() => {
    if (mode !== "stamp") return;
    let alive = true;
    void ensureStampArtwork()
      .then(() => {
        if (alive) setArtworkReady(true);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [mode]);

  // Fit the preview canvas into the on-screen stage (resolution independent —
  // interaction is mapped back to source coordinates via `fit.scale`).
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    let raf = 0;
    const measure = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (!w || !h) return;
      const { w: cw, h: ch } = getCanvasSize(mode);
      const scale = Math.min(w / cw, h / ch, 1);
      const width = Math.max(1, Math.round(cw * scale));
      const height = Math.max(1, Math.round(ch * scale));
      setFit((prev) =>
        prev && prev.width === width && prev.height === height ? prev : { scale, width, height }
      );
    };
    measure();
    const ro = new ResizeObserver(() => {
      raf = requestAnimationFrame(measure);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [mode]);

  // Any change to the canvas inputs invalidates in-flight rAF redraws: a
  // superseded frame is discarded (see `scheduleRedraw`) instead of painting
  // stale content over a canvas a newer frame already drew.
  useEffect(() => {
    redrawEpochRef.current += 1;
  }, [mode, fit, source, personMode, artworkReady, cropState, person, fonts]);

  // Static frame BASE layer (redrawn only when the artwork/scale/text/person
  // mode changes). In person mode the artwork is drawn whole (no photo window
  // punched out); in photo mode the window is punched for the photo layer.
  useEffect(() => {
    if (!fit || !fonts) return;
    if (mode === "stamp" && !artworkReady) return;
    const bctx = baseRef.current?.getContext("2d");
    if (!bctx) return;
    bctx.clearRect(0, 0, fit.width, fit.height);
    drawFrameBaseLayer(bctx, mode, fit.scale, fonts, builderFrame, { personMode });
  }, [mode, fit, fonts, builderFrame, artworkReady, personMode]);

  // Static foreground layer (everything printed on top of the photo/person).
  useEffect(() => {
    if (!fit || !fonts) return;
    // The stamp foreground's photo frame follows the artwork's mauve window
    // (traced from the artwork), so it must wait for the artwork too.
    if (mode === "stamp" && !artworkReady) return;
    const fctx = frameRef.current?.getContext("2d");
    if (!fctx) return;
    fctx.clearRect(0, 0, fit.width, fit.height);
    drawFrameForegroundLayer(fctx, mode, fit.scale, fonts, personMode);
  }, [mode, fit, fonts, personMode, artworkReady]);

  // Scene band layer: the artwork's lower wave/sand strip drawn OVER the
  // person (STAMP person mode only), so the sea occludes the cutout from the
  // measured slot bottom down — matches the export's layer order. Blank
  // otherwise.
  useEffect(() => {
    if (!fit) return;
    const sctx = sceneRef.current?.getContext("2d");
    if (!sctx) return;
    sctx.clearRect(0, 0, fit.width, fit.height);
    if (personMode && mode === "stamp") {
      if (!artworkReady) return;
      drawSceneBandLayer(sctx, mode, fit.scale);
    }
  }, [mode, fit, personMode, artworkReady]);

  const drawPhoto = useCallback(() => {
    if (!fit || !source || !liveRef.current) return;
    // Stamp photo layer clips to the artwork's mauve window (traced from the
    // artwork), so it must wait for the artwork — like the base layer already
    // does — instead of throwing mid-frame.
    if (mode === "stamp" && !artworkReady) return;
    const pctx = photoRef.current?.getContext("2d");
    if (!pctx) return;
    drawPhotoLayer(pctx, mode, fit.scale, source, liveRef.current);
  }, [mode, fit, source, artworkReady]);

  const drawPerson = useCallback(() => {
    if (!fit || !personLiveRef.current) return;
    const pctx = personRef.current?.getContext("2d");
    if (!pctx) return;
    drawPersonLayer(pctx, fit.scale, personLiveRef.current);
    if (debugPerson) {
      const dctx = debugRef.current?.getContext("2d");
      if (dctx) drawPersonDebugLayer(dctx, fit.scale, personLiveRef.current);
    }
  }, [fit, debugPerson]);

  // Photo layer: in person mode the photo is NEVER rendered (the transparent
  // person cutout replaces it), so the photo canvas stays cleared. In photo
  // mode it redraws whenever the committed crop state changes.
  useEffect(() => {
    if (personMode) {
      const pctx = photoRef.current?.getContext("2d");
      if (pctx && photoRef.current) pctx.clearRect(0, 0, photoRef.current.width, photoRef.current.height);
      return;
    }
    if (cropState) drawPhoto();
  }, [cropState, drawPhoto, personMode]);

  // Person layer: redraw whenever the committed person state changes.
  useEffect(() => {
    if (person) drawPerson();
  }, [person, drawPerson]);

  const redraw = useCallback(() => {
    if (personMode) drawPerson();
    else drawPhoto();
  }, [personMode, drawPhoto, drawPerson]);

  const scheduleRedraw = useCallback(() => {
    if (rafRef.current != null) return;
    const epoch = redrawEpochRef.current;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      if (redrawEpochRef.current !== epoch) return;
      redraw();
    });
  }, [redraw]);

  const commit = useCallback(() => {
    if (personMode) {
      if (personLiveRef.current && person && personLiveRef.current !== person) {
        onPersonChange?.(personLiveRef.current);
      }
    } else if (liveRef.current && cropState && liveRef.current !== cropState) {
      onChange(liveRef.current);
    }
  }, [personMode, person, cropState, onChange, onPersonChange]);

  const windowAnchor = useCallback(
    (clientX: number, clientY: number): { anchorU: number; anchorV: number } => {
      if (!fit) return { anchorU: 0.5, anchorV: 0.5 };
      const win = getPhotoWindow(mode);
      const rect = photoRef.current?.getBoundingClientRect();
      if (!rect) return { anchorU: 0.5, anchorV: 0.5 };
      const wx = rect.left + win.x * fit.scale;
      const wy = rect.top + win.y * fit.scale;
      const ww = win.w * fit.scale;
      const wh = win.h * fit.scale;
      return {
        anchorU: clamp01((clientX - wx) / ww),
        anchorV: clamp01((clientY - wy) / wh),
      };
    },
    [mode, fit]
  );

  // Full-canvas anchor (0..1) used to zoom the person cutout at the cursor.
  const canvasAnchor = useCallback(
    (clientX: number, clientY: number): { anchorU: number; anchorV: number } => {
      if (!fit) return { anchorU: 0.5, anchorV: 0.5 };
      const rect = photoRef.current?.getBoundingClientRect();
      if (!rect) return { anchorU: 0.5, anchorV: 0.5 };
      const cw = getCanvasSize(mode).w * fit.scale;
      const ch = getCanvasSize(mode).h * fit.scale;
      return {
        anchorU: clamp01((clientX - rect.left) / cw),
        anchorV: clamp01((clientY - rect.top) / ch),
      };
    },
    [mode, fit]
  );

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!ready) return;
      if (personMode && !personLiveRef.current) return;
      if (!personMode && !liveRef.current) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      const g = gestureRef.current;
      g.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (g.pointers.size === 2) {
        const [a, b] = [...g.pointers.values()];
        g.lastDist = Math.hypot(a.x - b.x, a.y - b.y);
      }
    },
    [ready, personMode]
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const g = gestureRef.current;
      if (!g.pointers.has(e.pointerId) || !fit) return;
      const prev = g.pointers.get(e.pointerId)!;
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      g.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (g.pointers.size === 1) {
        // One finger / mouse: drag. In person mode this moves the cutout
        // (screen px -> render px via fit.scale). Otherwise it pans the photo
        // (screen px -> source px).
        if (personMode) {
          const cur = personLiveRef.current;
          if (!cur) return;
          personLiveRef.current = {
            ...cur,
            transform: panStampPerson(cur, dx / fit.scale, dy / fit.scale),
          };
        } else {
          const cur = liveRef.current;
          if (!cur) return;
          const rect = transformToRect(cur);
          const k = rect.sw / getPhotoWindow(mode).w; // source px per canvas px
          liveRef.current = {
            ...cur,
            transform: panBySource(
              cur,
              -(dx / fit.scale) * k,
              -(dy / fit.scale) * k
            ),
          };
        }
        scheduleRedraw();
      } else if (g.pointers.size === 2) {
        // Two fingers: pinch zoom around the gesture midpoint.
        const [a, b] = [...g.pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (g.lastDist > 0 && dist > 0) {
          if (personMode) {
            const cur = personLiveRef.current;
            if (!cur) return;
            const { anchorU, anchorV } = canvasAnchor((a.x + b.x) / 2, (a.y + b.y) / 2);
            personLiveRef.current = {
              ...cur,
              transform: zoomStampPerson(cur, dist / g.lastDist, anchorU, anchorV),
            };
          } else {
            const cur = liveRef.current;
            if (!cur) return;
            const { anchorU, anchorV } = windowAnchor((a.x + b.x) / 2, (a.y + b.y) / 2);
            liveRef.current = {
              ...cur,
              transform: zoomAt(cur, dist / g.lastDist, anchorU, anchorV),
            };
          }
        }
        g.lastDist = dist;
        scheduleRedraw();
      }
    },
    [fit, mode, personMode, scheduleRedraw, windowAnchor, canvasAnchor]
  );

  const endGesture = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const g = gestureRef.current;
      g.pointers.delete(e.pointerId);
      if (g.pointers.size < 2) g.lastDist = 0;
      if (g.pointers.size === 0) commit();
    },
    [commit]
  );

  // Wheel zoom (desktop), anchored at the cursor.
  useEffect(() => {
    const el = stageRef.current;
    if (!el || readOnly || !ready || !fit) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.0015);
      if (personMode) {
        const cur = personLiveRef.current;
        if (!cur) return;
        const { anchorU, anchorV } = canvasAnchor(e.clientX, e.clientY);
        personLiveRef.current = {
          ...cur,
          transform: zoomStampPerson(cur, factor, anchorU, anchorV),
        };
      } else {
        const cur = liveRef.current;
        if (!cur) return;
        const { anchorU, anchorV } = windowAnchor(e.clientX, e.clientY);
        liveRef.current = {
          ...cur,
          transform: zoomAt(cur, factor, anchorU, anchorV),
        };
      }
      redraw();
      commit();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [mode, fit, readOnly, ready, redraw, commit, windowAnchor, canvasAnchor, personMode]);

  const applyZoom = useCallback(
    (factor: number) => {
      if (personMode) {
        const cur = personLiveRef.current;
        if (!cur) return;
        personLiveRef.current = {
          ...cur,
          transform: zoomStampPerson(cur, factor, 0.5, 0.5),
        };
      } else {
        const cur = liveRef.current;
        if (!cur) return;
        liveRef.current = {
          ...cur,
          transform: zoomAt(cur, factor, 0.5, 0.5),
        };
      }
      redraw();
      commit();
    },
    [personMode, redraw, commit]
  );

  const reset = useCallback(() => {
    if (personMode) {
      const cur = personLiveRef.current;
      if (!cur) return;
      personLiveRef.current = resetStampPersonToFit(cur);
    } else {
      const cur = liveRef.current;
      if (!cur) return;
      liveRef.current = { ...cur, transform: identityTransform() };
    }
    redraw();
    commit();
  }, [personMode, redraw, commit]);

  const zoomIn = useCallback(() => applyZoom(ZOOM_STEP), [applyZoom]);
  const zoomOut = useCallback(() => applyZoom(1 / ZOOM_STEP), [applyZoom]);

  // ?debugPerson readout — always matches what the overlay + PNG draw.
  const personReport = debugPerson && person
    ? computeStampPersonReport(
        person,
        source ? { width: source.width, height: source.height } : null
      )
    : null;

  return (
    <div className="crop-editor">
      {showHeading && stepLabel && <p className="step-label">{stepLabel}</p>}
      {showHeading && heading && <h2 className="stage-heading">{heading}</h2>}
      {!readOnly && <p className="crop-editor__hint">{hint}</p>}

      <div
        ref={stageRef}
        className={`crop-editor__stage crop-editor__stage--${mode}`}
        style={{ touchAction: "none" }}
        onPointerDown={readOnly ? undefined : onPointerDown}
        onPointerMove={readOnly ? undefined : onPointerMove}
        onPointerUp={readOnly ? undefined : endGesture}
        onPointerCancel={readOnly ? undefined : endGesture}
        onContextMenu={readOnly ? undefined : (e) => e.preventDefault()}
        aria-label={
          readOnly
            ? "Auto-framed photo preview"
            : personMode
              ? "Position your cutout — drag to place, pinch or scroll to scale"
              : "Crop your photo — drag to position, pinch or scroll to zoom"
        }
      >
        <canvas
          ref={photoRef}
          className="crop-editor__layer crop-editor__layer--photo"
          width={fit?.width ?? 0}
          height={fit?.height ?? 0}
          style={{ width: fit?.width, height: fit?.height }}
        />
        <canvas
          ref={baseRef}
          className="crop-editor__layer crop-editor__layer--base"
          width={fit?.width ?? 0}
          height={fit?.height ?? 0}
          style={{ width: fit?.width, height: fit?.height }}
        />
        <canvas
          ref={personRef}
          className="crop-editor__layer crop-editor__layer--person"
          width={fit?.width ?? 0}
          height={fit?.height ?? 0}
          style={{ width: fit?.width, height: fit?.height }}
        />
        <canvas
          ref={sceneRef}
          className="crop-editor__layer crop-editor__layer--scene"
          width={fit?.width ?? 0}
          height={fit?.height ?? 0}
          style={{ width: fit?.width, height: fit?.height }}
        />
        <canvas
          ref={frameRef}
          className="crop-editor__layer crop-editor__layer--frame"
          width={fit?.width ?? 0}
          height={fit?.height ?? 0}
          style={{ width: fit?.width, height: fit?.height }}
        />
        {debugPerson && (
          <canvas
            ref={debugRef}
            className="crop-editor__layer crop-editor__layer--debug"
            width={fit?.width ?? 0}
            height={fit?.height ?? 0}
            style={{ width: fit?.width, height: fit?.height }}
          />
        )}
        {!ready && (
          <div className="crop-editor__busy" aria-live="polite">
            <span>{busyLabel}</span>
          </div>
        )}
      </div>

      {personReport && (
        <div className="person-debug__readout">
          <p className="person-debug__readout-title">
            PERSON FIT <span>{personReport.group ? "GROUP" : "SINGLE"}</span>
          </p>
          <p className={`person-debug__pose person-debug__pose--${personReport.scaleDriver.kind === "width" ? "fallback" : "shoulder"}`}>
            {personReport.scaleDriver.kind === "eye"
              ? `POSE FIT · eye ${personReport.scaleDriver.px}px → ${personReport.scaleDriver.target}px`
              : personReport.scaleDriver.kind === "shoulder"
                ? `POSE FIT · shoulder ${personReport.scaleDriver.px}px → ${personReport.scaleDriver.target}px`
                : `WIDTH FIT (POSE UNAVAILABLE) · ${personReport.scaleDriver.px}px → ${personReport.scaleDriver.target}px${personReport.pose.reason ? ` — ${personReport.pose.reason}` : ""}`}
          </p>
          <p>
            rect x={Math.round(personReport.final.x)} y={Math.round(personReport.final.y)} w={Math.round(personReport.final.width)} h={Math.round(personReport.final.height)}
          </p>
          <p>
            scale={personReport.final.scale.toFixed(3)} ×{personReport.final.transformScale.toFixed(2)} · widthFrac={(personReport.final.width / SIZE.stampW).toFixed(3)} · boundBy={person?.fitReport.boundBy}
          </p>
          <p>
            head=({personReport.target.headCenter.x},{personReport.target.headCenter.y}) · targetY={personReport.composition.headTargetY}
          </p>
          <p>
            visual=({personReport.visualRender.x},{personReport.visualRender.y})
          </p>
          <p>
            slot={personReport.composition.slot.x},{personReport.composition.slot.y} → {personReport.composition.slot.right},{personReport.composition.slot.bottom} ({personReport.composition.slot.w}×{personReport.composition.slot.h})
          </p>
          <p>
            headTarget=({personReport.composition.centerX},{personReport.composition.headTargetY})
          </p>
          <p>
            bottom={personReport.target.personBottom} / badgeTop={personReport.target.badgeTop} → dist={personReport.distances.toBadge}
          </p>
          <p>
            top={Math.round(personReport.final.y)} / headerBottom={personReport.target.headerBottom} → dist={personReport.distances.toHeader}
          </p>
          <p>badgeRect x={personReport.badgeRect.x} y={personReport.badgeRect.y} w={personReport.badgeRect.width} h={personReport.badgeRect.height}</p>
          <p className="person-debug__readout-legend">
            <span className="k k--red">header</span>
            <span className="k k--yellow">badge</span>
            <span className="k k--orange">slot</span>
            <span className="k k--green">region</span>
            <span className="k k--white">auto-fit</span>
            <span className="k k--cyan">live</span>
            <span className="k k--blue">head / visual</span>
          </p>
        </div>
      )}

      {!readOnly && (
        <div className="crop-editor__controls">
          <button
            type="button"
            className="crop-editor__zoom"
            data-zoom-out
            onClick={zoomOut}
            disabled={!ready}
            aria-label="Zoom out"
          >
            −
          </button>
          <button
            type="button"
            className="crop-editor__reset"
            data-reset
            onClick={reset}
            disabled={!ready || (personMode ? !personAdjusted : !manualAdjustment)}
          >
            RESET
          </button>
          <button
            type="button"
            className="crop-editor__zoom"
            data-zoom-in
            onClick={zoomIn}
            disabled={!ready}
            aria-label="Zoom in"
          >
            +
          </button>
        </div>
      )}

      {showActions && (
        <div className="stage-actions crop-editor__actions">
          <button
            type="button"
            className="btn btn--yellow btn--lg"
            data-confirm
            onClick={onConfirm}
            disabled={!ready || confirmDisabled}
          >
            {confirmLabel}
          </button>
          <button
            type="button"
            className="btn btn--cream"
            data-back
            onClick={onBack}
            disabled={!ready}
          >
            CHANGE PHOTO
          </button>
        </div>
      )}

      {children}
    </div>
  );
}

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Mode, Stage, GeneratedResult } from "@/lib/types";
import {
  decodeFile,
  prepareSource,
  DrawSource,
  LoadedImage,
} from "@/lib/image";
import { analyzeSubject, preloadVisionModels, SubjectAnalysis } from "@/lib/image/analyze";
import {
  prepareStampPerson,
  StampPersonPrepared,
  StampPersonRejection,
  StampPersonState,
  computeStampPersonReport,
} from "@/lib/image/personCutout";
import { preloadPoseModel } from "@/lib/image/pose";
import { preloadStampPersonModel } from "@/lib/image/stampBackgroundRemoval";
import { calculateSmartCrop, CropResult, CropMethod } from "@/lib/image/crop";
import {
  CropTransformState,
  makeInitialState,
  transformToRect,
} from "@/lib/image/cropTransform";
import { generateBuilderClass } from "@/lib/builder/generateBuilderClass";
import { prepareBuilderPortrait } from "@/lib/builder/builderPortraitRenderer";
import { computeBuilderPortraitCrop } from "@/lib/builder/portraitCrop";
import { ensureFontsLoaded } from "@/lib/renderer/canvas";
import { renderStamp } from "@/lib/renderer/renderStamp";
import { renderBuilderCard } from "@/lib/renderer/renderBuilderCard";
import { canvasToPngBlob } from "@/lib/renderer/exportImage";
import { PHOTO, SIZE, STAMP_DOWNLOAD_NAME, CARD_DOWNLOAD_NAME } from "@/lib/constants";
import ModeSelector from "./ModeSelector";
import UploadScreen from "./UploadScreen";
import CameraCapture from "./CameraCapture";
import BuilderForm from "./BuilderForm";
import ResultScreen from "./ResultScreen";
import CropEditor from "./CropEditor";

const METHOD_LABEL: Record<CropMethod, string> = {
  segmentation: "SEGMENTATION",
  group: "GROUP",
  face: "FACE",
  smart: "SMART",
  center: "CENTER",
};

const CROP_HINT: Record<CropMethod, string> = {
  segmentation: "SUBJECT DETECTED — DRAG TO SLIDE",
  group: "GROUP SUBJECTS FRAMED — DRAG TO SLIDE",
  face: "EYES / HAIR ANCHORED — DRAG TO SLIDE",
  smart: "SMART FRAME — DRAG TO SLIDE",
  center: "CENTERED — DRAG TO SLIDE",
};

function friendlyError(message: string): string {
  if (message === "unsupported-file") {
    return "That file doesn't look like a photo. Try a JPG, PNG, or HEIC.";
  }
  if (message === "invalid-file") {
    return "We couldn't read that file. Try another image.";
  }
  if (message === "decode-failed") {
    return "Couldn't read that photo. Try another image.";
  }
  if (message === "canvas-unavailable" || message === "png-export-failed") {
    return "Your browser couldn't render the image. Try a different browser.";
  }
  return "Something went wrong. Please try another photo.";
}

/** One shared crop engine for the current mode. */
function computeCrop(
  mode: Mode,
  source: DrawSource,
  analysis: SubjectAnalysis | null
): CropResult {
  if (mode === "stamp") {
    return calculateSmartCrop(source, PHOTO.stamp.w, PHOTO.stamp.h, analysis);
  }
  if (mode === "builder") {
    return computeBuilderPortraitCrop(source, analysis);
  }
  return calculateSmartCrop(source, PHOTO.cardW, PHOTO.cardH, analysis);
}

export default function GeneratorApp() {
  const [mode, setMode] = useState<Mode>("stamp");
  const [stage, setStage] = useState<Stage>("idle");
  const [photo, setPhoto] = useState<LoadedImage | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [stack, setStack] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [result, setResult] = useState<GeneratedResult | null>(null);
  const [resultBlob, setResultBlob] = useState<Blob | null>(null);
  const [showCamera, setShowCamera] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  // Smart-crop state (single source of truth).
  const [analysis, setAnalysis] = useState<SubjectAnalysis | null>(null);
  const [crop, setCrop] = useState<CropResult | null>(null);
  const [cropState, setCropState] = useState<CropTransformState | null>(null);
  const [adjusted, setAdjusted] = useState(false);
  const [analysisReady, setAnalysisReady] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  // STAMP person cutout state (single source of truth for preview + PNG).
  const [personState, setPersonState] = useState<StampPersonState | null>(null);
  const [personAdjusted, setPersonAdjusted] = useState(false);
  // STAMP person cutout REJECTION: segmentation produced a mask but it failed
  // structural validation -> the pipeline renders the photo fallback and this
  // explains why (used by ?debugPerson).
  const [personRejection, setPersonRejection] = useState<StampPersonRejection | null>(null);
  // Uploads are reviewed/adjustable; camera selfies are auto-framed.
  const [photoKind, setPhotoKind] = useState<"upload" | "camera">("upload");
  const sourceRef = useRef<DrawSource | null>(null);
  const cropStateRef = useRef<CropTransformState | null>(null);
  const personStateRef = useRef<StampPersonState | null>(null);
  const personRejectionRef = useRef<StampPersonRejection | null>(null);
  // BUILDER portrait: the treated rectangular portrait source. Shared with the
  // crop editor's builder preview AND the builder export — preview == export.
  // The source itself is always the treated rectangle; there is no cutout.
  const [portraitSource, setPortraitSource] = useState<DrawSource | null>(null);
  const portraitSourceRef = useRef<DrawSource | null>(null);
  const portraitTokenRef = useRef(0);
  // Mirrors `adjusted` so async callbacks can check whether the user has
  // manually framed the photo without re-arming the callback's deps.
  const adjustedRef = useRef(false);

  // One shared in-flight analysis promise (Part 33): a photo never triggers
  // two concurrent MediaPipe runs. Cleared when the image/mode changes and
  // when the analysis settles. A generation token guards against a stale
  // completion (old photo's analysis) applying itself after a new image loads.
  const analysisPromiseRef = useRef<Promise<CropTransformState | null> | null>(null);
  const analysisTokenRef = useRef(0);

  const debugMode = useMemo(
    () =>
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).has("debugCrop"),
    []
  );

  const debugPerson = useMemo(
    () =>
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).has("debugPerson"),
    []
  );

  // STAMP: warm the self-hosted vision models as early as possible so the first
  // cutout + detection is fast. Memoized by the libraries; safe to call
  // repeatedly. Without this the MediaPipe face/pose models are fetched lazily
  // AFTER upload, adding ~7s to the critical path (measured).
  useEffect(() => {
    if (mode !== "stamp") return;
    void preloadStampPersonModel();
    void preloadVisionModels();
    void preloadPoseModel();
  }, [mode]);

  // BUILDER: warm the shared face detector so the first portrait auto-framing
  // does not pay the model fetch on the critical path.
  useEffect(() => {
    if (mode !== "builder") return;
    void preloadVisionModels();
  }, [mode]);

  const captureInputRef = useRef<HTMLInputElement>(null);
  const resultUrlRef = useRef<string | null>(null);

  const builderClass = useMemo(
    () => generateBuilderClass(stack).title,
    [stack]
  );

  const exposeDebug = useCallback(
    (a: SubjectAnalysis | null, c: CropResult | null) => {
      if (!debugMode) return;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).__hhgoaDebug = {
        method: c?.method ?? null,
        analysis: a,
        crop: c,
        person: personStateRef.current
          ? {
              hasCutout: true,
              fit: personStateRef.current.fit,
              bounds: personStateRef.current.bounds,
              geometry: personStateRef.current.geometry,
              fitReport: personStateRef.current.fitReport,
              report: computeStampPersonReport(
                personStateRef.current,
                sourceRef.current
                  ? {
                      width: sourceRef.current.width,
                      height: sourceRef.current.height,
                    }
                  : null
              ),
              transform: personStateRef.current.transform,
              cutoutStats: personStateRef.current.debug
                ? {
                    maskWidth: personStateRef.current.debug.maskWidth,
                    maskHeight: personStateRef.current.debug.maskHeight,
                    opaqueRatio: personStateRef.current.debug.opaqueRatio,
                    transparentRatio: personStateRef.current.debug.transparentRatio,
                    midRatio: personStateRef.current.debug.midRatio,
                    foregroundRatio: personStateRef.current.debug.foregroundRatio,
                  }
                : null,
              cutoutDataUrl: personStateRef.current.debug?.cutoutDataUrl ?? null,
              rawCutoutDataUrl: personStateRef.current.debug?.rawCutoutDataUrl ?? null,
              maskDataUrl: personStateRef.current.debug?.maskDataUrl ?? null,
              rawMaskDataUrl: personStateRef.current.debug?.rawMaskDataUrl ?? null,
              cleanup: personStateRef.current.debug?.cleanup ?? null,
            }
          : { hasCutout: false },
        personRejection: personRejectionRef.current,
        source: sourceRef.current
          ? { width: sourceRef.current.width, height: sourceRef.current.height }
          : null,
      };
    },
    [debugMode]
  );

  const releaseSource = useCallback(() => {
    analysisTokenRef.current += 1;
    analysisPromiseRef.current = null;
    portraitTokenRef.current += 1;
    if (sourceRef.current) {
      const src = sourceRef.current;
      if (typeof ImageBitmap !== "undefined" && src instanceof ImageBitmap) {
        src.close();
      }
      sourceRef.current = null;
    }
    if (portraitSourceRef.current) {
      const src = portraitSourceRef.current;
      if (typeof ImageBitmap !== "undefined" && src instanceof ImageBitmap) {
        src.close();
      }
      portraitSourceRef.current = null;
    }
    setPortraitSource(null);
    setAnalysis(null);
    setCrop(null);
    setCropState(null);
    cropStateRef.current = null;
    setAdjusted(false);
    adjustedRef.current = false;
    setAnalysisReady(false);
    setPersonState(null);
    personStateRef.current = null;
    setPersonAdjusted(false);
    setPersonRejection(null);
    personRejectionRef.current = null;
  }, []);

  const releasePreviews = useCallback(() => {
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
    }
  }, [previewUrl]);

  const releaseResult = useCallback(() => {
    if (resultUrlRef.current) {
      URL.revokeObjectURL(resultUrlRef.current);
      resultUrlRef.current = null;
    }
    setResult(null);
    setResultBlob(null);
  }, []);

  const changeMode = useCallback(
    (m: Mode) => {
      setMode(m);
      setPhoto(null);
      releasePreviews();
      releaseResult();
      releaseSource();
      setStage("idle");
      setErrorMsg("");
    },
    [releasePreviews, releaseResult, releaseSource]
  );

  /** Reset the interactive crop state to the current mode's smart crop. */
  const applyCropForMode = useCallback(
    (m: Mode, a: SubjectAnalysis | null): CropTransformState | null => {
      const src = sourceRef.current;
      if (!src) return null;
      const rect = computeCrop(m, src, a);
      const state = makeInitialState(rect, src.width, src.height);
      cropStateRef.current = state;
      setCrop(rect);
      setCropState(state);
      setAdjusted(false);
      adjustedRef.current = false;
      exposeDebug(a, rect);
      return state;
    },
    [exposeDebug]
  );

  /**
   * Prepare the source once and run the local vision chain. Stores the shared
   * analysis + smart crop as the editor's identity transform. Idempotent; safe
   * to call from upload or mode change.
   *
   * STAMP mode additionally extracts the transparent person cutout from the
   * SAME segmentation result (one inference, never two). When segmentation
   * fails it falls back to face detection with no cutout — the existing
   * smart-crop pipeline.
   *
   * A single shared in-flight promise means the same image can never trigger
   * two concurrent analyses — a fast "FRAME" click simply awaits the analysis
   * that is already running. When a new image is selected, the token is bumped
   * so a stale completion cannot overwrite the new image's state.
   */
  const ensurePrepared = useCallback(
    async (loaded: LoadedImage, m: Mode): Promise<CropTransformState | null> => {
      const running = analysisPromiseRef.current;
      if (running) return running;
      if (sourceRef.current && analysisReady) {
        // Keep a manual adjustment the user already committed.
        if (adjustedRef.current) return cropStateRef.current;
        return applyCropForMode(m, analysis);
      }
      const token = analysisTokenRef.current;
      const promise = (async () => {
        setAnalyzing(true);
        try {
          const source = await prepareSource(loaded.img, 2048);
          if (analysisTokenRef.current !== token) return null;
          sourceRef.current = source;
          if (m === "stamp") {
            const prepared = await prepareStampPerson(source, { debug: debugPerson });
            if (analysisTokenRef.current !== token) return null;
            setAnalysis(prepared.analysis);
            setAnalysisReady(true);
            personStateRef.current = prepared.person;
            setPersonState(prepared.person);
            setPersonAdjusted(false);
            personRejectionRef.current = prepared.rejection ?? null;
            setPersonRejection(prepared.rejection ?? null);
            if (adjustedRef.current) return cropStateRef.current;
            return applyCropForMode(m, prepared.analysis);
          }
          if (m === "builder") {
            const prepared = await prepareBuilderPortrait(source);
            if (analysisTokenRef.current !== token) return null;
            setAnalysis(prepared.analysis);
            setAnalysisReady(true);
            portraitSourceRef.current = prepared.source;
            setPortraitSource(prepared.source);
            if (adjustedRef.current) return cropStateRef.current;
            return applyCropForMode(m, prepared.analysis);
          }
          const a = await analyzeSubject(source);
          if (analysisTokenRef.current !== token) return null;
          setAnalysis(a);
          setAnalysisReady(true);
          if (adjustedRef.current) return cropStateRef.current;
          return applyCropForMode(m, a);
        } finally {
          setAnalyzing(false);
          analysisPromiseRef.current = null;
        }
      })();
      analysisPromiseRef.current = promise;
      return promise;
    },
    [analysis, analysisReady, applyCropForMode, debugPerson]
  );

  /**
   * Render the current mode's card to a PNG. Reads the source + auto-crop
   * straight from refs so it can be called right after analysis completes
   * (the stamp flow) or from the builder's BUILD button. No loading screen:
   * the frame stays visible while the PNG is made, then jumps to the result.
   */
  const generate = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setErrorMsg("");
    try {
      // If the vision chain is still refining the frame, wait for it so the
      // export is made from the final smart crop. On failure, fall back to
      // the frame we already have instead of erroring the user out.
      const pending = analysisPromiseRef.current;
      if (pending) {
        try {
          await pending;
        } catch {
          // analysis failed — export the provisional frame
        }
      }
      const src =
        mode === "builder" && portraitSourceRef.current
          ? portraitSourceRef.current
          : sourceRef.current;
      const state = cropStateRef.current;
      if (!src || !state) return;

      const fonts = await ensureFontsLoaded();

      // The preview and the PNG share this exact rect: whatever is shown is
      // exactly what gets printed (auto-crop — no manual adjustment).
      const rect = transformToRect(state);

      let canvas: HTMLCanvasElement;
      // The builder card is portrait 4:5; the stamp is square (2000×2000).
      let isPortrait = mode === "builder";
      let downloadName: string;

      if (mode === "stamp") {
        canvas = await renderStamp({
          source: src,
          fonts,
          crop: rect,
          person: personStateRef.current ?? undefined,
        });
        downloadName = STAMP_DOWNLOAD_NAME;
      } else {
        canvas = renderBuilderCard({
          source: src,
          name,
          stack,
          builderClass: builderClass,
          fonts,
          crop: rect,
        });
        downloadName = CARD_DOWNLOAD_NAME;
      }

      // Canonical export: the stamp's render canvas is already 2000 × 2000 at
      // export resolution (scale 1); the card stays 1080 × 1350 (4:5) from its
      // 1440 × 1800 canvas.
      const scale =
        mode === "stamp"
          ? SIZE.exportStampW / SIZE.stampW
          : SIZE.exportCardW / SIZE.cardW;
      const blob = await canvasToPngBlob(canvas, scale);

      if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current);
      const url = URL.createObjectURL(blob);
      resultUrlRef.current = url;
      setResultBlob(blob);
      setResult({ url, isPortrait, downloadName, mode, cropState: state });
      setStage("result");
    } catch (err) {
      setStage("error");
      setErrorMsg(friendlyError((err as Error)?.message ?? ""));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [mode, name, stack, builderClass]);

  /** Commit a manual adjustment from the crop editor. */
  const handleCropChange = useCallback((s: CropTransformState) => {
    const t = s.transform;
    const adjusted = t.scale !== 1 || t.offsetX !== 0 || t.offsetY !== 0;
    setAdjusted(adjusted);
    adjustedRef.current = adjusted;
    cropStateRef.current = s;
    setCropState(s);
  }, []);

  /** Commit a person reposition/scale from the stamp crop editor. */
  const handlePersonChange = useCallback((s: StampPersonState) => {
    const t = s.transform;
    setPersonAdjusted(t.scale !== 1 || t.offsetX !== 0 || t.offsetY !== 0);
    personStateRef.current = s;
    setPersonState(s);
  }, []);

  const handleFile = useCallback(
    async (file: File, kind: "upload" | "camera") => {
      releaseResult();
      try {
        const loaded = await decodeFile(file);
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        releaseSource();
        setPhoto(loaded);
        setPhotoKind(kind);
        setPreviewUrl(URL.createObjectURL(file));
        setErrorMsg("");
        // Near-instant first frame: draw the photo immediately from the raw
        // decode with a provisional crop; the vision chain refines it in the
        // background. `generate` waits for any in-flight analysis, so the
        // export always uses the final smart crop — never a loading screen.
        sourceRef.current = loaded.img;
        if (mode === "builder") {
          // BUILDER: the portrait preview stays behind "PROCESSING PORTRAIT…"
          // until the treatment + auto-framing complete, so the user never sees
          // the untreated photo flash. The crop is applied once the portrait
          // pipeline has finished (in ensurePrepared).
          setStage("builder-form");
        } else {
          applyCropForMode(mode, null);
          setStage("crop");
        }
        const prepared = ensurePrepared(loaded, mode);
        prepared.catch(() => {});
        // Camera stamps are fully automatic: auto-frame, then render. Builder
        // still needs the name/role form before BUILD.
        if (kind === "camera" && mode === "stamp") {
          void generate();
        }
      } catch (err) {
        setPhoto(null);
        setPreviewUrl(null);
        setErrorMsg(friendlyError((err as Error)?.message ?? ""));
        setStage("error");
      }
    },
    [mode, previewUrl, releaseResult, releaseSource, ensurePrepared, generate, applyCropForMode]
  );

  const handleTakePhoto = useCallback(() => {
    releaseResult();
    setErrorMsg("");
    const canCamera =
      typeof navigator !== "undefined" &&
      !!navigator.mediaDevices?.getUserMedia;
    if (canCamera) {
      setShowCamera(true);
    } else {
      captureInputRef.current?.click();
    }
  }, [releaseResult]);

  const handleCameraBlob = useCallback(
    (blob: Blob) => {
      const file = new File([blob], "hhgoa-capture.jpg", { type: blob.type || "image/jpeg" });
      setShowCamera(false);
      void handleFile(file, "camera");
    },
    [handleFile]
  );

  const handleCameraFallback = useCallback(() => {
    setShowCamera(false);
    captureInputRef.current?.click();
  }, []);

  const handleCreateAnother = useCallback(() => {
    setPhoto(null);
    releasePreviews();
    releaseResult();
    releaseSource();
    setStage("idle");
  }, [releasePreviews, releaseResult, releaseSource]);

  const backToIdle = useCallback(() => {
    setPhoto(null);
    releasePreviews();
    releaseResult();
    releaseSource();
    setStage("idle");
    setErrorMsg("");
  }, [releasePreviews, releaseResult, releaseSource]);

  // Editor hint reflects what the smart crop anchored on.
  const cropHint = useMemo(() => {
    if (!crop) return "DRAG TO FRAME · PINCH TO ZOOM";
    return `${CROP_HINT[crop.method]} · PINCH TO ZOOM`;
  }, [crop]);

  return (
    <>
      {showCamera && (
        <CameraCapture
          onCapture={handleCameraBlob}
          onClose={() => setShowCamera(false)}
          onRequestFallback={handleCameraFallback}
        />
      )}

      {/* Hidden capture=user input as the guaranteed simple camera path */}
      <input
        ref={captureInputRef}
        type="file"
        accept="image/*"
        capture="user"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleFile(f, "camera");
          e.target.value = "";
        }}
      />

      <ModeSelector mode={mode} onChange={changeMode} disabled={busy} />

      <div style={{ height: 24 }} />

      <section className="paper" aria-live="polite">
        <div className="paper__inner">
          {stage === "idle" && (
            <>
              <p className="step-label">
                STEP 01 <em>/ {mode === "stamp" ? "FRAME YOUR BUILD" : "BUILDER ID"}</em>
              </p>
              <h2 className="stage-heading">
                {mode === "stamp" ? (
                  <>
                    TURN YOUR PHOTO INTO AN <em>HH GOA STAMP</em>
                  </>
                ) : (
                  <>
                    YOUR FACE, YOUR <em>BUILDER ID</em>
                  </>
                )}
              </h2>
              <p className="stage-copy">
                {mode === "stamp"
                  ? "Pick a photo. We auto-frame it with a smart crop, wrap it in the HH Goa 2026 postage frame."
                  : "Pick a photo, add your name and role. We mint a collectible HH Goa 2026 identity card for you — all on your device."}
              </p>
              <UploadScreen
                onFile={(f) => void handleFile(f, "upload")}
                onTakePhoto={handleTakePhoto}
                disabled={false}
              />
            </>
          )}

          {stage === "crop" && photo && (
            <CropEditor
              mode="stamp"
              source={sourceRef.current}
              cropState={cropState}
              ready={!!cropState}
              manualAdjustment={adjusted}
              readOnly={photoKind === "camera"}
              showActions={photoKind !== "camera"}
              person={personState}
              personAdjusted={personAdjusted}
              debugPerson={debugPerson}
              stepLabel={
                <>
                  STEP 02 <em>/ FRAME IT</em>
                </>
              }
              heading={
                personState ? (
                  <>
                    STEP INTO THE <em>STAMP.</em>
                  </>
                ) : (
                  <>
                    AUTO-FRAMED. <em>SLIDE IT.</em>
                  </>
                )
              }
              hint={personState ? "DRAG THE PERSON · PINCH TO SCALE" : cropHint}
              confirmLabel={busy ? "GENERATING…" : "GENERATE STAMP →"}
              confirmDisabled={busy}
              onChange={handleCropChange}
              onPersonChange={handlePersonChange}
              onConfirm={() => void generate()}
              onBack={backToIdle}
            />
          )}

          {stage === "builder-form" && photo && (
            <BuilderForm
              source={portraitSource ?? sourceRef.current}
              cropState={cropState}
              ready={!!cropState}
              readOnly={photoKind === "camera"}
              manualAdjustment={adjusted}
              name={name}
              stack={stack}
              builderClass={builderClass}
              processing={!portraitSource}
              onNameChange={setName}
              onStackChange={setStack}
              onChangeCrop={handleCropChange}
              onBuild={() => void generate()}
              onBack={backToIdle}
              busy={busy}
            />
          )}

          {stage === "result" && result && (
            <ResultScreen
              result={result}
              mode={mode}
              blob={resultBlob}
              onCreateAnother={handleCreateAnother}
            />
          )}

          {stage === "error" && (
            <div>
              <p className="step-label">
                ERROR <em>/ TRY AGAIN</em>
              </p>
              <h2 className="stage-heading">
                COULDN&apos;T <em>FRAME THAT</em>
              </h2>
              <div style={{ height: 14 }} />
              <div className="error-box" role="alert">
                {errorMsg}
              </div>
              <div className="stage-actions" style={{ marginTop: 18 }}>
                <button type="button" className="btn btn--yellow btn--lg" onClick={backToIdle}>
                  TRY ANOTHER PHOTO
                </button>
              </div>
            </div>
          )}
        </div>
      </section>

      {debugMode && (
        <DebugPanel
          analysis={analysis}
          crop={crop}
          analyzing={analyzing}
          sourceWidth={sourceRef.current?.width ?? null}
          sourceHeight={sourceRef.current?.height ?? null}
        />
      )}

      {debugPerson && (
        <PersonDebugPanel
          previewUrl={previewUrl}
          person={personState}
          rejection={personRejection}
          sourceWidth={sourceRef.current?.width ?? null}
          sourceHeight={sourceRef.current?.height ?? null}
        />
      )}
    </>
  );
}

interface DebugPanelProps {
  analysis: SubjectAnalysis | null;
  crop: CropResult | null;
  analyzing: boolean;
  sourceWidth: number | null;
  sourceHeight: number | null;
}

function DebugPanel({
  analysis,
  crop,
  analyzing,
  sourceWidth,
  sourceHeight,
}: DebugPanelProps) {
  const subjects = analysis?.subjects.length ?? 0;
  const bounds = analysis?.combined ?? null;
  return (
    <div className="debug-panel">
      <p className="debug-panel__title">CROP DEBUG</p>
      <p className="debug-panel__row">
        METHOD:{" "}
        <strong>{crop ? METHOD_LABEL[crop.method] : analyzing ? "ANALYZING…" : "NONE"}</strong>
      </p>
      <p className="debug-panel__row">
        DETECTED SUBJECTS: <strong>{subjects}</strong>
        {analysis?.method === "group" ? " (GROUP)" : ""}
      </p>
      {bounds && (
        <p className="debug-panel__row">
          SUBJECT BOUNDS: x={bounds.x.toFixed(3)} y={bounds.y.toFixed(3)} w={bounds.w.toFixed(3)} h={bounds.h.toFixed(3)}
        </p>
      )}
      {crop && (
        <p className="debug-panel__row">
          CROP: sx={crop.sx.toFixed(1)} sy={crop.sy.toFixed(1)} sw={crop.sw.toFixed(1)} sh={crop.sh.toFixed(1)}
          {sourceWidth && sourceHeight
            ? ` · center=${((crop.sx + crop.sw / 2) / sourceWidth * 100).toFixed(1)}% / ${((crop.sy + crop.sh / 2) / sourceHeight * 100).toFixed(1)}%`
            : ""}
        </p>
      )}
      <p className="debug-panel__row">
        SOURCE: {sourceWidth ?? "?"} × {sourceHeight ?? "?"}
      </p>
    </div>
  );
}

interface PersonDebugPanelProps {
  previewUrl: string | null;
  person: StampPersonState | null;
  /** Why person mode was rejected (photo fallback active). */
  rejection?: StampPersonRejection | null;
  sourceWidth: number | null;
  sourceHeight: number | null;
}

/**
 * ?debugPerson=true — ORIGINAL → RAW MASK → CLEANED MASK → CUTOUT → FINAL.
 * When the segmentation mask fails structural validation the pipeline never
 * builds a person state: `rejection` carries the mask visuals + the exact
 * reason, and FINAL is the PHOTO FALLBACK (smart-crop window), never a broken
 * fake cutout.
 */
function PersonDebugPanel({
  previewUrl,
  person,
  rejection,
  sourceWidth,
  sourceHeight,
}: PersonDebugPanelProps) {
  const dbg = person?.debug;
  const cleanup = dbg?.cleanup ?? rejection?.cleanup;
  const ratio = dbg
    ? `${(dbg.opaqueRatio * 100).toFixed(1)}% opaque / ${(dbg.transparentRatio * 100).toFixed(1)}% transparent`
    : "—";
  const valid = dbg ? dbg.cutoutValid && dbg.transparentRatio > 0.1 && dbg.opaqueRatio > 0.004 && dbg.opaqueRatio < 0.92 : false;
  const report = person
    ? computeStampPersonReport(
        person,
        sourceWidth && sourceHeight ? { width: sourceWidth, height: sourceHeight } : null
      )
    : null;
  const comp = report?.composition;
  const rejected = !!rejection;
  const mq = rejection?.metrics;
  return (
    <div className="debug-panel">
      <p className="debug-panel__title">PERSON DEBUG</p>
      <p className="debug-panel__row">
        MODE:{" "}
        <strong>
          {person ? "STAMP_PERSON_MODE" : rejected ? "STAMP_PHOTO_FALLBACK_MODE" : "STAMP_PHOTO_FALLBACK_MODE"}
        </strong>
      </p>

      {rejection && (
        <div className="person-debug__invalid">
          <p className="person-debug__invalid-title">
            PERSON CUTOUT INVALID — PHOTO FALLBACK ACTIVE
          </p>
          <p className="person-debug__row">
            cutoutValid:{" "}
            <strong style={{ color: "#FF6B6B" }}>false</strong> · maskQuality:{" "}
            <strong>{rejection.maskQuality.toFixed(3)}</strong> · mask: {rejection.maskWidth} × {rejection.maskHeight}
          </p>
          <p className="person-debug__row">
            invalidReason: <strong>{rejection.invalidReason}</strong>
          </p>
          {mq && (
            <>
              <p className="person-debug__row">
                bounds: x={mq.bounds.x} y={mq.bounds.y} w={mq.bounds.w} h={mq.bounds.h}
              </p>
              <p className="person-debug__row">
                bottomEdge={mq.bottomEdgeOccupancy.toFixed(3)} bottomBand={mq.bottomBandOccupancy.toFixed(3)} flatBottom={mq.flatBottomRatio.toFixed(3)}
              </p>
              <p className="person-debug__row">
                leftEdge={mq.leftEdgeOccupancy.toFixed(3)} rightEdge={mq.rightEdgeOccupancy.toFixed(3)} topEdge={mq.topEdgeOccupancy.toFixed(3)} edgeTouch={mq.edgeTouchRatio.toFixed(3)}
              </p>
              <p className="person-debug__row">
                widthFrac={mq.foregroundWidthRatio.toFixed(3)} heightFrac={mq.foregroundHeightRatio.toFixed(3)} fill={mq.boundsFillRatio.toFixed(3)}
              </p>
              <p className="person-debug__row">
                largestCC={mq.largestConnectedComponentRatio.toFixed(3)} fgRatio={mq.foregroundRatio.toFixed(3)} faceCover={mq.faceToForegroundRatio === null ? "n/a" : mq.faceToForegroundRatio.toFixed(3)}
              </p>
            </>
          )}
        </div>
      )}

      <div className="person-debug__grid">
        <figure>
          <figcaption>1 · ORIGINAL</figcaption>
          {previewUrl ? <img src={previewUrl} alt="original" /> : <p>—</p>}
        </figure>
        <figure>
          <figcaption>2 · RAW IMG.LY CUTOUT</figcaption>
          {rejection?.rawCutoutDataUrl ? (
            <div className="person-debug__checker">
              <img src={rejection.rawCutoutDataUrl} alt="raw imgly cutout" />
            </div>
          ) : dbg?.rawCutoutDataUrl ? (
            <div className="person-debug__checker">
              <img src={dbg.rawCutoutDataUrl} alt="raw imgly cutout" />
            </div>
          ) : (
            <p>—</p>
          )}
        </figure>
        <figure>
          <figcaption>3 · RAW MASK</figcaption>
          {rejection?.rawMaskDataUrl ? (
            <img src={rejection.rawMaskDataUrl} alt="raw mask" />
          ) : dbg?.rawMaskDataUrl ? (
            <img src={dbg.rawMaskDataUrl} alt="raw mask" />
          ) : (
            <p>—</p>
          )}
        </figure>
        <figure>
          <figcaption>4 · CLEANED MASK</figcaption>
          {rejection?.maskDataUrl ? (
            <img src={rejection.maskDataUrl} alt="mask" />
          ) : dbg?.maskDataUrl ? (
            <img src={dbg.maskDataUrl} alt="mask" />
          ) : (
            <p>—</p>
          )}
        </figure>
        <figure>
          <figcaption>5 · CLEANED CUTOUT</figcaption>
          {rejection?.cutoutDataUrl ? (
            <div className="person-debug__checker">
              <img src={rejection.cutoutDataUrl} alt="rejected cutout" />
            </div>
          ) : dbg?.cutoutDataUrl ? (
            <div className="person-debug__checker">
              <img src={dbg.cutoutDataUrl} alt="cutout" />
            </div>
          ) : (
            <p>—</p>
          )}
        </figure>
        <figure>
          <figcaption>6 · FINAL</figcaption>
          {rejected ? (
            <p className="person-debug__fallback">PHOTO FALLBACK · SMART CROP</p>
          ) : person ? (
            <p>live editor stage</p>
          ) : (
            <p>photo window</p>
          )}
        </figure>
      </div>
      <p className="debug-panel__row">
        CUTOUT: {dbg ? `${dbg.maskWidth} × ${dbg.maskHeight}` : "—"} · {ratio} ·{" "}
        <strong style={{ color: valid ? "#7CF29B" : "#FF6B6B" }}>
          {rejected ? "INVALID" : valid ? "VALID" : "INVALID"}
        </strong>
      </p>
      <p className="debug-panel__row">
        DETECTED:{" "}
        <strong>
          {report?.detectedBounds
            ? `x=${Math.round(report.detectedBounds.x)} y=${Math.round(report.detectedBounds.y)} w=${Math.round(report.detectedBounds.width)} h=${Math.round(report.detectedBounds.height)}`
            : "—"}
        </strong>
      </p>
      <p className="debug-panel__row">
        TRIMMED CUTOUT:{" "}
        <strong>
          {person ? `${Math.round(person.bounds.w)} × ${Math.round(person.bounds.h)}` : "—"}
        </strong>
      </p>
      {cleanup && (
        <>
          <p className="debug-panel__row">
            RAW BOUNDS:{" "}
            <strong>
              {`x=${cleanup.rawBounds.x} y=${cleanup.rawBounds.y} w=${cleanup.rawBounds.w} h=${cleanup.rawBounds.h}`}
            </strong>{" "}
            · CLEAN BOUNDS:{" "}
            <strong>
              {`x=${cleanup.cleanBounds.x} y=${cleanup.cleanBounds.y} w=${cleanup.cleanBounds.w} h=${cleanup.cleanBounds.h}`}
            </strong>
          </p>
          <p className="debug-panel__row">
            SLAB CUT:{" "}
            <strong>{cleanup.slabCutFromY === null ? "none" : `rows ${cleanup.slabCutFromY}+`}</strong>{" "}
            · FLARE TRIM: <strong>{cleanup.flareTrimmedRows} rows</strong> · BLOBS:{" "}
            <strong>{cleanup.blobsRemoved}px</strong> · CHANGED:{" "}
            <strong>{cleanup.changedPixels}px</strong>
          </p>
          {cleanup.envelope && (
            <p className="debug-panel__row">
              PERSON ENVELOPE:{" "}
              <strong>
                x∈[{cleanup.envelope.left}…{cleanup.envelope.right}]
              </strong>
            </p>
          )}
        </>
      )}
      <p className="debug-panel__row">
        FACE:{" "}
        <strong>
          {report?.face
            ? `x=${Math.round(report.face.x)} y=${Math.round(report.face.y)} w=${Math.round(report.face.width)} h=${Math.round(report.face.height)}`
            : person?.geometry.face
              ? `x=${Math.round(person.geometry.face.x)} y=${Math.round(person.geometry.face.y)} w=${Math.round(person.geometry.face.w)} h=${Math.round(person.geometry.face.h)}`
              : "none (alpha head)"}
        </strong>
      </p>
      <p className="debug-panel__row">
        HEAD:{" "}
        <strong>
          {person
            ? `alpha(${Math.round(person.geometry.head.x)},${Math.round(person.geometry.head.y)})`
            : "—"}
        </strong>{" "}
        · VISUAL CENTER:{" "}
        <strong>
          {person
            ? `(${Math.round(person.geometry.visualCenter.x)},${Math.round(person.geometry.visualCenter.y)})`
            : "—"}
        </strong>
      </p>
      <p className="debug-panel__row">
        PERSONS: <strong>{report?.personCount ?? "—"}</strong>
        {report?.group ? " (GROUP)" : ""}
      </p>
      <p className="debug-panel__row">
        AUTO-FIT:{" "}
        <strong>
          {report
            ? `x=${Math.round(report.final.x)} y=${Math.round(report.final.y)} w=${Math.round(report.final.width)} h=${Math.round(report.final.height)}`
            : "—"}
        </strong>
      </p>
      <p className="debug-panel__row">
        SCALE: <strong>{report ? `${report.final.scale.toFixed(3)} ×${report.final.transformScale.toFixed(2)}` : "—"}</strong>{" "}
        · WIDTH FRAC: <strong>{report ? (report.final.width / SIZE.stampW).toFixed(3) : "—"}</strong>{" "}
        · BOUND BY: <strong>{person?.fitReport.boundBy ?? "—"}</strong>
      </p>
      <p className="debug-panel__row">
        POSE:{" "}
        <strong>
          {report
            ? report.pose.detected
              ? `${(() => {
                  const d = report.scaleDriver;
                  return d.kind === "eye"
                    ? `eye ${d.px}px`
                    : d.kind === "shoulder"
                      ? `shoulder ${d.px}px`
                      : `width ${d.px}px`;
                })()} → ${report.scaleDriver.target}px · ${report.scaleDriver.kind === "width" ? "WIDTH FIT" : "POSE FIT"} · arms=${report.pose.armsDown ? "down" : report.pose.armsCrossed ? "crossed" : "?"}${report.pose.reliable ? "" : ` · ${report.pose.reason ?? "unreliable"}`}`
              : "not detected — width fit"
            : "—"}
        </strong>
      </p>
      <p className="debug-panel__row">
        HEAD RENDER:{" "}
        <strong>
          {report ? `(${report.target.headCenter.x},${report.target.headCenter.y})` : "—"}
        </strong>{" "}
        · TARGET Y: <strong>{comp?.headTargetY ?? "—"}</strong>
      </p>
      <p className="debug-panel__row">
        BOTTOM:{" "}
        <strong>{report ? report.target.personBottom : "—"}</strong>{" "}
        · BADGE TOP: <strong>{report?.target.badgeTop ?? "—"}</strong>{" "}
        · DIST: <strong>{report ? report.distances.toBadge : "—"}</strong>
      </p>
      <p className="debug-panel__row">
        HEADER BOTTOM: <strong>{report?.target.headerBottom ?? "—"}</strong>{" "}
        · DIST: <strong>{report ? report.distances.toHeader : "—"}</strong>
      </p>
      <p className="debug-panel__row">
        BADGE_RECT:{" "}
        <strong>
          {report
            ? `x=${report.badgeRect.x} y=${report.badgeRect.y} w=${report.badgeRect.width} h=${report.badgeRect.height}`
            : "—"}
        </strong>
      </p>
      <p className="debug-panel__row">
        COMPOSITION:{" "}
        {comp
          ? `centerX=${comp.centerX} headY=${comp.headTargetY} header=${comp.headerBottom}+${comp.headerClearance} badge=${comp.badgeTop}−${comp.badgeGap} band=${comp.sceneBandTop}..${comp.canvasBottom} shoulder=${comp.targetShoulderWidth} width=${comp.targetWidth}px·${comp.minWidthFrac}..${comp.maxWidthFrac}·${comp.compositionScale}`
          : "—"}
      </p>
      <p className="debug-panel__row">
        PERSON SLOT:{" "}
        {comp
          ? `x=${comp.slot.x} y=${comp.slot.y} w=${comp.slot.w} h=${comp.slot.h} bottom=${comp.slotBottom}`
          : "—"}
      </p>
      <p className="debug-panel__row">
        SOURCE: {sourceWidth ?? "?"} × {sourceHeight ?? "?"} · TUNING: {comp ? `headX=${comp.centerX} headY=${comp.headTargetY} width=${comp.targetWidth} gap=${comp.badgeGap} mult=${comp.compositionScale}` : "—"} · CLAMP: {comp ? `slot ${comp.slot.x},${comp.slot.y},${comp.slot.w},${comp.slot.h}` : "?"}
      </p>
    </div>
  );
}

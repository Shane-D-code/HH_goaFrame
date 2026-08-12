"use client";

/**
 * Builder ID portrait — the isolated portrait treatment stage for the
 * HH GOA Builder ID.
 *
 * Hosts the shared crop editor in builder mode so drag/zoom/reset keep
 * working, and surfaces the portrait pipeline's "PROCESSING PORTRAIT…" state.
 * The preview it shows uses the SAME treated portrait source as the export
 * (both are driven by `lib/builder/builderPortraitRenderer`), so the portrait
 * you adjust here is exactly the one that downloads.
 *
 * This is a Builder-only component: it never touches the Stamp pipeline.
 */

import { CropTransformState } from "@/lib/image/cropTransform";
import { DrawSource } from "@/lib/image/resize";
import { BuilderFrameInput } from "@/lib/renderer/preview";
import CropEditor from "./CropEditor";

interface BuilderIDPortraitProps {
  /** The prepared (treated) portrait source, or null while processing. */
  source: DrawSource | null;
  cropState: CropTransformState | null;
  ready: boolean;
  /** Camera selfies are auto-framed (no manual adjust); uploads are adjustable. */
  readOnly?: boolean;
  manualAdjustment?: boolean;
  builderFrame: BuilderFrameInput;
  /** True while the face analysis / portrait treatment is running. */
  processing?: boolean;
  onChange: (s: CropTransformState) => void;
}

export default function BuilderIDPortrait({
  source,
  cropState,
  ready,
  readOnly = false,
  manualAdjustment = false,
  builderFrame,
  processing = false,
  onChange,
}: BuilderIDPortraitProps) {
  return (
    <CropEditor
      mode="builder"
      source={source}
      cropState={cropState}
      ready={ready}
      readOnly={readOnly}
      manualAdjustment={manualAdjustment}
      builderFrame={builderFrame}
      hint="DRAG TO FRAME · PINCH TO ZOOM"
      showHeading={false}
      showActions={false}
      confirmLabel="BUILD MY CARD"
      confirmDisabled={!builderFrame.name.trim()}
      busyLabel={processing ? "PROCESSING PORTRAIT…" : undefined}
      onChange={onChange}
    />
  );
}

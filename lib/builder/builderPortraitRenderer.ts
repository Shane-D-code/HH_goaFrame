/**
 * Builder ID portrait render model — the single source of truth for the
 * treated portrait.
 *
 * The preview and the exported PNG both consume the SAME prepared treated
 * source produced here, so whatever the editor shows is exactly what the PNG
 * exports. There is deliberately no second rendering implementation.
 *
 * This module is ISOLATED: it only builds the treated rectangular portrait
 * source + the portrait crop. It never touches the Stamp background-removal
 * pipeline (no personCutout, no maskRefine, no Imgly, no segmentation).
 */

import type { DrawSource } from "@/lib/image/resize";
import type { SubjectAnalysis } from "@/lib/image/analyze";
import { detectBuilderFace } from "./portraitCrop";
import { treatBuilderPortraitSource } from "./portraitTreatment";

export interface PreparedBuilderPortrait {
  /**
   * The treated portrait source (same dimensions as the input). The ONLY
   * thing the Builder ID preview and export draw from.
   */
  source: DrawSource;
  /** Face analysis used for the portrait crop (null = center fallback). */
  analysis: SubjectAnalysis | null;
}

/**
 * Prepare the Builder ID portrait: detect the face, compute the portrait crop
 * and apply the colour-preserving portrait treatment. Never throws — every
 * step degrades to the previous one so the Builder ID always stays usable:
 *
 *   face detect fails  -> center-weighted portrait crop (no background removal)
 *   treatment fails    -> the raw rectangle is used, crop still applies
 */
export async function prepareBuilderPortrait(
  source: DrawSource
): Promise<PreparedBuilderPortrait> {
  const analysis = await detectBuilderFace(source);

  // Let the "PROCESSING PORTRAIT…" overlay paint before the synchronous
  // pixel pass blocks the main thread.
  await new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame === "undefined") {
      resolve();
      return;
    }
    requestAnimationFrame(() => resolve());
  });

  let treated: DrawSource = source;
  try {
    treated = treatBuilderPortraitSource(source);
  } catch {
    // The treatment is cosmetic — the raw rectangle still frames correctly.
  }

  return { source: treated, analysis };
}

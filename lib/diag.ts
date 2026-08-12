/**
 * TEMPORARY development diagnostics for the MediaPipe vision pipeline.
 *
 * Logs a linear stage timeline (1..13) plus detection / crop detail so we can
 * verify MediaPipe is actually initializing and returning usable results.
 * Every line carries the `[HHGOA-DIAG]` prefix so the whole timeline is
 * trivially greppable in the browser console or in a puppeteer console capture.
 *
 * These logs are diagnostic-only and must NOT change behaviour, crop output,
 * or the UI. Remove the call sites + this module once verification is done.
 */

const PREFIX = "[HHGOA-DIAG]";

function enabled(): boolean {
  // Browser only. Guarded so SSR/build-time module evaluation never touches
  // `window`.
  if (typeof window === "undefined") return false;
  return true;
}

export function diag(stage: string, ...rest: unknown[]): void {
  if (!enabled()) return;
  // eslint-disable-next-line no-console
  console.log(PREFIX, stage, ...rest);
}

export function diagError(stage: string, ...rest: unknown[]): void {
  if (!enabled()) return;
  // eslint-disable-next-line no-console
  console.error(PREFIX, stage, ...rest);
}

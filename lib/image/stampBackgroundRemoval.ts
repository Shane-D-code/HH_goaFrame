/**
 * STAMP person cutout via @imgly/background-removal (isnet, ONNX/WASM).
 *
 * Replaces the MediaPipe selfie_segmenter as the SOURCE of the person alpha
 * mask for stamp person mode. Everything is still on-device:
 *
 *   - the isnet_fp16 model + ONNX runtime WASM are self-hosted in
 *     public/imgly-data/ (see scripts/fetch-imgly-data.js, run by postinstall)
 *   - inference runs in the browser via onnxruntime-web (wasm backend)
 *   - the original photo never leaves the device
 *
 * The model is created lazily and cached by the library for the session
 * (`init` is memoized on the resolved config), so the heavy 100 MB load +
 * session build happens exactly once. `preloadStampPersonModel()` starts that
 * work as early as possible (before the user even finishes reviewing the
 * photo) so a later `removeStampPersonBackground` is instant.
 *
 * `removeStampPersonBackground` returns a transparent RGBA cutout canvas
 * (person opaque, background alpha 0) at the input canvas resolution. Results
 * are cached per input canvas — the same image never triggers two concurrent
 * model runs, and a failed run is never cached so a retry is possible.
 *
 * Any failure collapses to `null` (the caller falls back to the photo window),
 * never a crash. `lastImglyFailureReason()` explains why for ?debugPerson.
 */

import { diag, diagError } from "@/lib/diag";

/**
 * Resolved imgly configuration. The model asset path and publicPath must match
 * what scripts/fetch-imgly-data.js downloaded:
 *   model "isnet_fp16" (medium) + CPU ort-wasm-simd-threaded.
 * Change model here AND re-run `npm run imgly-data`.
 *
 * publicPath is the SITE-RELATIVE asset root; `imglyConfig()` turns it into the
 * absolute URL the library requires (`new URL(chunk, base)` needs a full base).
 */
export const STAMP_IMGLAY_CONFIG = {
  model: "isnet_fp16" as const,
  publicPath: "/imgly-data/",
  device: "cpu" as const,
  /**
   * Run the ONNX session inside a Web Worker so inference never blocks the
   * main thread / UI. Requires cross-origin isolation (COOP/COEP in
   * next.config.ts) — without it ort warns and falls back to main-thread,
   * single-threaded wasm. When crossOriginIsolated is unavailable the
   * pipeline still works (just slower), never breaks.
   */
  proxyToWorker: true,
};

/** Absolute URL form of STAMP_IMGLAY_CONFIG.publicPath (browser-only). */
function imglyConfig(): typeof STAMP_IMGLAY_CONFIG {
  return {
    ...STAMP_IMGLAY_CONFIG,
    publicPath: new URL(STAMP_IMGLAY_CONFIG.publicPath, window.location.href).href,
  };
}

let lastImglyFailure: string | null = null;

/** Why the most recent removal returned null (surfaced by ?debugPerson). */
export function lastImglyFailureReason(): string | null {
  return lastImglyFailure;
}

type Imgly = typeof import("@imgly/background-removal");

let imglyPromise: Promise<Imgly> | null = null;

/** Lazily load the (browser-bundled) imgly API once for the session. */
function getImgly(): Promise<Imgly> {
  if (!imglyPromise) {
    imglyPromise = import("@imgly/background-removal").catch((err) => {
      imglyPromise = null;
      diagError("imgly background-removal module import FAILED", err);
      throw err;
    });
  }
  return imglyPromise;
}

/**
 * Warm the model: fetch the chunks + build the ONNX session so the first
 * removeBackground is fast. Safe to call repeatedly; the library memoizes the
 * init. Returns false on failure (the pipeline falls back to the photo).
 */
export async function preloadStampPersonModel(): Promise<boolean> {
  try {
    const imgly = await getImgly();
    await imgly.preload(imglyConfig());
    diag("imgly background-removal model preloaded", imglyConfig());
    return true;
  } catch (err) {
    lastImglyFailure = `imgly background-removal init failed: ${errMessage(err)}`;
    diagError("imgly model preload FAILED (photo fallback)", err);
    return false;
  }
}

/** Decode the PNG-with-alpha Blob into an HTMLCanvasElement. */
async function decodeCutoutBlob(blob: Blob): Promise<HTMLCanvasElement | null> {
  const toCanvas = (bitmap: ImageBitmap | HTMLImageElement, w: number, h: number) => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0);
    return c;
  };

  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(blob);
      try {
        const c = toCanvas(bmp, bmp.width, bmp.height);
        return c;
      } finally {
        bmp.close();
      }
    } catch (err) {
      diagError("createImageBitmap(cutout blob) FAILED — falling back to Image", err);
    }
  }

  try {
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("image-decode-failed"));
        img.src = url;
      });
      return toCanvas(img, img.naturalWidth, img.naturalHeight);
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch (err) {
    diagError("imgly cutout decode FAILED", err);
    return null;
  }
}

/**
 * One in-flight removal per input canvas (never two concurrent model runs for
 * the same image). A failed run is evicted so a later call can retry.
 */
const removalCache = new WeakMap<CanvasImageSource, Promise<HTMLCanvasElement | null>>();

/**
 * Remove the background from an analysis canvas and return the transparent
 * person cutout (RGBA, person opaque + soft edge, background alpha 0) at the
 * same resolution as `canvas`. Returns null on any failure.
 *
 * imgly's `ImageSource` type doesn't accept a canvas, so we hand it the raw
 * pixels as an `image/x-rgba8` Blob (width/height in the MIME params) — this
 * skips any PNG encode/decode roundtrip entirely. The result comes back as an
 * `image/x-rgba8` Blob of H*W*4 bytes which we wrap straight into a canvas.
 */
export function removeStampPersonBackground(
  canvas: HTMLCanvasElement
): Promise<HTMLCanvasElement | null> {
  const cached = removalCache.get(canvas);
  if (cached) return cached;

  const promise = (async () => {
    diag("imgly removeBackground started", {
      canvasW: canvas.width,
      canvasH: canvas.height,
    });
    try {
      const imgly = await getImgly();
      const blob = await imgly.removeBackground(rgba8Blob(canvas), {
        ...imglyConfig(),
        output: { format: "image/x-rgba8" },
      });
      const cutout = blob.type.startsWith("image/x-rgba8")
        ? await rgba8BlobToCanvas(blob)
        : await decodeCutoutBlob(blob);
      diag("imgly removeBackground done", {
        cutoutW: cutout?.width ?? 0,
        cutoutH: cutout?.height ?? 0,
      });
      if (!cutout) {
        lastImglyFailure = "imgly removal produced an undecodable cutout";
      }
      return cutout;
    } catch (err) {
      lastImglyFailure = `imgly removeBackground failed: ${errMessage(err)}`;
      diagError("imgly removeBackground FAILED (photo fallback)", err);
      return null;
    } finally {
      removalCache.delete(canvas);
    }
  })();

  removalCache.set(canvas, promise);
  return promise;
}

/** Raw RGBA bytes of a canvas as an `image/x-rgba8;width=W;height=H` Blob. */
function rgba8Blob(canvas: HTMLCanvasElement): Blob {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no 2d context for imgly input");
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return new Blob([data.data], {
    type: `image/x-rgba8;width=${canvas.width};height=${canvas.height}`,
  });
}

/** Wrap an `image/x-rgba8;width=W;height=H` Blob back into a canvas. */
async function rgba8BlobToCanvas(blob: Blob): Promise<HTMLCanvasElement | null> {
  const params: Record<string, string> = {};
  for (const part of blob.type.split(";").slice(1)) {
    const eq = part.indexOf("=");
    if (eq > 0) params[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
  const w = parseInt(params["width"], 10);
  const h = parseInt(params["height"], 10);
  if (!(w > 0 && h > 0)) {
    throw new Error(`imgly cutout has no usable rgba8 dims: ${blob.type}`);
  }
  const bytes = new Uint8ClampedArray(await blob.arrayBuffer());
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("no 2d context for imgly cutout");
  ctx.putImageData(new ImageData(bytes, w, h), 0, 0);
  return c;
}

function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

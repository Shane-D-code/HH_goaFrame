# HH Goa 2026 — Frame / Builder ID Generator

Turn a photo into an HH Goa 2026 **builder stamp** or a **builder ID card**, entirely in the browser. No login, no backend, no uploads — every pixel is rendered client-side and your photo never leaves your device.

- Stamp: 1440×1800 → 1080×1350 PNG (4:5 portrait)
- Builder ID card: 1440×1800 → 1080×1350 PNG
- JPG / PNG / HEIC (via bundled `heic2any`)
- Camera capture with graceful fallback, smart cover-crop, PNG download, X share intent
- Local vision pipeline (person segmentation → face detection → smart crop), models lazy-loaded and self-hosted
- Offline deterministic builder-class generator (MODEL WHISPERER, SYSTEMS ALCHEMIST, …)

## Getting Started

```bash
npm install   # postinstall copies the MediaPipe wasm + fetches the tiny models
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## Production

```bash
npm run build
npm run start
```

## How it works

Everything runs in the client:

1. **Decode** — `lib/image/decode.ts` draws the file into an image, with a native-HEIC fast path (Chrome/Safari) and a `heic2any` fallback.
2. **Resize** — `lib/image/resize.ts` caps sources at 2048px to bound memory.
3. **Analyze** — `lib/image/analyze.ts` finds the subject on a ≤1024px working copy so the crop follows the person, never a fixed centre. The chain is:
   - **Person segmentation** (self-hosted MediaPipe selfie-segmenter, ~240 kB) — connected-component regions on a coarse block grid; degenerate full-frame masks are rejected so the chain falls through
   - **Face detection** (self-hosted BlazeFace full-range, ~1 MB, multi-face) — only downloaded if segmentation fails; multiple faces are treated as a group
   - **Smart cover crop** — saliency + skin-tone, the original fallback
   
   Models are loaded lazily after you pick a photo (the landing page ships zero ML bytes) and cached for the session. If a model can't load, the chain just drops to the next level — the app always produces a result.
4. **Crop** — `lib/image/crop.ts`'s `calculateSmartCrop(source, w, h, analysis)` is the single source of truth: one `CropRect` is computed per mode and shared by the preview, both renderers, and the exported PNG. It returns `{ sx, sy, sw, sh, method, subjectCenterX, subjectCenterY, subjectBounds }` where `method` is `segmentation | group | face | smart | center`.

   Append `?debugCrop=true` to any URL to open a debug panel and expose `window.__hhgoaDebug` (`{ method, analysis, crop, source }`) for inspecting the subject boxes and crop coordinates.
5. **Render** — `lib/renderer/` composes the stamp (postage perforation punched as real circle geometry, screen-print keylines, hand-drawn palm/sun/wave motifs) and the builder card, then exports a true PNG via `canvas.toBlob` (never a DOM screenshot).
6. **Fonts** — next/font self-hosted Bodoni Moda + Space Mono, resolved at runtime to CSS variables so canvas text matches the UI.

## Testing

The visual suite drives headless Chrome against a running production build:

```bash
npm run build && npm run start
node scripts/visual-test.js        # 7 scenarios -> scripts/out/*.png
node scripts/camera-test.js        # camera flow (fake media stream) -> scripts/out/camera-test.png
node scripts/crop-dump.js test/person-*.svg test/group-3.svg test/no-person.svg   # prints method + crop per fixture
node scripts/verify-ml.js [img]    # vision chain: segmentation / face / crop fallback
node scripts/verify-ml.js [img] --no-seg   # force the face-detection fallback
node scripts/verify-ml.js [img] --no-ml    # force the smart-crop fallback
python3 scripts/analyze-img.py     # pixel/color-presence checks
```

`scripts/crop-dump.js` proves the crop is data-driven: the subject's horizontal position must move the crop (`person-left` → `sx≈0`, `person-center` → `sx≈300`, `person-right` → `sx≈600` on the 1600×1000 fixtures), groups must be framed as a unit, and the cross-checked `renderDraw` coordinates must equal the debug crop (preview = PNG).

Note: `puppeteer-core` is a devDependency used only for these tests. `npm run models` re-fetches the model assets; if the network is unavailable the app still works and falls back to the smart crop.

## Stack

Next.js 16 (App Router, Turbopack), React 19, TypeScript, canvas 2D, MediaPipe Tasks Vision, heic2any, puppeteer-core (dev).

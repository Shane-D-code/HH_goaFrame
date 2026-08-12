/**
 * Fetches the @imgly/background-removal model + ONNX runtime assets into
 * public/imgly-data/ so the stamp person cutout is FULLY self-hosted.
 *
 * The npm package ships an EMPTY resources.json — the model/wasm are fetched
 * from imgly's CDN at runtime by default. This script downloads only the
 * chunks needed for the configured model ("medium" -> isnet_fp16) and the CPU
 * ONNX runtime, then writes a trimmed resources.json describing just those
 * assets.
 *
 * The data package is a set of 4MB hash-named chunk files; resources.json maps
 * each logical asset (/models/isnet_fp16, /onnxruntime-web/ort-wasm-*) to its
 * chunks. Keep the chunk structure EXACTLY as shipped: the runtime checks each
 * chunk's size against its offsets.
 *
 * If you change STAMP_IMGLAY_CONFIG.model in lib/image/stampBackgroundRemoval.ts
 * (e.g. to "small"/isnet_quint8 or "large"/isnet), re-run `npm run imgly-data`
 * (or `npm install`) so the new model's chunks are present.
 *
 * A failed fetch is non-fatal: the stamp pipeline degrades to the smart-crop
 * photo window (same behaviour as a missing MediaPipe model).
 */
const fs = require("fs");
const path = require("path");

const VERSION = "1.7.0";
const BASE = `https://staticimgly.com/@imgly/background-removal-data/${VERSION}/dist`;
const OUT = path.join(__dirname, "..", "public", "imgly-data");

/** Logical assets required for model="medium" (isnet_fp16) + CPU (wasm) inference. */
const NEEDED = [
  "/models/isnet_fp16",
  "/onnxruntime-web/ort-wasm-simd-threaded.wasm",
  "/onnxruntime-web/ort-wasm-simd-threaded.mjs",
];

async function downloadToBuffer(url, attempts = 3) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      lastErr = err;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 800 * (i + 1)));
    }
  }
  throw lastErr;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });

  const resourceMap = JSON.parse(
    (await downloadToBuffer(`${BASE}/resources.json`)).toString("utf8")
  );

  const kept = {};
  const chunkNames = new Set();
  for (const key of NEEDED) {
    const entry = resourceMap[key];
    if (!entry) {
      console.error(`WARN ${key} not present in resources.json (CDN layout changed?)`);
      continue;
    }
    kept[key] = entry;
    for (const c of entry.chunks) chunkNames.add(c.name);
  }
  if (!Object.keys(kept).length) {
    throw new Error("no imgly resources resolved from resources.json");
  }

  const chunkByKey = {};
  for (const entry of Object.values(kept)) {
    for (const c of entry.chunks) chunkByKey[c.name] = c;
  }

  let downloaded = 0;
  let skipped = 0;
  for (const name of chunkNames) {
    const dest = path.join(OUT, name);
    const want = chunkByKey[name].offsets[1] - chunkByKey[name].offsets[0];
    if (fs.existsSync(dest) && fs.statSync(dest).size === want) {
      skipped++;
      continue;
    }
    console.log(`fetch ${name} …`);
    const tmp = `${dest}.tmp`;
    fs.writeFileSync(tmp, await downloadToBuffer(`${BASE}/${name}`));
    fs.renameSync(tmp, dest);
    downloaded++;
  }

  fs.writeFileSync(path.join(OUT, "resources.json"), JSON.stringify(kept));
  const total = Object.values(kept).reduce((n, e) => n + e.size, 0);
  console.log(
    `imgly-data ready: ${Object.keys(kept).length} assets, ` +
      `${(total / 1024 / 1024).toFixed(1)} MB, ${downloaded} chunk(s) downloaded, ${skipped} skipped`
  );
})().catch((e) => {
  console.error("IMGLAY DATA FETCH FAILED:", e.message);
  console.error("The stamp still works — it falls back to the smart-crop photo window.");
  process.exit(0);
});

/**
 * Copies the MediaPipe WASM runtime (installed via @mediapipe/tasks-vision)
 * into public/mediapipe/wasm so the app self-hosts it (no CDN dependency).
 * Runs automatically on `npm install` via postinstall.
 */
const fs = require("fs");
const path = require("path");

const SRC = path.join(
  __dirname,
  "..",
  "node_modules",
  "@mediapipe",
  "tasks-vision",
  "wasm"
);
const DST = path.join(__dirname, "..", "public", "mediapipe", "wasm");

const FILES = [
  "vision_wasm_internal.js",
  "vision_wasm_internal.wasm",
  "vision_wasm_nosimd_internal.js",
  "vision_wasm_nosimd_internal.wasm",
];

if (!fs.existsSync(SRC)) {
  console.error("skip copy-wasm: @mediapipe/tasks-vision not installed yet");
  process.exit(0);
}

fs.mkdirSync(DST, { recursive: true });
for (const f of FILES) {
  const src = path.join(SRC, f);
  const dst = path.join(DST, f);
  if (!fs.existsSync(src)) {
    console.error(`skip copy-wasm: ${f} not found in package`);
    continue;
  }
  fs.copyFileSync(src, dst);
  console.log(`copied ${f}`);
}

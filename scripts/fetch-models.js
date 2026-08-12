/**
 * Fetches the small MediaPipe model assets used by the local vision pipeline
 * into public/models/ so the app can self-host them (no CDN dependency).
 *
 * The app still works if a model file is missing: the pipeline falls back to
 * face detection -> smart crop -> center crop.
 */
const https = require("https");
const fs = require("fs");
const path = require("path");

const OUT = path.join(__dirname, "..", "public", "models");

const MODELS = [
  {
    file: "selfie_segmenter.tflite",
    url: "https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite",
  },
  {
    file: "blaze_face_full_range.tflite",
    url: "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_full_range/float16/1/blaze_face_full_range.tflite",
  },
  {
    file: "pose_landmarker_lite.task",
    url: "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
  },
];

function download(url, dest) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest);
    https
      .get(url, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`GET ${url} -> ${res.statusCode}`));
          return;
        }
        res.pipe(file);
        file.on("finish", () => file.close(() => resolve()));
      })
      .on("error", (err) => {
        fs.unlink(dest, () => {});
        reject(err);
      });
  });
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  for (const m of MODELS) {
    const dest = path.join(OUT, m.file);
    if (fs.existsSync(dest) && fs.statSync(dest).size > 100_000) {
      console.log(`skip ${m.file} (already present)`);
      continue;
    }
    console.log(`fetch ${m.file} …`);
    await download(m.url, dest);
    const kb = Math.round(fs.statSync(dest).size / 1024);
    console.log(`  saved ${m.file} (${kb} kB)`);
  }
  console.log("DONE");
})().catch((e) => {
  console.error("MODEL FETCH FAILED:", e.message);
  console.error("The app will still work — it will use the face/smart-crop fallbacks.");
  process.exit(0);
});

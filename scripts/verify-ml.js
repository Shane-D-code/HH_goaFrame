/**
 * ML pipeline verification.
 *
 * Exercises the local vision fallback chain against a running app:
 *
 *   default    -> segmentation success path
 *   --no-seg   -> segmentation model blocked, face detection path
 *   --no-ml    -> both models blocked, smart/center crop path
 *
 * Usage:
 *   npm run build && npm run start
 *   node scripts/verify-ml.js [imagePath] [--no-seg|--no-ml]
 *
 * Reports: whether ML assets stay off the initial landing page, which
 * pipeline label was reached, and whether a result was generated.
 */
const puppeteer = require("puppeteer-core");
const path = require("path");

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = "http://localhost:3000";

const args = process.argv.slice(2);
const image = args.find((a) => !a.startsWith("--")) || path.join(__dirname, "../test/selfie.svg");
const noSeg = args.includes("--no-seg");
const noMl = args.includes("--no-ml");

async function setFile(page, filePath) {
  const abs = path.resolve(filePath);
  const client = await page.createCDPSession();
  const { root } = await client.send("DOM.getDocument");
  const { nodeId } = await client.send("DOM.querySelector", {
    nodeId: root.nodeId,
    selector: 'input[type="file"][accept="image/*,.heic,.heif"]',
  });
  await client.send("DOM.setFileInputFiles", { nodeId, files: [abs] });
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 1400 });

  const reqs = [];
  page.on("request", (r) => reqs.push(r.url()));

  if (noSeg || noMl) {
    await page.setRequestInterception(true);
    page.on("request", (r) => {
      const isModel = r.url().includes("selfie_segmenter.tflite") || r.url().includes("blaze_face_full_range.tflite");
      if (noMl ? isModel : r.url().includes("selfie_segmenter.tflite")) {
        r.abort();
      } else {
        r.continue();
      }
    });
  }

  await page.goto(BASE, { waitUntil: "networkidle0" });

  const initialMl = reqs.filter((u) => u.includes("mediapipe") || u.includes(".tflite") || u.includes("tasks-vision"));
  console.log("ML assets on initial landing load:", initialMl.length);

  await setFile(page, image);

  // Uploads open the crop editor on the smart crop; confirm it once the
  // analysis finishes and the button is enabled so processing (and the
  // pipeline label) can run.
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll("button")].some(
        (b) =>
          b.textContent.includes("GENERATE STAMP") &&
          b.offsetParent !== null &&
          !b.disabled
      ),
    { timeout: 60000 }
  );
  await page.evaluate(() => {
    const b = [...document.querySelectorAll("button")].find(
      (el) => el.textContent.includes("GENERATE STAMP") && el.offsetParent !== null
    );
    if (b) b.click();
  });

  let pipeline = "UNSEEN";
  try {
    await page.waitForFunction(
      () => document.querySelector(".processing__pipeline")?.textContent?.length,
      { timeout: 40000 }
    );
    pipeline = await page.$eval(".processing__pipeline", (el) => el.textContent);
  } catch {}

  const gotResult = await page
    .waitForSelector(".result__image img", { timeout: 60000 })
    .then(() => true)
    .catch(() => false);

  const mlFetched = reqs.filter((u) => u.includes("mediapipe") || u.includes(".tflite") || u.includes("tasks-vision"));
  console.log("pipeline label:", pipeline);
  console.log("ML assets fetched after photo:", mlFetched.length);
  console.log("result reached:", gotResult);
  console.log(gotResult ? "PASS" : "FAIL");
  await browser.close();
  process.exit(gotResult ? 0 : 1);
})().catch((e) => {
  console.error("VERIFY FAILED:", e);
  process.exit(1);
});

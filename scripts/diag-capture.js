/**
 * MediaPipe diagnostics capture.
 *
 * Drives the app against a running server for the four comparison cases:
 *
 *   A. centered selfie   (test/selfie.svg)
 *   B. person on left    (test/person-left.svg)
 *   C. person on right   (test/person-right.svg)
 *   D. three-person      (test/group-3.svg)
 *
 * Captures the full [HHGOA-DIAG] console timeline (stages 1..13), any page
 * errors, whether the WebGL "OpenGL error checking is disabled" warning
 * appeared, the window.__hhgoaDebug detection/crop data and the final
 * renderer drawImage crop.
 *
 * Usage:
 *   node scripts/diag-capture.js [image1] [image2] ...
 */
const puppeteer = require("puppeteer-core");
const path = require("path");

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = "http://localhost:3000";

const STAGE_KEYS = [
  "1 MediaPipe initialization started",
  "2 WASM files loaded",
  "3 Vision task/model initialized",
  "4 Image analysis started",
  "5 Segmentation executed",
  "6 Segmentation result received",
  "7 Segmentation detected person regions",
  "8 Segmentation person bounding boxes",
  "5 Face detection executed",
  "6 Face detection result received",
  "7 Detected faces",
  "8 Face bounding boxes",
  "9 Crop calculation started",
  "10 Crop method selected",
  "11 Final crop coordinates",
  "12 Canvas rendering started",
  "13 PNG export completed",
];

const args = process.argv.slice(2);
const cases = args.length
  ? args
  : [
      ["A centered selfie", path.join(__dirname, "../test/selfie.svg")],
      ["B person on left", path.join(__dirname, "../test/person-left.svg")],
      ["C person on right", path.join(__dirname, "../test/person-right.svg")],
      ["D three-person", path.join(__dirname, "../test/group-3.svg")],
    ].map(([, p]) => p);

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

async function run(browser, filePath, index) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 1400 });

  const diagLogs = [];
  const pageErrors = [];
  let glWarning = false;
  page.on("console", async (m) => {
    const text = m.text();
    if (text.includes("[HHGOA-DIAG]")) {
      const args = [];
      for (const a of m.args()) {
        try {
          const v = await a.jsonValue();
          args.push(v === undefined ? "undefined" : JSON.stringify(v));
        } catch {
          args.push(String(a));
        }
      }
      diagLogs.push({ type: m.type(), args });
    }
    if (text.includes("OpenGL error checking is disabled")) glWarning = true;
  });
  page.on("pageerror", (e) => pageErrors.push(String(e)));

  await page.goto(`${BASE}/?debugCrop=true`, { waitUntil: "networkidle0" });
  await setFile(page, filePath);

  // Uploads open the crop editor on the smart crop; confirm it once the
  // analysis finishes so processing (and the pipeline label) can run.
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll("button")].some(
        (b) =>
          b.textContent.includes("GENERATE STAMP") &&
          b.offsetParent !== null &&
          !b.disabled
      ),
    { timeout: 90000 }
  );
  await page.evaluate(() => {
    const b = [...document.querySelectorAll("button")].find(
      (el) => el.textContent.includes("GENERATE STAMP") && el.offsetParent !== null
    );
    if (b) b.click();
  });

  await page
    .waitForFunction(() => !!window.__hhgoaDebug && !!window.__hhgoaDebug.crop, {
      timeout: 120000,
    })
    .catch(() => {});
  await page
    .waitForSelector(".result__image img", { timeout: 60000 })
    .catch(() => {});

  const dbg = await page.evaluate(() => window.__hhgoaDebug || null);
  await page.close();

  console.log(`\n=== CASE ${index}: ${path.basename(filePath)} ===`);
  for (const l of diagLogs) {
    const line = [l.args[0], ...l.args.slice(1)].join(" ");
    console.log(`  [${l.type}] ${line}`);
  }
  if (glWarning) console.log(`  [info] WebGL warning seen (not a failure): OpenGL error checking is disabled`);
  if (pageErrors.length) {
    const short = pageErrors.map((e) => e.split("\n")[0]);
    console.log(`  [pageerror] ${short.join("\n  [pageerror] ")}`);
  } else {
    console.log(`  [info] no page errors`);
  }

  const c = dbg?.crop;
  const a = dbg?.analysis;
  if (c && a) {
    const boxes = (a.subjects ?? [])
      .map(
        (s) => `(${s.x.toFixed(3)},${s.y.toFixed(3)},${s.w.toFixed(3)},${s.h.toFixed(3)})`
      )
      .join(" ");
    console.log(
      `  SUMMARY method=${dbg.method} subjects=${a.subjects?.length ?? 0} confidence=${(a.confidence ?? 0).toFixed(3)}`
    );
    console.log(`    combined=${a.combined ? `(x${a.combined.x.toFixed(3)} y${a.combined.y.toFixed(3)} w${a.combined.w.toFixed(3)} h${a.combined.h.toFixed(3)})` : "none"}`);
    console.log(`    boxes=${boxes}`);
    console.log(
      `    crop sx=${c.sx.toFixed(1)} sy=${c.sy.toFixed(1)} sw=${c.sw.toFixed(1)} sh=${c.sh.toFixed(1)}` +
        ` subjectCenter=(${(c.subjectCenterX ?? 0).toFixed(3)},${(c.subjectCenterY ?? 0).toFixed(3)})`
    );
  } else {
    console.log(`  SUMMARY no crop data captured (debug hook not ready)`);
  }

  const missing = STAGE_KEYS.filter((k) => !diagLogs.some((l) => String(l.args[1] ?? "").startsWith(`"${k}`)));
  if (missing.length) console.log(`  MISSING STAGES: ${missing.join(" | ")}`);
  else console.log(`  STAGES: all observed`);
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });
  for (let i = 0; i < cases.length; i++) {
    await run(browser, cases[i], i + 1);
  }
  await browser.close();
})().catch((e) => {
  console.error("DIAG FAILED:", e);
  process.exit(1);
});

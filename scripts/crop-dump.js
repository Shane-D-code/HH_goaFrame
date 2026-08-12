/**
 * Crop verification.
 *
 * Drives the app against the running server and reports the ACTUAL crop the
 * pipeline chose for each image, via the ?debugCrop=true hook
 * (window.__hhgoaDebug). Cross-checks the final render by intercepting
 * ctx.drawImage on the export canvas.
 *
 * Usage:
 *   node scripts/crop-dump.js [image1] [image2] ... [--no-seg]
 */
const puppeteer = require("puppeteer-core");
const path = require("path");

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = "http://localhost:3000";

const args = process.argv.slice(2);
const noSeg = args.includes("--no-seg");
const filtered = args.filter((a) => a !== "--no-seg");
if (!filtered.length) {
  filtered.push(
    path.join(__dirname, "../test/person-left.svg"),
    path.join(__dirname, "../test/person-center.svg"),
    path.join(__dirname, "../test/person-right.svg"),
    path.join(__dirname, "../test/group-3.svg"),
    path.join(__dirname, "../test/no-person.svg")
  );
}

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

  await page.evaluateOnNewDocument(() => {
    const proto = CanvasRenderingContext2D.prototype;
    const orig = proto.drawImage;
    proto.drawImage = function (...args) {
      try {
        const src = args[0];
        const isImg =
          src &&
          (src instanceof HTMLCanvasElement ||
            src instanceof HTMLImageElement ||
            (typeof ImageBitmap !== "undefined" && src instanceof ImageBitmap));
        if (isImg && args.length === 9) {
          const srcW = src.width || src.naturalWidth;
          const srcH = src.height || src.naturalHeight;
          if (args[1] !== 0 || args[2] !== 0 || args[3] !== srcW || args[4] !== srcH) {
            window.__crops = window.__crops || [];
            window.__crops.push({ sx: args[1], sy: args[2], sw: args[3], sh: args[4] });
          }
        }
      } catch {}
      return orig.apply(this, args);
    };
  });

  if (noSeg) {
    await page.setRequestInterception(true);
    page.on("request", (r) => {
      if (r.url().includes("selfie_segmenter.tflite")) r.abort();
      else r.continue();
    });
  }

  try {
    await page.goto(`${BASE}/?debugCrop=true`, { waitUntil: "networkidle0" });
    await setFile(page, filePath);

    // Uploads open the crop editor on the smart crop. Confirm it once the
    // analysis is done and the button becomes enabled, then wait for the
    // export render.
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

    // Wait for the result render so the drawImage cross-check is populated.
    await page
      .waitForSelector(".result__image img", { timeout: 60000 })
      .catch(() => {});
    const dbg = await page.evaluate(() => window.__hhgoaDebug || null);
    const crops = await page.evaluate(() => window.__crops || []);

    console.log(`[${index}] ${path.basename(filePath)}`);
    if (dbg?.crop) {
      const c = dbg.crop;
      const a = dbg.analysis;
      console.log(
        `  method=${dbg.method} subjects=${a?.subjects?.length ?? 0}` +
          (a?.method === "group" ? " (GROUP)" : "") +
          ` subjectBounds=${a?.combined ? `x${a.combined.x.toFixed(3)} y${a.combined.y.toFixed(3)} w${a.combined.w.toFixed(3)} h${a.combined.h.toFixed(3)}` : "none"}`
      );
      if (a?.subjects?.length) {
        console.log(
          "  subjectBoxes=" +
            a.subjects
              .map(
                (s) =>
                  `(x${s.x.toFixed(3)} y${s.y.toFixed(3)} w${s.w.toFixed(3)} h${s.h.toFixed(3)})`
              )
              .join(" ")
        );
      }
      console.log(
        `  crop sx=${c.sx.toFixed(1)} sy=${c.sy.toFixed(1)} sw=${c.sw.toFixed(1)} sh=${c.sh.toFixed(1)}`
      );
    } else {
      console.log(`[${index}] ${path.basename(filePath)}: NO CROP (debug not ready)`);
    }

    const photoCrops = crops.filter((c) => c.sw > 500 && c.sh > 500);
    if (photoCrops.length) {
      const c = photoCrops[photoCrops.length - 1];
      console.log(`  renderDraw sx=${c.sx.toFixed(1)} sy=${c.sy.toFixed(1)} sw=${c.sw.toFixed(1)} sh=${c.sh.toFixed(1)}`);
    }
  } finally {
    await page.close();
  }
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });
  for (let i = 0; i < filtered.length; i++) {
    await run(browser, filtered[i], i + 1);
  }
  await browser.close();
})().catch((e) => {
  console.error("DUMP FAILED:", e);
  process.exit(1);
});

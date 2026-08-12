/**
 * Read-only builder preview canvas check.
 *
 * The interactive crop editor no longer exists; the Builder ID form shows a
 * read-only auto-framed preview. This script samples the preview's photo and
 * frame layers to confirm the photo fills the builder photo window
 * ({x:72, y:306, w:1296, h:774} on the 1440×1800 card canvas) and the frame
 * artwork surrounds it.
 *
 * Usage:
 *   node scripts/editor-canvas-check.js
 */
const puppeteer = require("puppeteer-core");
const path = require("path");

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = "http://localhost:3000";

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
  await page.setViewport({ width: 1440, height: 1600 });
  await page.goto(BASE, { waitUntil: "networkidle0" });
  await page.click(".mode__card:nth-child(2)");
  await setFile(page, path.join(__dirname, "../test/selfie.svg"));
  await page.waitForSelector(".crop-editor__stage--builder", { timeout: 30000 });

  // Wait until the photo layer has actually been drawn into the window.
  await page.waitForFunction(
    () => {
      const photo = document.querySelector(".crop-editor__layer--photo");
      if (!photo) return false;
      const ctx = photo.getContext("2d");
      const scale = photo.width / 1440;
      const p = { x: Math.round(720 * scale), y: Math.round(693 * scale) };
      return Array.from(ctx.getImageData(p.x, p.y, 1, 1).data)[3] > 0;
    },
    { timeout: 30000 }
  );
  await new Promise((r) => setTimeout(r, 400));

  const report = await page.evaluate(() => {
    const photo = document.querySelector(".crop-editor__layer--photo");
    const frame = document.querySelector(".crop-editor__layer--frame");
    const W = photo.width, H = photo.height;
    const scale = W / 1440;
    const px = (fullX, fullY) => ({ x: Math.round(fullX * scale), y: Math.round(fullY * scale) });
    const sample = (ctx, p) => Array.from(ctx.getImageData(p.x, p.y, 1, 1).data);
    const pctx = photo.getContext("2d");
    const fctx = frame.getContext("2d");
    const pts = {
      canvasCenter: px(720, 900),
      windowCenter: px(720, 693),
      windowTopLeft: px(72, 306),
      windowBottomRight: px(1368, 1080),
      outerCorner: px(8, 8),
    };
    const out = { W, H, scale };
    for (const [k, p] of Object.entries(pts)) {
      out[k] = { px: p, photo: sample(pctx, p), frame: sample(fctx, p) };
    }
    return out;
  });
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
})().catch((e) => {
  console.error("ERR", e);
  process.exit(1);
});

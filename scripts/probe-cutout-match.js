const puppeteer = require("puppeteer-core");
const path = require("path");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = "http://localhost:3000";

async function setFile(page, filePath) {
  const abs = path.resolve(filePath);
  const client = await page.createCDPSession();
  const { root } = await client.send("DOM.getDocument", { depth: -1, pierce: true });
  const { nodeId } = await client.send("DOM.querySelector", {
    nodeId: root.nodeId,
    selector: 'input[type="file"][accept="image/*,.heic,.heif"]',
  });
  await client.send("DOM.setFileInputFiles", { nodeId, files: [abs] });
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: "new", args: ["--no-sandbox"] });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844 });
  await page.goto(`${BASE}?debugPerson=true&debugCrop=true`, { waitUntil: "networkidle0" });
  await setFile(page, path.join(__dirname, "../test/real-portrait.jpg"));
  await page.waitForSelector(".crop-editor__layer--person", { timeout: 90000 });

  await page.waitForFunction(() => {
    const b = [...document.querySelectorAll("button")].find((el) => el.textContent.includes("GENERATE STAMP") && el.offsetParent !== null);
    return b && !b.disabled;
  }, { timeout: 90000 });
  await page.evaluate(() => {
    const b = [...document.querySelectorAll("button")].find((el) => el.textContent.includes("GENERATE STAMP") && el.offsetParent !== null);
    if (b) b.click();
  });
  await page.waitForSelector(".result__image img", { timeout: 90000 });
  await new Promise((r) => setTimeout(r, 500));

  const result = await page.evaluate(async () => {
    const loadImg = (src) =>
      new Promise((res, rej) => {
        const i = new Image();
        i.onload = () => res(i);
        i.onerror = rej;
        i.src = src;
      });

    const dbg = window.__hhgoaDebug;
    const cutout = await loadImg(dbg.person.cutoutDataUrl);
    const cc = document.createElement("canvas");
    cc.width = cutout.naturalWidth;
    cc.height = cutout.naturalHeight;
    const cctx = cc.getContext("2d");
    cctx.drawImage(cutout, 0, 0);
    const cd = cctx.getImageData(0, 0, cc.width, cc.height).data;

    const sampleCutout = (fx, fy) => {
      const x = Math.floor(fx * cc.width);
      const y = Math.floor(fy * cc.height);
      const o = (y * cc.width + x) * 4;
      return { r: cd[o], g: cd[o + 1], b: cd[o + 2], a: cd[o + 3] };
    };

    const img = document.querySelector(".result__image img");
    const ec = document.createElement("canvas");
    ec.width = img.naturalWidth;
    ec.height = img.naturalHeight;
    const ectx = ec.getContext("2d");
    ectx.drawImage(img, 0, 0);
    const ed = ectx.getImageData(0, 0, ec.width, ec.height).data;
    const W = ec.width, H = ec.height;
    const sampleExport = (fx, fy) => {
      const x = Math.floor(fx * W);
      const y = Math.floor(fy * H);
      const o = (y * W + x) * 4;
      return { r: ed[o], g: ed[o + 1], b: ed[o + 2] };
    };

    // Person rect in the export (fit at 1440x1800, export = 0.75 scale).
    const fit = dbg.person.fit;
    const b = dbg.person.bounds;
    const sx = fit.x * 0.75, sy = fit.y * 0.75, sw = fit.w * 0.75, sh = fit.h * 0.75;

    // Person rect relative point (fu,fv) -> cutout pixel via the bounds rect.
    const cutoutAt = (fu, fv) => {
      const cx = b.x + fu * b.w;
      const cy = b.y + fv * b.h;
      return sampleCutout(cx / cc.width, cy / cc.height);
    };
    const exportAt = (fu, fv) => sampleExport((sx + fu * sw) / W, (sy + fv * sh) / H);

    const cutoutTorso = cutoutAt(0.5, 0.65);
    const exportTorso = exportAt(0.5, 0.65);
    const cutoutHead = cutoutAt(0.5, 0.08);
    const exportHead = exportAt(0.5, 0.08);
    const cutoutLower = cutoutAt(0.3, 0.9);
    const exportLower = exportAt(0.3, 0.9);

    // Artwork behind: a point in the photo-window region OUTSIDE the person.
    const win = { x: 406 * 0.75, y: 580 * 0.75, w: 643 * 0.75, h: 879 * 0.75 };
    const behindX = (Math.min(win.x + win.w - 8, Math.max(win.x + 6, sx - 12))) / W;
    const behindY = (sy + 0.5 * sh) / H;
    const behind = sampleExport(behindX, behindY);

    return { cutoutDims: { w: cc.width, h: cc.height }, bounds: b, cutoutTorso, exportTorso, cutoutHead, exportHead, cutoutLower, exportLower, behind };
  });

  console.log(JSON.stringify(result, null, 1));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });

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
  await page.goto(`${BASE}?debugCrop=true&debugPerson=true`, { waitUntil: "networkidle0" });
  await setFile(page, path.join(__dirname, "../test/real-portrait.jpg"));
  await page.waitForFunction(
    () => {
      const b = [...document.querySelectorAll("button")].find((el) => el.textContent.includes("GENERATE STAMP") && el.offsetParent !== null);
      return b && !b.disabled;
    },
    { timeout: 90000 }
  );

  const out = await page.evaluate(async () => {
    const dbg = window.__hhgoaDebug;
    const person = dbg.person;
    if (!person || !person.hasCutout) return { error: "no cutout" };
    const cutoutUrl = person.cutoutDataUrl;
    if (!cutoutUrl) return { error: "no cutout url" };

    const img = new Image();
    img.src = cutoutUrl;
    await img.decode();
    const W = img.width, H = img.height;
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, W, H).data;

    let minX = W, minY = H, maxX = -1, maxY = -1;
    let sumX = 0, sumY = 0, cnt = 0;
    const colCount = new Float32Array(W);
    const rowCount = new Float32Array(H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const a = d[(y * W + x) * 4 + 3];
        if (a > 60) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          sumX += x; sumY += y; cnt++;
          colCount[x]++;
          rowCount[y]++;
        }
      }
    }

    // Visual center (alpha weighted) over the whole person.
    const vcx = sumX / cnt, vcy = sumY / cnt;

    // Top region: rows above the "neck" guess. Head = top 25% of the visible
    // height's alpha mass.
    const visH = maxY - minY + 1;
    let headSumY = 0, headCnt = 0;
    let headMinX = W, headMaxX = -1;
    const headBand = Math.max(1, Math.round(visH * 0.28));
    for (let y = minY; y < minY + headBand; y++) {
      for (let x = 0; x < W; x++) {
        const a = d[(y * W + x) * 4 + 3];
        if (a > 60) {
          headSumY += y; headCnt++;
          if (x < headMinX) headMinX = x;
          if (x > headMaxX) headMaxX = x;
        }
      }
    }
    const headCy = headSumY / headCnt;

    // Find the widest top-of-body row band (head + shoulders) by finding the
    // top row where horizontal run is narrow (the head) vs shoulders.
    // Simpler: head top = minY. head center X = alpha-weighted of head band.

    // Row profile sample every 20 rows
    const rows = [];
    for (let y = 0; y < H; y += 20) {
      rows.push({ y, count: rowCount[y] });
    }

    return {
      maskW: W, maskH: H,
      alphaBounds: { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 },
      visualCenter: { x: vcx, y: vcy },
      headBandY: minY + headBand,
      headCenter: { x: (headMinX + headMaxX) / 2, y: headCy },
      headSpanX: { min: headMinX, max: headMaxX, w: headMaxX - headMinX + 1 },
      rows,
      debugBounds: person.bounds,
      fit: person.fit,
    };
  });
  console.log(JSON.stringify(out, null, 1));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });

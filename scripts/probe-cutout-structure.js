/**
 * Probe the raw imgly cutout alpha structure for the real portrait.
 * Dumps: row occupancy profile, the raw alpha bounds, connected-component
 * stats, and the region below/above the head. Uses the cutout data URLs the
 * debug pipeline exposes.
 */
const puppeteer = require("puppeteer-core");
const path = require("path");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = "http://localhost:3000";
const FILE = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve("test/real-portrait.jpg");

async function setFile(page, filePath) {
  const client = await page.createCDPSession();
  const { root } = await client.send("DOM.getDocument", { depth: -1, pierce: true });
  const { nodeId } = await client.send("DOM.querySelector", {
    nodeId: root.nodeId,
    selector: 'input[type="file"][accept="image/*,.heic,.heif"]',
  });
  await client.send("DOM.setFileInputFiles", { nodeId, files: [filePath] });
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });
  const page = await browser.newPage();
  await page.goto(`${BASE}?debugCrop=true&debugPerson=true`, { waitUntil: "networkidle0" });
  await setFile(page, FILE);
  await page.waitForFunction(
    () => [...document.querySelectorAll("button")].some(
      (b) => b.textContent.includes("GENERATE STAMP") && b.offsetParent !== null && !b.disabled
    ),
    { timeout: 120000 }
  );
  await new Promise((r) => setTimeout(r, 300));

  const result = await page.evaluate(async () => {
    const dbg = window.__hhgoaDebug;
    const out = { hasCutout: !!dbg?.person?.hasCutout, rejection: dbg?.personRejection?.invalidReason ?? null };
    if (!dbg?.person?.hasCutout) return out;

    const cutoutUrl = dbg.person.cutoutDataUrl;
    if (!cutoutUrl) return { ...out, error: "no cutoutDataUrl" };

    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = cutoutUrl; });
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const W = c.width, H = c.height;

    // Row occupancy for alpha >= 32 (potential fg) and alpha >= 200 (solid).
    const rowFg = new Int32Array(H), rowSolid = new Int32Array(H);
    let minX = W, minY = H, maxX = -1, maxY = -1;
    for (let y = 0; y < H; y++) {
      let wf = 0, ws = 0;
      for (let x = 0; x < W; x++) {
        const a = d[(y * W + x) * 4 + 3];
        if (a >= 32) { wf++; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
        if (a >= 200) ws++;
      }
      rowFg[y] = wf;
      rowSolid[y] = ws;
    }

    // Band summary: contiguous runs where row occupancy >= 0.7 of width.
    const bands = [];
    let runStart = -1;
    for (let y = 0; y <= H; y++) {
      const sat = y < H && rowFg[y] / W >= 0.7;
      if (sat && runStart < 0) runStart = y;
      if (!sat && runStart >= 0) {
        bands.push({ from: runStart, to: y - 1, occ: Math.round((rowFg[runStart] / W) * 100) });
        runStart = -1;
      }
    }

    // Sample rows every 40px: occupancy %.
    const rows = [];
    for (let y = 0; y < H; y += 40) {
      rows.push({ y, fg: Math.round((rowFg[y] / W) * 100), solid: Math.round((rowSolid[y] / W) * 100) });
    }

    return {
      ...out,
      maskW: W,
      maskH: H,
      alphaBounds: { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 },
      bands,
      rows,
      fit: dbg.person.fit,
      report: dbg.person.report ? {
        final: dbg.person.report.final,
        headRender: dbg.person.report.target.headCenter,
        personBottom: dbg.person.report.target.personBottom,
      } : null,
    };
  });

  console.log(JSON.stringify(result, null, 2));
  await browser.close();
})().catch((e) => { console.error("FAILED:", e); process.exit(1); });

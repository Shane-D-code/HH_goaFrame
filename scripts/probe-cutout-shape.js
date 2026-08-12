/**
 * Deep-dive the raw imgly cutout alpha shape: per-row left/right bounds +
 * occupancy every 6 rows, face box, pose, and the current auto-fit readout.
 */
const puppeteer = require("puppeteer-core");
const path = require("path");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = "http://localhost:3000";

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
  await setFile(page, path.resolve("test/real-portrait.jpg"));
  await page.waitForFunction(
    () => [...document.querySelectorAll("button")].some(
      (b) => b.textContent.includes("GENERATE STAMP") && b.offsetParent !== null && !b.disabled
    ),
    { timeout: 120000 }
  );
  await new Promise((r) => setTimeout(r, 300));

  const result = await page.evaluate(async () => {
    const dbg = window.__hhgoaDebug;
    const out = { hasCutout: !!dbg?.person?.hasCutout };
    if (!dbg?.person?.hasCutout || !dbg.person.cutoutDataUrl) return out;

    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = rej; img.src = dbg.person.cutoutDataUrl; });
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const W = c.width, H = c.height;

    const rows = [];
    for (let y = 0; y < H; y += 6) {
      let fg = 0, l = W, r = -1;
      for (let x = 0; x < W; x++) {
        if (d[(y * W + x) * 4 + 3] >= 32) {
          fg++;
          if (x < l) l = x;
          if (x > r) r = x;
        }
      }
      rows.push({ y, occ: Math.round((fg / W) * 100), l, r, w: r >= l ? r - l + 1 : 0 });
    }

    const g = dbg.person.geometry;
    return {
      ...out,
      maskW: W, maskH: H,
      rows,
      face: g?.face ? { x: Math.round(g.face.x), y: Math.round(g.face.y), w: Math.round(g.face.w), h: Math.round(g.face.h) } : null,
      head: g?.head ? { x: Math.round(g.head.x), y: Math.round(g.head.y) } : null,
      visual: g?.visualCenter ? { x: Math.round(g.visualCenter.x), y: Math.round(g.visualCenter.y) } : null,
      bounds: g?.bounds,
      personCount: g?.personCount,
      pose: g?.pose ? { reliable: g.pose.reliable, shoulderPx: g.pose.shoulderPx, eyePx: g.pose.eyePx, eyesReliable: g.pose.eyesReliable, armsDown: g.pose.armsDown, armsCrossed: g.pose.armsCrossed } : null,
      fitReport: dbg.person.fitReport ? {
        rect: dbg.person.fitReport.rect,
        headRender: dbg.person.fitReport.headRender,
        boundBy: dbg.person.fitReport.boundBy,
        scaleDriver: dbg.person.fitReport.scaleDriver,
        personBottom: dbg.person.fitReport.personBottom,
      } : null,
      debug: dbg.person.cutoutStats,
    };
  });

  console.log(JSON.stringify(result, null, 1));
  await browser.close();
})().catch((e) => { console.error("FAILED:", e); process.exit(1); });

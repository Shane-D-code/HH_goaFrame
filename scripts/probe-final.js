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
  if (!nodeId) throw new Error("file input not found");
  await client.send("DOM.setFileInputFiles", { nodeId, files: [abs] });
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: "new", args: ["--no-sandbox"] });
  const page = await browser.newPage();

  const files = ["real-portrait.jpg", "selfie.svg", "offcenter.svg", "landscape.svg", "no-person.svg", "person-center.svg", "person-left.svg", "person-right.svg", "person-top.svg", "person-bottom.svg", "group-3.svg"];

  for (const f of files) {
    await page.goto(`${BASE}?debugPerson=true&debugCrop=true`, { waitUntil: "networkidle0" });
    await setFile(page, path.join(__dirname, "../test", f));
    try {
      await page.waitForFunction(() => {
        const b = [...document.querySelectorAll("button")].find((el) => el.textContent.includes("GENERATE STAMP") && el.offsetParent !== null);
        return b && !b.disabled;
      }, { timeout: 60000 });
    } catch (e) {
      console.log(`${f}: TIMEOUT waiting for GENERATE`);
      continue;
    }
    const dbg = await page.evaluate(() => {
      const d = window.__hhgoaDebug;
      if (!d) return null;
      const s = d.person;
      const p = s && s.hasCutout ? s : null;
      return {
        method: d.method,
        cropMethod: d.crop?.method ?? null,
        analysis: d.analysis ? { method: d.analysis.method, x: d.analysis.x, y: d.analysis.y, w: d.analysis.w, h: d.analysis.h, subjects: d.analysis.subjects?.length } : null,
        cutoutStats: p ? {
          opaqueRatio: p.cutoutStats?.opaqueRatio,
          transparentRatio: p.cutoutStats?.transparentRatio,
          midRatio: p.cutoutStats?.midRatio,
          foregroundRatio: p.cutoutStats?.foregroundRatio,
          bounds: p.cutoutStats?.bounds,
        } : null,
        bounds: p ? p.bounds : null,
        fit: p ? p.fit : null,
        transform: p ? p.transform : null,
        mode: p ? "person" : "photo",
      };
    });
    console.log(`\n=== ${f} ===`);
    console.log(JSON.stringify(dbg, null, 1));
  }

  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });

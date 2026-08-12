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
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: "new", args: ["--no-sandbox"] });
  const page = await browser.newPage();
  await page.goto(`${BASE}?debugPerson=true&debugCrop=true`, { waitUntil: "networkidle0" });
  await setFile(page, path.join(__dirname, "../test/real-portrait.jpg"));
  await page.waitForFunction(() => {
    const b = [...document.querySelectorAll("button")].find((el) => el.textContent.includes("GENERATE STAMP") && el.offsetParent !== null);
    return b && !b.disabled;
  }, { timeout: 90000 });

  const out = await page.evaluate(async () => {
    const dbg = window.__hhgoaDebug;
    const url = dbg?.person?.cutoutDataUrl;
    if (!url) return { error: "no cutout data url" };
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = 47;
    c.height = 60;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0, 47, 60);
    const d = ctx.getImageData(0, 0, 47, 60).data;
    const ramp = " .:-=+*#%@";
    let art = "";
    for (let y = 0; y < 60; y++) {
      let line = "";
      for (let x = 0; x < 47; x++) {
        const a = d[(y * 47 + x) * 4 + 3];
        line += ramp[(a / 255) * 9 | 0];
      }
      art += line + "\n";
    }
    return {
      bounds: dbg.person.bounds,
      fit: dbg.person.fit,
      stats: dbg.person.cutoutStats,
      art,
    };
  });
  console.log(JSON.stringify(out, null, 2));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });

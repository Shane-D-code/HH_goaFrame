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

  const art = await page.evaluate(async () => {
    const dbg = window.__hhgoaDebug;
    // mask = the 804x1024 greyscale data URL whose src does NOT start with "blob:"
    const maskImgs = [...document.images].filter((i) => i.src.startsWith("data:image/png") && i.naturalWidth === 804);
    if (!maskImgs.length) return { error: "no mask image", dbg: !!dbg };
    const img = maskImgs[0];
    const c = document.createElement("canvas");
    c.width = 47;
    c.height = 60;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0, 47, 60);
    const data = ctx.getImageData(0, 0, 47, 60).data;
    const ramp = " .:-=+*#%@";
    let out = "";
    for (let y = 0; y < 60; y++) {
      let line = "";
      for (let x = 0; x < 47; x++) {
        const v = data[(y * 47 + x) * 4];
        line += ramp[(v / 255 * 9) | 0];
      }
      out += line + "\n";
    }
    return out;
  });
  console.log(art);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });

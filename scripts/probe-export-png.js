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

  // Click GENERATE and capture the exported PNG data URL.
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
    const img = document.querySelector(".result__image img");
    const src = img.src;
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const id = ctx.getImageData(0, 0, c.width, c.height);
    const W = c.width, H = c.height, d = id.data;

    // Sample grid + region stats.
    const CW = 54, CH = 68;
    const cell = (x, y) => {
      const sx = Math.min(W - 1, Math.floor((x + 0.5) / CW * W));
      const sy = Math.min(H - 1, Math.floor((y + 0.5) / CH * H));
      const o = (sy * W + sx) * 4;
      return [d[o], d[o + 1], d[o + 2]];
    };
    let ascii = "";
    for (let y = 0; y < CH; y++) {
      let line = "";
      for (let x = 0; x < CW; x++) {
        const [r, g, b] = cell(x, y);
        const lum = (r + g + b) / 3;
        const sat = Math.max(r, g, b) - Math.min(r, g, b);
        const warm = r > b + 20;
        if (lum > 200 && sat < 30) line += "W"; // light neutral (wall-like)
        else if (lum < 45) line += "d";          // dark (person hair/shirt? floor?)
        else if (warm) line += "o";              // warm (skin, sun, sand)
        else line += ".";                        // artwork colors
      }
      ascii += line + "\n";
    }

    // Photo-window region (scaled from STAMP_WINDOW 406,580,643,879 @0.75).
    const wx0 = Math.floor(406 * 0.75), wy0 = Math.floor(580 * 0.75);
    const wx1 = Math.floor((406 + 643) * 0.75), wy1 = Math.floor((580 + 879) * 0.75);
    let wallish = 0, sample = 0, skin = 0, dark = 0;
    for (let y = wy0; y < wy1; y += 3) {
      for (let x = wx0; x < wx1; x += 3) {
        const o = (y * W + x) * 4;
        const r = d[o], g = d[o + 1], b = d[o + 2];
        const lum = (r + g + b) / 3;
        const sat = Math.max(r, g, b) - Math.min(r, g, b);
        sample++;
        if (lum > 200 && sat < 30) wallish++;
        if (r > 150 && g > 90 && g < 190 && b < 150 && r > b) skin++;
        if (lum < 55) dark++;
      }
    }

    return {
      dims: { w: W, h: H },
      ascii,
      stats: {
        sample,
        wallishRatio: +(wallish / sample).toFixed(3),
        skinRatio: +(skin / sample).toFixed(3),
        darkRatio: +(dark / sample).toFixed(3),
      },
    };
  });

  console.log(`dims ${result.dims.w}x${result.dims.h}`);
  console.log("window-region stats:", JSON.stringify(result.stats));
  console.log("\n" + result.ascii);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });

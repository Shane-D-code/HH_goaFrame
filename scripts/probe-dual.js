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

const file = process.argv[2] || "real-portrait.jpg";

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: "new", args: ["--no-sandbox"] });
  const page = await browser.newPage();
  await page.goto(`${BASE}?debugPerson=true&debugCrop=true`, { waitUntil: "networkidle0" });
  await setFile(page, path.join(__dirname, `../test/${file}`));
  await page.waitForFunction(() => {
    const b = [...document.querySelectorAll("button")].find((el) => el.textContent.includes("GENERATE STAMP") && el.offsetParent !== null);
    return b && !b.disabled;
  }, { timeout: 90000 });

  const out = await page.evaluate(async () => {
    const dbg = window.__hhgoaDebug;
    const render = async (img, w, h) => {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0, w, h);
      return ctx.getImageData(0, 0, w, h).data;
    };
    const srcImg = [...document.images].find((i) => i.src.startsWith("blob:"));
    const srcData = await render(srcImg, 47, 60);
    const cutoutImg = new Image();
    cutoutImg.src = dbg.person.cutoutDataUrl;
    await cutoutImg.decode();
    const cutData = await render(cutoutImg, 47, 60);

    const ramp = " .:-=+*#%@";
    const toAscii = (data, chan, alphaFlag) => {
      let out = "";
      for (let y = 0; y < 60; y++) {
        let line = "";
        for (let x = 0; x < 47; x++) {
          const i = (y * 47 + x) * 4;
          if (alphaFlag) {
            line += ramp[(data[i + 3] / 255) * 9 | 0];
          } else {
            const r = data[i], g = data[i + 1], b = data[i + 2];
            const lum = 0.299 * r + 0.587 * g + 0.114 * b;
            const sat = Math.max(r, g, b) - Math.min(r, g, b);
            line += sat > 45 ? (g > r && g > b ? "G" : r > b ? "R" : "B") : ramp[(lum / 255) * 9 | 0];
          }
        }
        out += line + "\n";
      }
      return out;
    };
    return {
      bounds: dbg.person.bounds,
      fit: dbg.person.fit,
      stats: dbg.person.cutoutStats,
      photo: toAscii(srcData, null, false),
      cutout: toAscii(cutData, null, true),
    };
  });
  console.log("BOUNDS:", JSON.stringify(out.bounds));
  console.log("FIT:", JSON.stringify(out.fit));
  console.log("STATS:", JSON.stringify(out.stats));
  console.log("PHOTO:\n" + out.photo);
  console.log("CUTOUT (alpha):\n" + out.cutout);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });

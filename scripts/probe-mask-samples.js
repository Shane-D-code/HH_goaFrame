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
    const srcImg = [...document.images].find((i) => i.src.startsWith("blob:") && i.naturalWidth === 942);
    const maskImg = [...document.images].find((i) => i.src.startsWith("data:image/png") && i.naturalWidth === 804);

    const load = async (img) => {
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0);
      return ctx.getImageData(0, 0, c.width, c.height).data;
    };
    const srcData = await load(srcImg);
    const maskData = await load(maskImg);
    const SW = 942, SH = 1200, MW = 804, MH = 1024;

    const pts = [
      ["head/top-center", 0.5, 0.22],
      ["face-l", 0.4, 0.35],
      ["face-r", 0.6, 0.35],
      ["torso-center", 0.5, 0.55],
      ["torso-l", 0.3, 0.55],
      ["torso-r", 0.7, 0.55],
      ["arm-l-extreme", 0.05, 0.5],
      ["arm-r-extreme", 0.95, 0.5],
      ["wall-top-left", 0.1, 0.08],
      ["wall-top-right", 0.9, 0.08],
      ["floor-center", 0.5, 0.92],
      ["floor-l", 0.25, 0.85],
      ["floor-r", 0.75, 0.85],
      ["leg-l", 0.38, 0.85],
      ["leg-r", 0.62, 0.85],
    ];
    const res = [];
    for (const [name, fx, fy] of pts) {
      const sx = Math.floor(fx * SW), sy = Math.floor(fy * SH);
      const mx = Math.floor(fx * MW), my = Math.floor(fy * MH);
      const si = (sy * SW + sx) * 4;
      const mi = (my * MW + mx) * 4;
      const [r, g, b] = [srcData[si], srcData[si + 1], srcData[si + 2]];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const cat = sat > 45 ? (g > r && g > b ? "green" : r > b ? "red" : "blue") : lum > 0.65 ? "light" : lum < 0.25 ? "dark" : "gray";
      res.push({
        name,
        photo: `rgb(${r},${g},${b}) ${cat}`,
        maskAlpha: maskData[mi],
        maskNorm: +(maskData[mi] / 255).toFixed(2),
      });
    }
    return res;
  });
  console.log(JSON.stringify(out, null, 2));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });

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
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    const MW = c.width, MH = c.height;

    const srcImg = [...document.images].find((i) => i.src.startsWith("blob:") && i.naturalWidth === 942);
    const sc = document.createElement("canvas");
    sc.width = srcImg.naturalWidth;
    sc.height = srcImg.naturalHeight;
    const sctx = sc.getContext("2d");
    sctx.drawImage(srcImg, 0, 0);
    const sd = sctx.getImageData(0, 0, sc.width, sc.height).data;
    const SW = sc.width, SH = sc.height;

    const pts = [
      ["head", 0.5, 0.22],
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
      ["above-head", 0.5, 0.05],
      ["wall-mid-left", 0.08, 0.4],
      ["wall-mid-right", 0.92, 0.4],
      ["corner-bl", 0.1, 0.95],
      ["corner-br", 0.9, 0.95],
    ];
    const res = [];
    for (const [name, fx, fy] of pts) {
      const si = (Math.floor(fy * SH) * SW + Math.floor(fx * SW)) * 4;
      const mi = (Math.floor(fy * MH) * MW + Math.floor(fx * MW)) * 4;
      const [r, g, b] = [sd[si], sd[si + 1], sd[si + 2]];
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const cat = sat > 45 ? "colored" : "gray";
      res.push({ name, photo: `rgb(${r},${g},${b}) ${cat}`, cutoutAlpha: d[mi] });
    }
    return { dim: `${MW}x${MH}`, bounds: dbg.person.bounds, points: res };
  });
  console.log(JSON.stringify(out, null, 2));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });

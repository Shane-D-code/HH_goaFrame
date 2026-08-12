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
    // mask = first data:image/png (raw greyscale mask), cutout = second
    const imgs = [...document.images].filter((i) => i.src.startsWith("data:image/png"));
    const load = async (img) => {
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0);
      return ctx.getImageData(0, 0, c.width, c.height).data;
    };
    const maskData = imgs.length > 0 ? await load(imgs[0]) : null;
    const cutData = imgs.length > 1 ? await load(imgs[1]) : null;
    const MW = imgs[0].naturalWidth, MH = imgs[0].naturalHeight;

    const srcImg = [...document.images].find((i) => i.src.startsWith("blob:"));
    const sc = document.createElement("canvas");
    sc.width = srcImg.naturalWidth;
    sc.height = srcImg.naturalHeight;
    const sctx = sc.getContext("2d");
    sctx.drawImage(srcImg, 0, 0);
    const sd = sctx.getImageData(0, 0, sc.width, sc.height).data;
    const SW = sc.width, SH = sc.height;

    const pts = [
      ["floor-between-legs", 0.48, 0.82],
      ["floor-left", 0.08, 0.8],
      ["floor-right", 0.92, 0.8],
      ["leg-l", 0.3, 0.85],
      ["leg-r", 0.62, 0.85],
      ["between-legs-90", 0.5, 0.9],
      ["torso", 0.5, 0.55],
      ["arm-gap-l", 0.24, 0.6],
      ["arm-gap-r", 0.76, 0.6],
      ["left-arm", 0.12, 0.6],
      ["right-arm", 0.88, 0.6],
      ["wall-torso-l", 0.04, 0.5],
      ["wall-torso-r", 0.96, 0.5],
      ["head", 0.5, 0.25],
      ["above-head", 0.5, 0.06],
    ];
    const res = [];
    for (const [name, fx, fy] of pts) {
      const si = (Math.floor(fy * SH) * SW + Math.floor(fx * SW)) * 4;
      const mi = (Math.floor(fy * MH) * MW + Math.floor(fx * MW)) * 4;
      const [r, g, b] = [sd[si], sd[si + 1], sd[si + 2]];
      const lum = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
      res.push({
        name,
        photo: `rgb(${r},${g},${b}) lum=${lum}`,
        rawMask: maskData ? maskData[mi] : null,
        cutoutAlpha: cutData ? cutData[mi + 3] : null,
      });
    }
    return res;
  });
  console.log(JSON.stringify(out, null, 2));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });

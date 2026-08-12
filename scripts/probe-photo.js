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

  const analysis = await page.evaluate(async () => {
    const dbg = window.__hhgoaDebug;
    const imgs = [...document.images].filter((i) => i.src.startsWith("blob:") && i.naturalWidth === 942);
    if (!imgs.length) return { error: "no source image" };
    const img = imgs[0];
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const { width, height } = c;
    const data = ctx.getImageData(0, 0, width, height).data;

    const stats = (x0, y0, x1, y1) => {
    const hist = new Array(24).fill(0);
    let r = 0, g = 0, b = 0, n = 0, sumSat = 0, sumVar = 0, lastLum = null, edges = 0;
    for (let y = y0; y < y1; y++) {
      let rowPrev = null;
      for (let x = x0; x < x1; x++) {
        const i = (y * width + x) * 4;
        r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
        const v = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        hist[Math.min(23, ((v / 255) * 24) | 0)]++;
        if (rowPrev !== null && Math.abs(v - rowPrev) > 24) edges++;
        rowPrev = v;
        lastLum = v;
      }
      if (lastLum !== null && y > y0) edges++; // cheap vertical edge proxy
    }
      const er = r / n, eg = g / n, eb = b / n;
      const lum = 0.299 * er + 0.587 * eg + 0.114 * eb;
      const hueCat = (() => {
        const max = Math.max(er, eg, eb), min = Math.min(er, eg, eb);
        const sat = max === 0 ? 0 : (max - min) / max;
        return { sat: +sat.toFixed(2), cat: sat < 0.12 ? (lum > 0.7 ? "light" : lum < 0.3 ? "dark" : "gray") : (max === er ? "reddish" : max === eg ? "greenish" : "bluish") };
      })();
      const band = (i0, i1) => {
        let t = 0;
        for (let i = i0; i < i1; i++) t += hist[i];
        return +(t / n).toFixed(3);
      };
      return { avg: `rgb(${er | 0},${eg | 0},${eb | 0})`, lum: +lum.toFixed(2), ...hueCat, dark: band(0, 8), mid: band(8, 16), bright: band(16, 24), edgeRate: +(edges / n).toFixed(3) };
    };

    const out = { width, height, grid: [], centerRow: [], centerCol: [] };
    for (let gy = 0; gy < 4; gy++) {
      const row = [];
      for (let gx = 0; gx < 4; gx++) {
        row.push(stats((gx * width) / 4, (gy * height) / 4, ((gx + 1) * width) / 4, ((gy + 1) * height) / 4));
      }
      out.grid.push(row);
    }
    // center vertical strip (x 35-65%, full height) in 6 bands
    for (let bnd = 0; bnd < 6; bnd++) {
      out.centerRow.push(stats(width * 0.35, (bnd * height) / 6, width * 0.65, ((bnd + 1) * height) / 6));
    }
    // horizontal strip at head height (y 15-40%), in 6 bands
    for (let bnd = 0; bnd < 6; bnd++) {
      out.centerCol.push(stats((bnd * width) / 6, height * 0.15, ((bnd + 1) * width) / 6, height * 0.4));
    }
    return out;
  });
  console.log(JSON.stringify(analysis, null, 2));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });

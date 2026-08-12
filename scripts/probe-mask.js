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
  page.on("console", async (m) => {
    if (!m.text().includes("HHGOA-DIAG")) return;
    const parts = [];
    for (const arg of m.args()) {
      try {
        const v = await arg.jsonValue();
        parts.push(typeof v === "string" ? v : JSON.stringify(v));
      } catch {
        parts.push(String(arg));
      }
    }
    if (/CUTOUT|PERSON|BOUNDS|fit/.test(parts.join(" "))) console.log("[diag]", parts.join(" ").slice(0, 700));
  });
  await page.goto(`${BASE}?debugPerson=true&debugCrop=true`, { waitUntil: "networkidle0" });
  await setFile(page, path.join(__dirname, "../test/real-portrait.jpg"));
  await page.waitForFunction(
    () => {
      const b = [...document.querySelectorAll("button")].find((el) => el.textContent.includes("GENERATE STAMP") && el.offsetParent !== null);
      return b && !b.disabled;
    },
    { timeout: 90000 }
  );

  const analysis = await page.evaluate(async () => {
    const dbg = window.__hhgoaDebug;
    const person = dbg?.person;
    const info = {
      method: dbg?.method,
      personHasCutout: person?.hasCutout,
      bounds: person?.bounds,
      fit: person?.fit,
      cutoutStats: person?.cutoutStats,
    };
    // Analyze the cutout alpha distribution region by region (grid 4x4 + edges)
    if (person?.cutoutDataUrl) {
      const img = new Image();
      img.src = person.cutoutDataUrl;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const { width, height } = c;
      const data = ctx.getImageData(0, 0, width, height).data;
      const region = (x0, y0, x1, y1) => {
        let op = 0, soft = 0, total = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const a = data[(y * width + x) * 4 + 3];
            if (a > 200) op++;
            else if (a > 16) soft++;
            total++;
          }
        }
        return { op: +(op / total).toFixed(3), soft: +(soft / total).toFixed(3) };
      };
      info.maskDim = { width, height };
      info.grid = [];
      for (let gy = 0; gy < 4; gy++) {
        const row = [];
        for (let gx = 0; gx < 4; gx++) {
          row.push(region((gx * width) / 4, (gy * height) / 4, ((gx + 1) * width) / 4, ((gy + 1) * height) / 4));
        }
        info.grid.push(row);
      }
      info.edgeCols = {
        left: region(0, 0, Math.round(width * 0.04), height),
        right: region(Math.round(width * 0.96), 0, width, height),
        top: region(0, 0, width, Math.round(height * 0.04)),
        bottom: region(0, Math.round(height * 0.96), width, height),
      };
      info.edge1Cols = {
        left: region(0, 0, Math.round(width * 0.12), height),
        right: region(Math.round(width * 0.88), 0, width, height),
      };
      // raw alpha bounds per threshold
      const thresh = (t) => {
        let minX = width, minY = height, maxX = -1, maxY = -1;
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            if (data[(y * width + x) * 4 + 3] > t) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        return maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
      };
      info.boundsByThreshold = {
        gt200: thresh(200),
        gt100: thresh(100),
        gt60: thresh(60),
        gt30: thresh(30),
        gt16: thresh(16),
      };
      // row profile: opaque coverage per row band (16 bands)
      info.rowBands = [];
      for (let b = 0; b < 16; b++) {
        info.rowBands.push(region(0, (b * height) / 16, width, ((b + 1) * height) / 16).op);
      }
    }
    return info;
  });
  console.log(JSON.stringify(analysis, null, 2));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });

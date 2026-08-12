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
  page.on("console", (m) => {
    if (m.text().includes("HHGOA-DIAG")) console.log("[diag]", m.text().slice(0, 300));
  });
  await page.goto(`${BASE}?debugCrop=true`, { waitUntil: "networkidle0" });
  await setFile(page, path.join(__dirname, "../test/real-portrait.jpg"));
  await page.waitForFunction(
    () => {
      const b = [...document.querySelectorAll("button")].find((el) => el.textContent.includes("GENERATE STAMP") && el.offsetParent !== null);
      return b && !b.disabled;
    },
    { timeout: 90000 }
  );

  // Run our own alpha-bounds + mask analysis on the actual cutout.
  const stats = await page.evaluate(async () => {
    const dbg = window.__hhgoaDebug;
    const person = dbg.person;
    if (!person || !person.hasCutout) return { error: "no cutout" };
    // Grab the cutout from the editor's person layer canvas content.
    const canvas = document.querySelector(".crop-editor__layer--person");
    if (!canvas) return { error: "no person canvas" };
    const ctx = canvas.getContext("2d");
    const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const W = canvas.width, H = canvas.height;
    let opaque = 0, transparent = 0, mid = 0;
    let minX = W, minY = H, maxX = -1, maxY = -1;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const a = d[(y * W + x) * 4 + 3];
        if (a > 200) { opaque++; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
        else if (a === 0) transparent++;
        else mid++;
      }
    }
    return {
      canvasW: W, canvasH: H,
      opaque, transparent, mid,
      opaqueRatio: +(opaque / (W * H)).toFixed(4),
      transparentRatio: +(transparent / (W * H)).toFixed(4),
      alphaBounds: { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 },
    };
  });
  console.log("CUTOUT STATS:", JSON.stringify(stats, null, 2));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });

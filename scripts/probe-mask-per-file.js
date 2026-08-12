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

const file = process.argv[2] || "selfie.svg";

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
    const s = parts.join(" ");
    if (/CUTOUT VALID|CUTOUT REJECT|no coherent|zero coherent|combined bounds|person regions|Segmentation result received|Segmentation SKIPPED|degenerate/.test(s)) {
      console.log("[diag]", s.slice(0, 600));
    }
  });
  await page.goto(`${BASE}?debugPerson=true&debugCrop=true`, { waitUntil: "networkidle0" });
  await setFile(page, path.join(__dirname, `../test/${file}`));
  await page.waitForFunction(() => {
    const b = [...document.querySelectorAll("button")].find((el) => el.textContent.includes("GENERATE STAMP") && el.offsetParent !== null);
    return b && !b.disabled;
  }, { timeout: 90000 });

  const res = await page.evaluate(() => {
    const dbg = window.__hhgoaDebug;
    return { method: dbg?.method, personHasCutout: dbg?.person?.hasCutout, bounds: dbg?.person?.bounds, cutoutStats: dbg?.person?.cutoutStats };
  });
  console.log("RESULT:", JSON.stringify(res, null, 2));

  // If a mask image exists, dump ascii
  const art = await page.evaluate(async () => {
    const maskImgs = [...document.images].filter((i) => i.src.startsWith("data:image/png"));
    if (!maskImgs.length) return null;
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
        line += ramp[(v / 255) * 9 | 0];
      }
      out += line + "\n";
    }
    return out;
  });
  if (art) console.log("MASK ASCII:\n" + art);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });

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
  page.on("pageerror", (e) => console.log("PAGEERROR:", String(e).slice(0, 200)));
  await page.goto(`${BASE}?debugCrop=true&debugPerson=true`, { waitUntil: "networkidle0" });
  await setFile(page, path.join(__dirname, "../test/real-portrait.jpg"));
  await page.waitForFunction(
    () => {
      const b = [...document.querySelectorAll("button")].find((el) => el.textContent.includes("GENERATE STAMP") && el.offsetParent !== null);
      return b && !b.disabled;
    },
    { timeout: 90000 }
  );
  await new Promise((r) => setTimeout(r, 300));
  const out = await page.evaluate(() => {
    const p = window.__hhgoaDebug?.person;
    if (!p || !p.hasCutout) return { error: "no cutout" };
    return {
      bounds: p.bounds,
      geometry: p.geometry,
      fit: p.fit,
      fitReport: p.fitReport,
      report: p.report,
    };
  });
  console.log(JSON.stringify(out, null, 1));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });

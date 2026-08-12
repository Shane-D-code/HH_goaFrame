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
    console.log("[diag]", parts.join(" ").slice(0, 800));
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
  const dbg = await page.evaluate(() => window.__hhgoaDebug);
  console.log("\nRESULT:", JSON.stringify(dbg, null, 2));
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });

const puppeteer = require("puppeteer-core");
const path = require("path");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = "http://localhost:3000";
const FILE = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve("test/real-portrait.jpg");

async function setFile(page, filePath) {
  const client = await page.createCDPSession();
  const { root } = await client.send("DOM.getDocument", { depth: -1, pierce: true });
  const { nodeId } = await client.send("DOM.querySelector", {
    nodeId: root.nodeId,
    selector: 'input[type="file"][accept="image/*,.heic,.heif"]',
  });
  await client.send("DOM.setFileInputFiles", { nodeId, files: [filePath] });
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });
  const page = await browser.newPage();
  const diagLog = [];
  page.on("console", async (m) => {
    if (!m.text().includes("HHGOA-DIAG")) return;
    const parts = [];
    for (const arg of m.args()) {
      try { parts.push(JSON.stringify(await arg.jsonValue())); }
      catch { parts.push(String(arg)); }
    }
    diagLog.push(parts.join(" "));
  });
  await page.goto(`${BASE}?debugPerson=true`, { waitUntil: "networkidle0" });
  await setFile(page, FILE);
  await page.waitForFunction(
    () => [...document.querySelectorAll("button")].some(
      (b) => b.textContent.includes("GENERATE STAMP") && b.offsetParent !== null && !b.disabled
    ),
    { timeout: 120000 }
  );
  await new Promise((r) => setTimeout(r, 500));
  const lines = diagLog.filter((l) =>
    /SLAB REFINED|CUTOUT VALIDATED|CUTOUT REJECTED|BOUNDS \(px from alpha\)/.test(l)
  );
  console.log(lines.join("\n").slice(0, 4000));
  await browser.close();
})().catch((e) => { console.error("FAILED:", e); process.exit(1); });

const puppeteer = require("puppeteer-core");
const path = require("path");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = "http://localhost:3000";
const FILE = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(__dirname, "../test/real-portrait.jpg");

async function setFile(page, filePath) {
  const abs = path.resolve(filePath);
  const client = await page.createCDPSession();
  const { root } = await client.send("DOM.getDocument", { depth: -1, pierce: true });
  const { nodeId } = await client.send("DOM.querySelector", {
    nodeId: root.nodeId,
    selector: "#file",
  });
  await client.send("DOM.setFileInputFiles", { nodeId, files: [abs] });
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });
  const page = await browser.newPage();
  page.on("pageerror", (e) => console.log("[pageerror]", String(e).slice(0, 300)));
  await page.goto(`${BASE}/probe-deeplab-detail.html`, { waitUntil: "networkidle0" });
  await setFile(page, FILE);
  await page.waitForFunction(
    () => document.getElementById("status").textContent === "done",
    { timeout: 120000 }
  );
  const text = await page.evaluate(() => document.getElementById("out").textContent);
  console.log(text);
  const err = await page.evaluate(() => document.getElementById("status").textContent);
  if (err.includes("ERROR")) console.log("[status]", err);
  await browser.close();
})().catch((e) => {
  console.error("PROBE FAILED:", e);
  process.exit(1);
});

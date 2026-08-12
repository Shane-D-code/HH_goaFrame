const puppeteer = require("puppeteer-core");
const path = require("path");
const fs = require("fs");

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
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 430, height: 900 });
  page.on("pageerror", (e) => console.log("[pageerror]", String(e).slice(0, 200)));

  const file = process.argv[2] || path.join(__dirname, "../test/real-portrait.jpg");
  await page.goto(`${BASE}?debugCrop=true&debugPerson=true`, { waitUntil: "networkidle0" });
  await setFile(page, file);
  await page.waitForFunction(
    () => [...document.querySelectorAll("button")].some(
      (b) => b.textContent.includes("GENERATE STAMP") && b.offsetParent !== null && !b.disabled
    ),
    { timeout: 90000 }
  );
  await new Promise((r) => setTimeout(r, 300));

  const stage = await page.$(".crop-editor__stage");
  if (stage) {
    await stage.screenshot({ path: "/tmp/hhgoa-editor-debug.png" });
    console.log("saved /tmp/hhgoa-editor-debug.png");
  }

  await page.evaluate(() => {
    const b = [...document.querySelectorAll("button")].find(
      (el) => el.textContent.includes("GENERATE STAMP") && el.offsetParent !== null
    );
    if (b) b.click();
  });
  await page.waitForSelector(".result__image img", { timeout: 60000 });
  await new Promise((r) => setTimeout(r, 400));

  const src = await page.evaluate(async () => {
    const img = document.querySelector(".result__image img");
    if (!img || !img.src) return null;
    const res = await fetch(img.src);
    const blob = await res.blob();
    return new Promise((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => resolve(null);
      fr.readAsDataURL(blob);
    });
  });
  if (src && src.startsWith("data:")) {
    fs.writeFileSync("/tmp/hhgoa-stamp-result.png", Buffer.from(src.split(",")[1], "base64"));
    console.log("saved /tmp/hhgoa-stamp-result.png");
  }
  await browser.close();
})().catch((e) => { console.error("CAPTURE FAILED:", e); process.exit(1); });

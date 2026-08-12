const puppeteer = require("puppeteer-core");
const path = require("path");
const fs = require("fs");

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
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844 });
  page.on("pageerror", (e) => console.log("[pageerror]", String(e).slice(0, 200)));

  const file = process.argv[2] || path.join(__dirname, "../test/real-portrait.jpg");
  await page.goto(`${BASE}?debugCrop=true`, { waitUntil: "networkidle0" });
  await setFile(page, file);
  await page.waitForFunction(
    () => [...document.querySelectorAll("button")].some(
      (b) => b.textContent.includes("GENERATE STAMP") && b.offsetParent !== null && !b.disabled
    ),
    { timeout: 90000 }
  );
  await new Promise((r) => setTimeout(r, 300));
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
  const dbg = await page.evaluate(() => window.__hhgoaDebug || null);

  if (src && src.startsWith("data:")) {
    const b64 = src.split(",")[1];
    fs.writeFileSync("/tmp/stamp-result.png", Buffer.from(b64, "base64"));
    console.log("saved /tmp/stamp-result.png");
  } else {
    console.log("img src:", src ? src.slice(0, 60) : "none");
  }
  console.log(
    "debug: method=", dbg?.method,
    "crop=", JSON.stringify(dbg?.crop && { sx: dbg.crop.sx, sy: dbg.crop.sy, sw: dbg.crop.sw, sh: dbg.crop.sh }),
    "person=", dbg?.person?.hasCutout
  );
  await browser.close();
})().catch((e) => { console.error("CAPTURE FAILED:", e); process.exit(1); });

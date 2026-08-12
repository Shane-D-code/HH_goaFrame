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

async function probe(filePath) {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: "new", args: ["--no-sandbox"] });
  const page = await browser.newPage();
  await page.goto(`${BASE}?debugCrop=true`, { waitUntil: "networkidle0" });
  await setFile(page, filePath);
  try {
    await page.waitForFunction(
      () => !!document.querySelector(".crop-editor__stage--stamp"),
      { timeout: 90000 }
    );
    await page.waitForFunction(
      () => {
        const b = [...document.querySelectorAll("button")].find((el) => el.textContent.includes("GENERATE STAMP") && el.offsetParent !== null);
        return b && !b.disabled;
      },
      { timeout: 90000 }
    );
    const debug = await page.evaluate(() => window.__hhgoaDebug);
    console.log(`\n${path.basename(filePath)}:`);
    console.log("  method:", debug?.analysis?.method, "| person.hasCutout:", debug?.person?.hasCutout);
    console.log("  combined:", JSON.stringify(debug?.analysis?.combined));
    console.log("  person.bounds:", JSON.stringify(debug?.person?.bounds));
    console.log("  person.fit:", JSON.stringify(debug?.person?.fit));
    console.log("  hasPersonLayer:", await page.evaluate(() => !!document.querySelector(".crop-editor__layer--person")));
  } catch (e) {
    console.log(`\n${path.basename(filePath)}: ERROR ${e.message.slice(0, 120)}`);
  }
  await browser.close();
}

(async () => {
  await probe(path.join(__dirname, "../test/selfie.svg"));
  await probe(path.join(__dirname, "../test/real-portrait.jpg"));
  await probe(path.join(__dirname, "../test/landscape.svg"));
  await probe(path.join(__dirname, "../test/offcenter.svg"));
  await probe(path.join(__dirname, "../test/no-person.svg"));
})().catch((e) => { console.error(e); process.exit(1); });

const puppeteer = require("puppeteer-core");
const path = require("path");

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = "http://localhost:3000";
const REPO = "/Users/shantanu/Desktop/HHGOA";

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
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--window-size=1440,1400"],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 1400 });

  const timeline = [];
  const t0 = Date.now();
  page.on("console", (msg) => {
    const text = msg.text();
    const elapsed = Date.now() - t0;
    if (text.includes("[HHGOA-DIAG]")) {
      timeline.push([elapsed, text.slice(0, 150)]);
    }
  });

  await page.goto(BASE, { waitUntil: "networkidle0" });

  // Sample main-thread liveness via setInterval; gaps > 30ms = main-thread stall.
  await page.evaluate(() => {
    window.__samples = [];
    window.__gaps = [];
    let last = performance.now();
    window.__iv = setInterval(() => {
      const now = performance.now();
      window.__gaps.push(Math.round(now - last));
      last = now;
      window.__samples.push(now);
    }, 8);
  });

  await new Promise((r) => setTimeout(r, 4000));
  await setFile(page, path.join(REPO, "test/selfie.svg"));

  // Wait until person debug/analysis settles: GENERATE STAMP enabled is immediate,
  // so wait until STAMP PERSON GEOMETRY diag appears in console.
  await page.waitForFunction(
    () => window.__hhgoaDebug !== undefined || document.querySelector(".result__image img"),
    { timeout: 120000 }
  ).catch(() => {});

  // give the analysis a beat to finish
  await new Promise((r) => setTimeout(r, 3000));

  const stall = await page.evaluate(() => {
    clearInterval(window.__iv);
    const gaps = window.__gaps;
    const sorted = [...gaps].sort((a, b) => b - a);
    return {
      maxGap: sorted[0],
      gapsOver100ms: gaps.filter((g) => g > 100).length,
      top10: sorted.slice(0, 10),
    };
  });
  console.log("MAIN THREAD STALL DURING ANALYSIS:", JSON.stringify(stall, null, 2));

  for (const [t, s] of timeline) {
    console.log(t + "\t" + s);
  }

  await browser.close();
})().catch((e) => {
  console.error("FAILED:", e);
  process.exit(1);
});

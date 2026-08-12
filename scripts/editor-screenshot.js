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

async function waitEnabledByText(page, label) {
  await page.waitForFunction(
    (l) =>
      [...document.querySelectorAll("button")].some(
        (b) => b.textContent.includes(l) && b.offsetParent !== null && !b.disabled
      ),
    { timeout: 90000 },
    label
  );
}

async function waitResult(page) {
  await page.waitForSelector(".result__image img", { timeout: 90000 });
  await page.waitForFunction(
    () => {
      const img = document.querySelector(".result__image img");
      return img && img.complete && img.naturalWidth > 100;
    },
    { timeout: 30000 }
  );
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 1600 });

  // stamp crop editor (uploads are adjustable)
  await page.goto(BASE, { waitUntil: "networkidle0" });
  await setFile(page, path.join(__dirname, "../test/selfie.svg"));
  await waitEnabledByText(page, "GENERATE STAMP");
  await new Promise((r) => setTimeout(r, 800));
  await page.evaluate(() => document.querySelector(".crop-editor__stage").scrollIntoView({ block: "center" }));
  await new Promise((r) => setTimeout(r, 400));
  await page.screenshot({ path: "scripts/out/stamp-editor.png" });

  // generate -> result
  await page.evaluate(() => {
    const b = [...document.querySelectorAll("button")].find((el) =>
      el.textContent.includes("GENERATE STAMP")
    );
    if (b) b.click();
  });
  await waitResult(page);
  await new Promise((r) => setTimeout(r, 600));
  await page.evaluate(() => document.querySelector(".result__image").scrollIntoView({ block: "center" }));
  await new Promise((r) => setTimeout(r, 400));
  await page.screenshot({ path: "scripts/out/stamp-result.png" });

  // builder form (uploads are adjustable, name/stack form)
  await page.click(".mode__card:nth-child(2)");
  await setFile(page, path.join(__dirname, "../test/selfie.svg"));
  await page.waitForSelector(".crop-editor__stage--builder", { timeout: 30000 });
  await page.type("#name", "Shantanu Singh");
  await page.type("#stack", "AI / Full Stack");
  await waitEnabledByText(page, "BUILD MY CARD");
  await new Promise((r) => setTimeout(r, 800));
  await page.evaluate(() => document.querySelector(".crop-editor__stage").scrollIntoView({ block: "center" }));
  await new Promise((r) => setTimeout(r, 400));
  await page.screenshot({ path: "scripts/out/builder-form.png" });

  console.log("saved stamp-editor.png + stamp-result.png + builder-form.png");
  await browser.close();
})().catch((e) => {
  console.error("ERR", e);
  process.exit(1);
});

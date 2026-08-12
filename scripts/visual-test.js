const puppeteer = require("puppeteer-core");
const fs = require("fs");
const path = require("path");

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = "http://localhost:3000";
const OUT = path.join(__dirname, "out");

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

async function waitForButton(page, label) {
  await page.waitForFunction(
    (l) => {
      const btns = Array.from(document.querySelectorAll("button"));
      return btns.some((b) => b.textContent.includes(l) && b.offsetParent !== null);
    },
    { timeout: 20000 },
    label
  );
}

async function clickByText(page, label) {
  await waitForButton(page, label);
  await page.evaluate((l) => {
    const b = Array.from(document.querySelectorAll("button")).find(
      (el) => el.textContent.includes(l) && el.offsetParent !== null
    );
    if (b) b.click();
  }, label);
}

// Wait for a button matching `label` that is NOT disabled, then click it.
// (The crop editor's confirm button stays disabled until ML analysis lands.)
async function clickWhenEnabled(page, label) {
  await page.waitForFunction(
    (l) => {
      const btns = Array.from(document.querySelectorAll("button"));
      return btns.some(
        (b) => b.textContent.includes(l) && b.offsetParent !== null && !b.disabled
      );
    },
    { timeout: 90000 },
    label
  );
  await page.evaluate((l) => {
    const b = Array.from(document.querySelectorAll("button")).find(
      (el) => el.textContent.includes(l) && el.offsetParent !== null
    );
    if (b) b.click();
  }, label);
}

async function confirmStampCrop(page) {
  // Uploaded photos go through the crop editor (adjust + GENERATE STAMP).
  await clickWhenEnabled(page, "GENERATE STAMP");
}

async function uploadAndWait(page, filePath, buttonLabel = "GENERATE STAMP") {
  await setFile(page, filePath);
  if (buttonLabel) await waitForButton(page, buttonLabel);
}

async function grabResultPng(page, name) {
  await page.waitForSelector(".result__image img", { timeout: 30000 });
  await page.waitForFunction(
    () => {
      const img = document.querySelector(".result__image img");
      return img && img.complete && img.naturalWidth > 100;
    },
    { timeout: 30000 }
  );
  const b64 = await page.evaluate(async () => {
    const img = document.querySelector(".result__image img");
    const res = await fetch(img.src);
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  });
  fs.writeFileSync(path.join(OUT, name), Buffer.from(b64, "base64"));
  console.log("  saved", name);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--window-size=1440,1400"],
  });

  // ---- Desktop stamp: selfie ----
  console.log("[1] desktop · portrait selfie stamp");
  {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 1400 });
    await page.goto(BASE, { waitUntil: "networkidle0" });
    await page.screenshot({ path: path.join(OUT, "01-landing-desktop.png") });
    await uploadAndWait(page, path.join(__dirname, "../test/selfie.svg"));
    await confirmStampCrop(page);
    await grabResultPng(page, "02-stamp-selfie.png");
    await page.screenshot({ path: path.join(OUT, "03-result-desktop.png") });
    await page.close();
  }

  // ---- Desktop stamp: landscape ----
  console.log("[2] desktop · landscape stamp");
  {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 1400 });
    await page.goto(BASE, { waitUntil: "networkidle0" });
    await uploadAndWait(page, path.join(__dirname, "../test/landscape.svg"));
    await confirmStampCrop(page);
    await grabResultPng(page, "04-stamp-landscape.png");
    await page.close();
  }

  // ---- Desktop stamp: off-center ----
  console.log("[3] desktop · off-center stamp");
  {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 1400 });
    await page.goto(BASE, { waitUntil: "networkidle0" });
    await uploadAndWait(page, path.join(__dirname, "../test/offcenter.svg"));
    await confirmStampCrop(page);
    await grabResultPng(page, "05-stamp-offcenter.png");
    await page.close();
  }

  // ---- Desktop: builder mode ----
  console.log("[4] desktop · builder card");
  {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 1600 });
    await page.goto(BASE, { waitUntil: "networkidle0" });
    await page.click(".mode__card:nth-child(2)");
    await uploadAndWait(page, path.join(__dirname, "../test/selfie.svg"), "BUILD MY CARD");
    await page.type("#name", "Shantanu Singh");
    await page.type("#stack", "AI / Full Stack");
    await clickWhenEnabled(page, 'BUILD MY CARD');
    await grabResultPng(page, "06-builder-card.png");
    await page.screenshot({ path: path.join(OUT, "07-builder-result-desktop.png") });
    await page.close();
  }

  // ---- Mobile ----
  console.log("[5] mobile · iPhone width");
  {
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844 });
    await page.goto(BASE, { waitUntil: "networkidle0" });
    await page.screenshot({ path: path.join(OUT, "08-landing-mobile.png") });
    await uploadAndWait(page, path.join(__dirname, "../test/selfie.svg"));
    await confirmStampCrop(page);
    await grabResultPng(page, "09-stamp-mobile.png");
    await page.screenshot({ path: path.join(OUT, "10-result-mobile.png") });
    await page.close();
  }

  // ---- Create another (regenerate without refresh) ----
  console.log("[6] create another without refresh");
  {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 1400 });
    await page.goto(BASE, { waitUntil: "networkidle0" });
    await uploadAndWait(page, path.join(__dirname, "../test/offcenter.svg"));
    await confirmStampCrop(page);
    await page.waitForSelector(".result__image img", { timeout: 30000 });
    await clickByText(page, 'CREATE ANOTHER');
    await waitForButton(page, 'UPLOAD PHOTO');
    await uploadAndWait(page, path.join(__dirname, "../test/landscape.svg"));
    await confirmStampCrop(page);
    await grabResultPng(page, "11-stamp-second.png");
    await page.close();
  }

  // ---- Invalid file -> error state ----
  console.log("[7] invalid file error handling");
  {
    const page = await browser.newPage();
    await page.goto(BASE, { waitUntil: "networkidle0" });
    const badPath = path.join(OUT, "broken.txt");
    fs.writeFileSync(badPath, "not an image at all", "utf8");
    await setFile(page, badPath);
    await page.waitForSelector(".error-box", { timeout: 15000 });
    const msg = await page.$eval(".error-box", (el) => el.textContent);
    console.log("  error message:", msg.trim());
    await page.screenshot({ path: path.join(OUT, "12-error.png") });
    await page.close();
  }

  await browser.close();
  console.log("DONE — outputs in", OUT);
})().catch((e) => {
  console.error("TEST FAILED:", e);
  process.exit(1);
});

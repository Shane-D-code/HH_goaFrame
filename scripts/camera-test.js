const puppeteer = require("puppeteer-core");
const fs = require("fs");

(async () => {
  const browser = await puppeteer.launch({
    executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: "new",
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      "--window-size=500,900",
    ],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844 });
  page.on("console", (m) => console.log("PAGE:", m.type(), m.text()));
  page.on("pageerror", (e) => console.log("PAGEERR:", e.message));

  await page.goto("http://localhost:3000", { waitUntil: "networkidle0" });

  const hasCam = await page.evaluate(() => !!navigator.mediaDevices?.getUserMedia);
  console.log("getUserMedia available:", hasCam);

  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent.includes("TAKE A PHOTO")
    );
    if (btn) btn.click();
  });
  await new Promise((r) => setTimeout(r, 1500));

  const afterOpen = await page.evaluate(() => ({
    dialog: !!document.querySelector('[role="dialog"]'),
    video: !!document.querySelector("video"),
    loading: !!document.querySelector(".camera__label"),
    text: document.querySelector(".camera")?.textContent?.slice(0, 120),
  }));
  console.log("after open:", JSON.stringify(afterOpen));

  await new Promise((r) => setTimeout(r, 1500));

  const state = await page.evaluate(() => {
    const dlg = document.querySelector('[role="dialog"]');
    return {
      shutter: !!document.querySelector(".camera__shutter"),
      flip: !!document.querySelector(".camera__flip"),
      videoPlaying:
        document.querySelector("video")?.readyState >= 2 &&
        !document.querySelector("video")?.paused,
      hasVideoTrack: (() => {
        const v = document.querySelector("video");
        const s = v?.srcObject;
        return !!(s && s.getVideoTracks().length > 0);
      })(),
      dlgText: dlg?.textContent?.replace(/\s+/g, " ").slice(0, 160),
    };
  });
  console.log("live state:", JSON.stringify(state));

  // Record facingMode constraints, then flip the camera
  const recorded = await page.evaluate(async () => {
    const gUM = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    const calls = [];
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      calls.push(
        constraints.video && constraints.video.facingMode
          ? constraints.video.facingMode
          : "any"
      );
      return gUM(constraints);
    };
    document.querySelector(".camera__flip")?.click();
    await new Promise((r) => setTimeout(r, 1500));
    const live =
      !!document.querySelector(".camera__shutter") &&
      !document.querySelector("video")?.paused;
    return { calls, live };
  });
  console.log("after flip:", JSON.stringify(recorded));

  await page.evaluate(() => document.querySelector(".camera__shutter")?.click());
  await new Promise((r) => setTimeout(r, 800));

  const captured = await page.evaluate(() => ({
    photoImg: !!document.querySelector(".camera__photo"),
    retake: !!document.querySelector("button"),
    buttons: [...document.querySelectorAll("button")].map((b) =>
      b.textContent.replace(/\s+/g, " ")
    ),
  }));
  console.log("captured:", JSON.stringify(captured));

  const retakeBtn = await page.evaluate(() => {
    const b = [...document.querySelectorAll("button")].find((x) =>
      x.textContent.includes("RETAKE")
    );
    if (b) { b.click(); return true; }
    return false;
  });
  await new Promise((r) => setTimeout(r, 1200));
  const afterRetake = await page.evaluate(() => ({
    shutter: !!document.querySelector(".camera__shutter"),
    videoPlaying: !document.querySelector("video")?.paused,
  }));
  console.log("after retake:", JSON.stringify(afterRetake));

  await page.evaluate(() => document.querySelector(".camera__shutter")?.click());
  await new Promise((r) => setTimeout(r, 600));

  await page.evaluate(() => {
    const b = [...document.querySelectorAll("button")].find((x) =>
      x.textContent.includes("USE PHOTO")
    );
    if (b) b.click();
  });

  // Stamp flow is automatic: USE PHOTO -> analysis -> render. Wait for the
  // result PNG, no confirm step in between.
  await page.waitForSelector(".result__image img", { timeout: 60000 }).catch(() => {});

  const afterUse = await page.evaluate(() => ({
    dialogGone: !document.querySelector('[role="dialog"]'),
    resultImg: !!document.querySelector(".result__image img"),
    editor: !!document.querySelector(".crop-editor"),
    heading: document.querySelector(".stage-heading")?.textContent?.replace(/\s+/g, " "),
  }));
  console.log("after use photo:", JSON.stringify(afterUse));

  await page.screenshot({ path: "scripts/out/camera-test.png" });
  await browser.close();
})();

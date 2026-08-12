/**
 * Crop editor verification (upload path).
 *
 * Uploaded photos open the interactive crop editor (camera selfies auto-frame
 * and are covered by camera-test.js). This drives the editor and asserts:
 *   - the editor opens on the smart crop (identity transform)
 *   - drag / pinch / zoom buttons change the transform
 *   - RESET returns exactly to the smart crop (and re-disables itself)
 *   - the transform is always clamped (window never leaves the source,
 *     scale stays within [MIN_SCALE, MAX_SCALE])
 *   - the stamp window is a 1106×1106 square, the builder window is landscape
 *   - the exported PNG uses the SAME rect the editor preview showed
 *
 * Reads the crop each interaction from ctx.drawImage intercepts on the
 * editor/export canvases (window.__crops), so it verifies pixels, not state.
 *
 * Usage:
 *   node scripts/crop-editor-test.js
 */
const puppeteer = require("puppeteer-core");
const path = require("path");

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = "http://localhost:3000";

let failures = [];

function check(name, cond, extra) {
  if (cond) {
    console.log(`  PASS ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL ${name}${extra ? " — " + extra : ""}`);
  }
}

function nearly(a, b, eps = 0.5) {
  return Math.abs(a - b) <= eps;
}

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

// Record every 9-arg drawImage. Filtered later to the photo windows.
async function installCropHook(page) {
  await page.evaluateOnNewDocument(() => {
    const proto = CanvasRenderingContext2D.prototype;
    const orig = proto.drawImage;
    proto.drawImage = function (...args) {
      try {
        if (args.length === 9) {
          const src = args[0];
          const isImg =
            src &&
            (src instanceof HTMLCanvasElement ||
              src instanceof HTMLImageElement ||
              (typeof ImageBitmap !== "undefined" && src instanceof ImageBitmap));
          if (isImg) {
            window.__crops = window.__crops || [];
            window.__crops.push({
              sx: args[1], sy: args[2], sw: args[3], sh: args[4],
              dx: args[5], dy: args[6], dw: args[7], dh: args[8],
            });
          }
        }
      } catch {}
      return orig.apply(this, args);
    };
  });
}

async function clickWhenEnabled(page, label) {
  await page.waitForFunction(
    (l) =>
      [...document.querySelectorAll("button")].some(
        (b) => b.textContent.includes(l) && b.offsetParent !== null && !b.disabled
      ),
    { timeout: 90000 },
    label
  );
  await page.evaluate((l) => {
    const b = [...document.querySelectorAll("button")].find(
      (el) => el.textContent.includes(l) && el.offsetParent !== null
    );
    if (b) b.click();
  }, label);
}

/** Last crop drawn into the mode's photo window. */
async function lastPhotoCrop(page, mode) {
  return page.evaluate((m) => {
    const list = window.__crops || [];
    const w = m === "stamp" ? 1106 : 1296;
    const h = m === "stamp" ? 1106 : 774;
    for (let i = list.length - 1; i >= 0; i--) {
      const c = list[i];
      if (c.dw === w && c.dh === h) return c;
    }
    return null;
  }, mode);
}

/** Mouse-drag the photo inside the editor stage. */
async function dragStage(page, dx, dy, steps = 30) {
  await page.evaluate(() => {
    document.querySelector(".crop-editor__stage")?.scrollIntoView({ block: "center" });
  });
  await new Promise((r) => setTimeout(r, 150));
  const stage = await page.$(".crop-editor__stage");
  const box = await stage.boundingBox();
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + dx, cy + dy, { steps });
  await page.mouse.up();
  await new Promise((r) => setTimeout(r, 250));
}

/** Two-finger pinch via CDP touch events (spread out). */
async function pinchStage(page, spreadFrom, spreadTo) {
  await page.evaluate(() => {
    document.querySelector(".crop-editor__stage")?.scrollIntoView({ block: "center" });
  });
  await new Promise((r) => setTimeout(r, 150));
  const stage = await page.$(".crop-editor__stage");
  const box = await stage.boundingBox();
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const cdp = await page.createCDPSession();
  const p = (id, fx) => ({ id, x: cx + fx, y: cy });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [p(1, -spreadFrom), p(2, spreadFrom)],
  });
  await new Promise((r) => setTimeout(r, 80));
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [p(1, -spreadTo), p(2, spreadTo)],
  });
  await new Promise((r) => setTimeout(r, 80));
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await new Promise((r) => setTimeout(r, 250));
}

async function clickButton(page, selector) {
  await page.evaluate((s) => {
    document.querySelector(s)?.click();
  }, selector);
  await new Promise((r) => setTimeout(r, 250));
}

async function isDisabled(page, selector) {
  return page.evaluate((s) => {
    const el = document.querySelector(s);
    return !!el && el.disabled;
  }, selector);
}

async function runStamp(browser) {
  console.log("[1] stamp mode — smart crop, drag, zoom, pinch, reset, parity");
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844 });
  await installCropHook(page);
  await page.goto(`${BASE}?debugCrop=true`, { waitUntil: "networkidle0" });
  // A person-less photo exercises the UNCHANGED photo-window fallback path:
  // when segmentation finds a person the stamp editor opens in person mode
  // (covered by stamp-person-test.js), so here we must use a no-person image.
  await setFile(page, path.join(__dirname, "../test/landscape.svg"));

  await page.waitForFunction(
    () =>
      [...document.querySelectorAll("button")].some(
        (b) => b.textContent.includes("GENERATE STAMP") && b.offsetParent !== null && !b.disabled
      ),
    { timeout: 90000 }
  );

  const debug = await page.evaluate(() => window.__hhgoaDebug);
  const smart = debug?.crop;
  const srcW = debug?.source?.width;
  const srcH = debug?.source?.height;
  if (!smart) throw new Error("no smart crop in debug hook");

  const initial = await lastPhotoCrop(page, "stamp");
  check(
    "editor opens on the smart crop (identity)",
    !!initial &&
      nearly(initial.sx, smart.sx) && nearly(initial.sy, smart.sy) &&
      nearly(initial.sw, smart.sw) && nearly(initial.sh, smart.sh),
    `editor=${JSON.stringify(initial)} smart=${JSON.stringify(smart)}`
  );
  check(
    "stamp window is a 1106x1106 square",
    initial && initial.dw === 1106 && initial.dh === 1106 && initial.dw === initial.dh
  );

  const resetInitiallyDisabled = await isDisabled(page, "[data-reset]");
  check("RESET disabled until user adjusts", resetInitiallyDisabled);

  // Drag the photo right and down -> visible region moves left/up.
  await dragStage(page, 120, 90);
  const afterDrag = await lastPhotoCrop(page, "stamp");
  check(
    "drag changes the transform",
    !!afterDrag && (Math.abs(afterDrag.sx - smart.sx) > 1 || Math.abs(afterDrag.sy - smart.sy) > 1),
    `afterDrag.sx=${afterDrag?.sx} smart.sx=${smart.sx}`
  );
  const resetEnabledAfterDrag = !(await isDisabled(page, "[data-reset]"));
  check("RESET enabled after drag", resetEnabledAfterDrag);

  // Zoom in via + button x3 -> crop rect shrinks (scale grows).
  await clickButton(page, "[data-zoom-in]");
  await clickButton(page, "[data-zoom-in]");
  await clickButton(page, "[data-zoom-in]");
  const afterZoom = await lastPhotoCrop(page, "stamp");
  check(
    "zoom button shrinks the sampled rect",
    !!afterZoom && afterZoom.sw < afterDrag.sw,
    `sw ${afterDrag?.sw} -> ${afterZoom?.sw}`
  );

  // Zoom-out from the zoomed state expands the rect but never past 1x.
  await clickButton(page, "[data-zoom-out]");
  const afterZoomOut = await lastPhotoCrop(page, "stamp");
  check(
    "zoom-out expands the rect again",
    !!afterZoomOut && afterZoomOut.sw > afterZoom.sw,
    `sw ${afterZoom?.sw} -> ${afterZoomOut?.sw}`
  );
  check(
    "zoom-out never expands past the smart crop (scale >= 1)",
    !!afterZoomOut && afterZoomOut.sw <= smart.sw + 1,
    `sw ${afterZoomOut?.sw} vs smart ${smart.sw}`
  );

  // Pinch outward -> zoom in (smaller sampled rect).
  await pinchStage(page, 40, 140);
  const afterPinch = await lastPhotoCrop(page, "stamp");
  check(
    "pinch zoom changes the transform",
    !!afterPinch && afterPinch.sw < afterZoomOut.sw,
    `sw ${afterZoomOut?.sw} -> ${afterPinch?.sw}`
  );

  // Drag far off-canvas; the window must never leave the source.
  await dragStage(page, 2000, 1500);
  const panned = await lastPhotoCrop(page, "stamp");
  check(
    "pan clamps window inside the source",
    !!panned &&
      panned.sx >= 0 && panned.sy >= 0 &&
      panned.sx + panned.sw <= srcW + 1 && panned.sy + panned.sh <= srcH + 1,
    `rect=${JSON.stringify(panned)} src=${srcW}x${srcH}`
  );

  // Reset returns EXACTLY to the smart crop and disables itself again.
  await clickButton(page, "[data-reset]");
  const afterReset = await lastPhotoCrop(page, "stamp");
  check(
    "RESET returns exactly to the smart crop",
    !!afterReset &&
      nearly(afterReset.sx, smart.sx) && nearly(afterReset.sy, smart.sy) &&
      nearly(afterReset.sw, smart.sw) && nearly(afterReset.sh, smart.sh),
    `afterReset=${JSON.stringify(afterReset)} smart=${JSON.stringify(smart)}`
  );
  const resetDisabledAgain = await isDisabled(page, "[data-reset]");
  check("RESET disabled again after reset", resetDisabledAgain);

  // Final parity: preview rect == exported PNG rect.
  await clickButton(page, "[data-zoom-in]");
  await dragStage(page, -60, -40);
  const previewRect = await lastPhotoCrop(page, "stamp");
  await clickWhenEnabled(page, "GENERATE STAMP");
  await page.waitForSelector(".result__image img", { timeout: 60000 });
  const exportRect = await lastPhotoCrop(page, "stamp");
  check(
    "exported PNG uses the exact preview crop",
    !!previewRect && !!exportRect &&
      nearly(previewRect.sx, exportRect.sx) && nearly(previewRect.sy, exportRect.sy) &&
      nearly(previewRect.sw, exportRect.sw) && nearly(previewRect.sh, exportRect.sh),
    `preview=${JSON.stringify(previewRect)} export=${JSON.stringify(exportRect)}`
  );
  check("export rect differs from smart crop (adjustment applied)",
    !!exportRect && (Math.abs(exportRect.sx - smart.sx) > 1 || Math.abs(exportRect.sw - smart.sw) > 1));

  const dims = await page.evaluate(() => {
    const img = document.querySelector(".result__image img");
    return img ? { w: img.naturalWidth, h: img.naturalHeight } : null;
  });
  check(
    "stamp PNG exports at 2000×2000 (square)",
    !!dims && dims.w === 2000 && dims.h === 2000,
    `got ${dims?.w}x${dims?.h}`
  );

  await page.close();
}

async function runBuilder(browser) {
  console.log("[2] builder mode — landscape window + parity");
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 1600 });
  await installCropHook(page);
  await page.goto(`${BASE}?debugCrop=true`, { waitUntil: "networkidle0" });
  await page.click(".mode__card:nth-child(2)");
  await setFile(page, path.join(__dirname, "../test/selfie.svg"));
  await page.waitForFunction(
    () => !!document.querySelector(".crop-editor__stage--builder"),
    { timeout: 30000 }
  );
  await page.type("#name", "Shantanu Singh");
  await page.type("#stack", "AI / Full Stack");

  await page.waitForFunction(
    () =>
      [...document.querySelectorAll("button")].some(
        (b) => b.textContent.includes("BUILD MY CARD") && b.offsetParent !== null && !b.disabled
      ),
    { timeout: 90000 }
  );

  const debug = await page.evaluate(() => window.__hhgoaDebug);
  const smart = debug?.crop;

  const initial = await lastPhotoCrop(page, "builder");
  check(
    "builder editor opens on the smart crop",
    !!initial &&
      nearly(initial.sx, smart.sx) && nearly(initial.sy, smart.sy) &&
      nearly(initial.sw, smart.sw) && nearly(initial.sh, smart.sh),
    `editor=${JSON.stringify(initial)} smart=${JSON.stringify(smart)}`
  );
  check(
    "builder window is landscape (1296x774)",
    initial && initial.dw === 1296 && initial.dh === 774 && initial.dw > initial.dh
  );

  await dragStage(page, 80, 50);
  await clickButton(page, "[data-zoom-in]");
  const previewRect = await lastPhotoCrop(page, "builder");
  check(
    "builder drag+zoom changed the transform",
    !!previewRect &&
      (Math.abs(previewRect.sx - smart.sx) > 1 || Math.abs(previewRect.sw - smart.sw) > 1)
  );

  await clickWhenEnabled(page, "BUILD MY CARD");
  await page.waitForSelector(".result__image img", { timeout: 60000 });
  const exportRect = await lastPhotoCrop(page, "builder");
  check(
    "builder export uses the exact preview crop",
    !!previewRect && !!exportRect &&
      nearly(previewRect.sx, exportRect.sx) && nearly(previewRect.sy, exportRect.sy) &&
      nearly(previewRect.sw, exportRect.sw) && nearly(previewRect.sh, exportRect.sh),
    `preview=${JSON.stringify(previewRect)} export=${JSON.stringify(exportRect)}`
  );

  await page.close();
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: "new",
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
    ],
  });
  try {
    await runStamp(browser);
    await runBuilder(browser);
  } finally {
    await browser.close();
  }
  console.log(failures.length ? `\n${failures.length} FAILURE(S)` : "\nALL PASS");
  process.exit(failures.length ? 1 : 0);
})().catch((e) => {
  console.error("EDITOR TEST FAILED:", e);
  process.exit(1);
});

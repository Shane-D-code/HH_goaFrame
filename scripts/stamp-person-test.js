/**
 * STAMP person-cutout verification (upload path).
 *
 * Uploaded photos in stamp mode open the person editor: the transparent
 * cutout is auto-fit into the stamp's central band and the user drags/scales
 * the person. In PERSON mode the original photograph is NEVER rendered — the
 * artwork stays whole and the transparent cutout is the only content layer.
 * This drives the editor and asserts:
 *   - segmentation produced a cutout (person editor active, not the fallback)
 *   - the person layer canvas is present and the photo layer stays EMPTY
 *   - NO photo-window draw (1106×1106) ever happens in person mode
 *   - the auto-fit rect sits inside the measured person slot
 *   - drag / zoom change the person rect; RESET returns exactly to auto-fit
 *   - pan clamps the person inside the measured person slot
 *   - the exported PNG uses the SAME person rect the editor preview showed
 *   - the PNG exports at 2000×2000 (square stamp)
 *   - the rendered 2026 badge region stays clean (the lower scene band
 *     occludes the person from the slot bottom down, so the badge can never
 *     show person pixels even when the person's alpha extends past 1596)
 *
 * The person rect is read from ctx.drawImage intercepts (window.__crops): the
 * cutout is drawn with a 9-arg drawImage whose SOURCE is the cutout canvas
 * (maskWidth×maskHeight), at the same logical 2000×2000 coords in the editor
 * preview and in the export — so the two intercepted rects must match.
 *
 * Usage:
 *   node scripts/stamp-person-test.js [file]
 *   (default file: test/real-portrait.jpg)
 */
const puppeteer = require("puppeteer-core");
const path = require("path");

let pageErrors = [];

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = "http://localhost:3000";
const FILE = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(__dirname, "../test/real-portrait.jpg");

// Must match lib/image/personCutout.ts STAMP_PERSON_SLOT / STAMP_PERSON_CLAMP.
// The measured person slot (render 2000×2000): 454,494 → 1556,1596. The clamp
// keeps the person's HEAD inside the slot; the person's alpha may extend past
// it (the lower scene band occludes the body below the slot bottom).
const SLOT = { x: 454, y: 494, right: 1556, bottom: 1596 };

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

/** Head render position for a person rect (head anchor + uniform scale). */
function headRender(rect, bounds, head) {
  if (!rect || !bounds || !head) return null;
  const w = rect.w ?? rect.dw;
  const h = rect.h ?? rect.dh;
  const x = rect.x ?? rect.dx;
  const y = rect.y ?? rect.dy;
  if (!(w > 0 && h > 0)) return null;
  const s = w / bounds.w;
  return {
    x: x + (head.x - bounds.x) * s,
    y: y + (head.y - bounds.y) * s,
  };
}

/** True when the person's HEAD render stays inside the measured slot. */
function headInSlot(h, eps = 2) {
  if (!h) return false;
  return (
    h.x >= SLOT.x - eps &&
    h.x <= SLOT.right + eps &&
    h.y >= SLOT.y - eps &&
    h.y <= SLOT.bottom + eps
  );
}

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

async function installCropHook(page) {
  await page.evaluateOnNewDocument(() => {
    const proto = CanvasRenderingContext2D.prototype;
    const orig = proto.drawImage;
    proto.drawImage = function (...args) {
      try {
        if (args.length === 9) {
          const src = args[0];
          if (src && (src.width || src.naturalWidth)) {
            window.__crops = window.__crops || [];
            window.__crops.push({
              srcW: src.width ?? src.naturalWidth ?? 0,
              srcH: src.height ?? src.naturalHeight ?? 0,
              srcCanvas: typeof HTMLCanvasElement !== "undefined" && src instanceof HTMLCanvasElement,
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

/**
 * Last 9-arg draw of the person CUTOUT canvas (source dims == mask dims).
 * Same logical 2000×2000 coords in the editor preview and the export.
 */
async function lastPersonDraw(page, maskW, maskH) {
  return page.evaluate(
    (mw, mh) => {
      const list = window.__crops || [];
      for (let i = list.length - 1; i >= 0; i--) {
        const c = list[i];
        if (c.srcCanvas && c.srcW === mw && c.srcH === mh && c.dw > 10 && c.dh > 10) {
          return { dx: c.dx, dy: c.dy, dw: c.dw, dh: c.dh };
        }
      }
      return null;
    },
    maskW,
    maskH
  );
}

/** Any 9-arg draw targeting the 1106×1106 photo window (PERSON mode forbids it). */
async function hasPhotoWindowDraw(page) {
  return page.evaluate(() => {
    const list = window.__crops || [];
    return list.some((c) => Math.abs(c.dw - 1106) <= 1 && Math.abs(c.dh - 1106) <= 1);
  });
}

/**
 * Sample the exported PNG's 2026 badge region against the pure artwork. The
 * badge must stay clean: the lower scene band is re-drawn over the person from
 * the measured slot bottom (~1596) down, so even when the person's alpha
 * extends past 1596 the badge can never show person pixels. Returns true when
 * the mean per-pixel channel diff stays within `tolerance`.
 */
async function renderedBadgeClean(page, tolerance = 8) {
  return page.evaluate(async (tol) => {
    const img = document.querySelector(".result__image img");
    if (!img || !img.src) return "no result image";
    const load = (src) =>
      new Promise((res, rej) => {
        const i = new Image();
        i.onload = () => res(i);
        i.onerror = rej;
        i.src = src;
      });
    const [final, art] = await Promise.all([
      load(img.src),
      load("/assets/stamp-artwork.png"),
    ]);
    const W = final.naturalWidth;
    const H = final.naturalHeight;
    const c = document.createElement("canvas");
    c.width = W;
    c.height = H;
    const ctx = c.getContext("2d");
    ctx.drawImage(final, 0, 0);
    const fd = ctx.getImageData(0, 0, W, H).data;
    ctx.clearRect(0, 0, W, H);
    const s = Math.max(W / 2000, H / 2000);
    ctx.drawImage(art, (W - 2000 * s) / 2, (H - 2000 * s) / 2, 2000 * s, 2000 * s);
    const rd = ctx.getImageData(0, 0, W, H).data;
    const k = W / 2000; // export scale (1.0 at 2000×2000)
    const x0 = Math.max(0, Math.floor(490 * k));
    const y0 = Math.max(0, Math.floor(1674 * k));
    const x1 = Math.min(W, Math.ceil(1500 * k));
    const y1 = Math.min(H, Math.ceil(1833 * k));
    let sum = 0;
    let n = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * W + x) * 4;
        sum +=
          (Math.abs(fd[i] - rd[i]) +
            Math.abs(fd[i + 1] - rd[i + 1]) +
            Math.abs(fd[i + 2] - rd[i + 2])) /
          3;
        n++;
      }
    }
    const mean = n ? sum / n : -1;
    return mean <= tol ? true : `badge diff ${mean.toFixed(2)} > ${tol}`;
  }, tolerance);
}

async function clickWhenEnabled(page, label) {
  await waitForEnabled(page, label);
  await page.evaluate((l) => {
    const b = [...document.querySelectorAll("button")].find(
      (el) => el.textContent.includes(l) && el.offsetParent !== null
    );
    if (b) b.click();
  }, label);
}

async function waitForEnabled(page, label) {
  await page.waitForFunction(
    (l) =>
      [...document.querySelectorAll("button")].some(
        (b) => b.textContent.includes(l) && b.offsetParent !== null && !b.disabled
      ),
    { timeout: 90000 },
    label
  );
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

async function dragStage(page, dx, dy, steps = 30) {
  const stage = await waitForStage(page);
  const box = await stage.boundingBox();
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + dx, cy + dy, { steps });
  await page.mouse.up();
  await new Promise((r) => setTimeout(r, 250));
}

async function waitForStage(page) {
  await page.evaluate(() => {
    document.querySelector(".crop-editor__stage")?.scrollIntoView({ block: "center" });
  });
  await new Promise((r) => setTimeout(r, 150));
  for (let i = 0; i < 40; i++) {
    const el = await page.$(".crop-editor__stage");
    if (el) {
      const box = await el.boundingBox().catch(() => null);
      if (box && box.width > 0 && box.height > 0) return el;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("crop-editor__stage never became visible");
}

/** Alpha scan of the photo layer canvas: person mode keeps it EMPTY. */
async function photoLayerIsEmpty(page) {
  return page.evaluate(() => {
    const c = document.querySelector(".crop-editor__layer--photo");
    if (!c) return null;
    const ctx = c.getContext("2d");
    const img = ctx.getImageData(0, 0, c.width, c.height);
    for (let i = 3; i < img.data.length; i += 4) {
      if (img.data[i] !== 0) return false;
    }
    return true;
  });
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });

  try {
    console.log("[stamp-person] person-only cutout — no-photo, auto-fit, drag/zoom/reset, clamp, parity");
    const page = await browser.newPage();
    page.on("pageerror", (e) => {
      // React #418 (hydration mismatch) is expected here: the ?debugCrop and
      // ?debugPerson query params render a client-only debug panel/overlay that
      // the server HTML never contains. Ignore that known artifact.
      if (String(e).includes("#418")) return;
      pageErrors.push(String(e));
    });
    await page.setViewport({ width: 390, height: 844 });
    await installCropHook(page);
    await page.goto(`${BASE}?debugCrop=true&debugPerson=true`, { waitUntil: "networkidle0" });
    await setFile(page, FILE);

    await page.waitForSelector(".crop-editor__layer--person", { timeout: 90000 });
    await waitForEnabled(page, "GENERATE STAMP →");
    await new Promise((r) => setTimeout(r, 300));

    const debug = await page.evaluate(() => window.__hhgoaDebug);
    check(
      "segmentation produced a person cutout (person editor active)",
      !!debug?.person?.hasCutout && debug?.analysis?.method === "segmentation",
      `person=${JSON.stringify(debug?.person)} method=${debug?.analysis?.method}`
    );

    const maskW = debug?.person?.cutoutStats?.maskWidth;
    const maskH = debug?.person?.cutoutStats?.maskHeight;
    check(
      "mask dims known for person-draw interception",
      maskW > 0 && maskH > 0,
      `mask=${maskW}x${maskH}`
    );

    const personCanvas = await page.evaluate(
      () => !!document.querySelector(".crop-editor__layer--person")
    );
    check("person layer canvas present in editor", personCanvas);

    // PERSON mode NEVER renders the photo: no photo-window draw and the photo
    // layer canvas stays fully transparent.
    check(
      "no photo-window (1106×1106) draw in person mode",
      !(await hasPhotoWindowDraw(page))
    );
    const photoEmpty = await photoLayerIsEmpty(page);
    check(
      "photo layer canvas stays empty in person mode",
      photoEmpty === true,
      `photoLayerEmpty=${photoEmpty}`
    );

    const fit = debug?.person?.fit;
    const bounds = debug?.person?.bounds;
    const head = debug?.person?.geometry?.head;
    const visualCenter = debug?.person?.geometry?.visualCenter;
    const isGroup = debug?.person?.geometry?.personCount > 1;
    const anchorRender = (anchor) => {
      if (!fit || !bounds || !anchor) return null;
      const w = fit.w ?? fit.dw;
      const h = fit.h ?? fit.dh;
      const x = fit.x ?? fit.dx;
      const y = fit.y ?? fit.dy;
      if (!(w > 0 && h > 0)) return null;
      const s = w / bounds.w;
      return {
        x: x + (anchor.x - bounds.x) * s,
        y: y + (anchor.y - bounds.y) * s,
      };
    };
    // Single person: the head anchors at the head target (1005,700). A GROUP
    // anchors the visual centroid at the group target y (1000) instead — the
    // head checks are single-person invariants.
    const fitAnchor = isGroup
      ? anchorRender(visualCenter)
      : anchorRender(head);
    check(
      isGroup
        ? "auto-fit group centroid inside the measured person slot"
        : "auto-fit head inside the measured person slot",
      !!fitAnchor && headInSlot(fitAnchor),
      `anchor=${JSON.stringify(fitAnchor)} slot=${JSON.stringify(SLOT)}`
    );
    check(
      isGroup
        ? "auto-fit group centroid lands near the target (1005,1000)"
        : "auto-fit head lands near the target (1005,700)",
      !!fitAnchor &&
        nearly(fitAnchor.x, 1005, 6) &&
        nearly(fitAnchor.y, isGroup ? 1000 : 700, 6),
      `anchor=${JSON.stringify(fitAnchor)}`
    );
    check(
      "auto-fit frames the person within the diamond (~1100 render px)",
      !!fit && fit.w > 1000 && fit.w <= 1106 + 1,
      `fit.w=${fit?.w}`
    );
    check(
      "auto-fit reaches the measured slot bottom (~1596) — band occludes below",
      !!fit && fit.y + fit.h >= SLOT.bottom - 2,
      `bottom=${fit?.y + fit?.h}`
    );

    const initial = await lastPersonDraw(page, maskW, maskH);
    check(
      "editor draws the person at the auto-fit rect",
      !!initial && !!fit &&
        nearly(initial.dx, fit.x) && nearly(initial.dy, fit.y) &&
        nearly(initial.dw, fit.w) && nearly(initial.dh, fit.h),
      `editor=${JSON.stringify(initial)} fit=${JSON.stringify(fit)}`
    );

    const resetDisabledInitially = await isDisabled(page, "[data-reset]");
    check("RESET disabled until person adjusted", resetDisabledInitially);

    // Drag the person right/down -> person rect moves; still no photo draw.
    await dragStage(page, 80, 60);
    const afterDrag = await lastPersonDraw(page, maskW, maskH);
    check(
      "drag moves the person",
      !!afterDrag &&
        (Math.abs(afterDrag.dx - initial.dx) > 2 || Math.abs(afterDrag.dy - initial.dy) > 2),
      `dx ${initial?.dx} -> ${afterDrag?.dx}, dy ${initial?.dy} -> ${afterDrag?.dy}`
    );
    check(
      "drag does not introduce a photo-window draw",
      !(await hasPhotoWindowDraw(page))
    );
    const resetEnabledAfterDrag = !(await isDisabled(page, "[data-reset]"));
    check("RESET enabled after person drag", resetEnabledAfterDrag);

    // Zoom in via + button x3 -> person rect grows.
    await clickButton(page, "[data-zoom-in]");
    await clickButton(page, "[data-zoom-in]");
    await clickButton(page, "[data-zoom-in]");
    const afterZoom = await lastPersonDraw(page, maskW, maskH);
    check(
      "zoom-in scales the person up",
      !!afterZoom && afterZoom.dw > afterDrag.dw + 1,
      `w ${afterDrag?.dw} -> ${afterZoom?.dw}`
    );
    check(
      "zoomed person's head stays inside the measured slot",
      !!afterZoom && headInSlot(headRender(afterZoom, bounds, head)),
      `head=${JSON.stringify(headRender(afterZoom, bounds, head))}`
    );

    // Zoom out -> shrinks again.
    await clickButton(page, "[data-zoom-out]");
    const afterZoomOut = await lastPersonDraw(page, maskW, maskH);
    check(
      "zoom-out shrinks the person again",
      !!afterZoomOut && afterZoomOut.dw < afterZoom.dw,
      `w ${afterZoom?.dw} -> ${afterZoomOut?.dw}`
    );

    // Drag far off-band -> head clamped back inside the measured slot.
    await dragStage(page, 2000, 1500);
    const panned = await lastPersonDraw(page, maskW, maskH);
    check(
      "pan clamps the person's head inside the measured slot",
      !!panned && headInSlot(headRender(panned, bounds, head)),
      `head=${JSON.stringify(headRender(panned, bounds, head))}`
    );

    // Reset returns EXACTLY to the auto-fit and disables itself again.
    await clickButton(page, "[data-reset]");
    const afterReset = await lastPersonDraw(page, maskW, maskH);
    check(
      "RESET returns exactly to the auto-fit",
      !!afterReset &&
        nearly(afterReset.dx, fit.x) && nearly(afterReset.dy, fit.y) &&
        nearly(afterReset.dw, fit.w) && nearly(afterReset.dh, fit.h),
      `afterReset=${JSON.stringify(afterReset)} fit=${JSON.stringify(fit)}`
    );
    const resetDisabledAgain = await isDisabled(page, "[data-reset]");
    check("RESET disabled again after reset", resetDisabledAgain);

    // Final parity: preview person rect == exported PNG person rect.
    await clickButton(page, "[data-zoom-in]");
    await dragStage(page, -50, -30);
    const previewPerson = await lastPersonDraw(page, maskW, maskH);
    await clickWhenEnabled(page, "GENERATE STAMP");
    await page.waitForSelector(".result__image img", { timeout: 60000 });
    const exportPerson = await lastPersonDraw(page, maskW, maskH);
    check(
      "exported PNG uses the exact preview person rect",
      !!previewPerson && !!exportPerson &&
        nearly(previewPerson.dx, exportPerson.dx) &&
        nearly(previewPerson.dy, exportPerson.dy) &&
        nearly(previewPerson.dw, exportPerson.dw) &&
        nearly(previewPerson.dh, exportPerson.dh),
      `preview=${JSON.stringify(previewPerson)} export=${JSON.stringify(exportPerson)}`
    );
    check(
      "export person rect differs from auto-fit (adjustment applied)",
      !!exportPerson &&
        (Math.abs(exportPerson.dx - fit.x) > 2 || Math.abs(exportPerson.dw - fit.w) > 2)
    );
    check(
      "export person's head still inside the measured slot",
      !!exportPerson && headInSlot(headRender(exportPerson, bounds, head)),
      `head=${JSON.stringify(headRender(exportPerson, bounds, head))}`
    );
    check(
      "export still contains NO photo-window draw",
      !(await hasPhotoWindowDraw(page))
    );

    const dims = await page.evaluate(() => {
      const img = document.querySelector(".result__image img");
      return img ? { w: img.naturalWidth, h: img.naturalHeight } : null;
    });
    check(
      "stamp PNG exports at 2000×2000 (square)",
      !!dims && dims.w === 2000 && dims.h === 2000,
      `got ${dims?.w}x${dims?.h}`
    );

    const badge = await renderedBadgeClean(page);
    check(
      "rendered 2026 badge region stays clean (band occludes the person)",
      badge === true,
      badge === true ? undefined : badge
    );

    await page.close();
  } finally {
    await browser.close();
  }

  if (pageErrors.length) {
    console.log(`\n[pageerrors] ${pageErrors.length}:`);
    pageErrors.slice(0, 3).forEach((e) => console.log("  " + e.slice(0, 200)));
  }

  console.log(failures.length ? `\n${failures.length} FAILURE(S)` : "\nALL PASS");
  process.exit(failures.length ? 1 : 0);
})().catch((e) => {
  console.error("STAMP PERSON TEST FAILED:", e);
  process.exit(1);
});

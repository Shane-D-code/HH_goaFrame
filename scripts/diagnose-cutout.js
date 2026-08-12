/**
 * CUTOUT DIAGNOSTIC — test/real-portrait.jpg
 *
 * Runs the real app pipeline in a headless browser and answers the diagnostic
 * questions SEPARATELY from composition:
 *
 *   1. Is the segmentation mask actually a person?
 *   2. Does the mask contain the whole visible torso?
 *   3. Does the alpha contain a rectangular region?
 *   4. Where exactly does the alpha end?
 *   5. What are the alpha bounds?
 *   6. What are the face bounds?
 *   7. Is the straight bottom edge from segmentation or composition?
 *   8. Is the cutout itself transparent?
 *   9. Is the original photo being rendered anywhere?
 *
 * Saves to scripts/out/diag-*:
 *   original / raw-mask / cleaned-mask / cutout (checkerboard) / final stamp
 *
 * Usage:
 *   node scripts/diagnose-cutout.js [path-to-image]
 */
const puppeteer = require("puppeteer-core");
const path = require("path");
const fs = require("fs");

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = "http://localhost:3000";
const OUT = path.join(__dirname, "out");
fs.mkdirSync(OUT, { recursive: true });

const FILE = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(__dirname, "../test/real-portrait.jpg");

const ALPHA_FG = 16;
const ALPHA_OPAQUE = 200;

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

function check(name, cond, extra) {
  console.log(`${cond ? "  PASS" : "  FAIL"} ${name}${extra ? " — " + extra : ""}`);
  return cond;
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });
  const page = await browser.newPage();
  page.on("pageerror", (e) => console.log("[pageerror]", String(e).slice(0, 300)));

  // Capture the [HHGOA-DIAG] timeline so the rejection branch can prove the
  // segmentation model initialized and returned a mask.
  const diagLog = [];
  page.on("console", async (m) => {
    if (!m.text().includes("HHGOA-DIAG")) return;
    const parts = [];
    for (const arg of m.args()) {
      try {
        const v = await arg.jsonValue();
        parts.push(typeof v === "string" ? v : JSON.stringify(v));
      } catch {
        parts.push(String(arg));
      }
    }
    diagLog.push(parts.join(" "));
  });

  // Count every canvas drawImage call (9-arg draws carry a source rect).
  await page.evaluateOnNewDocument(() => {
    const proto = CanvasRenderingContext2D.prototype;
    const orig = proto.drawImage;
    proto.drawImage = function (...args) {
      try {
        window.__draws = window.__draws || [];
        const src = args[0];
        window.__draws.push({
          n: args.length,
          isCanvas: typeof HTMLCanvasElement !== "undefined" && src instanceof HTMLCanvasElement,
          isImage: typeof HTMLImageElement !== "undefined" && src instanceof HTMLImageElement,
          isBitmap: typeof ImageBitmap !== "undefined" && src instanceof ImageBitmap,
          srcW: src?.width ?? src?.naturalWidth ?? 0,
          srcH: src?.height ?? src?.naturalHeight ?? 0,
          dx: args[5], dy: args[6], dw: args[7], dh: args[8],
        });
      } catch {}
      return orig.apply(this, args);
    };
  });

  await page.setViewport({ width: 430, height: 900 });
  await page.goto(`${BASE}?debugCrop=true&debugPerson=true`, { waitUntil: "networkidle0" });
  await setFile(page, FILE);
  await page.waitForFunction(
    () => [...document.querySelectorAll("button")].some(
      (b) => b.textContent.includes("GENERATE STAMP") && b.offsetParent !== null && !b.disabled
    ),
    { timeout: 120000 }
  );
  await new Promise((r) => setTimeout(r, 500));

  const debug = await page.evaluate(() => window.__hhgoaDebug);

  console.log("=".repeat(72));
  console.log("CUTOUT DIAGNOSTIC —", path.basename(FILE));
  console.log("=".repeat(72));

  const person = debug?.person;
  const rejection = debug?.personRejection ?? null;

  // ---- REJECTED CUTOUT PATH (structural mask validation failed) -----------
  if (!person || !person.hasCutout) {
    console.log("=".repeat(72));
    console.log("CUTOUT DIAGNOSTIC —", path.basename(FILE));
    console.log("=".repeat(72));
    console.log("NO PERSON CUTOUT — pipeline fell back to photo mode.");
    console.log("analysis.method =", debug?.analysis?.method);
    console.log("source:", `${debug?.source?.width} x ${debug?.source?.height}`);

    console.log("\n-- PERSON VALIDATION (imgly alpha cutout) -------------------");
    if (rejection) {
      console.log("imgly returned a cutout:", `${rejection.maskWidth} x ${rejection.maskHeight}`);
      console.log("cutoutValid:", rejection.cutoutValid);
      console.log("maskQuality (0..1):", rejection.maskQuality);
      console.log("invalidReason:", rejection.invalidReason);
    } else {
      console.log("no imgly cutout at all (removeBackground returned null) — not a validation rejection.");
    }

    console.log("\n-- SAVED OUTPUTS -------------------------------------------");
    const save = async (name, dataUrl) => {
      if (!dataUrl) { console.log("skip", name, "(no data)"); return; }
      const b64 = dataUrl.split(",")[1];
      fs.writeFileSync(path.join(OUT, name), Buffer.from(b64, "base64"));
      console.log("saved scripts/out/" + name);
    };
    await save("diag-original.png", await page.evaluate(async () => {
      const img = document.querySelector(".person-debug__grid img") ||
        [...document.querySelectorAll(".crop-editor img, .person-debug img")][0];
      if (!img) return null;
      if (img.src.startsWith("blob:")) {
        const blob = await fetch(img.src).then((r) => r.blob());
        return new Promise((res) => {
          const fr = new FileReader();
          fr.onload = () => res(fr.result);
          fr.onerror = () => res(null);
          fr.readAsDataURL(blob);
        });
      }
      return img.src.startsWith("data:") ? img.src : null;
    }));
    await save("diag-raw-mask.png", rejection?.rawMaskDataUrl); // no raw MediaPipe mask for imgly — skipped
    await save("diag-cleaned-mask.png", rejection?.maskDataUrl);
    await save("diag-cutout.png", rejection?.cutoutDataUrl);

    // Debug panel must clearly announce the fallback.
    const panelText = await page.evaluate(() => {
      const panels = [...document.querySelectorAll(".debug-panel")];
      const personPanel = panels.find((p) => {
        const t = p.querySelector(".debug-panel__title");
        return t && /PERSON DEBUG/.test(t.textContent || "");
      });
      return personPanel ? personPanel.textContent.replace(/\s+/g, " ").trim() : null;
    });
    console.log("\n-- DEBUG PANEL ----------------------------------------------");
    const panelSaysInvalid =
      panelText && /PERSON CUTOUT INVALID/i.test(panelText);
    const panelSaysFallback =
      panelText && /PHOTO FALLBACK ACTIVE/i.test(panelText);
    console.log("debug panel announces invalid cutout:", panelSaysInvalid);
    console.log("debug panel announces photo fallback:", panelSaysFallback);
    if (panelText) console.log("panel:", panelText.slice(0, 600));

    // Generate the FINAL stamp and verify it is a PHOTO FALLBACK render.
    console.log("\n-- FINAL STAMP (photo fallback expected) --------------------");
    await page.evaluate(() => {
      const b = [...document.querySelectorAll("button")].find(
        (el) => el.textContent.includes("GENERATE STAMP") && el.offsetParent !== null
      );
      if (b) b.click();
    });
    await page.waitForSelector(".result__image img", { timeout: 60000 });
    await new Promise((r) => setTimeout(r, 400));
    const final = await page.evaluate(async () => {
      const img = document.querySelector(".result__image img");
      if (!img || !img.src) return null;
      const blob = await fetch(img.src).then((r) => r.blob());
      return new Promise((res) => {
        const fr = new FileReader();
        fr.onload = () => res(fr.result);
        fr.onerror = () => res(null);
        fr.readAsDataURL(blob);
      });
    });
    await save("diag-final-stamp.png", final);

    const draws = await page.evaluate(() => window.__draws || []);
    const personLayerDraws = draws.filter((d) => d.n === 9 && d.isCanvas);
    const photoWindowDraws = draws.filter((d) => d.n === 9 && (d.isImage || d.isBitmap));
    console.log("\n-- VERDICT ----------------------------------------------------");
    const maskReturned = !!rejection;
    const qualityFailed = !!rejection && rejection.cutoutValid === false;
    const noPersonLayer = personLayerDraws.length === 0;
    const photoFallback = photoWindowDraws.length > 0;
    const removalRan = diagLog.some((l) => /imgly removeBackground started/.test(l));
    const removalDone = diagLog.some((l) => /imgly removeBackground done/.test(l));
    console.log("imgly removal initializes:", removalRan);
    console.log("imgly removal returned a cutout:", removalDone && maskReturned);
    console.log("mask quality FAILS (cutoutValid=false):", qualityFailed);
    console.log("person cutout rejected (person layer draws):", noPersonLayer ? 0 : personLayerDraws.length);
    console.log("photo fallback used (photo-window draws):", photoWindowDraws.length);
    const segInit = check("imgly removal initializes", removalRan);
    const segMask = check("imgly removal returns a cutout", removalDone && maskReturned);
    const maskFail = check("mask quality FAILS", qualityFailed);
    const rejected = check("person cutout rejected", noPersonLayer);
    const fallback = check("photo fallback used", photoFallback);
    const noCrash = check("no crash (final stamp rendered)", !!final);
    const panelOk = check("debug panel: PERSON CUTOUT INVALID / PHOTO FALLBACK ACTIVE", panelSaysInvalid && panelSaysFallback);

    const segDiag = diagLog.filter((l) => /imgly removeBackground|CUTOUT REJECTED|CUTOUT VALID/.test(l));
    if (segDiag.length) {
      console.log("\nsegmentation diag timeline:");
      for (const l of segDiag.slice(0, 12)) console.log("  [diag]", l.slice(0, 300));
    }

    await browser.close();
    if (![segInit, segMask, maskFail, rejected, fallback, noCrash, panelOk].every(Boolean)) {
      process.exit(1);
    }
    return;
  }

  const report = person.report;
  const stats = person.cutoutStats;
  const fit = person.fit;
  const fitReport = person.fitReport;
  const geometry = person.geometry;

  console.log("\n-- MODE -------------------------------------------------");
  console.log("person mode active:", true);
  console.log("segmentation method:", debug?.analysis?.method);
  console.log("source:", `${debug?.source?.width} x ${debug?.source?.height}`);
  console.log("mask:", `${stats?.maskWidth} x ${stats?.maskHeight}`);

  // ---- Cutout alpha analysis -------------------------------------------
  console.log("\n-- CUTOUT ALPHA (transparent cutout) ----------------------");
  const cutout = await page.evaluate(async (cutoutUrl, AFG, AOP) => {
    const img = new Image();
    img.src = cutoutUrl;
    await img.decode();
    const W = img.width, H = img.height;
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, W, H).data;

    let minX = W, minY = H, maxX = -1, maxY = -1;
    let opaque = 0, transparent = 0, fg = 0;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const a = d[(y * W + x) * 4 + 3];
        if (a === 0) transparent++;
        else if (a > AOP) {
          opaque++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        } else if (a > AFG) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
        if (a > AFG) fg++;
      }
    }
    const total = W * H;

    // Bottom-edge occupancy: bottom row + last few rows.
    const bottomRowY = maxY;
    const bottomN = Math.max(1, Math.round((maxY - minY + 1) * 0.01));
    const bottomOcc = [];
    for (let yy = Math.max(minY, maxY - bottomN + 1); yy <= maxY; yy++) {
      let cnt = 0;
      for (let x = minX; x <= maxX; x++) {
        if (d[(yy * W + x) * 4 + 3]  > AFG) cnt++;
      }
      bottomOcc.push({ y: yy, occupied: cnt, frac: +(cnt / (maxX - minX + 1)).toFixed(3) });
    }

    // Flatness: for each column, the bottom-most opaque y.
    const colBottom = new Int32Array(W).fill(-1);
    for (let x = minX; x <= maxX; x++) {
      for (let y = maxY; y >= minY; y--) {
        if (d[(y * W + x) * 4 + 3] > AFG) { colBottom[x] = y; break; }
      }
    }
    let flat = 0, cols = 0;
    for (let x = minX; x <= maxX; x++) {
      if (colBottom[x] >= 0) {
        cols++;
        if (Math.abs(colBottom[x] - maxY) <= 3) flat++;
      }
    }
    const flatFrac = cols ? flat / cols : 0;

    // Largest connected component (alpha > FG, 4-connectivity).
    const label = new Int32Array(W * H).fill(-1);
    let best = null, bestSize = 0;
    for (let i = 0; i < W * H; i++) {
      const x = i % W, y = (i / W) | 0;
      if (d[i * 4 + 3] <= AFG || label[i] !== -1) continue;
      const stack = [i];
      label[i] = i;
      let size = 0, cminX = W, cminY = H, cmaxX = -1, cmaxY = -1;
      while (stack.length) {
        const p = stack.pop();
        size++;
        const px = p % W, py = (p / W) | 0;
        if (px < cminX) cminX = px;
        if (px > cmaxX) cmaxX = px;
        if (py < cminY) cminY = py;
        if (py > cmaxY) cmaxY = py;
        const nb = [p - 1, p + 1, p - W, p + W];
        for (const q of nb) {
          if (q < 0 || q >= W * H) continue;
          const qx = q % W, qy = (q / W) | 0;
          if (Math.abs(qx - px) + Math.abs(qy - py) !== 1) continue;
          if (d[q * 4 + 3] > AFG && label[q] === -1) { label[q] = i; stack.push(q); }
        }
      }
      if (size > bestSize) { bestSize = size; best = { x: cminX, y: cminY, w: cmaxX - cminX + 1, h: cmaxY - cminY + 1, size }; }
    }

    // Fill ratio of bounds (1.0 = solid rectangle).
    let within = 0;
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        if (d[(y * W + x) * 4 + 3]  > AFG) within++;
      }
    }
    const bArea = (maxX - minX + 1) * (maxY - minY + 1);

    return {
      W, H,
      alphaBounds: { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 },
      ratios: {
        opaque: +(opaque / total).toFixed(4),
        transparent: +(transparent / total).toFixed(4),
        foreground: +(fg / total).toFixed(4),
      },
      boundsFill: +(within / bArea).toFixed(3),
      largestComponent: best
        ? { x: best.x, y: best.y, w: best.w, h: best.h, px: best.size }
        : null,
      largestComponentFrac: best ? +(best.size / (fg || 1)).toFixed(3) : null,
      bottomRowY,
      bottomN,
      bottomRows: bottomOcc,
      flatFrac: +flatFrac.toFixed(3),
    };
  }, person.cutoutDataUrl, ALPHA_FG, ALPHA_OPAQUE);

  console.log("alphaBounds: x=%d y=%d w=%d h=%d  (mask %dx%d)",
    cutout.alphaBounds.x, cutout.alphaBounds.y, cutout.alphaBounds.w, cutout.alphaBounds.h,
    cutout.W, cutout.H);
  console.log("ratios: opaque=%s transparent=%s foreground=%s",
    cutout.ratios.opaque, cutout.ratios.transparent, cutout.ratios.foreground);
  console.log("app-debug stats: opaque=%s transparent=%s foreground=%s",
    stats?.opaqueRatio, stats?.transparentRatio, stats?.foregroundRatio);
  console.log("boundsFill (1 = solid rectangle):", cutout.boundsFill);
  console.log("largestConnectedComponent:", JSON.stringify(cutout.largestComponent),
    "->", cutout.largestComponentFrac, "of foreground px");
  console.log("alpha bottom row:", cutout.bottomRowY, "/", cutout.H,
    "= " + (100 * cutout.bottomRowY / cutout.H).toFixed(1) + "% of mask height");
  console.log("flat bottom (columns ending within 3px of bottom):", cutout.flatFrac);
  console.log("bottom row occupancy profile:");
  for (const r of cutout.bottomRows) {
    console.log(`  y=${r.y}  occupied=${r.occupied}  frac=${r.frac}`);
  }

  // ---- MASK (alpha visualization) --------------------------------------
  console.log("\n-- MASK (alpha viz, person=opaque) --------------------------");
  const maskAnalysis = await page.evaluate(async (cleanUrl) => {
    const load = async (url) => {
      const img = new Image();
      img.src = url;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0);
      return { W: c.width, H: c.height, d: ctx.getImageData(0, 0, c.width, c.height).data };
    };
    const analyze = (d, W, H) => {
      let minX = W, minY = H, maxX = -1, maxY = -1, n = 0;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          if (d[(y * W + x) * 4] >= 128) {
            n++;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      const total = W * H;
      // bottom 1% occupancy + flatness
      const bottomN = Math.max(1, Math.round((maxY - minY + 1) * 0.01));
      const rows = [];
      for (let yy = Math.max(minY, maxY - bottomN + 1); yy <= maxY; yy++) {
        let cnt = 0;
        for (let x = minX; x <= maxX; x++) if (d[(yy * W + x) * 4] >= 128) cnt++;
        rows.push({ y: yy, cnt, frac: +(cnt / (maxX - minX + 1)).toFixed(3) });
      }
      const colBottom = new Int32Array(W).fill(-1);
      for (let x = minX; x <= maxX; x++) {
        for (let y = maxY; y >= minY; y--) {
          if (d[(y * W + x) * 4] >= 128) { colBottom[x] = y; break; }
        }
      }
      let flat = 0, cols = 0;
      for (let x = minX; x <= maxX; x++) {
        if (colBottom[x] >= 0) { cols++; if (Math.abs(colBottom[x] - maxY) <= 3) flat++; }
      }
      return {
        bounds: { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 },
        opaqueRatio: +(n / total).toFixed(4),
        bottomRowY: maxY,
        bottomN,
        bottomRows: rows,
        flatFrac: cols ? +(flat / cols).toFixed(3) : 0,
      };
    };
    if (!cleanUrl) return null;
    const clean = await load(cleanUrl);
    return { alphaViz: analyze(clean.d, clean.W, clean.H) };
  }, person.maskDataUrl);

  if (maskAnalysis) {
    const m = maskAnalysis.alphaViz;
    console.log("MASK alpha-viz bounds:", JSON.stringify(m.bounds),
      "opaque=" + m.opaqueRatio,
      "bottomRow=" + m.bottomRowY,
      "flat=" + m.flatFrac);
  } else {
    console.log("no mask alpha-viz url — cutout alpha analysis above is the source of truth");
  }

  // Fine ASCII of the CLEANED mask (average sampled, person=#).
  const ascii = await page.evaluate(async (cleanUrl) => {
    const img = new Image();
    img.src = cleanUrl;
    await img.decode();
    const W = img.naturalWidth, H = img.naturalHeight;
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, W, H).data;
    const CW = 56, CH = 70;
    const ramp = " .:-=+*#%@";
    let out = "";
    for (let gy = 0; gy < CH; gy++) {
      let line = "";
      for (let gx = 0; gx < CW; gx++) {
        const x0 = Math.floor(gx / CW * W), x1 = Math.floor((gx + 1) / CW * W);
        const y0 = Math.floor(gy / CH * H), y1 = Math.floor((gy + 1) / CH * H);
        let sum = 0, n = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) { sum += d[(y * W + x) * 4]; n++; }
        }
        const v = sum / n / 255;
        line += v > 0.55 ? "@" : v > 0.2 ? "#" : v > 0.05 ? ":" : " ";
      }
      out += line + "\n";
    }
    return out;
  }, person.maskDataUrl);

  // ---- Face / geometry / composition ------------------------------------
  console.log("\n-- FACE + GEOMETRY -----------------------------------------");
  console.log("geometry.face (mask px):", geometry.face ? JSON.stringify(geometry.face) : "none");
  console.log("head (alpha, mask px):", JSON.stringify(geometry.head));
  console.log("visualCenter (mask px):", JSON.stringify(geometry.visualCenter));
  console.log("alphaBounds (from report):", JSON.stringify(report?.alphaBounds));
  console.log("personCount:", geometry.personCount);

  // Face inside alpha? face center vs alpha center?
  const face = report?.face ?? geometry.face;
  if (face) {
    const fx = face.x, fy = face.y, fw = face.width ?? face.w, fh = face.height ?? face.h;
    const a = cutout.alphaBounds;
    const inside = fx >= a.x && fy >= a.y && fx + fw <= a.x + a.w && fy + fh <= a.y + a.h;
    const fc = { x: fx + fw / 2, y: fy + fh / 2 };
    const ac = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
    console.log("face (mask px):", JSON.stringify({ x: fx, y: fy, w: fw, h: fh }));
    console.log("face inside alphaBounds:", inside);
    console.log("faceCenter:", JSON.stringify(fc), " alphaCenter:", JSON.stringify(ac));
    console.log("faceCenter offset from alpha center: dx=%s dy=%s (px)",
      Math.round(fc.x - ac.x), Math.round(fc.y - ac.y));
    console.log("face position in alpha (fraction of bounds):",
      "x=" + +((fx - a.x) / a.w).toFixed(3), "y=" + +((fy - a.y) / a.h).toFixed(3),
      "w=" + +(fw / a.w).toFixed(3), "h=" + +(fh / a.h).toFixed(3));
    check("FACE INSIDE ALPHA", inside);
  }

  // ---- Composition readout ----------------------------------------------
  console.log("\n-- COMPOSITION (auto-fit) ----------------------------------");
  const poseDiag = diagLog.filter((l) => /POSE DETECTED|Pose detection executed|Pose detection result|Pose detection SKIPPED|STAMP PERSON AUTO FIT/.test(l));
  if (poseDiag.length) {
    console.log("pose diag timeline:");
    for (const l of poseDiag.slice(-8)) console.log("  [diag]", l.slice(0, 1000));
  }
  console.log("auto-fit rect:", JSON.stringify(fit));
  console.log("fitReport: scale=%s boundBy=%s widthFrac=%s",
    fitReport?.scale, fitReport?.boundBy, fitReport?.widthFrac);
  console.log("scaleDriver:", JSON.stringify(fitReport?.scaleDriver ?? null));
  console.log("pose:", JSON.stringify(
    geometry?.pose
      ? {
          reliable: geometry.pose.reliable,
          shoulderPx: Math.round(geometry.pose.shoulderPx),
          eyePx: Number.isFinite(geometry.pose.eyePx) ? Math.round(geometry.pose.eyePx) : null,
          eyesReliable: geometry.pose.eyesReliable,
          armsDown: geometry.pose.armsDown,
          armsCrossed: geometry.pose.armsCrossed,
          shoulderLandmarks: geometry.pose.landmarks?.leftShoulder && geometry.pose.landmarks?.rightShoulder
            ? {
                leftX: Math.round(geometry.pose.landmarks.leftShoulder.x * geometry.maskWidth),
                rightX: Math.round(geometry.pose.landmarks.rightShoulder.x * geometry.maskWidth),
                leftY: Math.round(geometry.pose.landmarks.leftShoulder.y * geometry.maskHeight),
                rightY: Math.round(geometry.pose.landmarks.rightShoulder.y * geometry.maskHeight),
              }
            : null,
          reason: geometry.pose.reason ?? null,
        }
      : (report?.pose?.detected
          ? {
              reliable: report.pose.reliable,
              shoulderPx: report.pose.shoulderPx,
              eyePx: report.pose.eyePx,
              eyesReliable: report.pose.eyesReliable,
              armsDown: report.pose.armsDown,
              armsCrossed: report.pose.armsCrossed,
              reason: report.pose.reason ?? null,
            }
          : null)
  ));
  console.log("personBottom (render):", fit ? Math.round(fit.y + fit.h) : "?");
  console.log("badgeTop (render):", report?.target?.badgeTop ?? "?");
  console.log("sceneBandTop (render):", report?.composition?.sceneBandTop ?? "?");
  console.log("headRender:", JSON.stringify(report?.target?.headCenter));
  console.log("targetWidth tuning:", report?.composition?.targetWidth);

  // ---- photo draw calls --------------------------------------------------
  console.log("\n-- ORIGINAL PHOTO RENDER -----------------------------------");
  const draws = await page.evaluate(() => window.__draws || []);
  // The scene band layer draws the ARTWORK with a 9-arg source rect (686x878);
  // it is not a photo. Only a non-artwork image/bitmap 9-arg draw is a photo.
  const photoDraws = draws.filter((d) => d.n === 9 && (d.isImage || d.isBitmap) && !(d.srcW === 686 && d.srcH === 878));
  console.log("9-arg drawImage calls with image/bitmap source (would be photo-window):", photoDraws.length);
  for (const d of photoDraws) {
    console.log("  ", JSON.stringify({ srcW: d.srcW, srcH: d.srcH, dw: d.dw, dh: d.dh }));
  }
  const artDraws = draws.filter((d) => d.n === 5 && d.isImage && (d.srcW === 686 && d.srcH === 878));
  console.log("artwork draws (686x878):", artDraws.length);

  // ---- Save outputs ------------------------------------------------------
  console.log("\n-- SAVED OUTPUTS -------------------------------------------");
  const save = async (name, dataUrl) => {
    if (!dataUrl) { console.log("skip", name, "(no data)"); return; }
    const b64 = dataUrl.split(",")[1];
    fs.writeFileSync(path.join(OUT, name), Buffer.from(b64, "base64"));
    console.log("saved scripts/out/" + name);
  };
  await save("diag-cutout.png", person.cutoutDataUrl);
  await save("diag-raw-mask.png", person.rawMaskDataUrl); // no raw MediaPipe mask for imgly — skipped
  await save("diag-cleaned-mask.png", person.maskDataUrl);
  await save("diag-original.png", await page.evaluate(async () => {
    const img = document.querySelector(".person-debug__grid img") ||
      [...document.querySelectorAll(".crop-editor img, .person-debug img")][0];
    if (!img) return null;
    if (img.src.startsWith("blob:")) {
      const blob = await fetch(img.src).then((r) => r.blob());
      return new Promise((res) => {
        const fr = new FileReader();
        fr.onload = () => res(fr.result);
        fr.onerror = () => res(null);
        fr.readAsDataURL(blob);
      });
    }
    return img.src.startsWith("data:") ? img.src : null;
  }));

  // Checkerboard cutout.
  await page.evaluate(async (cutoutUrl) => {
    const img = new Image();
    img.src = cutoutUrl;
    await img.decode();
    const scale = Math.min(1, 700 / img.naturalWidth);
    const c = document.createElement("canvas");
    c.width = img.naturalWidth * scale;
    c.height = img.naturalHeight * scale;
    const ctx = c.getContext("2d");
    const cell = 16;
    for (let y = 0; y < c.height; y += cell) {
      for (let x = 0; x < c.width; x += cell) {
        ctx.fillStyle = ((x / cell + y / cell) % 2 === 0) ? "#d8d8d8" : "#ffffff";
        ctx.fillRect(x, y, cell, cell);
      }
    }
    ctx.drawImage(img, 0, 0, c.width, c.height);
    window.__checker = c.toDataURL("image/png");
  }, person.cutoutDataUrl);
  await save("diag-cutout-checker.png", await page.evaluate(() => window.__checker));

  // ASCII overlay of the alpha mask
  console.log("\nMASK ALPHA ASCII (average-sampled 56x70, @=person 55%+, #=20-55%, :=5-20%):");
  console.log(ascii);

  // Editor stage screenshot (composition overlay visible).
  const stage = await page.$(".crop-editor__stage");
  if (stage) {
    await stage.screenshot({ path: path.join(OUT, "diag-editor-stage.png") });
    console.log("saved scripts/out/diag-editor-stage.png");
  }

  // ---- Summary answers ----------------------------------------------------
  console.log("=".repeat(72));
  console.log("ANSWERS");
  console.log("=".repeat(72));
  const a = cutout.alphaBounds;
  console.log("1. Mask person-shaped?   see ASCII above; bounds w/h=" + a.w + "x" + a.h +
    " fill=" + cutout.boundsFill + " (a person silhouette fill is ~0.4-0.6; a box is ~1.0)");
  console.log("2. Whole torso present?  mask ends at y=" + cutout.bottomRowY + "/" + cutout.H +
    " = " + (100 * cutout.bottomRowY / cutout.H).toFixed(1) + "% of frame height");
  console.log("3. Rectangular region?   boundsFill=" + cutout.boundsFill +
    ", largest component " + JSON.stringify(cutout.largestComponent));
  console.log("4. Where alpha ends:     y=" + cutout.bottomRowY + ", last opaque row occupancy rows above");
  console.log("5. Alpha bounds:         " + JSON.stringify(a));
  console.log("6. Face bounds:          " + JSON.stringify(face));
  console.log("7. Bottom edge:          MASK-ALPHA flat=" +
    (maskAnalysis ? maskAnalysis.alphaViz.flatFrac : "n/a") +
    " CUTOUT flat=" + cutout.flatFrac +
    " (composition moves/scales the silhouette; it does not cut it)");
  console.log("8. Cutout transparent:   transparentRatio=" + cutout.ratios.transparent +
    " (needs > 0.10) opaqueRatio=" + cutout.ratios.opaque);
  console.log("9. Photo rendered:       photoDraws=" + photoDraws.length + " (must be 0)");

  // Generate the FINAL stamp and save it.
  console.log("\n-- FINAL STAMP ----------------------------------------------");
  await page.evaluate(() => {
    const b = [...document.querySelectorAll("button")].find(
      (el) => el.textContent.includes("GENERATE STAMP") && el.offsetParent !== null
    );
    if (b) b.click();
  });
  await page.waitForSelector(".result__image img", { timeout: 60000 });
  await new Promise((r) => setTimeout(r, 400));
  const final = await page.evaluate(async () => {
    const img = document.querySelector(".result__image img");
    if (!img || !img.src) return null;
    const blob = await fetch(img.src).then((r) => r.blob());
    return new Promise((res) => {
      const fr = new FileReader();
      fr.onload = () => res(fr.result);
      fr.onerror = () => res(null);
      fr.readAsDataURL(blob);
    });
  });
  await save("diag-final-stamp.png", final);
  const finalDims = await page.evaluate(() => {
    const img = document.querySelector(".result__image img");
    return img ? { w: img.naturalWidth, h: img.naturalHeight } : null;
  });
  console.log("final stamp dims:", JSON.stringify(finalDims));

  // ---- SCENE BAND OVER PERSON (Bug 2 verification) ----------------------
  // The artwork's lower scene band (below the measured person slot bottom) must
  // fully occlude the person: in the final stamp, every pixel below the slot
  // bottom must equal the pure artwork (cover-scaled), ignoring paper grain and
  // the postmark (which sits bottom-right, outside the compared window). If the
  // person were still drawn over the band, the person's body colors would
  // diverge massively.
  console.log("\n-- SCENE BAND OVER PERSON (bug-2 check) ---------------------");
  const bandCheck = await page.evaluate(async (finalUrl) => {
    const art = new Image();
    art.src = "/assets/stamp-artwork.png";
    await art.decode();
    const img = new Image();
    img.src = finalUrl;
    await img.decode();
    const W = img.naturalWidth, H = img.naturalHeight;
    const s = H / 1800;
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, W, H).data;
    // Reference: the artwork cover-scaled (the base, no punch, no person).
    const scale = Math.max(W / 686, H / 878);
    const dw = 686 * scale, dh = 878 * scale, dx = (W - dw) / 2, dy = (H - dh) / 2;
    const ref = document.createElement("canvas");
    ref.width = W; ref.height = H;
    const rctx = ref.getContext("2d");
    rctx.drawImage(art, dx, dy, dw, dh);
    const rd = rctx.getImageData(0, 0, W, H).data;
    // Compare below the measured person slot bottom, within the person's span
    // but clear of the postmark (bottom-right) and the badge print noise margin.
    const x0 = Math.floor(190 * s), x1 = Math.floor(860 * s);
    const y0 = Math.floor(1482 * s), y1 = H;
    let n = 0, sum = 0, worst = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * W + x) * 4;
        const da = Math.abs(d[i] - rd[i]);
        const dg = Math.abs(d[i + 1] - rd[i + 1]);
        const db = Math.abs(d[i + 2] - rd[i + 2]);
        const m = (da + dg + db) / 3;
        sum += m; n++;
        if (m > worst) worst = m;
      }
    }
    return { meanDiff: +(sum / n).toFixed(2), worst: +worst.toFixed(2), comparedPx: n };
  }, final);
  console.log("final stamp vs pure artwork below slot bottom (y>=1482, x in person span):");
  console.log("  mean per-channel diff:", bandCheck.meanDiff, "worst:", bandCheck.worst, "px compared:", bandCheck.comparedPx);
  const bandOk = check("scene band occludes person (meanDiff < 20)", bandCheck.meanDiff < 20);

  const drawsAfter = await page.evaluate(() => window.__draws || []);
  const photoDrawsAfter = drawsAfter.filter((d) => d.n === 9 && (d.isImage || d.isBitmap) && !(d.srcW === 686 && d.srcH === 878));
  console.log("photo-window draws AFTER generate:", photoDrawsAfter.length,
    "(", JSON.stringify(photoDrawsAfter.map((d) => ({ dw: d.dw, dh: d.dh }))), ")");

  await browser.close();
  if (!bandOk) process.exit(1);
})().catch((e) => {
  console.error("DIAGNOSE FAILED:", e);
  process.exit(1);
});

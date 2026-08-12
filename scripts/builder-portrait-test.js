/**
 * HH GOA BUILDER ID portrait verification (isolated from the Stamp pipeline).
 *
 * Drives the builder card flow on localhost:3000 and asserts the portrait
 * feature's requirements:
 *
 *   1. rectangular portrait — the uploaded photo stays a rectangle, drawn into
 *      the full 1296×774 builder photo window (no background removal)
 *   2. auto face-framed crop — the smart crop anchors on the detected face
 *   3. zoom-out for close-ups — the crop never grows past the source (cover
 *      invariant) and the face box is always fully inside
 *   4. zoom-in for distant sources — small faces get a tight, readable frame
 *   5. off-center photos — the crop shifts toward the face
 *   6. NO background removal even when stamp segmentation would succeed — the
 *      same photo that produces a transparent cutout in stamp mode renders as
 *      a plain rectangle in builder mode (no cutout state, no mask canvas)
 *   7. ORIGINAL colours preserved — the exported photo keeps its own hues;
 *      no HH GOA green/cream palette is applied
 *   8. local contrast preserved — facial edges stay crisp (no posterization)
 *   9. deterministic seeded print grain — two exports are pixel-identical
 *  10. preview == export — the exported PNG draws the exact treated source
 *      and crop rect the editor preview showed
 *  11. no-face fallback — a face-less photo still gets a rectangular,
 *      center-weighted portrait with no background removal
 *
 * The photo draw is read from ctx.drawImage intercepts (window.__crops):
 * the treated portrait source is a SAME-dims canvas drawn with a 9-arg
 * drawImage into the 1296×774 builder window — in the preview and in the
 * export. A cutout would be a DIFFERENT-dims canvas (mask dims) — asserting
 * none exist proves no background removal ran.
 *
 * Usage:
 *   node scripts/builder-portrait-test.js
 */
const puppeteer = require("puppeteer-core");
const path = require("path");

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = "http://localhost:3000";

let failures = [];
let currentRun = "";

function check(name, cond, extra) {
  if (cond) {
    console.log(`  PASS ${name}`);
  } else {
    failures.push(`${currentRun} · ${name}`);
    console.log(`  FAIL ${name}${extra ? " — " + extra : ""}`);
  }
}

function nearly(a, b, eps = 0.5) {
  return Math.abs(a - b) <= eps;
}

function hueOf(r, g, b) {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const d = mx - mn;
  if (d === 0) return 0;
  let h;
  if (mx === r) h = ((g - b) / d) % 6;
  else if (mx === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return ((h * 60) % 360 + 360) % 360;
}

function satOf(r, g, b) {
  const mx = Math.max(r, g, b);
  return mx === 0 ? 0 : (mx - Math.min(r, g, b)) / mx;
}

/**
 * Distance from an RGB point to the palette polyline through the five HH GOA
 * stops. The treatment LUT (smoothstep between stops) can only produce points
 * on/near this line, so a treated pixel has small distance while a raw-photo
 * color (skin, sky, pink) is far away.
 */
function distToPaletteLine(r, g, b) {
  const pts = [
    [0x0a, 0x68, 0x39], // #0A6839
    [0x12, 0x87, 0x40], // #128740
    [0x3e, 0xa8, 0x5d], // #3EA85D
    [0xff, 0xfb, 0xe8], // #FFFBE8
    [0xff, 0xff, 0xff], // #FFFFFF
  ];
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay, az] = pts[i];
    const [bx, by, bz] = pts[i + 1];
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const len2 = dx * dx + dy * dy + dz * dz || 1;
    let t = ((r - ax) * dx + (g - ay) * dy + (b - az) * dz) / len2;
    t = Math.max(0, Math.min(1, t));
    const px = ax + t * dx, py = ay + t * dy, pz = az + t * dz;
    const d = Math.sqrt((r - px) ** 2 + (g - py) ** 2 + (b - pz) ** 2);
    if (d < best) best = d;
  }
  return best;
}

async function setFile(page, filePath) {
  const abs = path.resolve(filePath);
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const client = await page.createCDPSession();
      const { root } = await client.send("DOM.getDocument", { depth: -1, pierce: true });
      const { nodeId } = await client.send("DOM.querySelector", {
        nodeId: root.nodeId,
        selector: 'input[type="file"][accept="image/*,.heic,.heif"]',
      });
      await client.send("DOM.setFileInputFiles", { nodeId, files: [abs] });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error("file input never became settable");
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
              srcCanvas:
                typeof HTMLCanvasElement !== "undefined" && src instanceof HTMLCanvasElement,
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

/** Last draw into the 1296×774 builder photo window. */
async function lastBuilderPhotoDraw(page) {
  return page.evaluate(() => {
    const list = window.__crops || [];
    for (let i = list.length - 1; i >= 0; i--) {
      const c = list[i];
      if (Math.abs(c.dw - 1296) <= 1 && Math.abs(c.dh - 774) <= 1) {
        return { ...c, index: i };
      }
    }
    return null;
  });
}

/** Any 9-arg draw of a cutout-size canvas (dims differ from the source). */
async function hasCutoutDraw(page, srcW, srcH) {
  return page.evaluate(
    (sw, sh) => {
      const list = window.__crops || [];
      return list.some(
        (c) =>
          c.srcCanvas &&
          c.dw > 10 &&
          c.dh > 10 &&
          (c.srcW !== sw || c.srcH !== sh) &&
          !(Math.abs(c.dw - 1296) <= 1 && Math.abs(c.dh - 774) <= 1)
      );
    },
    srcW,
    srcH
  );
}

async function openBuilder(page) {
  await page.setViewport({ width: 1440, height: 1600 });
  await page.goto(`${BASE}?debugCrop=true`, { waitUntil: "networkidle0" });
  await page.click(".mode__card:nth-child(2)");
}

async function waitForBuilderReady(page) {
  await page.waitForSelector("#name", { timeout: 30000 });
  await page.type("#name", "Shantanu Singh");
  await page.type("#stack", "AI / Full Stack");
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll("button")].some(
        (b) => b.textContent.includes("BUILD MY CARD") && b.offsetParent !== null && !b.disabled
      ),
    { timeout: 90000 }
  );
  await new Promise((r) => setTimeout(r, 400));
}

async function clickBuild(page) {
  await page.evaluate(() => {
    const b = [...document.querySelectorAll("button")].find(
      (el) => el.textContent.includes("BUILD MY CARD") && el.offsetParent !== null
    );
    if (b) b.click();
  });
  await new Promise((r) => setTimeout(r, 300));
}

async function clickChangePhoto(page) {
  await page.evaluate(() => {
    const b = [...document.querySelectorAll("button")].find(
      (el) => el.textContent.includes("CHANGE PHOTO") && el.offsetParent !== null
    );
    if (b) b.click();
  });
  await new Promise((r) => setTimeout(r, 500));
}

/** Decode the exported PNG and sample the photo window INTERIOR. */
async function sampleExport(page) {
  return page.evaluate(async () => {
    const img = document.querySelector(".result__image img");
    if (!img || !img.src) return null;
    const load = (src) =>
      new Promise((res, rej) => {
        const i = new Image();
        i.onload = () => res(i);
        i.onerror = rej;
        i.src = src;
      });
    const im = await load(img.src);
    const W = im.naturalWidth;
    const H = im.naturalHeight;
    const c = document.createElement("canvas");
    c.width = W;
    c.height = H;
    const ctx = c.getContext("2d");
    ctx.drawImage(im, 0, 0);
    const data = ctx.getImageData(0, 0, W, H).data;
    // Builder photo window in export coords (card 1440×1800 → 1080×1350),
    // inset by 60 CARD px to skip the card's pink accent frame + registration
    // marks (they print at x+14..x+50 of the window edge).
    const k = W / 1440;
    const inset = 60;
    const x0 = Math.max(0, Math.floor((72 + inset) * k));
    const y0 = Math.max(0, Math.floor((306 + inset) * k));
    const x1 = Math.min(W, Math.ceil((72 + 1296 - inset) * k));
    const y1 = Math.min(H, Math.ceil((306 + 774 - inset) * k));
    const px = [];
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x += 3) {
        const i = (y * W + x) * 4;
        px.push([data[i], data[i + 1], data[i + 2]]);
      }
    }
    return { W, H, px };
  });
}

/** Stable integer hash of the photo layer (the exact treated portrait). */
async function photoLayerHash(page) {
  return page.evaluate(async () => {
    const c = document.querySelector(".crop-editor__layer--photo");
    if (!c) return null;
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    let h = 0;
    for (let i = 0; i < d.length; i += 4) {
      h = (((h << 5) - h) + d[i]) | 0;
      h = (((h << 5) - h) + d[i + 1]) | 0;
      h = (((h << 5) - h) + d[i + 2]) | 0;
    }
    return h >>> 0;
  });
}

function faceBoxInsideCrop(crop, box, iw, ih) {
  if (!crop || !box) return null;
  const x0 = box.x * iw;
  const y0 = box.y * ih;
  const x1 = (box.x + box.w) * iw;
  const y1 = (box.y + box.h) * ih;
  return {
    inside:
      x0 >= crop.sx - 1 &&
      y0 >= crop.sy - 1 &&
      x1 <= crop.sx + crop.sw + 1 &&
      y1 <= crop.sy + crop.sh + 1,
  };
}

async function getDebug(page) {
  return page.evaluate(() => {
    const d = window.__hhgoaDebug;
    return {
      crop: d?.crop ?? null,
      analysis: d?.analysis ?? null,
      source: d?.source ?? null,
      person: d?.person ?? null,
    };
  });
}

/** Load one fixture in builder mode and run the shared scenario checks. */
async function runFixture(browser, fixture, opts) {
  currentRun = fixture;
  console.log(`[${fixture}]`);
  const page = await browser.newPage();
  await installCropHook(page);
  await openBuilder(page);
  await setFile(page, path.join(__dirname, "../test", fixture));
  await waitForBuilderReady(page);

  const debug = await getDebug(page);
  const crop = debug.crop;
  const analysis = debug.analysis;
  const srcW = debug.source?.width;
  const srcH = debug.source?.height;

  check("source loaded", !!(srcW && srcH), `src=${srcW}x${srcH}`);
  check("portrait crop computed", !!crop, JSON.stringify(crop));
  const faceCheck = faceBoxInsideCrop(crop, analysis?.combined, srcW, srcH);

  const preview = await lastBuilderPhotoDraw(page);

  if (opts.rectangular) {
    check(
      "portrait stays RECTANGULAR (full 1296×774 window)",
      !!preview &&
        Math.abs(preview.dw - 1296) <= 1 &&
        Math.abs(preview.dh - 774) <= 1 &&
        preview.dw > preview.dh,
      JSON.stringify(preview)
    );
    check(
      "preview draws the SAME-dims treated canvas (no cutout canvas)",
      !!preview && preview.srcCanvas && preview.srcW === srcW && preview.srcH === srcH,
      `srcCanvas=${preview?.srcCanvas} ${preview?.srcW}x${preview?.srcH}`
    );
    check(
      "no cutout-size canvas ever drawn (no background removal)",
      !(await hasCutoutDraw(page, srcW, srcH))
    );
    check(
      "no person/cutout state in the builder debug hook",
      !debug.person?.hasCutout,
      `person=${JSON.stringify(debug.person)}`
    );
  }

  if (opts.faceFramed) {
    check("auto face-framed (analysis method face)", analysis?.method === "face", `method=${analysis?.method}`);
    check("face box fully inside the portrait crop", !!faceCheck && faceCheck.inside, JSON.stringify(faceCheck));
    if (opts.faceCenter) {
      check(
        "face anchored near horizontal centre",
        !!crop && Math.abs(crop.subjectCenterX - 0.5) < 0.08,
        `centerX=${crop?.subjectCenterX}`
      );
    }
  }

  if (opts.zoomOut) {
    check(
      "close-up zooms OUT to the cover rect (never smaller than source)",
      !!crop && (nearly(crop.sw, srcW) || nearly(crop.sh, srcH)),
      `crop=${crop?.sw}x${crop?.sh} src=${srcW}x${srcH}`
    );
    check("close-up face box fully inside the portrait crop", !!faceCheck && faceCheck.inside, JSON.stringify(faceCheck));
  }

  if (opts.zoomIn) {
    check(
      "distant/small face gets a tight readable zoom-in",
      !!crop && crop.sw < srcW * 0.95,
      `cropW=${crop?.sw} srcW=${srcW}`
    );
    check("zoomed-in face box fully inside the portrait crop", !!faceCheck && faceCheck.inside, JSON.stringify(faceCheck));
  }

  if (opts.fallback) {
    check("no-face fallback uses the center-weighted crop", crop?.method === "center", `method=${crop?.method}`);
    check(
      "fallback crop stays rectangular",
      !!crop && nearly(crop.sw / crop.sh, 1296 / 774, 0.02),
      `aspect=${crop ? (crop.sw / crop.sh).toFixed(3) : "none"}`
    );
  }

  await clickBuild(page);
  await page.waitForSelector(".result__image img", { timeout: 60000 });

  const dims = await page.evaluate(() => {
    const img = document.querySelector(".result__image img");
    return img ? { w: img.naturalWidth, h: img.naturalHeight } : null;
  });
  check("exported PNG is portrait 1080×1350", !!dims && dims.w === 1080 && dims.h === 1350, `got ${dims?.w}x${dims?.h}`);

  if (opts.previewExport) {
    const exportDraw = await lastBuilderPhotoDraw(page);
    check(
      "export draws the exact preview source + crop (preview == export)",
      !!exportDraw &&
        exportDraw.srcCanvas &&
        exportDraw.srcW === srcW &&
        exportDraw.srcH === srcH &&
        nearly(exportDraw.sx, preview.sx) &&
        nearly(exportDraw.sy, preview.sy) &&
        nearly(exportDraw.sw, preview.sw) &&
        nearly(exportDraw.sh, preview.sh),
      `export=${JSON.stringify(exportDraw)} preview=${JSON.stringify(preview)}`
    );
  }

  if (opts.originalColour) {
    const s = await sampleExport(page);
    if (!s) {
      check("export sampled for colour", false, "no export image");
    } else {
      let mean = 0;
      let over = 0;
      let natural = 0;
      for (const p of s.px) {
        const d = distToPaletteLine(...p);
        mean += d;
        if (d > 70) over++;
        const h = hueOf(...p);
        if ((h < 30 || h > 160) && satOf(...p) > 0.08) natural++;
      }
      mean /= s.px.length;
      const overPct = (over / s.px.length) * 100;
      const naturalPct = (natural / s.px.length) * 100;
      check(
        "portrait keeps ORIGINAL colours (no HH GOA palette mapping)",
        mean > 25,
        `mean=${mean.toFixed(1)} (palette-mapped would be < 25)`
      );
      check(
        "natural photo colours present beyond greens/cream/white",
        natural > 0,
        `${natural} natural-hue px of ${s.px.length} (${naturalPct.toFixed(1)}%)`
      );
      check(
        "pixels far from the palette line (real colours, not palette)",
        overPct > 0.1,
        `over70=${overPct.toFixed(2)}%`
      );
    }
  }

  if (opts.edges) {
    const s = await sampleExport(page);
    if (!s) {
      check("export sampled for edges", false, "no export image");
    } else {
      const distinct = new Set();
      for (let i = 0; i < s.px.length; i += 1) {
        const p = s.px[i];
        distinct.add(`${(p[0] >> 4) << 4}:${(p[1] >> 4) << 4}:${(p[2] >> 4) << 4}`);
      }
      check(
        "facial edges preserved (many distinct tones, not posterized)",
        distinct.size > 24,
        `${distinct.size} quantized tones in the photo window`
      );
    }
  }

  await page.close();
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: "new",
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });

  try {
    // ---- Scenario 6 control: the SAME photo segments in stamp mode -------
    currentRun = "stamp-control";
    console.log("[stamp-control]");
    const sp = await browser.newPage();
    await sp.setViewport({ width: 390, height: 844 });
    await sp.goto(`${BASE}?debugCrop=true&debugPerson=true`, { waitUntil: "networkidle0" });
    await setFile(sp, path.join(__dirname, "../test/real-portrait.jpg"));
    await sp.waitForFunction(
      () =>
        [...document.querySelectorAll("button")].some(
          (b) => b.textContent.includes("GENERATE STAMP") && b.offsetParent !== null && !b.disabled
        ),
      { timeout: 90000 }
    );
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 300));
      const has = await sp.evaluate(() => !!window.__hhgoaDebug?.person?.hasCutout);
      if (has) break;
    }
    check(
      "control: stamp segmentation produces a cutout for real-portrait.jpg",
      await sp.evaluate(() => !!window.__hhgoaDebug?.person?.hasCutout)
    );
    await sp.close();

    // ---- Scenarios 1, 2, 6, 7, 8, 10: real photo --------------------------
    await runFixture(browser, "real-portrait.jpg", {
      rectangular: true,
      faceFramed: true,
      previewExport: true,
      originalColour: true,
      edges: true,
    });

    // ---- Scenarios 3, 4, 5, 11: fixture geometry -------------------------
    await runFixture(browser, "person-center.svg", {
      rectangular: true,
      faceFramed: true,
      faceCenter: true,
      zoomIn: true,
      previewExport: true,
    });
    await runFixture(browser, "selfie.svg", { rectangular: true, faceFramed: true, zoomOut: true });
    await runFixture(browser, "person-top.svg", { rectangular: true, faceFramed: true, zoomIn: true });
    await runFixture(browser, "no-person.svg", { rectangular: true, fallback: true });

    // ---- Scenario 5: off-center shift ------------------------------------
    currentRun = "off-center";
    console.log("[off-center]");
    const oc1 = await browser.newPage();
    await installCropHook(oc1);
    await openBuilder(oc1);
    await setFile(oc1, path.join(__dirname, "../test/person-left.svg"));
    await waitForBuilderReady(oc1);
    const left = (await getDebug(oc1)).crop;
    const leftFace = faceBoxInsideCrop(left, (await getDebug(oc1)).analysis?.combined,
      (await getDebug(oc1)).source?.width, (await getDebug(oc1)).source?.height);
    check("off-center: left crop includes the face", !!leftFace && leftFace.inside, JSON.stringify(leftFace));
    await oc1.close();

    const oc2 = await browser.newPage();
    await installCropHook(oc2);
    await openBuilder(oc2);
    await setFile(oc2, path.join(__dirname, "../test/person-right.svg"));
    await waitForBuilderReady(oc2);
    const right = (await getDebug(oc2)).crop;
    const rightFace = faceBoxInsideCrop(right, (await getDebug(oc2)).analysis?.combined,
      (await getDebug(oc2)).source?.width, (await getDebug(oc2)).source?.height);
    check("off-center: right crop includes the face", !!rightFace && rightFace.inside, JSON.stringify(rightFace));
    await oc2.close();

    check(
      "off-center: crop shifts toward the face (right center > left center)",
      !!left && !!right && left.sx + left.sw / 2 < right.sx + right.sw / 2,
      `leftCenter=${left?.sx + left?.sw / 2} rightCenter=${right?.sx + right?.sw / 2}`
    );

    // ---- Scenario 9: determinism (seeded grain) --------------------------
    // The PORTRAIT treatment is seeded and deterministic; the card's existing
    // addPaperGrain uses Math.random (pre-existing card behaviour), so we hash
    // the portrait's photo layer — the exact treated portrait pixels — across
    // two independent uploads and require them to match.
    currentRun = "determinism";
    console.log("[determinism]");
    const d1 = await browser.newPage();
    await openBuilder(d1);
    await setFile(d1, path.join(__dirname, "../test/real-portrait.jpg"));
    await waitForBuilderReady(d1);
    const hashA = await photoLayerHash(d1);
    await clickChangePhoto(d1);
    await setFile(d1, path.join(__dirname, "../test/real-portrait.jpg"));
    await waitForBuilderReady(d1);
    const hashB = await photoLayerHash(d1);
    check(
      "seeded portrait grain is deterministic (two uploads, identical portrait)",
      typeof hashA === "number" && hashA === hashB,
      `hashA=${hashA} hashB=${hashB}`
    );
    await d1.close();
  } finally {
    await browser.close();
  }

  console.log(failures.length ? `\n${failures.length} FAILURE(S)` : "\nALL PASS");
  process.exit(failures.length ? 1 : 0);
})().catch((e) => {
  console.error("BUILDER PORTRAIT TEST FAILED:", e);
  process.exit(1);
});

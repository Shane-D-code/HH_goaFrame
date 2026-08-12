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

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: "new", args: ["--no-sandbox"] });
  const page = await browser.newPage();
  await page.goto(`${BASE}?debugPerson=true&debugCrop=true`, { waitUntil: "networkidle0" });
  await setFile(page, path.join(__dirname, "../test/real-portrait.jpg"));
  await page.waitForFunction(() => {
    const b = [...document.querySelectorAll("button")].find((el) => el.textContent.includes("GENERATE STAMP") && el.offsetParent !== null);
    return b && !b.disabled;
  }, { timeout: 90000 });

  const result = await page.evaluate(async () => {
    // get raw mask from debug (person=low value). We'll fetch mask via the raw mask image.
    const imgs = [...document.images].filter((i) => i.src.startsWith("data:image/png"));
    const maskImg = imgs[0];
    const load = async (img) => {
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0);
      return ctx.getImageData(0, 0, c.width, c.height);
    };
    const mi = await load(maskImg);
    const W = mi.width, H = mi.height;
    const d = mi.data;

    // person = raw mask value < 128 (inverted interpretation)
    const person = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) person[i] = d[i * 4] < 128 ? 1 : 0;

    const erode = (mask, r) => {
      const out = new Uint8Array(W * H);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          if (!mask[y * W + x]) continue;
          let ok = true;
          for (let dy = -r; dy <= r && ok; dy++) {
            const yy = y + dy;
            if (yy < 0 || yy >= H) { ok = false; break; }
            for (let dx = -r; dx <= r; dx++) {
              const xx = x + dx;
              if (xx < 0 || xx >= W || !mask[yy * W + xx]) { ok = false; break; }
            }
          }
          if (ok) out[y * W + x] = 1;
        }
      }
      return out;
    };
    const dilate = (mask, r) => {
      const out = new Uint8Array(W * H);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          if (!mask[y * W + x]) continue;
          for (let dy = -r; dy <= r; dy++) {
            const yy = y + dy;
            if (yy < 0 || yy >= H) continue;
            for (let dx = -r; dx <= r; dx++) {
              const xx = x + dx;
              if (xx >= 0 && xx < W) out[yy * W + xx] = 1;
            }
          }
        }
      }
      return out;
    };
    const largestComponent = (mask) => {
      const label = new Int32Array(W * H).fill(-1);
      let best = null;
      let bestSize = 0;
      for (let i = 0; i < W * H; i++) {
        if (!mask[i] || label[i] !== -1) continue;
        const stack = [i];
        label[i] = i;
        let size = 0, minX = W, minY = H, maxX = -1, maxY = -1;
        while (stack.length) {
          const p = stack.pop();
          size++;
          const x = p % W, y = (p / W) | 0;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          const nb = [
            p - 1, p + 1, p - W, p + W,
          ];
          for (const q of nb) {
            if (q < 0 || q >= W * H) continue;
            const qx = q % W, qy = (q / W) | 0;
            if (Math.abs(qx - x) + Math.abs(qy - y) !== 1) continue;
            if (mask[q] && label[q] === -1) { label[q] = i; stack.push(q); }
          }
        }
        if (size > bestSize) { bestSize = size; best = { minX, minY, maxX, maxY, size }; }
      }
      return best;
    };

    const stats = (mask) => {
      let op = 0;
      for (let i = 0; i < W * H; i++) if (mask[i]) op++;
      return { opaqueRatio: +(op / (W * H)).toFixed(3) };
    };

    const ascii = (mask) => {
      const CW = 47, CH = 60;
      const ramp = " .:-=+*#%@";
      let out = "";
      for (let y = 0; y < CH; y++) {
        let line = "";
        for (let x = 0; x < CW; x++) {
          // sample center of each cell
          const sx = Math.min(W - 1, Math.floor((x + 0.5) / CW * W));
          const sy = Math.min(H - 1, Math.floor((y + 0.5) / CH * H));
          line += mask[sy * W + sx] ? "@" : " ";
        }
        out += line + "\n";
      }
      return out;
    };

    const res = {};
    res.raw = { ...stats(person), bounds: (() => { let b = largestComponent(person); return b ? { x: b.minX, y: b.minY, w: b.maxX - b.minX + 1, h: b.maxY - b.minY + 1 } : null; })() };
    res.rawAscii = ascii(person);

    for (const r of [4, 8, 12, 16, 20]) {
      const eroded = erode(person, r);
      const comp = largestComponent(eroded);
      const out = new Uint8Array(W * H);
      if (comp) {
        // keep only largest component
        const label = new Int32Array(W * H).fill(-1);
        const stack = [];
        // relabel: rebuild largest component only via BFS on eroded
        const visited = new Uint8Array(W * H);
        const queue = [];
        outer: for (let y = comp.minY; y <= comp.maxY; y++) {
          for (let x = comp.minX; x <= comp.maxX; x++) {
            if (eroded[y * W + x]) { queue.push(y * W + x); visited[y * W + x] = 1; break outer; }
          }
        }
        while (queue.length) {
          const p = queue.pop();
          const x = p % W, y = (p / W) | 0;
          for (const [dx, dy] of [[1,0],[-1,0],[0,1],[0,-1]]) {
            const qx = x + dx, qy = y + dy;
            if (qx < 0 || qx >= W || qy < 0 || qy >= H) continue;
            const q = qy * W + qx;
            if (eroded[q] && !visited[q]) { visited[q] = 1; queue.push(q); }
          }
        }
        // dilation of largest component
        const dilated = dilate(visited, r);
        const comp2 = largestComponent(dilated);
        res[`erode${r}`] = {
          ...stats(dilated),
          comp: comp2 ? { x: comp2.minX, y: comp2.minY, w: comp2.maxX - comp2.minX + 1, h: comp2.maxY - comp2.minY + 1, size: comp2.size } : null,
        };
        res[`erode${r}Ascii`] = ascii(dilated);
      } else {
        res[`erode${r}`] = { opaqueRatio: 0, comp: null };
      }
    }
    return res;
  });

  const r = result;
  console.log("RAW:", JSON.stringify(r.raw), "\n" + r.rawAscii);
  for (const rad of [4, 8, 12, 16, 20]) {
    console.log(`\nERODE ${rad}:`, JSON.stringify(r[`erode${rad}`]));
    console.log(r[`erode${rad}Ascii`]);
  }
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });

const puppeteer = require("puppeteer-core");
const path = require("path");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = "http://localhost:3000";

(async () => {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: "new", args: ["--no-sandbox"] });
  const page = await browser.newPage();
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
    const s = parts.join(" ");
    if (/CUTOUT VALID|CUTOUT REJECT|no coherent|zero coherent|degenerate|Segmentation result received/.test(s)) console.log("[diag]", s.slice(0, 400));
  });

  // Generate the synthetic person image and convert to a file blob
  await page.goto(`${BASE}?debugPerson=true&debugCrop=true`, { waitUntil: "networkidle0" });
  const dataUrl = await page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 800;
    c.height = 1000;
    const ctx = c.getContext("2d");
    // Background: cream curtain with vertical folds
    const grad = ctx.createLinearGradient(0, 0, 800, 0);
    grad.addColorStop(0, "#d8cbb8");
    grad.addColorStop(1, "#e8dfd0");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 800, 1000);
    for (let x = 0; x < 800; x += 60) {
      ctx.fillStyle = "rgba(120,100,80,0.12)";
      ctx.fillRect(x + 22, 0, 16, 1000);
    }
    // Person: centered, full body
    const skin = "#e8b48c";
    const shirt = "#3a6ea5";
    const pants = "#3a3a4a";
    const shoes = "#222";
    // head
    ctx.fillStyle = skin;
    ctx.beginPath();
    ctx.arc(400, 150, 62, 0, Math.PI * 2);
    ctx.fill();
    // hair
    ctx.fillStyle = "#3a2f28";
    ctx.beginPath();
    ctx.arc(400, 132, 62, Math.PI, 0);
    ctx.fill();
    // neck
    ctx.fillStyle = skin;
    ctx.fillRect(384, 206, 32, 34);
    // torso
    ctx.fillStyle = shirt;
    ctx.beginPath();
    ctx.moveTo(330, 240);
    ctx.lineTo(470, 240);
    ctx.lineTo(500, 560);
    ctx.lineTo(300, 560);
    ctx.closePath();
    ctx.fill();
    // arms
    ctx.fillStyle = shirt;
    ctx.fillRect(298, 250, 44, 230);
    ctx.fillRect(458, 250, 44, 230);
    // hands
    ctx.fillStyle = skin;
    ctx.fillRect(290, 470, 60, 34);
    ctx.fillRect(450, 470, 60, 34);
    // pants
    ctx.fillStyle = pants;
    ctx.fillRect(320, 556, 160, 260);
    ctx.fillRect(300, 560, 60, 260);
    ctx.fillRect(440, 560, 60, 260);
    // shoes
    ctx.fillStyle = shoes;
    ctx.fillRect(290, 806, 110, 44);
    ctx.fillRect(400, 806, 110, 44);
    // floor
    ctx.fillStyle = "#a08a72";
    ctx.fillRect(0, 850, 800, 150);
    return c.toDataURL("image/png");
  });

  const b64 = dataUrl.split(",")[1];
  const buf = Buffer.from(b64, "base64");
  const fs = require("fs");
  const tmp = "/var/folders/d9/2l__tx31251fjff54rhrt1bc0000gn/T/opencode/synthetic-person.png";
  fs.writeFileSync(tmp, buf);

  const client = await page.createCDPSession();
  const { root } = await client.send("DOM.getDocument");
  const { nodeId } = await client.send("DOM.querySelector", {
    nodeId: root.nodeId,
    selector: 'input[type="file"][accept="image/*,.heic,.heif"]',
  });
  await client.send("DOM.setFileInputFiles", { nodeId, files: [tmp] });
  await page.waitForFunction(() => {
    const b = [...document.querySelectorAll("button")].find((el) => el.textContent.includes("GENERATE STAMP") && el.offsetParent !== null);
    return b && !b.disabled;
  }, { timeout: 90000 });

  const res = await page.evaluate(() => {
    const dbg = window.__hhgoaDebug;
    return { method: dbg?.method, personHasCutout: dbg?.person?.hasCutout, bounds: dbg?.person?.bounds, cutoutStats: dbg?.person?.cutoutStats };
  });
  console.log("RESULT:", JSON.stringify(res, null, 2));

  const art = await page.evaluate(async () => {
    const maskImgs = [...document.images].filter((i) => i.src.startsWith("data:image/png"));
    if (!maskImgs.length) return null;
    const img = maskImgs[0];
    const c = document.createElement("canvas");
    c.width = 40;
    c.height = 50;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0, 40, 50);
    const data = ctx.getImageData(0, 0, 40, 50).data;
    const ramp = " .:-=+*#%@";
    let out = "";
    for (let y = 0; y < 50; y++) {
      let line = "";
      for (let x = 0; x < 40; x++) {
        const v = data[(y * 40 + x) * 4];
        line += ramp[(v / 255) * 9 | 0];
      }
      out += line + "\n";
    }
    return out;
  });
  if (art) console.log("MASK ASCII (should be a person):\n" + art);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });

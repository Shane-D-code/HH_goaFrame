const puppeteer = require("puppeteer-core");
const fs = require("fs");
const path = require("path");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

(async () => {
  const b64 = fs.readFileSync(path.join(__dirname, "../public/assets/stamp-artwork.png")).toString("base64");
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: "new" });
  const page = await browser.newPage();
  await page.setContent("<canvas id=c></canvas>");
  const result = await page.evaluate(async (data) => {
    const img = new Image();
    img.src = "data:image/png;base64," + data;
    await img.decode();
    const c = document.getElementById("c");
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, img.width, img.height).data;
    const px = (x, y) => {
      const o = (y * img.width + x) * 4;
      return `${d[o]},${d[o + 1]},${d[o + 2]},${d[o + 3]}`;
    };
    const rows = [];
    for (let y = 0; y < img.height; y += 60) {
      const row = [];
      for (let x = 0; x < img.width; x += 60) row.push(`${x}/${y}=${px(x, y)}`);
      rows.push(row.join(" "));
    }
    return { w: img.width, h: img.height, rows };
  }, b64);
  console.log(JSON.stringify(result, null, 1));
  await browser.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});

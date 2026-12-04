import puppeteer from "puppeteer";
import { mkdirSync } from "node:fs";
const [,, OUT, MODE, ...rest] = process.argv;
mkdirSync(OUT, { recursive: true });
const CHROME = "/Users/user/.cache/puppeteer/chrome/mac_arm-158.0.8127.91/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const browser = await puppeteer.launch({ headless: true, executablePath: CHROME,
  args: ["--force-device-scale-factor=1","--hide-scrollbars","--font-render-hinting=none"] });
const page = await browser.newPage();
await page.setViewport({ width: 1920, height: 1080, deviceScaleFactor: 1 });
await page.goto("file://" + process.cwd() + "/film.html", { waitUntil: "networkidle0" });
await page.evaluate(() => document.fonts.ready);
await new Promise(r => setTimeout(r, 600));
const total = await page.evaluate(() => window.TOTAL);
if (MODE === "spot") {
  const times = rest.map(Number);
  for (const t of times) {
    await page.evaluate(x => window.seek(x), t);
    await page.screenshot({ path: `${OUT}/t${String(t).padStart(6,"0")}.png` });
  }
  console.log("spot frames:", times.join(", "), "| total", total.toFixed(2));
} else {
  const FPS = 30, n = Math.ceil(total * FPS);
  for (let i = 0; i < n; i++) {
    await page.evaluate(x => window.seek(x), i / FPS);
    await page.screenshot({ path: `${OUT}/f${String(i).padStart(5,"0")}.jpg`, type:"jpeg", quality:94, optimizeForSpeed:true });
    if (i % 300 === 0) console.log(`frame ${i}/${n}`);
  }
  console.log("done", n, "frames");
}
await browser.close();

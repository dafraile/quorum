// Renders the link-preview image (public/og-image.jpg, 1200x630) inside a running Quorum server, so the real fonts and
// card art are used: node scripts/render-og-image.mjs http://127.0.0.1:8080 public/og-image.jpg (needs playwright-core).
import { chromium } from "playwright-core";
const [, , base, out] = process.argv;
const exe = "/Users/david/Library/Caches/ms-playwright/chromium-1223/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const browser = await chromium.launch({ executablePath: exe, headless: true });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await page.goto(`${base}/`);
await page.locator(".door-faces img").first().waitFor();
const clinical = await page.locator(".door-clinical .door-faces img").evaluateAll((imgs) => imgs.map((img) => img.src));
const thinking = await page.locator(".door-thinking .door-faces img").evaluateAll((imgs) => imgs.map((img) => img.src));
await page.evaluate(({ clinical, thinking }) => {
  const fan = (srcs, side) =>
    srcs
      .map((src, i) => {
        const n = srcs.length - 1;
        const angle = -22 + (44 * i) / n;
        const lift = Math.pow(Math.abs(i - n / 2), 2) * 5;
        return `<img src="${src}" style="transform: translateY(${lift}px) rotate(${angle}deg)" class="og-card ${side}">`;
      })
      .join("");
  document.head.insertAdjacentHTML(
    "beforeend",
    `<style>
      html, body { margin: 0; width: 1200px; height: 630px; overflow: hidden; }
      .og { position: relative; width: 1200px; height: 630px; display: grid; grid-template-columns: 1fr 1fr; font-family: "Atkinson Hyperlegible Next Variable", sans-serif; }
      .og-half { position: relative; display: flex; flex-direction: column; align-items: center; justify-content: flex-end; padding-bottom: 22px; }
      .og-clin { background: radial-gradient(ellipse 95% 80% at 45% 75%, #24503f 0%, #16352c 50%, #0d231c 100%); }
      .og-think { background: radial-gradient(ellipse 95% 80% at 55% 75%, #3a3488 0%, #232046 50%, #13122a 100%); border-left: 1px solid rgba(242,196,107,.35); }
      .og-head { position: absolute; inset: 0 0 auto 0; text-align: center; padding-top: 52px; z-index: 2; }
      .og-word { font-family: "IM Fell English", Georgia, serif; font-size: 132px; line-height: 1; letter-spacing: .02em;
        background: linear-gradient(90deg, #e2bf6a 0 50%, #f2c46b 50% 100%); -webkit-background-clip: text; background-clip: text; color: transparent; }
      .og-tag { margin-top: 16px; font-size: 31px; color: #f1e9d4; }
      .og-fan { display: flex; justify-content: center; align-items: flex-end; height: 240px; }
      .og-card { width: 116px; height: auto; margin: 0 -28px; border-radius: 7px; box-shadow: 0 10px 24px rgba(0,0,0,.5); transform-origin: 50% 120%; }
      .og-label { margin-top: 50px; font-size: 18px; font-weight: 700; letter-spacing: .16em; text-transform: uppercase; color: #e2bf6a; }
    </style>`,
  );
  document.body.innerHTML = `<div class="og">
    <div class="og-head"><div class="og-word">Quorum</div><div class="og-tag">A table of different minds. You chair it; you decide.</div></div>
    <div class="og-half og-clin"><div class="og-fan">${fan(clinical, "c")}</div><div class="og-label">Clinical</div></div>
    <div class="og-half og-think"><div class="og-fan">${fan(thinking, "t")}</div><div class="og-label">Thinking</div></div>
  </div>`;
}, { clinical, thinking });
await page.evaluate(() => Promise.all([...document.images].map((img) => (img.complete ? null : new Promise((r) => (img.onload = img.onerror = r))))));
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(300);
await page.screenshot({ path: out, type: "jpeg", quality: 86 });
await browser.close();

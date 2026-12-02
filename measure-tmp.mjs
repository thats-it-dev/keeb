import { chromium } from "@playwright/test";
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
await page.goto("http://localhost:5173/", { waitUntil: "domcontentloaded" });
await page.waitForTimeout(3000);
const r = await page.evaluate(() => {
  const app = document.querySelector("app-main");
  const sr = app.shadowRoot;
  const rect = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { y: Math.round(b.y), h: Math.round(b.height), w: Math.round(b.width), bottom: Math.round(b.bottom) }; };
  const page_ = sr.querySelector(".page");
  const main = sr.querySelector("main");
  const kb = sr.querySelector("tt-keyboard");
  const newline = [...sr.querySelectorAll("main button")].find(b => b.textContent.trim() === "New line");
  const hint = sr.querySelector(".hint");
  return { page: rect(page_), pageScroll: { scrollH: page_.scrollHeight, clientH: page_.clientHeight }, main: rect(main), kb: rect(kb), newline: rect(newline), hint: rect(hint) };
});
console.log(JSON.stringify(r, null, 2));
await browser.close();

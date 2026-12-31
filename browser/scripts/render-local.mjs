#!/usr/bin/env node
// JSON stdin bridge for Python skills; no second Python Playwright installation.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { launchChromium } from "./shared-playwright.mjs";

async function render(request) {
  if (!["slides", "card", "pdf", "page-image"].includes(request.action)) throw new Error("Unknown local render action");
  const documentExport = ["pdf", "page-image"].includes(request.action);
  const browser = await launchChromium({ args: ["--allow-file-access-from-files"] });
  try {
    const context = await browser.newContext({
      viewport: { width: request.width, height: request.height }, deviceScaleFactor: request.scale ?? 1,
    });
    const page = await context.newPage();
    if (documentExport) await page.emulateMedia({ media: request.action === "pdf" ? "print" : "screen", reducedMotion: "reduce" });
    await page.goto(pathToFileURL(resolve(request.html)).href, { waitUntil: "domcontentloaded" });
    try { await page.waitForLoadState("load", { timeout: documentExport ? 30000 : 8000 }); }
    catch (error) { if (documentExport || error.name !== "TimeoutError") throw error; }
    if (documentExport) {
      if (request.cssFile) await page.addStyleTag({ content: readFileSync(request.cssFile, "utf8") });
      await page.evaluate(() => { document.querySelectorAll("img").forEach(image => { image.loading = "eager"; }); });
      await page.waitForFunction(() => document.fonts.status === "loaded" &&
        [...document.images].every(image => image.complete && image.naturalWidth > 0), undefined, { timeout: 15000 });
      const bytes = request.action === "pdf"
        ? await page.pdf({ format: "A4", printBackground: true, preferCSSPageSize: true })
        : request.selector
          ? await page.locator(request.selector).screenshot({ type: "png", animations: "disabled", timeout: 15000 })
          : await page.screenshot({ type: "png", fullPage: true, animations: "disabled" });
      // An existing deliverable is never silently overwritten.
      writeFileSync(request.output, bytes, { flag: "wx" });
      return { path: request.output, format: request.action === "pdf" ? "pdf" : "png", bytes: bytes.length };
    }
    if (request.action === "card") {
      await page.waitForFunction(() => document.querySelector("#card-check"), undefined, { timeout: 8000 });
      const check = await page.locator("#card-check").textContent();
      // Let the caller validate overflow before it requests a screenshot.
      if (request.output) await page.screenshot({ path: request.output });
      return { check: JSON.parse(check) };
    }
    const selectors = ["section.slide", "section[class*='slide']", ".slide", "section"];
    let slides = page.locator(selectors[0]);
    for (const selector of selectors) {
      slides = page.locator(selector);
      if (await slides.count()) break;
    }
    await page.evaluate(() => {
      document.querySelectorAll("section.slide,.slide,[data-animate],.animate,.reveal,.fade-in").forEach(el => {
        el.classList.add("visible", "active", "shown");
      });
    });
    await page.waitForTimeout(700);
    const files = [];
    for (let i = 0; i < await slides.count(); i++) {
      const file = join(request.output, `slide_${String(i + 1).padStart(2, "0")}.png`);
      writeFileSync(file, await slides.nth(i).screenshot({ type: "png" }));
      files.push(file);
    }
    return { files };
  } finally { await browser.close(); }
}
try { console.log(JSON.stringify(await render(JSON.parse(readFileSync(0, "utf8"))))); }
catch (error) { console.error(error.message); process.exitCode = 1; }

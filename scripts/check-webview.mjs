import { chromium } from "playwright-core";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";

if (process.env.GITHUB_ACTIONS !== "true") throw Error("CI only");
const address = "http://127.0.0.1:19387";
for (let i = 0; i < 60; ++i) {
  if (
    await fetch(address + "/json/version").then(
      (r) => r.ok,
      () => false,
    )
  )
    break;
  await delay(500);
}
const browser = await chromium.connectOverCDP(address, { timeout: 10000 });
try {
  const context = browser.contexts()[0];
  const page =
    context.pages()[0] ??
    (await context.waitForEvent("page", { timeout: 10000 }));
  page.on("pageerror", (e) => console.log(e.message));
  page.on("response", (r) => {
    if (r.status() >= 400) console.log(r.status(), new URL(r.url()).pathname);
  });
  page.setDefaultTimeout(20000);
  const samples = page.locator(".welcome .sample");
  await samples.first().waitFor();
  assert.match(page.url(), /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.equal((await fetch(page.url())).status, 403);
  await samples.first().click();
  await page
    .locator("html[data-live=connected] article .katex")
    .first()
    .waitFor();
  assert.ok((await page.locator("article .row").count()) > 3);
  console.log("Authenticated WebView2, LaTeX, KaTeX and WebSocket OK");
  await page.locator('[title="返回"]').first().click();
  await samples.nth(1).click();
  await page.locator("article .row").first().waitFor();
  await page.getByText(/DOCX/).first().waitFor();
  console.log("Word sample OK");
} finally {
  await browser.close();
}

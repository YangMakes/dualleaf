import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { serve } from "../apps/server/src/http";
const root = fs.realpathSync(process.env.D! + "/pending");
const server = await serve(0, root, false, async () =>
  path.resolve("examples/research-sample"),
);
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 1640, height: 1120 },
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => {
    if (!r.ok()) console.log(r.url(), r.status());
  });
  page.on("dialog", (d) => d.accept());
  page.setDefaultTimeout(12000);
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).first().click();
  await page.goto("http://127.0.0.1:" + server.port);
  await page.getByLabel("项目路径").fill(root);
  await click("打开项目");
  await click("确认打开");
  await click("角色设置");
  await page.locator(".cap").nth(3).waitFor();
  for (const name of ["OpenCode", "AGY"]) {
    const probes = page
      .locator(".agent-line")
      .filter({ hasText: name })
      .getByRole("button", { name: "验证", exact: true });
    if (!(await probes.count())) continue;
    const refreshed = page.waitForResponse(
      (r) => r.url().endsWith("/api/providers") && r.ok(),
    );
    await probes.first().click();
    await refreshed;
    await page.waitForTimeout(200);
  }
  await page.waitForTimeout(500);
  console.log(
    browser.version(),
    await page.locator(".studio-body").innerText(),
  );
  await page.screenshot({ path: "docs/evidence/m5-agent-catalog.png" });
  await click("关闭角色设置");
  await click("从实验到论文");
  await click("授权实验目录");
  await page.locator(".material").nth(4).waitFor();
  await click("Results");
  await page.locator(".ir-block table").waitFor();
  await page.screenshot({ path: "docs/evidence/m5-code-to-paper.png" });
  await click("全文一致性审查");
  await page.locator(".disclosure").waitFor();
  await page.locator(".disclosure").getByText("取消").click();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await server.close();
}

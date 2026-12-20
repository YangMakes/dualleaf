import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { serve } from "../apps/server/src/http";
const root = fs.realpathSync(process.env.M58_SAMPLE!);
const server = await serve(0, root, false, async () =>
  path.join(path.dirname(root), "research-sample"),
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
  for (const id of ["codex", "claude", "gemini", "zcode", "opencode", "agy"]) {
    const option = page.locator(
      '.routing select[aria-label="代码分析"] option[value="' + id + '"]',
    );
    assert.equal(await option.isEnabled(), true);
  }
  assert.ok(
    (await page.locator(".routing").innerText()).includes("本机信任 · 可执行"),
  );
  console.log(browser.version(), "six local routes available");
  await page.screenshot({
    animations: "disabled",
    path: "docs/evidence/m5-unlocked-catalog.png",
  });
  await click("关闭角色设置");
  await click("从实验到论文");
  await click("授权实验目录");
  await page.locator(".read-scope .material").waitFor();
  await click("Results");
  await page.locator(".ir-block table").waitFor();
  assert.match(await page.locator(".ir-block table").innerText(), /0.0625/);
  await page.screenshot({ path: "docs/evidence/m5-direct-repo-read.png" });
  await click("精细片段代理");
  await page.locator(".material input").first().waitFor();
  await click("全项目自主阅读");
  await click("Method");
  await click("起草双语章节");
  await page.locator(".disclosure").waitFor();
  assert.ok(
    (await page.locator(".disclosure").innerText()).includes("本项目记住"),
  );
  await page.locator(".disclosure").getByText("取消").click();
  await click("全文一致性审查");
  await page.locator(".disclosure").waitFor();
  await page.locator(".disclosure").getByText("取消").click();
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await server.close();
}

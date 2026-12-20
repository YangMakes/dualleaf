import { chromium } from "playwright-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { serve } from "../apps/server/src/http";
const root = fs.realpathSync.native(
  fs.mkdtempSync(path.join(os.tmpdir(), "paper-repair-")),
);
const src =
  "\\documentclass{article}\n\\begin{document}\nAn invalid character.\x7f\n\\end{document}";
const file = path.join(root, "main.tex");
fs.writeFileSync(file, src);
const server = await serve(0, root);
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(12000);
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).first().click();
  await page.goto("http://127.0.0.1:" + server.port);
  await page.getByLabel("项目路径").fill(root);
  await click("打开项目");
  await click("确认打开");
  await click("PDF 终稿");
  await click("离线编译");
  await page.getByText("编译失败", { exact: true }).waitFor();
  console.log(await page.locator(".diagnostics").innerText());
  await click("交主笔提案");
  await page.locator(".diff").first().waitFor();
  const p = [...server.projects.values()][0].p;
  assert.equal(p.state.changesets[0].status, "pending");
  assert.equal(fs.readFileSync(file, "utf8"), src);
  console.log("Mock Writer, pending only, source unchanged");
  await page.locator(".log .close").click();
  await click("✓ 采纳落盘");
  await page.locator(".diff").first().waitFor({ state: "detached" });
  assert.equal(fs.readFileSync(file, "utf8"), src.replace("\x7f", ""));
  await click("PDF 终稿");
  await click("离线编译");
  await page.getByText("当前版本", { exact: true }).waitFor();
  await page.locator(".paperwell canvas").waitFor();
  console.log("explicit acceptance, recompile and preview OK");
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await server.close();
  fs.rmSync(root, { recursive: true, force: true });
}

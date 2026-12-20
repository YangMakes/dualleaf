// Opt-in Chrome regression. Pass --live to invoke the user's local Codex on a disposable sample.
import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { serve } from "../apps/server/src/http";
import { uid } from "../apps/server/src/security";
const temp = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "ps-browser-")),
);
const repo = path.join(temp, "合成实验"),
  paper = path.join(repo, "docs/paper");
fs.mkdirSync(paper, { recursive: true });
fs.cpSync("examples/sample-paper", paper, {
  recursive: true,
  filter: (p) => !p.includes(".paper-workbench"),
});
const nonce = uid();
fs.writeFileSync(path.join(repo, "experiment.txt"), nonce);
const server = await serve(
  0,
  paper,
  false,
  async () => repo,
  undefined,
  undefined,
  temp,
);
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1600, height: 1030 } });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.setDefaultTimeout(12000);
const click = (name: string) =>
  page.getByRole("button", { name, exact: true }).first().click();
const snap = (name: string) =>
  page.screenshot({ path: "docs/evidence/m6-" + name + ".png" });
try {
  await page.goto("http://127.0.0.1:" + server.port);
  await click("角色与模型");
  for (const [role, agent] of Object.entries({
    analyst: "agy",
    reviewer: "claude",
    translator: "opencode",
    writer: "codex",
  })) {
    await page.locator("#preset-" + role).selectOption(agent);
  }
  await click("主笔切换具体模型");
  await page.locator('.model-results [title="gpt-6.3-astra"]').click();
  await click("主笔切换思考模式");
  await page
    .locator(".effort-pop button")
    .filter({ hasText: /^低/ })
    .first()
    .click();
  await page.getByText("已保存到本机").waitFor();
  await snap("role-presets");
  await page.reload();
  await click("角色与模型");
  await page
    .locator("#preset-analyst option:checked[value=agy]")
    .waitFor({ state: "attached" });
  assert.equal(
    await page.locator("#preset-translator").inputValue(),
    "opencode",
  );
  assert.equal(await page.locator("#preset-reviewer").inputValue(), "claude");
  await page
    .locator('[aria-label="主笔切换思考模式"][title="思考 · 低"]')
    .waitFor();
  await click("关闭角色设置");
  console.log("Four roles persist");
  await page.getByLabel("项目路径").fill(paper);
  await click("打开项目");
  await click("确认打开");
  await page.locator(".katex").first().waitFor();
  await click("Skill 中心");
  await page
    .locator(".skill-item")
    .filter({ hasText: "中文科研论文写作" })
    .click();
  assert.equal(await page.locator(".skill-item").count(), 18);
  await snap("github-skills");
  await click("已阅读并信任此版本");
  await click("撤销信任");
  await click("返回对照");
  console.log("18 skills, trust and revoke OK");
  if (!(await page.getByLabel("对话指令").isVisible())) await click("AI 对话");
  await page.locator('[title="选择 Agent 工作目录"]').click();
  await page.locator(".ref-pill").filter({ hasText: "合成实验" }).click();
  const box = page.getByLabel("对话指令");
  await box.fill(
    "你自己读取" + repo + " 中的 experiment.txt，只回复文件里的字符串。",
  );
  await page.locator(".ref-pill").filter({ hasText: "合成实验" }).waitFor();
  if (process.argv.includes("--live")) {
    await box.press("Enter");
    await page
      .getByText(nonce, { exact: false })
      .first()
      .waitFor({ timeout: 100000 });
    await snap("native-chat");
    console.log("Live Codex via Chrome, nonce verified");
  }
  assert.deepEqual(errors, []);
} catch (e) {
  console.error(errors, (await page.locator("body").innerText()).slice(-430));
  await page.screenshot({ path: path.join(process.env.D ?? temp, "err.png") });
  throw e;
} finally {
  await browser.close();
  await server.close();
  fs.rmSync(temp, { recursive: true, force: true });
}

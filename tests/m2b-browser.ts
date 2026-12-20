import { chromium } from "playwright-core";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import assert from "node:assert/strict";
import { serve } from "../apps/server/src/http";
import { Materials } from "../apps/server/src/materials";
const root = fs.realpathSync.native(
  fs.mkdtempSync(path.join(os.tmpdir(), "m2b-chrome-")),
);
const dir = path.join(root, "论证链检查");
fs.mkdirSync(dir);
const skill = path.join(dir, "SKILL.md");
fs.writeFileSync(
  skill,
  "---\nrole: reviewer\n---\n# 论证链检查\n\n逐项检查研究问题与实验设计是否对应。\n区分观测事实、作者假设与证据缺口。\n只返回带原文定位的审稿意见。",
);
const server = await serve(0, root, false, async () => dir);
const browser = await chromium.launch({ channel: "chrome" });
try {
  console.log("Chrome", browser.version());
  const page = await browser.newPage({
    viewport: { width: 1520, height: 1260 },
  });
  page.setDefaultTimeout(5000);
  page.on("pageerror", console.error);
  page.on("response", (r) => {
    if (!r.ok()) console.log(r.url(), r.status());
  });
  await page.goto("http://127.0.0.1:" + server.port);
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).first().click();
  await click("＋ 新建论文");
  await page.getByLabel("父目录").selectOption(root);
  await page.getByLabel("项目名称").fill("噪声标注下的模型校准");
  await click("创建并打开");
  await click("大纲与证据");
  const p = [...server.projects.values()][0].p;
  p.materials = new Materials(p.root, p.state.projectId, root);
  const input = (name: string) =>
    page.locator('.record [name="' + name + '"]').first();
  async function add(
    button: string,
    text: string,
    options: {
      en?: string;
      purpose?: string;
      kind?: string;
      links?: string[];
      confirmed?: boolean;
    } = {},
  ) {
    await click(button);
    await input("text").fill(text);
    if (options.en) await input("en").fill(options.en);
    if (options.purpose) await input("purpose").fill(options.purpose);
    if (options.kind) await input("kind").selectOption(options.kind);
    if (options.confirmed) await input("confirmed").check();
    for (const link of options.links ?? [])
      await page
        .locator("fieldset label")
        .filter({ hasText: link })
        .first()
        .click();
    await click("保存");
    await page.locator(".record").waitFor({ state: "hidden" });
  }
  await add("添加问题", "标签噪声如何影响模型对预测置信度的校准？");
  await add("学术证据", "预设分层采样方案", { confirmed: true });
  await add("学术证据", "基线实验日志", { kind: "log" });
  await add("证据缺口", "复核校准误差", { kind: "data" });
  await add("证据缺口", "补充消融实验");
  await add("添加论断", "校准表现随标签噪声水平变化。", {
    en: "Calibration varies with the level of label noise.",
    links: ["预设分层"],
  });
  await add("添加论断", "噪声可能增加过度自信的预测。", {
    en: "Label noise may increase overconfidence.",
    links: ["基线实验", "复核校准"],
  });
  await add("添加论断", "重加权可能缓解校准偏差。", {
    en: "Reweighting may reduce miscalibration.",
    links: ["消融"],
  });
  await add("论文贡献", "分层校准评估框架", { links: ["预设分层"] });
  await add("添加章节", "方法", {
    en: "Methods",
    purpose: "定义噪声分层与评估协议",
    links: ["标签噪声", "校准表现随", "过度自信", "评估框架"],
  });
  await add("添加章节", "实验", {
    en: "Experiments",
    purpose: "对照基线并检验重加权效果",
    links: ["过度自信", "重加权可能"],
  });
  await page.locator(".drafts select").last().selectOption({ index: 1 });
  const main = path.join(p.root, "main.tex");
  const original = fs.readFileSync(main);
  await click("按大纲生成双语草稿");
  await page.locator(".draft-en").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.deepEqual(fs.readFileSync(main), original);
  await page.screenshot({ path: "docs/evidence/m2b-outline-evidence.png" });
  await click("采纳双语段落");
  await page.waitForFunction(
    () => document.querySelectorAll(".suggestion").length === 1,
  );
  assert(fs.readFileSync(main, "utf8").includes("Calibration varies"));
  await click("驳回");
  await page.locator(".suggestion").waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1520, height: 1050 });
  await click("Skill 中心");
  await click("导入本地 SKILL.md");
  await click("已阅读并信任此版本");
  await page.getByText("撤销信任").waitFor();
  fs.appendFileSync(skill, "\n标注文献出处缺失的论断。");
  await click("重新校验");
  await page.getByText("哈希变化 · 信任失效").first().waitFor();
  assert(await page.getByRole("button", { name: "用于只读审稿" }).isDisabled());
  await page.screenshot({ path: "docs/evidence/m2b-skills.png" });
  await click("切换主题");
  await click("大纲与证据");
  await page.getByText("正文删除与恢复记录").click();
  await page.locator(".story-grid details select").selectOption({ index: 1 });
  await click("分析删除影响");
  await click("确认删除");
  await page.locator(".suggestion").waitFor({ state: "hidden" });
  assert(!fs.readFileSync(main, "utf8").includes("Calibration varies"));
  console.log(
    "creation / outline / draft / accept / reject / changed trust / dark / delete passed",
  );
} finally {
  await browser.close();
  await server.close();
  fs.rmSync(root, { recursive: true, force: true });
}

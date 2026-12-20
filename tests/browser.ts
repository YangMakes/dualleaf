import { loopback } from "./loopback";
import { chromium } from "playwright-core";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import assert from "node:assert/strict";
import { serve } from "../apps/server/src/http";
const root = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "论文 e2e ")),
);
console.log(root);
const project = path.join(root, "sample-paper");
fs.cpSync("examples/sample-paper", project, {
  recursive: true,
  filter: (file) => !file.includes(".paper-workbench"),
});
const dev = process.argv.includes("--dev");
// Only replace the OS modal. Exercise the actual button, HTTP grant and browser.
let picks = 0;
const server = await serve(
  0,
  "examples",
  dev,
  async () => (++picks === 1 ? null : project),
  undefined,
  undefined,
  root,
);
const endpoint = await loopback(server.settings);
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.setDefaultTimeout(6500);
  page.on("pageerror", (e) => console.error("page error", e));
  page.on("console", (e) => {
    if (e.type() === "error") console.error("console", e.text().slice(0, 250));
  });
  await page.goto("http://127.0.0.1:" + server.port);
  const click = async (name: string) =>
    page.getByRole("button", { name, exact: true }).first().click();
  await page.getByPlaceholder("输入论文文件夹路径").waitFor();
  await page.screenshot({ path: path.join(root, "welcome.png") });
  const input = page.getByLabel("项目路径");
  await input.fill("保留已有输入");
  await click("浏览本地目录");
  await page.getByText("浏览本地目录", { exact: true }).waitFor();
  assert.equal(await input.inputValue(), "保留已有输入");
  await click("浏览本地目录");
  await page.waitForFunction(
    (p) => document.querySelector("input")?.value === p,
    project,
  );
  assert(!fs.existsSync(path.join(project, ".paper-workbench")));
  await click("浏览已授权目录");
  await click(project);
  await click("sections");
  await click("↑ 返回上一级");
  await page.waitForFunction(
    (p) => document.querySelector("input")?.value === p,
    project,
  );
  assert.equal(await input.inputValue(), project);
  await click("打开项目");
  await page.getByText("确认打开", { exact: true }).waitFor();
  assert(!fs.existsSync(path.join(project, ".paper-workbench")));
  await click("确认打开");
  await page.locator(".katex").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  const dims = await page
    .locator("article .row:not(.legend)")
    .evaluateAll((rows) =>
      rows.map((row) =>
        [...row.querySelectorAll(":scope > div")].map((e) => {
          const r = e.getBoundingClientRect();
          return [r.width, r.top, e.childElementCount];
        }),
      ),
    );
  assert(dims.every(([a, b]) => Math.abs(a[0] - b[0]) < 1 && a[1] === b[1]));
  assert(dims.some(([a, b]) => a[2] === 1 && b[2] === 2));
  console.log({ dev, rows: dims.length, oneToTwo: dims[4] });
  await page.screenshot({ path: path.join(root, "light.png") });
  await page.locator(".cite").first().hover();
  assert(await page.getByText("The Image of the City").first().isVisible());
  for (const token of ["cite", "math", "term"]) {
    await page
      .locator(".en ." + token)
      .first()
      .hover();
    await page
      .locator(".zh ." + token + ".linked-anchor")
      .first()
      .waitFor();
  }
  const split = page
    .locator(".row:not(.legend)")
    .filter({ has: page.locator(".zh .block + .block") })
    .first();
  await split.locator(".en [data-sentence]").last().hover();
  assert.equal(await page.locator(".linked-group .zh .block").count(), 2);
  await split
    .locator(".zh .block")
    .last()
    .locator(".linked-sentence")
    .first()
    .waitFor();
  await click("切换主题");
  await click("EN ZH");
  await click("LaTeX 源码");
  assert((await page.locator("pre").count()) > 10);
  await click("纯净对照");
  await click("ZH EN");
  await page.mouse.move(0, 0);
  await page.screenshot({ path: path.join(root, "dark.png") });
  const first = page.locator(".en .paragraph").first();
  await first.locator("[data-start]").first().dblclick();
  await page
    .locator(".mixed [data-edit]")
    .fill("An urban network retains a trace of every fleeting encounter.");
  await click("保存");
  await page.getByText("待同步 1").waitFor();
  page.once("dialog", (d) => d.accept("请具体说明"));
  await first
    .locator("[data-start]")
    .first()
    .evaluate((el) => {
      const range = document.createRange();
      range.setStart(el.firstChild!, 0);
      range.setEnd(el.firstChild!, 2);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
  await click("＋ 划词批注");
  await page.getByText("请具体说明", { exact: false }).first().waitFor();
  await click("AI 对话");
  await click("切换 Agent");
  await page.locator(".agent-pop").waitFor();
  assert.doesNotMatch(await page.locator(".agent-pop").innerText(), /mock/i);
  await click("切换 Agent");
  await page
    .locator(".model-strip")
    .getByText("test-model", { exact: true })
    .waitFor({ timeout: 15000 });
  await click("润色前三段");
  await page
    .locator("footer")
    .getByText("已完成", { exact: true })
    .waitFor()
    .catch(async (e) => {
      console.log((await page.locator(".chat").innerText()).slice(-500));
      throw e;
    });
  await page.locator(".chat-patch").first().waitFor();
  await click("收起对话");
  await click("事件日志");
  await click("事件日志");
  const diffs = page.locator(".diff");
  assert.equal(await diffs.count(), 3);
  await page.screenshot({ path: path.join(root, "diff.png") });
  for (const i of [0, 1, 0]) {
    const count = await diffs.count();
    await diffs.nth(i).getByText("✓ 采纳落盘").click();
    await page.waitForFunction(
      (n) => document.querySelectorAll(".diff").length === n - 1,
      count,
    );
  }
  const state = [...server.projects.values()][0].p.state;
  assert.equal(state.changesets[0].status, "completed");
  assert(
    state.notes.some(
      (n) =>
        n.body === "请具体说明" &&
        n.quote === "An urban network" &&
        n.status === "resolved",
    ),
  );
  await click("可编辑");
  await click("解锁编辑");
  await page.getByRole("button", { name: "可编辑", exact: true }).waitFor();
  await click("AI 对话");
  const composer = page.getByLabel("对话指令");
  await composer.fill("/");
  await page
    .locator(".commands")
    .getByText(/顶会审稿模拟/)
    .waitFor();
  await page
    .locator(".commands")
    .getByText(/逻辑论证体检/)
    .click();
  assert.equal(await page.getByLabel("对话角色").inputValue(), "reviewer");
  await click("切换 Agent");
  await page.locator(".agent-pop").waitFor();
  assert.doesNotMatch(await page.locator(".agent-pop").innerText(), /mock/i);
  await click("切换 Agent");
  await first.hover();
  await first.locator("..").getByTitle("引用到对话").click();
  await composer.fill("核对证据");
  await composer.press("Enter");
  await page.locator(".review-card").getByText("加入队列").click();
  await page.locator(".review-card").getByText("已入队").waitFor();
  await page.getByLabel("对话角色").selectOption("writer");
  await first.hover();
  await first.locator("..").getByTitle("引用到对话").click();
  await page.locator(".quick").getByText("润色选中段").click();
  await page.locator(".chat-patch").last().getByText("✕ 驳回").click();
  await page
    .locator(".chat-patch")
    .last()
    .getByText(/已驳回/)
    .waitFor();
  await first.hover();
  await first.locator("..").getByTitle("引用到对话").click();
  await composer.fill("请再修订一遍");
  await composer.press("Enter");
  await page.locator(".chat-patch").last().getByText("✓ 采纳落盘").click();
  await page
    .locator(".chat-patch")
    .last()
    .getByText(/已采纳/)
    .waitFor();
  await click("新对话");
  await page.locator(".chat-intro").waitFor();
  await page.getByLabel("对话历史").selectOption({ index: 1 });
  await page
    .locator(".chat-patch")
    .last()
    .getByText(/已采纳/)
    .waitFor();
  await click("收起对话");
  const mixed = page
    .locator(".zh .paragraph")
    .filter({ has: page.locator(".cite") })
    .first();
  await mixed.hover();
  await mixed
    .locator("..")
    .getByRole("button", { name: "编辑", exact: true })
    .click();
  const inputs = page.locator(".mixed [data-edit]");
  assert((await inputs.count()) >= 3);
  await inputs.first().fill("这里将");
  await inputs.nth(2).fill("定义为出行留下的痕迹 ");
  await inputs.first().press("Meta+Enter");
  await page.locator(".mixed").waitFor({ state: "detached" });
  assert.equal(await mixed.locator(".cite").count(), 1);
  assert.equal(await mixed.locator(".math").count(), 1);
  assert((await mixed.innerText()).includes("这里将"));
  const title = page.locator(".zh .section").first();
  await title.hover();
  await title
    .locator("..")
    .getByRole("button", { name: "编辑", exact: true })
    .click();
  const entry = page.locator(".mixed [data-edit]").first();
  await entry.fill("研究背景");
  // Simulate an independent write to the test project's alignment metadata.
  const alignment = path.join(project, ".paper-workbench/alignment.json");
  const clean = fs.readFileSync(alignment);
  const chinese = path.join(project, "zh/main.tex");
  const originalChinese = fs.readFileSync(chinese);
  fs.appendFileSync(alignment, "\n");
  await entry.press("Meta+Enter");
  await page
    .locator(".save-issue")
    .getByText(/双语对齐记录/)
    .waitFor();
  assert.equal(await entry.textContent(), "研究背景");
  assert.deepEqual(fs.readFileSync(chinese), originalChinese);
  // Keep the user's actual clipboard intact.
  await page.evaluate(() => {
    let value = "";
    Object.defineProperty(navigator, "clipboard", {
      value: {
        async writeText(text: string) {
          value = text;
        },
        async readText() {
          return value;
        },
      },
    });
  });
  await click("复制当前内容");
  await page.locator(".save-issue").getByText("已复制").waitFor();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    "研究背景",
  );
  fs.writeFileSync(alignment, clean);
  await entry.press("Meta+Enter");
  const sync = page.getByRole("button", { name: "← 同步到英文" }).first();
  await sync.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("中文 → 英文").waitFor();
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLSelectElement>("[aria-label=翻译模型]")
        ?.value === "test-model",
  );
  assert.doesNotMatch(await dialog.innerText(), /mock/i);
  assert.equal([...server.projects.values()][0].p.state.jobs!.length, 0);
  await page.getByRole("button", { name: "生成英文提案" }).waitFor();
  await page.screenshot({ path: path.join(root, "sync-dialog.png") });
  await click("取消");
  await sync.click();
  await click("生成英文提案");
  await page.locator(".en .inline-translation").first().waitFor();
  const original = path.join(project, "main.tex");
  const before = fs.readFileSync(original, "utf8");
  assert(before.includes("The shape of collective memory"));
  await click("✓ 采纳并确认同步");
  await page.locator(".inline-translation").waitFor({ state: "detached" });
  assert.equal(
    fs.readFileSync(original, "utf8"),
    before.replace("The shape of collective memory", "Research Background"),
  );
  console.log("M6 interactions OK");
  console.log(
    "e2e OK",
    state.revision,
    state.changesets[0].proposals.map((x) => x.applyStatus),
  );
} finally {
  await browser.close();
  endpoint?.close();
  await server.close();
}

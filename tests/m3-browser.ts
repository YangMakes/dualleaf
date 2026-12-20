import { loopback } from "./loopback";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { serve } from "../apps/server/src/http";
import { Project } from "../apps/server/src/project";
import { uid, read } from "../apps/server/src/security";
const root = fs.realpathSync.native(
  fs.mkdtempSync(path.join(os.tmpdir(), "paper-word-chrome-")),
);
for (const file of ["manuscript.docx", "manuscript.zh.docx"])
  fs.copyFileSync("examples/sample-docx/" + file, path.join(root, file));
fs.copyFileSync(
  "examples/sample-docx/manuscript.docx",
  path.join(root, "supplement.docx"),
);
const p = new Project(root);
await p.command("outline", {
  expectedRevision: p.state.revision,
  idempotencyKey: uid(),
  outline: {
    evidence: [
      {
        id: uid(),
        text: "作者核对 · 固定图与自适应图使用相同采样方案",
        confirmed: true,
        kind: "fact",
      },
    ],
    nodes: [],
    gaps: [],
    questions: [],
    claims: [],
    contributions: [],
  },
});
const server = await serve(
  0,
  root,
  false,
  undefined,
  undefined,
  undefined,
  root,
);
const endpoint = await loopback(server.settings);

const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1560, height: 1210 } });
try {
  console.log("Chrome", browser.version());

  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => {
    if (!r.ok()) console.error(r.status(), r.url());
  });
  page.on("dialog", (d) => d.accept());
  page.setDefaultTimeout(7500);
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).first().click();
  await page.goto("http://127.0.0.1:" + server.port);
  await page.getByLabel("项目路径").fill(root);
  await click("打开项目");
  await page.getByLabel("选择稿件").waitFor();
  assert.equal(await page.getByLabel("选择稿件").locator("option").count(), 2);
  await click("确认打开");
  await page.getByText("DOCX", { exact: true }).waitFor();
  await page.locator("article img").first().waitFor();
  assert.equal(await page.locator("article table").count(), 2);
  await page.evaluate(() => document.fonts.ready);
  const rows = await page
    .locator("article .row:not(.legend)")
    .evaluateAll((nodes) =>
      nodes.map((n) =>
        [...n.querySelectorAll(":scope>div")].map((x) => [
          x.getBoundingClientRect().top,
          x.getBoundingClientRect().width,
        ]),
      ),
    );
  assert(rows.every(([a, b]) => a[0] === b[0] && a[1] === b[1]));
  await page.locator(".en .paragraph .textbf").first().dblclick();
  await page.locator(".mixed [data-edit]:focus").fill("local consensus");
  await page.screenshot({ path: "docs/evidence/m3-docx-canvas.png" });
  await click("保存");
  await page.getByText("local consensus", { exact: true }).waitFor();
  await click("审稿回复");
  async function add(who: string, quote: string) {
    await page.getByLabel("审稿人 / 领域主席").fill(who);
    await page.getByPlaceholder(/粘贴一位/).fill(quote);
    await click("保存原始意见");
    await page.locator(".import-review").waitFor({ state: "hidden" });
  }
  await add(
    "Reviewer 1",
    "Are the two graphs evaluated with the same sampling protocol? How is neighborhood size chosen?",
  );
  await click("只读拆解");
  await click("确认披露并执行");
  await page.getByText("0 / 2 已核验").waitFor();
  await page.getByLabel("关联正文").selectOption({ index: 1 });
  await page
    .getByPlaceholder(/说明回应策略/)
    .fill("在引言中明确两种图共用采样方案，保持实验条件不变。");
  await click("确认回应计划");
  await click("转为批注并派发主笔");
  await page.locator("footer").getByText("已完成").waitFor();
  await click("查看正文");
  await click("✓ 采纳落盘");
  await page.locator(".diff").waitFor({ state: "hidden" });
  await click("审稿回复");
  await page
    .getByPlaceholder(/引用已确认/)
    .fill(
      "We clarified in the introduction that both graphs use the same sampling protocol.",
    );
  await page.locator(".case-item input[type=checkbox]").check();
  await click("确认并核验");
  await page.getByText("1 / 2 已核验").waitFor();
  await click("导入意见");
  await add(
    "Reviewer 2",
    "Please explain how the adaptive graph is constructed.",
  );
  await page.getByText("1 / 3 已核验").waitFor();
  await page.setViewportSize({ width: 1560, height: 1080 });
  await page.screenshot({ path: "docs/evidence/m3-rebuttal.png" });
  assert(await page.getByText("导出已验证终稿").isDisabled());
  await click("导出草稿");
  await page.getByText(/exports\/response-/).waitFor();
  const state = new Project(root).state;
  assert(read(root, state.lastExport!)?.includes("TODO"));
  assert.deepEqual(errors, []);
  console.log(
    "document selection /",
    rows.length,
    "aligned groups / edit / review decomposition / Writer / accept / evidence / draft export passed",
  );
} catch (e) {
  console.log(
    await page
      .locator("body")
      .innerText()
      .then((t) => t.slice(0, 1000)),
  );
  throw e;
} finally {
  await browser.close();
  endpoint?.close();
  await server.close();
  fs.rmSync(root, { recursive: true, force: true });
}

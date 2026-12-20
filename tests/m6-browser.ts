import { loopback } from "./loopback";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { serve } from "../apps/server/src/http";

const real = fs.realpathSync(process.env.PAPER_READONLY_ROOT!);
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "m6-")));
const copy = path.join(root, "论文副本");
fs.cpSync(real, copy, {
  recursive: true,
  filter: (p) => !p.split(path.sep).includes(".paper-workbench"),
});
const browser = await chromium.launch({ channel: "chrome" });
console.log(browser.version(), root);
async function run(dir: string) {
  const server = await serve(0, dir, false, undefined, real, undefined, root);
  const endpoint = dir === real ? undefined : await loopback(server.settings);
  const page = await browser.newPage({
    viewport: { width: 1700, height: 1100 },
    reducedMotion: "reduce",
  });
  const click = async (name: string) =>
    page.getByRole("button", { name, exact: true }).first().click();
  const shot = async (name: string) => {
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(400);
    await page.screenshot({ path: "docs/evidence/m6-" + name + ".png" });
  };
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => {
    if (!r.ok()) console.log(r.status(), r.url());
  });
  page.on("dialog", (d) => d.accept());
  page.setDefaultTimeout(17000);
  try {
    await page.goto("http://127.0.0.1:" + server.port);
    await page.getByLabel("项目路径").fill(dir);
    await click("打开项目");
    await click("确认打开");
    await page.locator(".katex").first().waitFor();
    const { p } = [...server.projects.values()][0];
    assert.equal(p.readOnly, dir === real);
    assert.equal(p.state.bindings?.translator.connectionId, "unbound");
    const count = p.state.termCandidates!.length;
    console.log("terms", count);
    assert(count > 20);
    assert.equal((await page.locator("footer").boundingBox())?.height, 32);
    if (dir === real) {
      await click("AI 对话");
      const sentence = page.locator(".en .abstract [data-sentence]").first();
      await sentence.hover();
      await sentence
        .locator('xpath=ancestor::div[contains(@class,"block")][1]')
        .getByTitle("引用到对话")
        .click();
      await page.locator(".ref-pill").waitFor();
      await page
        .getByLabel("对话指令")
        .fill("请检查摘要第一句是否准确概括了研究问题。");
      await sentence.hover();
      await page.locator(".zh .linked-sentence").first().waitFor();
      await page.mouse.move(1450, 320);
      await sentence.click();
      await page.mouse.move(1450, 320);
      await page.locator(".zh .linked-sentence").first().waitFor();
      await shot("three-pane-chat");
      await click("悬浮面板");
      await page.locator(".chat.float").waitFor();
      await click("三栏分屏");
      const handle = await page.locator(".resize").boundingBox();
      assert(handle);
      await page.mouse.move(handle.x + 2, handle.y + 10);
      await page.mouse.down();
      await page.mouse.move(handle.x - 40, handle.y + 10);
      await page.mouse.up();
      assert((await page.locator(".chat").boundingBox())!.width > 390);
      await click("PDF 对照");
      await page.locator(".paperwell canvas").waitFor();
      await page.locator(".zh .abstract").first().waitFor();
      await click("收起对话");
      const sides = async () => {
        const a = await page.locator("article").boundingBox(),
          b = await page.locator(".proof").boundingBox();
        assert(
          a &&
            b &&
            Math.abs(a.width - b.width) < 1 &&
            Math.abs(a.x + a.width - b.x) < 1,
        );
      };
      await sides();
      await page.evaluate(() => window.scrollTo(0, 0));
      await shot("pdf-split");
      await page
        .locator(".branch")
        .filter({ hasText: "Related Work" })
        .first()
        .getByText("Related Work")
        .click();
      await page.waitForTimeout(900);
      console.log(
        "outline",
        await page.getByLabel("章节定位").locator("option").count(),
        "page",
        await page.getByLabel("页码").inputValue(),
      );
      assert.equal(await page.getByLabel("页码").inputValue(), "2");
      await click("下一页");
      assert.equal(await page.getByLabel("页码").inputValue(), "3");
      await page.getByLabel("章节定位").selectOption({ index: 1 });
      await page.waitForFunction(
        () =>
          document.querySelector<HTMLInputElement>(".pagebar input")?.value ===
          "1",
      );
      await click("英文画布");
      await click("AI 对话");
      await sides();
      await click("中文 PDF");
      await page.locator(".paperwell canvas").waitFor();
      await click("EN PDF");
      assert(
        (await page.locator(".proof").boundingBox())!.x <
          (await page.locator("article").boundingBox())!.x,
      );
    } else {
      const abstract = page.locator(".zh .abstract").first();
      await abstract.hover();
      await abstract
        .locator("..")
        .getByRole("button", { name: "编辑", exact: true })
        .click();
      const box = page.locator(".fragments");
      await box.locator(".math").first().waitFor();
      assert.equal(await box.locator("textarea").count(), 0);
      assert.doesNotMatch(await box.innerText(), /\\(?:begin|end|%)/);
      assert((await box.innerText()).includes("%"));
      await page.mouse.move(0, 0);
      await shot("inline-abstract");
      // Traverse protected percentages and math in the actual abstract copy.
      const spans = box.locator("[data-edit]");
      const count = await spans.count();
      assert(count >= 4);
      for (let i = 0; i < count - 1; i++) {
        await spans.nth(i).press("Meta+ArrowDown");
        await page.keyboard.press("ArrowRight");
        assert(
          await spans.nth(i + 1).evaluate((e) => e === document.activeElement),
        );
        await page.keyboard.press("ArrowLeft");
        assert(
          await spans.nth(i).evaluate((e) => e === document.activeElement),
        );
      }
      await page.locator(".mixed").getByText("取消").click();
      await click("同步概览");
      await page.getByLabel(/改后自动同步/).click();
      await page.getByRole("dialog").waitFor();
      await page.waitForFunction(
        () =>
          document.querySelector<HTMLSelectElement>("[aria-label=翻译模型]")
            ?.value === "test-model",
      );
      await click("开启自动同步");
      await click("同步概览");
      const zh = page.locator(".zh .section").first();
      await zh.hover();
      await zh
        .locator("..")
        .getByRole("button", { name: "编辑", exact: true })
        .click();
      await page.locator(".mixed [data-edit]").first().fill("研究背景");
      await page.locator(".mixed [data-edit]").first().press("Meta+Enter");
      await page.locator(".en .inline-translation").first().waitFor();
      assert(
        !p.state.blocks.some(
          (b) => b.lang === "en" && b.raw.includes("Research Background"),
        ),
      );
      await click("术语表");
      await page.locator(".terms-pane").waitFor();
      await page
        .locator(".en .inline-translation")
        .first()
        .evaluate((e) => e.scrollIntoView({ block: "center" }));
      await page.mouse.move(0, 0);
      await shot("auto-glossary-edit");
      await click("✓ 采纳并确认同步");
      await page.waitForFunction(
        () => !document.querySelector(".inline-translation"),
      );
      const changed = p.state.blocks.find(
        (b) => b.lang === "en" && b.raw.includes("Research Background"),
      );
      assert(changed);
      assert(
        fs
          .readFileSync(path.join(copy, changed.file), "utf8")
          .includes("Research Background"),
      );
    }
    assert.deepEqual(errors, []);
  } catch (e) {
    console.log(errors, await page.locator(".error").allTextContents());
    await page.screenshot({ path: root + "/failure.png" });
    throw e;
  } finally {
    await page.close();
    endpoint?.close();
    await server.close();
  }
}
try {
  await run(real);
  await run(copy);
  console.log("M6 browser OK");
} finally {
  await browser.close();
  fs.rmSync(copy, { recursive: true, force: true });
}

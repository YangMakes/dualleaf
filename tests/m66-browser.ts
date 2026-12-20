import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import assert from "node:assert/strict";
import { AgentCatalog } from "../apps/server/src/catalog";
import { serve } from "../apps/server/src/http";
const home = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "m66-browser-")),
);
const real = fs.realpathSync(process.env.PAPER_READONLY_ROOT!);
const sample = path.join(home, "synthetic");
fs.mkdirSync(sample);
const file = path.join(sample, "main.tex"),
  src =
    "\\documentclass{article}\n\\begin{document}\nThe experiment is named AffineToy.\n\\end{document}";
fs.writeFileSync(file, src);
const browser = await chromium.launch({ channel: "chrome" });
let lastRequest: { model?: string; reasoning_effort?: string } = {};
const mock = http.createServer((req, res) => {
  let body = "";
  if (req.method === "GET") {
    res.end(
      JSON.stringify({ data: [{ id: "gpt-5.4-mini" }, { id: "test-model" }] }),
    );
    return;
  }
  req.on("data", (b) => (body += b));
  req.on("end", () => {
    lastRequest = JSON.parse(body);
    return res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              reasoning_content: "Synthetic summary",
              content: JSON.stringify(
                body.includes("answer")
                  ? { answer: "loopback response" }
                  : { ok: true },
              ),
            },
            finish_reason: "stop",
          },
        ],
      }),
    );
  });
});
await new Promise<void>((resolve) => mock.listen(0, "127.0.0.1", resolve));
async function run(dir: string) {
  const server = await serve(0, dir, false, undefined, real, undefined, home);
  const page = await browser.newPage({
    viewport: { width: 1640, height: 1060 },
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", async (d) => {
    errors.push(d.message());
    await d.dismiss();
  });
  page.setDefaultTimeout(14000);
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).first().click();
  const open = async () => {
    await page.goto("http://127.0.0.1:" + server.port);
    await page.getByLabel("项目路径").fill(dir);
    await click("打开项目");
    await click("确认打开");
    await click("AI 对话");
    await page.locator(".agent-trigger").getByText("Codex").waitFor();
  };
  const select = async (name: string) => {
    await click("切换 Agent");
    if (name.includes("API")) await page.locator(".agent-pop summary").click();
    await page.locator(".agent-option").filter({ hasText: name }).click();
    await page.locator(".agent-trigger").getByText(name).waitFor();
  };
  try {
    if (dir === real) {
      await open();
      assert([...server.projects.values()][0].p.readOnly);
      const model = page.getByLabel("切换具体模型");
      await model.getByText("GPT-6.3-Astra").waitFor();
      await click("切换思考模式");
      assert.equal(await page.locator(".effort-pop button").count(), 7);
      await page
        .locator(".effort-pop button")
        .filter({ hasText: "high" })
        .first()
        .click();
      await click("切换具体模型");
      await page.locator(".model-results").getByText("GPT-6.3-Astra").waitFor();
      assert.equal(await page.locator(".model-results button").count(), 9);
      await page.mouse.move(1100, 24);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(350);
      await page.screenshot({ path: "docs/evidence/m6-agent-switcher.png" });
      await page.keyboard.press("Escape");
      await click("终端");
      await page.locator(".console").waitFor();
      await page.locator("article img,article canvas").first().waitFor();
      await click("切换 Agent");
      const menu = page.locator(".agent-pop");
      assert.equal(await menu.getByText("AGY", { exact: true }).count(), 1);
      assert.equal(
        await menu.getByText("OpenCode", { exact: true }).count(),
        1,
      );
      assert.doesNotMatch(
        await menu.innerText(),
        /ACP|JSON-RPC|结构化|OpenCode CLI/,
      );
      await page.mouse.move(1100, 24);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(500);
      await page.screenshot({
        path: "docs/evidence/m6-agent-switcher-legacy.png",
      });
      await menu.locator(".manage-all").click();
      const panel = page.locator(".routing");
      await panel.locator(".unified").waitFor();
      assert.doesNotMatch(
        await panel.innerText(),
        /ACP|JSON-RPC|结构化|OpenCode CLI/,
      );
      assert.equal(
        await panel
          .locator(".agent-line")
          .filter({ hasText: "OpenCode" })
          .count(),
        1,
      );
      assert.equal(
        await panel
          .getByRole("button", { name: "终端", exact: true })
          .getAttribute("aria-pressed"),
        "true",
      );
      await click("添加 Agent");
      assert.doesNotMatch(await panel.innerText(), /ACP|JSON-RPC|结构化/);
      console.log(
        "Chrome",
        browser.version(),
        "real paper protected; no duplicate cards; drawer and popover hide transports",
      );
    } else {
      const addr = mock.address();
      assert(addr && typeof addr !== "string");
      const catalog = new AgentCatalog(server.settings);
      const id = await catalog.register({
        family: "api",
        preset: "custom",
        protocol: "openai_chat",
        only: [],
        confirm: true,
        config: {
          mode: "local_endpoint",
          endpoint: "http://127.0.0.1:" + addr.port + "/v1/chat/completions",
          model: "local-demo",
          timeoutMs: 5000,
          maxTokens: 1200,
          maxBytes: 64000,
          maxCost: 0,
          pricePerMillion: 0,
        },
      });
      assert((await catalog.probe(id)).ready);
      await open();
      await page.locator(".console").waitFor();
      await click("对话");
      await select("AGY");
      await click("切换具体模型");
      assert.equal(await page.locator(".model-results button").count(), 8);
      await page.locator(".model-results").getByText("Gemini Carbon").click();
      await click("切换思考模式");
      assert.equal(await page.locator(".effort-pop button").count(), 3);
      await page.locator(".effort-pop button").first().click();
      await page.getByLabel("对话角色").selectOption("reviewer");
      await select("OpenCode");
      await click("切换具体模型");
      assert((await page.locator(".model-results button").count()) >= 20);
      await page.getByPlaceholder("搜索模型").fill("deepseek-v4.1-flash-free");
      await page.locator(".model-results button").first().click();
      await click("切换思考模式");
      await page
        .locator(".effort-pop button")
        .filter({ hasText: "max" })
        .click();
      await page.getByLabel("对话角色").selectOption("writer");
      await page
        .getByLabel("切换具体模型")
        .getByText("Gemini Carbon")
        .waitFor();
      assert.match(await page.getByLabel("切换思考模式").innerText(), /低/);
      await page.waitForFunction(() =>
        document.querySelector(".agent-trigger")?.textContent?.includes("AGY"),
      );
      await page.waitForTimeout(250);
      await page.reload();
      await page.getByLabel("项目路径").fill(dir);
      await click("打开项目");
      await click("确认打开");
      await click("AI 对话");
      await page
        .getByLabel("切换具体模型")
        .getByText("Gemini Carbon")
        .waitFor();
      await page.getByLabel("对话角色").selectOption("reviewer");
      await page.getByLabel("切换思考模式").getByText("极限").waitFor();
      await page.getByLabel("对话角色").selectOption("writer");
      console.log("Model search, effort reset and two roles across reload OK");
      for (const name of [
        "AGY",
        "OpenCode",
        "ZCode",
        "Claude Code",
        "Gemini CLI",
        "自定义 API",
      ])
        await select(name);
      await click("切换具体模型");
      await page.locator(".model-results").getByText("gpt-5.4-mini").click();
      await click("切换思考模式");
      await page
        .locator(".effort-pop button")
        .filter({ hasText: "high" })
        .first()
        .click();
      await page.getByLabel("对话指令").fill("Synthetic question");
      await page.getByLabel("对话指令").press("Enter");
      await page.getByText("loopback response", { exact: true }).waitFor();
      assert.equal(lastRequest.model, "gpt-5.4-mini");
      assert.equal(lastRequest.reasoning_effort, "high");
      await page.getByText("思考过程").click();
      await page.getByText("Synthetic summary").waitFor();
      await click("切换具体模型");
      await page.getByPlaceholder("自定义模型 ID…").fill("lab-v42");
      await click("使用");
      assert(await page.getByLabel("切换思考模式").isDisabled());
      await click("终端");
      await click("切回对话");
      await select("Codex");
      await click("切换思考模式");
      await page
        .locator(".effort-pop button")
        .filter({ hasText: "low" })
        .click();
      if (process.argv.includes("--live")) {
        await page
          .getByLabel("对话指令")
          .fill("请只回答 AffineToy 这一个单词。");
        await page.getByLabel("对话指令").press("Enter");
        await page
          .locator(".turn")
          .last()
          .locator("p")
          .getByText(/AffineToy/)
          .waitFor({ timeout: 120000 });
        const turn = [...server.projects.values()][0].p.state.chat!.at(-1)!;
        assert.equal(turn.model, "gpt-6.3-astra");
        assert.equal(turn.reasoningEffort, "low");
        console.log(
          "Codex chat ·",
          turn.model,
          turn.reasoningEffort,
          "· response received, no dialog",
        );
      }
      await click("终端");
      await click("创建快照");
      await page
        .locator(".console-feed")
        .getByText(/已创建快照/)
        .waitFor();
      if (process.argv.includes("--live")) {
        const input = page.getByLabel("终端输入"),
          text = "请只回答正文中的实验名称。";
        await input.fill(text);
        await input.press("Enter");
        await page
          .locator(".console-feed")
          .getByText("AffineToy", { exact: false })
          .waitFor({ timeout: 120000 });
        await page
          .locator(".console-feed")
          .getByText(/运行结束/)
          .waitFor();
        assert.match(
          await page.locator(".resume").innerText(),
          /^codex resume /,
        );
        await input.press("ArrowUp");
        assert.equal(await input.inputValue(), text);
        await input.press("ArrowDown");
        assert.equal(await input.inputValue(), "");
        const record = [
          ...server.projects.values(),
        ][0].p.state.terminalRuns?.at(-1);
        assert.equal(record?.model, "gpt-6.3-astra");
        assert.equal(record?.reasoningEffort, "low");
        // Hide only the private session identifier in the evidence image.
        await page
          .locator(".resume")
          .evaluate((e) => (e.textContent = "codex resume <thread_id>"));
        await page.screenshot({ path: "docs/evidence/m6-terminal-mode.png" });
        console.log("Real Codex streamed, resume and keyboard history OK");
      }
      assert.equal(fs.readFileSync(file, "utf8"), src);
      console.log(
        "Persisted view; six local agents and authenticated loopback; API chat and terminal fallback; snapshot OK",
      );
    }
    assert.deepEqual(errors, []);
  } catch (e) {
    console.log(errors);
    await page.screenshot({ path: process.env.D + "/failure.png" });
    throw e;
  } finally {
    await page.close();
    await server.close();
  }
}
try {
  await run(real);
  await run(sample);
} finally {
  await browser.close();
  mock.close();
  fs.rmSync(home, { recursive: true, force: true });
}

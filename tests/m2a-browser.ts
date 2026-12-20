import { FixtureProvider } from "./fixture-provider";
import { chromium } from "playwright-core";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { serve } from "../apps/server/src/http";
import { sha } from "../apps/server/src/security";
import { Project } from "../apps/server/src/project";
import { AgentRunner } from "../apps/server/src/runner";
import { reviewTranslations } from "../apps/server/src/translation";
import { uid } from "../apps/server/src/security";
import { setTimeout as sleep } from "node:timers/promises";
const real = fs.realpathSync.native(process.env.PAPER_ROOT!);
const temp = fs.realpathSync.native(
  fs.mkdtempSync(path.join(os.tmpdir(), "paper-studio-browser-")),
);
function hashes() {
  return Object.fromEntries(
    fs
      .readdirSync(real, { recursive: true, encoding: "utf8" })
      .sort()
      .flatMap((k) => {
        const file = path.join(real, k);
        return fs.lstatSync(file).isFile()
          ? [[k, sha(fs.readFileSync(file))]]
          : [];
      }),
  );
}
const before = hashes();
const demo = path.join(temp, "双语实验 · 测试副本");
fs.cpSync("examples/sample-paper", demo, {
  recursive: true,
  filter: (f) =>
    !f.includes(".paper-workbench") &&
    path.basename(f) !== "zh" &&
    path.basename(f) !== "sample.json",
});
const raw =
  "\\section{Methods}\nWe evaluate the model.\n\nWe use \\textbf{features} with $x$ \\cite{demo}.\n\nThe gain is 12 ms.\n\nWe measure accuracy.\n\n\\section{Results}\nThe model improves accuracy.";
fs.writeFileSync(path.join(demo, "main.tex"), raw);
const server = await serve(0, temp);
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 1650, height: 1040 },
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") console.log(m.text().slice(0, 180));
  });
  page.on("request", (r) => {
    if (r.url().includes("/assets/") && r.url().includes("/api/"))
      assert(!r.url().includes("?") && r.headers().authorization);
  });
  page.setDefaultTimeout(12000);
  const click = async (name: string) =>
    page.getByRole("button", { name, exact: true }).first().click();
  async function open(port: number, dir: string) {
    await page.goto("http://127.0.0.1:" + port);
    await page.getByLabel("项目路径").fill(dir);
    await click("打开项目");
    await click("确认打开");
    await page.locator("nav").waitFor();
    await page.evaluate(() => document.fonts.ready);
  }
  await open(server.port, demo);
  page.on("dialog", (d) =>
    d.accept(
      d.type() === "prompt"
        ? d.message() === "英文术语"
          ? "gain"
          : d.message() === "中文译法"
            ? "提升"
            : "zh"
        : undefined,
    ),
  );
  await click("术语表");
  await click("＋ 添加术语");
  await page
    .getByText("gain", { exact: false })
    .filter({ hasText: "提升" })
    .first()
    .waitFor();
  await click("术语表");
  await click("初始化中文镜像");
  await click("翻译本节");
  await page.getByText("风险与已有正文 · 逐组核对").waitFor();
  await page.getByText("尚未生成中文对照", { exact: false }).first().waitFor();
  const file = path.join(demo, "zh/main.tex");
  assert.equal(fs.readFileSync(file, "utf8"), raw);
  await page.mouse.move(0, 0);
  await page.screenshot({ path: "docs/evidence/m2a-translation-batch.png" });
  await click("采纳本节已审 4 块");
  await page.getByText("我们评估该模型。", { exact: true }).first().waitFor();
  assert(fs.readFileSync(file, "utf8").includes("The gain is 12 ms."));
  await click("核对后采纳");
  await page.getByText("增益为 12 ms。", { exact: true }).first().waitFor();
  assert.equal(fs.readFileSync(path.join(demo, "main.tex"), "utf8"), raw);
  console.log("Chrome batch approval and single risk review OK");

  await page
    .locator(".en .paragraph")
    .first()
    .locator("[data-start]")
    .first()
    .dblclick();
  await page.locator("textarea").fill("unsaved edit");
  await click("收起大纲");
  await click("章节大纲");
  await page.locator("nav").getByRole("button", { name: "Results" }).click();
  assert.equal(await page.locator("textarea").inputValue(), "unsaved edit");
  await click("取消");
  const raster = path.join(temp, "bitmap");
  fs.mkdirSync(raster);
  fs.copyFileSync(
    path.join(real, "latex/figures/pipeline.png"),
    path.join(raster, "figure.png"),
  );
  fs.writeFileSync(
    path.join(raster, "main.tex"),
    "\\begin{figure}\\includegraphics{figure.png}\\end{figure}",
  );
  await open(server.port, raster);
  const image = page.locator(".media img");
  await image.waitFor();
  const url = await image.getAttribute("src");
  assert(url?.startsWith("blob:"));
  await page.evaluate(() => {
    const release = URL.revokeObjectURL.bind(URL);
    URL.revokeObjectURL = (value: string) => {
      release(value);
      document.documentElement.dataset.released = value;
    };
  });
  await click("返回");
  await page.getByLabel("项目路径").waitFor();
  await page.waitForFunction(
    (src) => document.documentElement.dataset.released === src,
    url,
  );
  console.log("Outline editor retention and Blob revocation OK");
  await page.setViewportSize({ width: 2140, height: 1900 });
  await open(Number(process.env.PORT || 4173), real);
  await page.getByText("只读", { exact: true }).waitFor();
  await click("图表");
  const canvas = page.locator(".en .illustration canvas").first();
  await canvas.waitFor();
  await page.locator(".zh .illustration canvas").first().waitFor();
  await page.locator(".en table").first().waitFor();
  await page.mouse.move(0, 0);
  console.log(
    "Figure 1",
    await canvas.boundingBox(),
    "first table",
    await page.locator(".en table").first().boundingBox(),
  );
  const table = page.locator(".en table").first();
  const bottom = await table.evaluate(
    (el) => el.closest(".row")!.getBoundingClientRect().bottom,
  );
  await page.setViewportSize({ width: 2140, height: Math.ceil(bottom) + 58 });
  assert(
    await table.evaluate(
      (el) =>
        el.getBoundingClientRect().bottom < innerHeight &&
        el.scrollWidth <= el.parentElement!.clientWidth + 1,
    ),
  );
  await page.screenshot({ path: "docs/evidence/m2a-real-paper-figures.png" });
  await canvas.click();
  const hd = page.locator("dialog[open] canvas");
  await hd.waitFor();
  assert(await hd.evaluate((e: HTMLCanvasElement) => e.width > 1800));
  await page.keyboard.press("Escape");
  await hd.waitFor({ state: "detached" });
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await page
    .locator(".en .illustration")
    .first()
    .locator("canvas")
    .waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  console.log("Chrome PDF worker / lightbox / release OK");
  // Exercise only the copied English source with the offline provider.
  const dir = path.join(temp, "paper-copy");
  fs.cpSync(path.join(real, "latex"), path.join(dir, "latex"), {
    recursive: true,
    filter: (f) =>
      fs.lstatSync(f).isDirectory() || /\.(tex|bib|pdf|png)$/.test(f),
  });
  const p = new Project(dir),
    key = () => ({ expectedRevision: p.state.revision, idempotencyKey: uid() });
  await p.command("mirror", { ...key(), directory: "translation" });
  const r = new AgentRunner(p, new FixtureProvider());
  const g = p.state.groups.find((g) =>
    p.state.blocks.some(
      (b) => b.blockId === g.enBlockIds[0] && b.type === "section",
    ),
  )!;
  await r.job({
    ...key(),
    scope: "section",
    group: g.groupId,
    source: "en",
    provider: "fixture",
  });
  for (let i = 0; i < 400 && p.state.jobs![0].status === "active"; i++)
    await sleep(100);
  assert.equal(p.state.jobs![0].status, "done", JSON.stringify(p.state.jobs));
  const ps = p.state.changesets
    .flatMap((c) => c.proposals)
    .filter((p) => !p.translation!.risks.length);
  assert(ps.length);
  const input = {
    section: g.groupId,
    items: ps.map((p) => ({
      id: p.proposalId,
      version: p.translation!.version,
    })),
    decision: "accepted",
  };
  p.tx.faultAfter = 1;
  await assert.rejects(reviewTranslations(p, { ...key(), ...input }), /断电/);
  const q = new Project(dir);
  q.tx.recover(true);
  const reopened = new Project(dir);
  assert.equal(
    reopened.state.changesets
      .flatMap((c) => c.proposals)
      .filter((p) => p.applyStatus === "applied").length,
    ps.length,
  );
  const group = reopened.state.groups.find((x) => x.groupId === g.groupId)!;
  await reopened.command("alignment/confirm-sync", {
    expectedRevision: reopened.state.revision,
    idempotencyKey: uid(),
    mode: "confirm",
    groups: [group.groupId],
  });
  for (const id of [group.enBlockIds[0], group.zhBlockIds[0]]) {
    const b = reopened.state.blocks.find((x) => x.blockId === id)!;
    const f = path.join(dir, b.file);
    fs.writeFileSync(
      f,
      fs
        .readFileSync(f, "utf8")
        .replace(b.raw, b.raw.replace("}", " updated}")),
    );
  }
  await reopened.command("rescan", {
    expectedRevision: reopened.state.revision,
    idempotencyKey: uid(),
  });
  assert.equal(
    reopened.state.groups.find((x) => x.groupId === group.groupId)!
      .contentStatus,
    "both_modified",
  );
  console.log(
    "Real copy, section approval / fault recovery / external conflict OK",
    ps.length,
  );
} finally {
  await browser.close();
  await server.close();
  assert.deepEqual(hashes(), before);
  console.log("Unchanged SHA-256", Object.keys(before).length);
  fs.rmSync(temp, { recursive: true, force: true });
}

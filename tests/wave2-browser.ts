import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { sha } from "../apps/server/src/security";
const root = fs.realpathSync.native(process.env.PAPER_ROOT!);
const hashes = () =>
  fs
    .readdirSync(root, { recursive: true, encoding: "utf8" })
    .sort()
    .flatMap((k) => {
      const f = path.join(root, k);
      return fs.lstatSync(f).isFile()
        ? [k + " " + sha(fs.readFileSync(f))]
        : [];
    });
const before = hashes();
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 1650, height: 1040 },
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (r.url().includes("/api/") && r.url().includes("/assets/"))
      assert(!r.url().includes("?") && r.headers().authorization);
  });
  page.on("console", (m) => {
    if (m.type() === "warning") console.log(m.text().slice(0, 150));
  });
  page.setDefaultTimeout(10000);
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).first().click();
  await page.goto("http://127.0.0.1:4173");
  await page.getByLabel("项目路径").fill(root);
  await click("打开项目");
  const opened = page.waitForResponse((r) =>
    r.url().endsWith("/projects/open"),
  );
  await click("确认打开");
  const data = await (await opened).json();
  assert(data.readOnly);
  await page.locator("nav").waitFor();
  console.log(browser.version(), "readonly", data.readOnly, data.groups.length);
  const origin = "http://127.0.0.1:4173",
    headers = { origin, "x-paper-client": "studio" };
  const token = (
    await (
      await fetch(origin + "/api/session", { method: "POST", headers })
    ).json()
  ).token;
  for (const action of ["build", "runs", "jobs", "build/prepare"]) {
    const res = await fetch(
      origin + "/api/projects/" + data.projectId + "/" + action,
      {
        method: "POST",
        headers: { ...headers, authorization: "Bearer " + token },
        body: "{}",
      },
    );
    assert.equal(res.status, 403);
  }
  console.log("403 on build, runs, jobs, dependency preparation");
  for (const [button, name, file] of [
    ["PDF 终稿", "latex/main.pdf", "m2a-pdf-preview"],
    ["中文版", "latex_zh/main_zh.pdf", "m2a-pdf-zh"],
  ]) {
    const start = performance.now();
    await click(button);
    await page.locator(".proofmeta").filter({ hasText: name }).waitFor();
    await page.locator(".paperwell canvas").waitFor();
    console.log(
      name,
      Math.round(performance.now() - start),
      "ms",
      await page.locator(".proofmeta").innerText(),
    );
    await page.waitForTimeout(350);
    await page.screenshot({ path: "docs/evidence/" + file + ".png" });
    console.log(
      "chapter options",
      await page.locator(".pagebar option").count(),
    );
  }
  await click("下一页");
  await page.waitForFunction(
    () =>
      document.querySelector<HTMLInputElement>(".pagebar input")?.value === "2",
  );
  await click("＋");
  await page.getByText("125%", { exact: false }).first().waitFor();
  const chapters = page.getByLabel("章节定位");
  await chapters.locator("option").nth(1).waitFor({ state: "attached" });
  await chapters.selectOption({ index: 1 });
  await click("关闭终稿");
  await click("角色设置");
  await page.locator(".cap").nth(3).waitFor();
  await page.getByLabel("主笔", { exact: true }).selectOption("codex");
  await page.getByLabel("翻译同步官", { exact: true }).selectOption("codex");
  assert.equal(
    await page.getByLabel("审稿人", { exact: true }).inputValue(),
    "unbound",
  );
  console.log(await page.locator(".routing").innerText());
  await page.waitForTimeout(300);
  await page.screenshot({ path: "docs/evidence/m2a-providers.png" });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  assert.deepEqual(hashes(), before);
  console.log("unchanged", before.length);
}

import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { State } from "@paper/shared";
import { sha } from "../apps/server/src/security";

const root = fs.realpathSync.native(process.env.PAPER_ROOT!);
const evidence = process.env.EVIDENCE_DIR || "docs/evidence";
function hashes() {
  const result: Record<string, string> = {};
  for (const dir of ["latex", "latex_zh"]) {
    for (const name of fs
      .readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" })
      .sort()) {
      if (!/\.(tex|bib)$/i.test(name)) continue;
      result[dir + "/" + name.replaceAll("\\", "/")] = sha(
        fs.readFileSync(path.join(root, dir, name)),
      );
    }
  }
  return result;
}
const before = hashes();
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({
    viewport: { width: 1520, height: 1050 },
  });
  page.setDefaultTimeout(20000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:" + (process.env.PORT || 4173));
  await page.getByLabel("项目路径").fill(root);
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  const response = page.waitForResponse((r) =>
    r.url().endsWith("/projects/open"),
  );
  await click("打开项目");
  await click("确认打开");
  const s: State = await (await response).json();
  console.log(
    s.entries,
    s.diagnostics,
    Object.keys(s.versions).length,
    Object.keys(s.bib).length,
  );
  await page.locator(".en .abstract").waitFor();
  await page.evaluate(() => document.fonts.ready);
  const groupByBlock = new Map(
    s.groups.flatMap((g) =>
      [...g.enBlockIds, ...g.zhBlockIds].map((id) => [id, g.groupId] as const),
    ),
  );
  function labelIndex(lang: string) {
    const labels = new Map<string, string>();
    for (const b of s.blocks.filter((b) => b.lang === lang)) {
      for (const key of new Set([
        b.label,
        ...(b.captions || []).map((c) => c.label),
      ])) {
        if (!key) continue;
        assert(!labels.has(key), "duplicate label " + key);
        labels.set(key, groupByBlock.get(b.blockId)!);
      }
    }
    return labels;
  }
  const en = labelIndex("en"),
    zh = labelIndex("zh");
  const common = [...en.keys()].filter((key) => zh.has(key));
  const aligned = common.filter((key) => en.get(key) === zh.get(key));
  const labels = {
    en: en.size,
    zh: zh.size,
    common: common.length,
    aligned: aligned.length,
  };
  console.log({ labels });
  assert.equal(labels.common, labels.aligned);
  const stats = await page.evaluate(() => {
    const rows = [...document.querySelectorAll(".row:not(.legend)")];
    const pairs = rows.map((row) =>
      [...row.querySelectorAll(":scope > div")].map((d) => ({
        text: d.textContent?.slice(0, 80),
        n: d.childElementCount,
        width: d.getBoundingClientRect().width,
        top: d.getBoundingClientRect().top,
        kind: d.firstElementChild?.getAttribute("data-kind"),
      })),
    );
    const formulas = [...document.querySelectorAll(".math")];
    const bad = formulas.filter((el) =>
      el.querySelector(
        ".katex-error, [mathcolor='#cc0000' i], [style*='rgb(204, 0, 0)']",
      ),
    );
    return {
      rows: pairs.length,
      oneToOne: pairs.filter(([a, b]) => a.n === 1 && b.n === 1).length,
      twoToOne: pairs.filter(([a, b]) => a.n === 2 && b.n === 1).length,
      uneven: pairs.filter(
        ([a, b]) => Math.abs(a.width - b.width) > 1 || a.top !== b.top,
      ).length,
      unpaired: pairs.filter(([a, b]) => !a.kind || !b.kind).length,
      headers: pairs.filter(([a]) => a.kind?.includes("section")),
      firsts: [
        "abstract",
        "figure*",
        "equation",
        "algorithm",
        "proposition",
        "theorem",
        "corollary",
      ].map((k) => pairs.find(([a]) => a.kind === k)),
      formulas: formulas.length,
      bad: bad.map(
        (e) =>
          e.querySelector("annotation")?.textContent ||
          e.textContent?.slice(0, 60),
      ),
      katexErrors: document.querySelectorAll(".katex-error").length,
      cards: document.querySelectorAll(".caption").length,
      overflow: document.documentElement.scrollWidth - innerWidth,
      unresolved: [...document.querySelectorAll(".reference")].filter((e) =>
        e.textContent?.includes("未找到"),
      ).length,
      wide: [...document.querySelectorAll(".display-math")].filter(
        (e) => e.scrollWidth > e.clientWidth + 2,
      ).length,
    };
  });
  console.log({
    ...stats,
    headers: stats.headers.length,
    firsts: stats.firsts.map((a) => a?.map((b) => b.text?.slice(0, 34))),
  });
  for (const lang of ["en", "zh"]) {
    assert.equal(
      await page
        .locator("." + lang + " span")
        .filter({ hasText: /^1$/ })
        .evaluateAll(
          (els) =>
            els.find((e) => e.getAttribute("title") === "\\ref{fig:flow}")
              ?.textContent,
        ),
      "1",
    );
  }
  const figure = page.locator('.en [data-kind="figure*"] details').first();
  await figure.locator("summary").click();
  assert(await figure.locator("pre").isVisible());
  assert(
    (await figure.locator("pre").innerText()).includes("\\includegraphics"),
  );
  await figure.locator("summary").click();
  const capsule = page
    .locator('.en [data-keys="deft,nlprompt,fang,tango,dkaf"]')
    .first();
  await capsule.hover();
  assert.equal(await capsule.locator(".reference:visible").count(), 5);
  await page.mouse.move(0, 0);
  await page.evaluate(() => scrollTo(0, 0));
  const bottom = await page
    .locator(".en .equation")
    .nth(1)
    .evaluate(
      (e) =>
        e.closest(".row")!.getBoundingClientRect().bottom +
        window.scrollY +
        document.querySelector("footer")!.getBoundingClientRect().height,
    );
  await page.setViewportSize({ width: 1520, height: Math.ceil(bottom) });
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await click("切换主题");
    await page.locator("html." + theme).waitFor();
    await page.screenshot({
      path: path.join(evidence, "real-paper-" + theme + ".png"),
    });
  }
  assert.equal(stats.uneven, 0);
  assert.equal(stats.overflow, 0);
  assert.equal(stats.unpaired, 0);
  assert.deepEqual(errors, []);
  assert.equal(stats.katexErrors, 0);
  assert.deepEqual(stats.bad, []);
  assert.equal(stats.unresolved, 0);
  assert.deepEqual(s.diagnostics, []);
  for (const [en, zh] of [
    ["Introduction", "引言"],
    ["Related Work", "相关工作"],
    ["Learning from Local Comparisons", "从局部比较中学习"],
    ["Experiments", "实验"],
  ]) {
    assert(
      stats.headers.some(
        ([a, b]) => a.text?.trim() === en && b.text?.trim() === zh,
      ),
    );
  }
  for (const pair of stats.firsts) {
    assert(pair);
    assert.equal(pair[0].kind, pair[1].kind);
  }
  fs.writeFileSync(
    path.join(evidence, "real-paper-checks.json"),
    JSON.stringify(
      {
        labels,
        entries: s.entries,
        versions: s.versions,
        diagnostics: s.diagnostics,
        bib: Object.keys(s.bib).length,
        blocks: ["en", "zh"].map(
          (lang) => s.blocks.filter((b) => b.lang === lang).length,
        ),
        ...stats,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
  const after = hashes();
  assert.deepEqual(after, before);
  console.log("Unchanged SHA-256:", Object.keys(after).length);
  fs.writeFileSync(
    path.join(evidence, "real-paper-sha256.json"),
    JSON.stringify({ before, after }, null, 2),
  );
}

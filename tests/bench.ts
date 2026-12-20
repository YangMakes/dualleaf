import { FixtureProvider } from "./fixture-provider";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright-core";
import { serve } from "../apps/server/src/http";
import { Project } from "../apps/server/src/project";
import { AgentRunner } from "../apps/server/src/runner";
import { uid } from "../apps/server/src/security";

const root = fs.realpathSync.native(
  fs.mkdtempSync(path.join(os.tmpdir(), "paper-load-")),
);
const key = (p: Project) => ({
  expectedRevision: p.state.revision,
  idempotencyKey: uid(),
});
function sample(count: number) {
  const dir = path.join(root, "paper-" + count);
  fs.mkdirSync(dir);
  fs.writeFileSync(
    path.join(dir, "main.tex"),
    Array.from(
      { length: count },
      (_, i) =>
        "We evaluate model " +
        i +
        " across several data sets and record the results.",
    ).join("\n\n"),
  );
  return dir;
}
function size(dir: string) {
  const privateDir = path.join(dir, ".paper-workbench");
  return fs
    .readdirSync(privateDir, { recursive: true, encoding: "utf8" })
    .reduce((n, k) => {
      const st = fs.statSync(path.join(privateDir, k));
      return n + (st.isFile() ? st.size : 0);
    }, 0);
}
const now = () => performance.now();
try {
  const p = new Project(sample(20));
  const start = size(p.root),
    t = now();
  for (let i = 0; i < 500; i++) {
    const b = p.state.blocks[i % 20];
    await p.command("blocks/" + b.blockId + "/edit", {
      ...key(p),
      expectedSourceHash: b.hash,
      span: 0,
      text:
        "We evaluate model " +
        (i % 20) +
        " across several data sets and record the results in revision " +
        i +
        ".",
    });
  }
  console.log({
    edits: 500,
    ms: Math.round(now() - t),
    growthBytes: size(p.root) - start,
  });
  const q = new Project(sample(300));
  await q.command("mirror", key(q));
  const baseline = size(q.root),
    begin = now();
  await new AgentRunner(q, new FixtureProvider()).job({
    ...key(q),
    scope: "all",
    source: "en",
    provider: "fixture",
  });
  while (q.state.jobs![0].status === "active") {
    assert(now() - begin < 300000);
    await wait(100);
  }
  assert.equal(q.state.jobs![0].status, "done");
  const proposals = q.state.changesets.flatMap((c) => c.proposals);
  assert.equal(proposals.length, 300);
  assert(proposals.every((p) => p.decision === "pending"));
  console.log({
    translations: 300,
    proposals: proposals.length,
    batches: q.state.jobs![0].batches.length,
    ms: Math.round(now() - begin),
    growthBytes: size(q.root) - baseline,
  });
  const dir = sample(1000);
  const big = new Project(dir);
  await big.command("mirror", key(big));
  const load = now();
  assert.equal(new Project(dir).state.groups.length, 1000);
  console.log({
    groups: 1000,
    reopenMs: Math.round(now() - load),
    privateBytes: size(dir),
  });
  const server = await serve(0, root);
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 960 },
    });
    await page.goto("http://127.0.0.1:" + server.port);
    await page.getByLabel("项目路径").fill(dir);
    await page.getByRole("button", { name: "打开项目", exact: true }).click();
    const click = now();
    await page.getByRole("button", { name: "确认打开" }).click();
    await page.locator("article .row:not(.legend)").last().waitFor();
    const visibleMs = Math.round(now() - click);
    const scroll = await page.evaluate(async () => {
      const rows = document.querySelectorAll("article .row:not(.legend)");
      let previous = performance.now(),
        heap = 0;
      const frames: number[] = [];
      for (let i = 0; i <= 100; i++) {
        rows[Math.floor(((rows.length - 1) * i) / 100)].scrollIntoView();
        await new Promise(requestAnimationFrame);
        const time = performance.now();
        frames.push(time - previous);
        previous = time;
        heap = Math.max(
          heap,
          (performance as Performance & { memory: { usedJSHeapSize: number } })
            .memory.usedJSHeapSize,
        );
      }
      return {
        rows: rows.length,
        scrollMs: Math.round(frames.reduce((a, b) => a + b)),
        frameP95: Math.round(frames.sort((a, b) => a - b)[95]),
        sampledHeapBytes: heap,
      };
    });
    assert.equal(scroll.rows, 1000);
    console.log({
      visibleMs,
      ...scroll,
      nodePeakKiB: process.resourceUsage().maxRSS,
      chrome: browser.version(),
    });
  } finally {
    await browser.close();
    await server.close();
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

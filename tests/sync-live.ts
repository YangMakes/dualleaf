// Explicit smoke test, entirely synthetic title and credentials inherited by Codex.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Project } from "../apps/server/src/project";
import { Settings } from "../apps/server/src/direct";
import { AgentRunner } from "../apps/server/src/runner";
import { Providers } from "../apps/server/src/providers";
import { uid } from "../apps/server/src/security";
import { reviewTranslations } from "../apps/server/src/translation";

const root = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "synthetic-title-")),
);
const doc = (s: string) =>
  "\\documentclass{article}\n\\begin{document}\n\\title{" +
  s +
  "}\n\\end{document}\n";
const src = doc("A Short Guide to\\\\Blue Garden Birds");
const file = path.join(root, "main.tex");
fs.mkdirSync(path.join(root, "zh"));
fs.writeFileSync(file, src);
fs.writeFileSync(path.join(root, "zh/main.tex"), doc("蓝色花园鸟类简短指南"));
const p = new Project(root);
const pr = new Providers(
  p.state.projectId,
  new Settings(() => 4173, undefined, root, "trusted"),
  p,
);
const runner = new AgentRunner(p, pr);
try {
  const key = () => ({
    expectedRevision: p.state.revision,
    idempotencyKey: uid(),
  });
  const b = p.state.blocks.find((b) => b.type === "title" && b.lang === "zh")!;
  const group = p.state.groups.find((g) =>
    g.zhBlockIds.includes(b.blockId),
  )!.groupId;
  await p.command("blocks/" + b.blockId + "/edit", {
    ...key(),
    expectedSourceHash: b.hash,
    spans: [
      {
        span: b.nodes.findIndex((n) => n.kind === "text"),
        text: "花园鸟类简短指南",
      },
    ],
  });
  const binding = pr.catalog
    .directory()
    .find((v) => v.name === "codex" && v.ready)?.binding;
  assert(binding);
  await runner.job({
    ...key(),
    provider: "codex",
    binding,
    selection: { modelId: "gpt-6.3-astra", reasoningEffort: "low" },
    remoteConsent: true,
    scope: "group",
    source: "zh",
    group,
  });
  const timeout = AbortSignal.timeout(185000);
  while (p.state.jobs![0].status === "active") {
    timeout.throwIfAborted();
    await new Promise((r) => setTimeout(r, 200));
  }
  const job = p.state.jobs![0];
  assert.equal(job.status, "done", job.batches[0].error);
  const c = p.state.changesets.at(-1)!.proposals[0];
  console.log(job.selection, c.sourcePatch, c.decision);
  assert.equal(c.decision, "pending");
  assert.equal(fs.readFileSync(file, "utf8"), src);
  assert.equal(c.sourcePatch, "\\title{A Short Guide to\\\\Garden Birds}");
  await reviewTranslations(p, {
    ...key(),
    section: c.translation!.lock.section,
    items: [{ id: c.proposalId, version: c.translation!.version }],
    single: true,
    decision: "accepted",
    confirmSync: true,
  });
  assert.equal(fs.readFileSync(file, "utf8"), src.replace("Blue ", ""));
  assert.equal(
    p.state.groups.find((g) => g.groupId === group)?.contentStatus,
    "unchanged",
  );
  console.log("Synthetic title: only Blue removed. Confirmed and synced.");
} finally {
  runner.pause();
  runner.abort();
  fs.rmSync(root, { recursive: true, force: true });
}

// Manual smoke test. Only synthetic prose, no access to user-supplied paper paths.
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { Project } from "../apps/server/src/project";
import { Settings } from "../apps/server/src/direct";
import { AgentCatalog } from "../apps/server/src/catalog";
import { Conversation } from "../apps/server/src/conversation";
import { AgentRunner } from "../apps/server/src/runner";
import { Providers } from "../apps/server/src/providers";
import { uid } from "../apps/server/src/security";

const home = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "m6-chat-")),
);
try {
  const file = path.join(home, "main.tex");
  const src =
    "\\documentclass{article}\n\\begin{document}\nThe AffineToy experiment was conducted by us.\n\\end{document}\n";
  const en = "The linear regression model minimizes the mean absolute error.";
  const zh = "线性回归模型最小化平均绝对误差。";
  const parallel = path.join(home, "zh/main.tex");
  fs.mkdirSync(path.dirname(parallel));
  const body = src.replace(
    "\n\\end{document}",
    "\n\n" + en + "\n\\end{document}",
  );
  fs.writeFileSync(file, body);
  fs.writeFileSync(
    parallel,
    body
      .replace(en, zh)
      .replace(
        "The AffineToy experiment was conducted by us.",
        "我们进行了 AffineToy 实验。",
      ),
  );
  const p = new Project(home),
    settings = new Settings(() => 4173, undefined, home, "trusted");
  const catalog = new AgentCatalog(settings, p),
    chat = new Conversation(p, catalog);
  const { blockId, hash } = p.state.blocks.find(
    (b) => b.lang === "en" && b.type === "paragraph",
  )!;
  const binding = catalog
    .directory()
    .find((v) => v.name === "codex" && v.ready)?.binding;
  assert(binding);
  const session = {
    provider: "codex",
    binding,
    conversation: uid(),
    remoteConsent: true,
    role: "writer",
  };
  const send = (message: string, refs: { blockId: string; hash: string }[]) =>
    chat.send({
      ...session,
      refs,
      message,
      expectedRevision: p.state.revision,
      idempotencyKey: uid(),
    });
  await send("请将本段改为主动语态，保留实验名称。请给出一个文字修改提案。", [
    { blockId, hash },
  ]);
  assert.equal(p.state.changesets[0]?.proposals[0]?.decision, "pending");
  assert.match(p.state.changesets[0].proposals[0].sourcePatch, /AffineToy/);
  const v = await send("请只回答上轮引用中的实验名称。", []);
  assert.match(v.chat![1].answer, /AffineToy/i);
  assert.equal(fs.readFileSync(file, "utf8"), body);
  console.log(
    "Codex",
    v.chat![1].model,
    "turns",
    v.chat!.length,
    "thread IDs",
    v.chat!.filter((t) => !!t.thread).length,
    "pending, original unchanged",
  );
  const key = () => ({
    expectedRevision: p.state.revision,
    idempotencyKey: uid(),
  });
  await chat.send({
    ...session,
    ...key(),
    message: "请提取模型和指标的双语学术术语",
    refs: [],
    terms: true,
  });
  const pairs = p.state.termCandidates!.filter((t) => t.origin === "AI");
  console.log("Codex term candidates", pairs.length);
  assert(pairs.some((t) => /regression|mean absolute error/i.test(t.en)));
  const b = p.state.blocks.find((b) => b.raw === zh)!;
  const group = p.state.groups.find((g) => g.zhBlockIds.includes(b.blockId))!;
  await p.command("blocks/" + b.blockId + "/edit", {
    ...key(),
    expectedSourceHash: b.hash,
    spans: [{ span: 0, text: "线性回归模型在测试集上报告平均绝对误差。" }],
  });
  const runner = new AgentRunner(
    p,
    new Providers(p.state.projectId, settings, p),
  );
  try {
    await runner.job({
      ...key(),
      provider: "codex",
      binding,
      remoteConsent: true,
      scope: "group",
      source: "zh",
      group: group.groupId,
    });
    const timeout = AbortSignal.timeout(185000);
    while (p.state.jobs?.[0]?.status === "active") {
      timeout.throwIfAborted();
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert.equal(p.state.jobs?.[0]?.status, "done");
    const candidate = p.state.changesets.at(-1)!.proposals[0];
    assert.equal(candidate.translation?.lock.groupId, group.groupId);
    assert.equal(candidate.decision, "pending");
    assert.match(candidate.sourcePatch, /test/i);
    assert.equal(fs.readFileSync(file, "utf8"), body);
    console.log("Codex zh to en pending, English unchanged");
  } finally {
    runner.pause();
    runner.abort();
  }
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}

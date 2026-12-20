// Opt-in, staged acceptance. Only the shipped, hash-pinned teaching example.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { createInterface } from "node:readline/promises";
import { chapters } from "@paper/shared";
import { Project } from "../apps/server/src/project";
import { uid, sha } from "../apps/server/src/security";
import { ResearchStudio } from "../apps/server/src/research";
import { AgentCatalog } from "../apps/server/src/catalog";
import { Settings } from "../apps/server/src/direct";
import { BuildRunner } from "../apps/server/src/build";
import { createPaper } from "../apps/server/src/create";
import { chapterPatch } from "../apps/server/src/manuscript";
const dir = fs.realpathSync("examples/research-sample");
function verify() {
  const files = fs.readdirSync(dir).sort();
  const manifest =
    files
      .map((name) => sha(fs.readFileSync(path.join(dir, name))) + "  " + name)
      .join("\n") + "\n";
  assert.equal(
    manifest,
    fs.readFileSync("tests/fixtures/m5/sample.sha256", "utf8"),
  );
}
verify();
assert(process.stdin.isTTY, "Requires interactive confirmation");
const parent = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "AffineToy-")),
);
const p = new Project(
  createPaper(parent, { parent, name: "AffineToy", template: "blank" }),
);
const studio = new ResearchStudio(
  p,
  new AgentCatalog(new Settings(() => 4173)),
);
const cli = createInterface({ input: process.stdin, output: process.stdout });
async function approval(message: string) {
  assert.equal(
    await cli.question(message + "  输入 YES 确认，其他输入停止。 "),
    "YES",
  );
}
const key = () => ({
  expectedRevision: p.state.revision,
  idempotencyKey: uid(),
});
async function invoke(request: object) {
  verify();
  const preview = await studio.preview(request);
  console.log(preview.manifest, preview.content);
  await approval("授权传送以上数据？");
  await studio.execute({
    ...key(),
    request,
    ticket: preview.ticket,
    confirm: true,
  });
}
try {
  console.log("Test project", p.root);
  await approval("授权只读访问 " + dir + "？");
  p.materials.grant({ ticket: p.materials.offer(dir).ticket, confirm: true });
  for (const role of ["analyst", "writer", "reviewer"])
    await studio.command("bindings", { ...key(), role, connectionId: "codex" });
  await invoke({ task: "blueprint", ids: studio.index().map((f) => f.id) });
  const r = p.state.research!;
  console.log(r.blueprint, r.evidence);
  await approval("确认上述蓝图和全部证据？");
  await studio.command("research/confirm", {
    ...key(),
    ids: r.evidence.map((e) => e.id),
    confirm: true,
  });
  const before = { ...p.state.versions };
  for (const chapter of chapters) {
    await invoke({ task: "chapter", chapter });
    assert.deepEqual(p.state.versions, before);
  }
  for (const a of [...p.state.research!.plans].reverse()) {
    const plan = p.state.research!.plans.find((x) => x.chapter === a.chapter)!;
    const { files } = chapterPatch(p.root, p.state, plan, studio.index());
    console.log(
      plan.risks,
      Object.values(files)
        .map((b) => b.toString())
        .join("\n"),
    );
    await approval("确认按上述内容采纳 " + plan.chapter + "？");
    await studio.command("research/decide", {
      ...key(),
      decision: "accepted",
      confirm: true,
      runId: plan.audit.runId,
    });
  }
  verify();
  const build = new BuildRunner(p);
  for (const lang of ["en", "zh"] as const) {
    const view = await build.run(lang);
    assert.equal(view.status, "当前版本");
    fs.writeFileSync(
      parent + "/" + lang + ".pdf",
      p.assets.get(view.assetId!).bytes,
      { flag: "wx" },
    );
  }
  await invoke({ task: "audit" });
  console.log(p.state.research!.reviews);
} finally {
  cli.close();
}

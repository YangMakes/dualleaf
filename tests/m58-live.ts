// Explicit opt-in only. No project path input, no user manuscript, no automatic adoption.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Project } from "../apps/server/src/project";
import { Settings } from "../apps/server/src/direct";
import { AgentCatalog } from "../apps/server/src/catalog";
import { ResearchStudio } from "../apps/server/src/research";
import { createPaper } from "../apps/server/src/create";
import { uid, sha } from "../apps/server/src/security";
const source = fs.realpathSync("examples/research-sample");
function verify(dir: string) {
  const files = fs.readdirSync(dir).sort();
  assert(files.every((f) => fs.lstatSync(path.join(dir, f)).isFile()));
  assert.equal(
    files
      .map((name) => sha(fs.readFileSync(path.join(dir, name))) + "  " + name)
      .join("\n") + "\n",
    fs.readFileSync("tests/fixtures/m5/sample.sha256", "utf8"),
  );
}
verify(source);
const parent = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "local-test-")),
);
const dir = path.join(parent, "research-sample");
fs.cpSync(source, dir, { recursive: true });
console.log(parent);
const settings = new Settings(() => 4173, undefined, parent, "trusted");
if (process.env.PAPER_READONLY_ROOT)
  settings.protectedRoots.add(fs.realpathSync(process.env.PAPER_READONLY_ROOT));
const catalog = new AgentCatalog(settings);
console.log(
  catalog
    .directory()
    .filter((x) => x.trusted)
    .map((x) => x.name),
);
for (const id of process.argv.slice(2)) {
  assert(
    ["codex", "opencode", "agy", "zcode", "gemini", "claude"].includes(id),
  );
  verify(dir);
  const p = new Project(
    createPaper(parent, { parent, name: id, template: "blank" }),
  );
  const studio = new ResearchStudio(p, catalog);
  const key = () => ({
    expectedRevision: p.state.revision,
    idempotencyKey: uid(),
  });
  p.materials.grant({ ticket: p.materials.offer(dir).ticket, confirm: true });
  for (const [role, connectionId] of Object.entries({
    analyst: id,
    writer: id,
    reviewer: "agy",
    translator: "opencode",
  }))
    await studio.command("bindings", { ...key(), role, connectionId });
  const before = structuredClone(p.state.versions);
  async function invoke(request: object) {
    const v = await studio.preview(request);
    assert.equal(v.manifest.connection, id);
    await studio.execute({
      ...key(),
      request,
      ticket: v.ticket,
      confirm: true,
      remember: true,
    });
  }
  try {
    await invoke({ task: "blueprint", reading: "direct" });
    const r = p.state.research!;
    const values = r.evidence
      .map((e) => e.fact?.value)
      .filter((x) => x !== undefined);
    console.log(
      id,
      r.reading,
      r.blueprint?.question,
      r.evidence.map((e) => e.relative + " " + e.start + "–" + e.end),
      values,
    );
    assert.deepEqual(values.sort(), [0.0625, 0.25]);
    if (id === "codex") {
      const metrics = r.evidence.filter(
        (x) =>
          x.relative === "summary.jsonl" &&
          x.fact?.dataset === "AffineToy" &&
          x.fact.metric === "MAE",
      );
      assert.equal(metrics.length, 2);
      await studio.command("research/confirm", {
        ...key(),
        ids: metrics.map((e) => e.id),
        confirm: true,
      });
      await invoke({ task: "chapter", reading: "direct", chapter: "Results" });
      console.log(
        p.state.research?.plans.at(-1)?.decision,
        p.state.research?.plans.at(-1)?.blocks,
      );
    }
  } catch (e) {
    console.error(id, String(e));
    process.exitCode = 1;
  }
  assert.deepEqual(p.state.versions, before);
  verify(dir);
  verify(source);
}

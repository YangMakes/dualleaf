import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { Project } from "../apps/server/src/project";
import { decide } from "../apps/server/src/runner";
import { uid, read } from "../apps/server/src/security";
const source = fs.realpathSync.native(process.env.PAPER_ROOT!);
const root = fs.realpathSync.native(
  fs.mkdtempSync(path.join(os.tmpdir(), "paper-b-copy-")),
);
try {
  fs.cpSync(source, root, {
    recursive: true,
    filter: (f) =>
      !f.includes(".paper-workbench") && !fs.lstatSync(f).isSymbolicLink(),
  });
  const p = new Project(root);
  const input = () => ({
    expectedRevision: p.state.revision,
    idempotencyKey: uid(),
  });
  const group = p.state.groups.find(
    (g) =>
      g.enBlockIds.length === 1 &&
      g.zhBlockIds.length === 1 &&
      [g.enBlockIds[0], g.zhBlockIds[0]].every((id) => {
        const b = p.state.blocks.find((b) => b.blockId === id)!;
        return (
          b.type === "section" &&
          (b.lang === "en"
            ? b.file !== "latex/main.tex"
            : b.file === "latex_zh/main_zh.tex")
        );
      }),
  );
  assert(group);
  const en = group.enBlockIds[0],
    zh = group.zhBlockIds[0];
  const files = [en, zh].map(
    (k) => p.state.blocks.find((b) => b.blockId === k)!.file,
  );
  console.log("targets", files);
  const before = files.map((f) => read(root, f));
  await p.command("insert_block", {
    ...input(),
    en,
    zh,
    paragraphs: ["X", "Y", "Z"].map((k) => ({
      en: "Draft " + k,
      zh: "草稿 " + k,
    })),
  });
  assert.deepEqual(
    files.map((f) => read(root, f)),
    before,
  );
  const c = p.state.changesets[0];
  for (const i of [2, 0, 1])
    await decide(p, c.runId, c.proposals[i].proposalId, {
      ...input(),
      decision: "accepted",
      confirmSync: true,
    });
  const again = new Project(root);
  for (const [i, f] of files.entries()) {
    const added = again.state.blocks.filter(
      (b) => b.file === f && /^(Draft|草稿) [XYZ]$/.test(b.raw),
    );
    assert.deepEqual(
      added.map((x) => x.raw.at(-1)),
      ["X", "Y", "Z"],
    );
    assert(read(root, f)!.length > before[i]!.length);
  }
  assert.equal(again.state.groups.filter((g) => g.syncBaseline).length, 3);
  console.log(
    "unchanged before acceptance / ZXY to XYZ / 3 synced groups after reopen",
  );
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

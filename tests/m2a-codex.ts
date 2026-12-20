import { Project } from "../apps/server/src/project";
import { CodexProvider } from "../apps/server/src/codex";
import { AgentRunner } from "../apps/server/src/runner";
import { reviewTranslations } from "../apps/server/src/translation";
import { uid } from "../apps/server/src/security";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
const dir = fs.realpathSync.native(
  fs.mkdtempSync(path.join(os.tmpdir(), "m2a-cli-")),
);
try {
  const raw =
    "\\section{Methods}\nWe measure accuracy.\n\nWe use \\textbf{features} with $x$ and \\cite{demo}.";
  fs.writeFileSync(path.join(dir, "main.tex"), raw);
  const p = new Project(dir);
  const key = () => ({
    expectedRevision: p.state.revision,
    idempotencyKey: uid(),
  });
  await p.command("mirror", key());
  p.bus.on("event", (e) => {
    if (["SessionBound", "RunFailed", "RunCompleted"].includes(e.type))
      console.log(e.type, e.message);
  });
  const r = new AgentRunner(p, new CodexProvider(p.state.projectId));
  for (const scope of ["group", "section"]) {
    await r.job({
      ...key(),
      scope,
      provider: "codex",
      remoteConsent: true,
      source: "en",
      group: p.state.groups[1].groupId,
    });
    const job = () => p.state.jobs!.at(-1)!;
    while (job().status === "active") await sleep(400);
    assert.equal(job().status, "done", JSON.stringify(job()));
    const ps = p.state.changesets.at(-1)!.proposals;
    assert(ps.every((x) => /\p{Script=Han}/u.test(x.sourcePatch)));
    assert.equal(fs.readFileSync(path.join(dir, "main.tex"), "utf8"), raw);
    console.log(
      scope,
      ps.map((x) => x.sourcePatch),
    );
    await reviewTranslations(p, {
      ...key(),
      section: ps[0].translation!.lock.section,
      items: ps.map((x) => ({
        id: x.proposalId,
        version: x.translation!.version,
      })),
      single: scope === "group",
      decision: "accepted",
    });
  }
  assert.equal(
    p.state.groups.filter((g) => g.translationState === "accepted").length,
    3,
  );
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

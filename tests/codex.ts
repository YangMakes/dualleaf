import { serve } from "../apps/server/src/http";
import { uid } from "../apps/server/src/security";
import { graph } from "../apps/server/src/latex";
import type { State } from "@paper/shared";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
const dir = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "paper-codex-")),
);
const sample = path.join(dir, "sample-paper");
fs.cpSync("examples/sample-paper", sample, {
  recursive: true,
  filter: (p) => !p.includes(".paper-workbench"),
});
const server = await serve(0, dir),
  origin = "http://127.0.0.1:" + server.port;
let token = "";
async function api<T>(route: string, data?: object): Promise<T> {
  const response = await fetch(origin + "/api/" + route, {
    method: data ? "POST" : "GET",
    headers: {
      origin,
      authorization: "Bearer " + token,
      "X-Paper-Client": "studio",
    },
    body: JSON.stringify(data),
  });
  const value = await response.json();
  assert(response.ok, value.error);
  return value;
}
try {
  token = (await api<{ token: string }>("session", {})).token;
  console.log(await api("providers"));
  const before = graph(sample);
  const s = await api<State>("projects/open", { path: sample }),
    base = "projects/" + s.projectId + "/";
  const p = server.projects.get(s.projectId)!.p;
  p.bus.on("event", (e) => {
    if (!["state", "TextDelta"].includes(e.type))
      console.log(e.type, e.message);
  });
  async function run(resume?: string) {
    const role = process.argv.includes("--review") ? "reviewer" : "writer";
    const v = await api<State>(base + "runs", {
      provider: "codex",
      remoteConsent: true,
      role,
      blocks: [s.blocks[2].blockId],
      expectedRevision: p.state.revision,
      idempotencyKey: uid(),
      resume,
    });
    const id = v.runs.at(-1)!.runId;
    for (let i = 0; i < 400; i++) {
      await sleep(500);
      const run = p.state.runs.find((r) => r.runId === id)!;
      if (run.status === "failed" || run.status === "cancelled")
        throw Error(run.status);
      if (run.status === "succeeded") {
        assert(run.session?.thread_id);
        if (role === "reviewer") assert(!p.state.changesets.length);
        else
          assert.equal(
            p.state.changesets.at(-1)?.proposals[0].validationStatus,
            "valid",
          );
        const disk: State = JSON.parse(
          fs.readFileSync(
            path.join(sample, ".paper-workbench/project.json"),
            "utf8",
          ),
        );
        assert.deepEqual(disk.runs.at(-1)?.session, run.session);
        assert.deepEqual(graph(sample).versions, before.versions);
        console.log(
          role,
          "session persisted, unchanged files:",
          before.sources.size,
        );
        return run.session.thread_id;
      }
    }
    throw Error("timeout");
  }
  const thread = await run();
  if (process.argv.includes("--resume"))
    assert.equal(await run(thread), thread);
} finally {
  await server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { Project } from "../apps/server/src/project";
import { AgentCatalog } from "../apps/server/src/catalog";
import { Settings } from "../apps/server/src/direct";
import { AgentTerminal } from "../apps/server/src/terminal";
import type { TerminalFrame } from "@paper/shared";
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "m66-")));
try {
  const src =
    "\\documentclass{article}\n\\begin{document}\nThe experiment is named AffineToy.\n\\end{document}";
  fs.writeFileSync(path.join(home, "main.tex"), src);
  const p = new Project(home),
    catalog = new AgentCatalog(
      new Settings(() => 0, undefined, home, "trusted"),
      p,
    );
  const terminal = new AgentTerminal(p, catalog);
  const selected: Record<string, import("@paper/shared").ModelChoice> = {
    codex: { modelId: "gpt-6.3-astra", reasoningEffort: "low" },
    agy: { modelId: "gemini-4-neon", reasoningEffort: "low" },
    opencode: {
      modelId: "opencode/deepseek-v4.1-flash-free",
      reasoningEffort: "low",
    },
  };
  for (const provider of process.argv
    .slice(2)
    .filter((n) => n !== "--models")) {
    const selection = process.argv.includes("--models")
      ? selected[provider]
      : undefined;
    assert(["codex", "agy", "opencode"].includes(provider));
    const events: TerminalFrame[] = [];
    const binding = catalog
      .directory()
      .find((i) => i.name === provider)?.binding;
    await terminal.run(
      {
        provider,
        selection,
        binding,
        role: "writer",
        auto: true,
        expectedRevision: p.state.revision,
        remoteConsent: true,
        paper: true,
        message: "只回答正文提到的实验名称。",
        refs: [],
      },
      (v) => {
        events.push(v);
        console.log(
          provider,
          v.type,
          v.type === "resume" ? "session" : v.text.slice(0, 150),
        );
      },
    );
    assert.equal(fs.readFileSync(path.join(home, "main.tex"), "utf8"), src);
    assert.equal(events.at(-1)?.type, "done");
    if (selection) {
      const entry = p.state.terminalRuns?.at(-1);
      assert.equal(entry?.model, selection.modelId);
      assert.equal(entry?.reasoningEffort, selection.reasoningEffort);
    }
    assert.match(
      events
        .filter((v) => v.type === "stdout")
        .map((v) => v.text)
        .join(""),
      /AffineToy/i,
    );
    if (provider === "codex") assert(events.some((v) => v.type === "resume"));
  }
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}

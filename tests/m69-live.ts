// Opt-in native smoke. Only a synthetic, disposable workspace is sent.
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { Project } from "../apps/server/src/project";
import { Settings } from "../apps/server/src/direct";
import { AgentCatalog } from "../apps/server/src/catalog";
import { Conversation } from "../apps/server/src/conversation";
import { uid } from "../apps/server/src/security";
const temp = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), "ps-live-")),
);
try {
  const directory = path.join(temp, "合成实验"),
    root = path.join(directory, "docs/paper");
  fs.mkdirSync(root, { recursive: true });
  const tex =
    "\\documentclass{article}\n\\begin{document}\nToy experiment.\n\\end{document}";
  fs.writeFileSync(path.join(root, "main.tex"), tex);
  const nonce = uid();
  fs.writeFileSync(path.join(directory, "experiment.txt"), nonce);
  const p = new Project(root);
  const catalog = new AgentCatalog(
    new Settings(() => 4173, undefined, temp, "trusted"),
    p,
  );
  const chat = new Conversation(p, catalog);
  const provider = process.argv[2] ?? "codex",
    binding = catalog
      .directory()
      .find((x) => x.name === provider && x.ready)?.binding;
  assert(binding);
  const conversation = uid();
  async function send(message: string) {
    const s = await chat.send({
      conversation,
      role: "writer",
      provider,
      binding,
      selection:
        provider === "codex"
          ? { modelId: "gpt-6.3-astra", reasoningEffort: "low" }
          : undefined,
      refs: [],
      directory,
      remoteConsent: true,
      message,
      expectedRevision: p.state.revision,
      idempotencyKey: uid(),
    });
    const turn = s.chat!.at(-1)!;
    console.log(
      provider,
      turn.model,
      turn.reasoningEffort,
      turn.native,
      turn.answer.includes(nonce),
      !!turn.thread,
    );
    assert(
      turn.native && turn.answer.includes(nonce),
      turn.answer.slice(0, 160),
    );
    return turn;
  }
  const a = await send(
    "请自己读取" +
      directory +
      " 中的 experiment.txt，只回复这个文件中的原始字符串。",
  );
  const b = await send("不要调用工具，请直接重复上一轮读到的字符串。");
  assert(a.thread && a.thread === b.thread);
  assert.equal(fs.readFileSync(path.join(root, "main.tex"), "utf8"), tex);
  console.log("Native read, resume, manuscript integrity OK");
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}

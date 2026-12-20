import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, it, expect, vi } from "vitest";
import { pastedDirectory, type Task } from "@paper/shared";
import { Project } from "../apps/server/src/project";
import { Settings } from "../apps/server/src/direct";
import { AgentCatalog } from "../apps/server/src/catalog";
import { Conversation } from "../apps/server/src/conversation";
import { Materials } from "../apps/server/src/materials";
import { sha, uid } from "../apps/server/src/security";
import { nativeLaunch } from "../apps/server/src/nativeChat";
import { decode, type Command } from "../apps/server/src/local";
import * as proc from "../apps/server/src/process";

const homes: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const h of homes.splice(0))
    fs.rmSync(h, { recursive: true, force: true });
});
const command = (id: string): Command => ({
  bin: "fixture",
  args: [],
  id,
  address: "fixture",
  identity: sha(id),
  protocol: "cli",
});
function fixture() {
  const dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "studio-native-")),
  );
  homes.push(dir);
  const root = path.join(dir, "docs/paper");
  fs.mkdirSync(root, { recursive: true });
  const tex =
    "\\documentclass{article}\n\\begin{document}\nSample.\n\\end{document}";
  fs.writeFileSync(path.join(root, "main.tex"), tex);
  const p = new Project(root),
    cat = new AgentCatalog(new Settings(() => 0, undefined, dir, "trusted"), p),
    chat = new Conversation(p, cat);
  const conversation = uid(),
    message = "你自己读取" + dir;
  vi.spyOn(cat, "command").mockImplementation(command);
  const send = (data: object = {}) =>
    chat.send({
      provider: "codex",
      binding: sha("codex"),
      directory: dir,
      conversation,
      role: "writer",
      message,
      refs: [],
      remoteConsent: true,
      ...data,
      idempotencyKey: uid(),
      expectedRevision: p.state.revision,
    });
  const run = vi
    .spyOn(proc, "execute")
    .mockResolvedValue({
      code: 0,
      err: "",
      out: [
        { type: "thread.started", thread_id: "thread-01" },
        {
          type: "item.completed",
          item: { type: "command_execution", text: "ignore me" },
        },
        {
          type: "item.completed",
          item: { type: "agent_message", text: "已读取。" },
        },
        { type: "turn.completed" },
      ]
        .map((x) => JSON.stringify(x))
        .join("\n"),
    });
  return { dir, root, p, cat, chat, send, run, message, tex };
}
it("M6.9 中文相邻的路径、带空格的引号目录和普通网址", () => {
  expect(pastedDirectory("你自己读取/Users/researcher/experiments/sample-project")).toBe(
    "/Users/researcher/experiments/sample-project",
  );
  expect(pastedDirectory("读取“/tmp/a b”，说明结果")).toBe("/tmp/a b");
  expect(pastedDirectory("读取 https://example.org/home/file")).toBeUndefined();
});
it("M6.9 原生对话直传路径和 stdin，论文可嵌套于实验，Codex 原生续聊隔离角色与目录", async () => {
  const { p, send, run, dir, root, message, tex } = fixture();
  await send({ directory: undefined });
  expect(p.state.chat?.at(-1)?.usedPastedDirectory).toBe(true);
  expect(run.mock.calls[0][2]).toBe(dir);
  expect(run.mock.calls[0][3]?.input).toBe(message);
  const args = run.mock.calls[0][1];
  for (const flag of [
    "--disable",
    "--ignore-rules",
    "--output-schema",
    "--ephemeral",
    "--dangerously-bypass-approvals-and-sandbox",
  ])
    expect(args).not.toContain(flag);
  expect(p.state.chat?.at(-1)).toMatchObject({
    native: true,
    answer: "已读取。",
    thread: "thread-01",
  });
  await send({ message: "继续" });
  expect(run.mock.calls[1][1]).toContain("resume");
  expect(run.mock.calls[1][1]).toContain("thread-01");
  expect(run.mock.calls[1][3]?.input).toBe("继续");
  await send({ role: "reviewer" });
  await send({ directory: undefined, message: "换目录" });
  expect(run.mock.calls.slice(2).every((c) => !c[1].includes("resume"))).toBe(
    true,
  );
  expect(fs.readFileSync(path.join(root, "main.tex"), "utf8")).toBe(tex);
  expect(p.state.changesets).toHaveLength(0);
});
it("M6.9 严格模式仍使用代理，真实连接变更不能继承旧会话", async () => {
  const { cat, run, send } = fixture();
  await expect(send({ binding: sha("other") })).rejects.toThrow();
  cat.settings.policy.reset("strict");
  await expect(send()).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
});
it("M6.9 各原生入口保留模型与 Agent 默认工具，无自动同意权限参数", () => {
  const { dir } = fixture();
  for (const id of [
    "codex",
    "claude",
    "gemini",
    "qwen",
    "kimi",
    "opencode",
    "agy",
    "zcode",
  ]) {
    const launch = nativeLaunch(
      command(id),
      dir,
      dir,
      "任意普通文本",
      id === "zcode" ? undefined : { modelId: "sample" },
    );
    if (id !== "zcode") expect(launch.args).toContain("sample");
    if (id === "agy")
      expect(JSON.parse(launch.input)).toMatchObject({
        event: "user",
        message: { content: "任意普通文本" },
      });
    expect(launch.args.join(" ")).not.toMatch(
      /--disable|--tools|--dangerously|--disallowed-tools|--permission-mode/,
    );
  }
  expect(
    decode(
      "claude",
      JSON.stringify({
        type: "result",
        subtype: "success",
        result: "plain text",
      }),
      () => {},
      undefined,
      undefined,
      true,
    ),
  ).toBe("plain text");
});
it("M6.9 GitHub 写作库固定原文和 MIT，按项目、角色、版本信任与撤销", () => {
  const { dir, root } = fixture(),
    m = new Materials(root, uid(), dir);
  const library = m.catalog().filter((s) => s.source);
  expect(library).toHaveLength(12);
  expect(new Set(library.map((x) => x.source?.repo)).size).toBe(4);
  for (const item of library) {
    expect(item.hash).toBe(sha(item.text));
    expect(item.source!.license).toContain("MIT License");
    expect(item.source!.revision).toMatch(/^[a-f0-9]{40}$/);
    expect(item.status).toBe("untrusted");
  }
  const { key, hash, role, text } = library[0];
  const task = { role, skill: { key, hash } } as Task;
  expect(() => m.instruction(task)).toThrow();
  expect(() => m.trust({ key, hash: sha("changed"), enable: true })).toThrow();
  m.trust({ key, hash, enable: true });
  expect(m.instruction(task)).toContain(text);
  expect(() => m.instruction({ ...task, role: "reviewer" })).toThrow();
  expect(() => new Materials(root, uid(), dir).instruction(task)).toThrow();
  m.trust({ key, hash, enable: false });
  expect(() => m.instruction(task)).toThrow();
});

import { it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { AgentCatalog } from "../apps/server/src/catalog";
import { Settings } from "../apps/server/src/direct";
import {
  AgentTerminal,
  checkpoint,
  outputLines,
} from "../apps/server/src/terminal";
import { Project } from "../apps/server/src/project";
import { uid, sha } from "../apps/server/src/security";
import { unified, roleName, status, current } from "../apps/web/src/agents";
import {
  executables,
  type Directory,
  type ProviderInfo,
  type TerminalFrame,
} from "@paper/shared";
import * as processApi from "../apps/server/src/process";
const homes: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const home of homes.splice(0))
    fs.rmSync(home, { recursive: true, force: true });
});
function fixture() {
  const home = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "studio-channel-")),
  );
  homes.push(home);
  const root = path.join(home, "paper");
  fs.mkdirSync(root);
  const src =
    "\\documentclass{article}\n\\begin{document}\nToy experiment.\n\\end{document}";
  const file = path.join(root, "main.tex");
  fs.writeFileSync(file, src);
  const p = new Project(root);
  const settings = new Settings(() => 0, undefined, home, "trusted"),
    catalog = new AgentCatalog(settings, p);
  const terminal = new AgentTerminal(p, catalog);
  const input = {
    provider: "test",
    binding: sha("test"),
    auto: true,
    role: "writer",
    expectedRevision: p.state.revision,
    remoteConsent: true,
    refs: [],
    paper: true,
    message: "show input",
  };
  const events: TerminalFrame[] = [],
    emit = (v: TerminalFrame) => events.push(v);
  const stub = (script: string) =>
    vi
      .spyOn(catalog, "command")
      .mockImplementation((id) => ({
        id,
        identity: sha(id),
        protocol: id.startsWith("acp-") ? "acp" : "cli",
        bin: process.execPath,
        address: process.execPath,
        args: ["-e", script],
      }));
  return {
    home,
    root,
    p,
    file,
    src,
    catalog,
    settings,
    terminal,
    input,
    events,
    emit,
    stub,
  };
}
const row = (name: string, protocol: string): ProviderInfo => ({
  name,
  protocol,
  status: "ready",
  version: "",
  level: "L3",
  target: "local",
  ready: true,
});
it("M6.6 八个本机入口按产品合并，模型 API 不按厂牌误合并", () => {
  const d = {
    items: [
      ...executables.map((x) => row(x.id, x.protocol)),
      ...["agent-a", "agent-b"].map((id) => ({
        ...row(id, "openai_chat"),
        label: "Gemini",
      })),
    ],
  };
  const list = unified(d);
  expect(list.map((g) => roleName(g.row))).toEqual([
    "Codex",
    "Claude Code",
    "AGY",
    "OpenCode",
    "Gemini CLI",
    "ZCode",
    "Qwen Code",
    "Kimi CLI",
    "Gemini",
    "Gemini",
  ]);
  expect(current(d, "acp-agy")?.name).toBe("agy");
});
it("M6.6 自动推荐选已就绪入口，手动覆盖不自行改回", () => {
  const d: Directory = {
    items: [
      { ...row("opencode", "cli"), ready: false },
      row("acp-opencode", "acp"),
    ],
  };
  expect(current(d, "opencode")?.name).toBe("acp-opencode");
  d.ui = { view: "chat", transport: { opencode: "cli" } };
  expect(current(d, "opencode")?.ready).toBe(false);
  expect(status({ ...row("opencode", "cli"), status: "需登录" })).toBe(
    "需登录",
  );
});
it("M6.6 对话默认，终端与高级偏好跨重启，不向论文写入配置", () => {
  const { home, catalog, root } = fixture();
  expect(catalog.ui.view).toBe("chat");
  const v = catalog.saveUI({ view: "terminal", transport: { agy: "acp" } });
  expect(new AgentCatalog(new Settings(() => 0, undefined, home)).ui).toEqual(
    v,
  );
  expect(() => catalog.saveUI({ ...v, bin: "x" })).toThrow();
  expect(fs.existsSync(path.join(root, ".paper-workbench/agent-ui.json"))).toBe(
    false,
  );
});
it("M6.6 只在发送前协商同一程序，手动选择不探测", async () => {
  const { catalog, stub } = fixture();
  stub("");
  const probe = vi
    .spyOn(processApi, "execute")
    .mockResolvedValue({ code: 0, out: "unsupported", err: "" });
  const route = (auto: boolean) =>
    catalog.selectLocal("agy", sha("agy"), auto, new AbortController().signal);
  expect((await route(false)).id).toBe("agy");
  expect(probe).not.toHaveBeenCalled();
  expect((await route(true)).id).toBe("acp-agy");
  expect(probe.mock.calls[0][1]).toContain("--help");
  expect(probe.mock.calls[0][3]?.input).toBeUndefined();
  probe.mockResolvedValueOnce({
    code: 0,
    out: "--no-server --mode --output-format",
    err: "",
  });
  expect((await route(true)).id).toBe("agy");
});
it("M6.6 终端固定 stdin、stdout、stderr，UTF-8 分帧和真实进程停止", async () => {
  const { stub, events, terminal, emit, input, file, src } = fixture();
  stub(
    'let s="";process.stdin.on("data",b=>s+=b).on("end",()=>{console.error("test-warning");console.log(s.includes("Toy experiment.")&&s.includes("show input")?"输入收到":"bad");setInterval(()=>console.log("late"),3000)})',
  );
  await terminal.run(input, (f) => {
    emit(f);
    if (f.text.includes("输入收到")) terminal.cancel();
  });
  expect(
    events.some((f) => f.type === "stderr" && f.text.includes("test-warning")),
  ).toBe(true);
  expect(
    events.some((f) => f.type === "stdout" && f.text.includes("输入收到")),
  ).toBe(true);
  expect(events.at(-1)?.text).toContain("已停止");
  expect(events.map((x) => x.text).join("")).not.toContain("late");
  expect(fs.readFileSync(file, "utf8")).toBe(src);
});
it("M6.6 仅引用时不附全文，输入作为数据且不经 shell", async () => {
  const { stub, events, terminal, emit, input, p } = fixture();
  const block = p.state.blocks.find((x) => x.type === "paragraph")!;
  stub(
    'let s="";process.stdin.on("data",b=>s+=b).on("end",()=>console.log(s))',
  );
  await terminal.run(
    {
      ...input,
      paper: false,
      message: "literal $(echo 123)",
      refs: [{ blockId: block.blockId, hash: block.hash, quote: "Toy" }],
    },
    emit,
  );
  const output = events
    .filter((f) => f.type === "stdout")
    .map((f) => f.text)
    .join("");
  expect(output).toContain("literal $(echo 123)");
  expect(output).toContain("Toy");
  expect(output).not.toContain("experiment.");
  expect(events.at(-1)?.type).toBe("done");
});
it("M6.6 终端恢复命令仅取合法会话号，丢弃工具与私有帧", () => {
  const frames: TerminalFrame[] = [],
    sink = outputLines("codex", (v) => frames.push(v));
  const raw = Buffer.from(
    [
      { thread_id: "x;bad" },
      { thread_id: "safe_id" },
      { type: "item.completed", item: { type: "reasoning", text: "secret" } },
      {
        type: "item.completed",
        item: { type: "agent_message", text: "中文👍" },
      },
    ]
      .map((x) => JSON.stringify(x))
      .join("\n"),
  );
  for (const b of raw) sink.stream(Buffer.of(b));
  expect(sink.finish()).toBe(true);
  expect(frames).toEqual([
    { type: "resume", text: "codex resume safe_id" },
    { type: "stdout", text: "中文👍\n" },
  ]);
});
it("M6.6 只读、严格、过期、未授权及指定命令行的请求都不能启动", async () => {
  const { input, terminal, p, settings, emit, stub } = fixture();
  const start = stub("");
  for (const data of [
    { bin: "x" },
    { args: [] },
    { remoteConsent: false },
    { expectedRevision: 0x7fffffff },
  ])
    await expect(terminal.run({ ...input, ...data }, emit)).rejects.toThrow();
  await p.guard(true);
  await expect(terminal.run(input, emit)).rejects.toThrow();
  await p.guard(false);
  settings.policy.reset("strict");
  await expect(terminal.run(input, emit)).rejects.toThrow();
  expect(start).not.toHaveBeenCalled();
});
it("M6.6 快照可按版本恢复原始字节，目录隔离", async () => {
  const { p, root, file, src } = fixture(),
    key = uid();
  await checkpoint(p, {
    expectedRevision: p.state.revision,
    idempotencyKey: key,
  });
  const stored = JSON.parse(
    fs.readFileSync(
      path.join(root, ".paper-workbench/snapshots/terminal-" + key + ".json"),
      "utf8",
    ),
  );
  expect(Buffer.from(stored.documents["main.tex"], "base64").toString()).toBe(
    src,
  );
  expect(fs.readFileSync(file, "utf8")).toBe(src);
});
it("M6.6 运行中外改保留用户文件并告警", async () => {
  const { stub, events, p, terminal, emit, input, file } = fixture();
  stub('process.stdin.resume();console.log("ok")');
  await terminal.run(input, (f) => {
    emit(f);
    if (f.type === "stdout") fs.appendFileSync(file, "\n% external");
  });
  expect(p.events.some((e) => e.type === "IntegrityAlert")).toBe(true);
  expect(events.at(-1)?.type).toBe("error");
  expect(fs.readFileSync(file, "utf8")).toContain("external");
});
it("M6.6 终端使用系统管道且无原生 PTY 依赖", () => {
  for (const f of [
    "package.json",
    "apps/server/package.json",
    "apps/web/package.json",
    "pnpm-lock.yaml",
  ])
    expect(fs.readFileSync(f, "utf8")).not.toMatch(/node-pty|@xterm\//);
});

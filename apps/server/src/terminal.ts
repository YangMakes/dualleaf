import { redact } from "./context";
import { nativeEnv, nativeLaunch, inferredRoot } from "./nativeChat";
import { nativeAgent, modelChoice, modelId } from "@paper/shared";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import {
  id,
  hash,
  write,
  agentId,
  roles,
  type TerminalFrame,
} from "@paper/shared";
import { type Project } from "./project";
import { type AgentCatalog } from "./catalog";
import { check, sha, read, uid } from "./security";
import { sourceFile, meta } from "./files";
import { guard, protect, localArgs, LocalError } from "./local";
import { execute } from "./process";
import { runAcp } from "./acp";
import { codexModel } from "./inference";

const request = z.strictObject({
  provider: agentId,
  selection: modelChoice.optional(),
  binding: hash,
  role: z.enum(roles),
  auto: z.boolean(),
  expectedRevision: z.int().nonnegative(),
  message: z.string().trim().min(1).max(24000),
  remoteConsent: z.literal(true),
  paper: z.boolean(),
  refs: z
    .array(
      z.strictObject({
        blockId: id,
        hash,
        quote: z.string().min(1).max(8000).optional(),
      }),
    )
    .max(12),
});
type Emit = (v: TerminalFrame) => void;
// A durable checkpoint stays private. Never mount the metadata directory in the agent workspace.
export function checkpoint(p: Project, input: unknown) {
  const d = write.strict().parse(input);
  return p.mutate(d, (s, files) => {
    const documents: Record<string, string> = {};
    let bytes = 0;
    for (const [file, rev] of Object.entries(s.versions)) {
      if (!sourceFile(file) || rev.endsWith(":missing")) continue;
      const data = read(p.root, file);
      check(data && rev.endsWith(":" + sha(data)), "原稿已变化，请刷新");
      check((bytes += data.length) <= 64000000, "快照超过 64 MB");
      documents[file] = data.toString("base64");
    }
    check(Object.keys(documents).length, "没有可备份的原稿");
    files[meta + "snapshots/terminal-" + d.idempotencyKey + ".json"] =
      Buffer.from(JSON.stringify({ versions: s.versions, documents }));
  });
}
const resume: Record<string, string> = {
  codex: "codex resume",
  claude: "claude --resume",
  gemini: "gemini --resume",
  agy: "agy --conversation",
  opencode: "opencode --session",
};
// Only render public message events. Tool payloads, private reasoning, configs and raw RPC frames stay hidden.
export function outputLines(name: string, emit: Emit) {
  const stdout = new StringDecoder("utf8"),
    stderr = new StringDecoder("utf8");
  let out = "",
    err = "",
    failed = false,
    answered = false,
    session = false;
  function line(raw: string, isErr = false) {
    if (!raw.trim()) return;
    let text: string | undefined;
    const clean = stripVTControlCharacters(raw).replace(
      /[\x00-\x08\x0b-\x1f]/g,
      "",
    );
    if (isErr) text = redact(clean).slice(0, 2000);
    else {
      let v;
      try {
        v = JSON.parse(clean);
      } catch {
        text = clean;
      }
      if (v && typeof v === "object") {
        if (name === "zcode" && modelId.safeParse(v.model).success)
          emit({ type: "status", text: "实际模型 · " + v.model });
        const key =
          v.thread_id ??
          v.session_id ??
          v.sessionID ??
          v.result?.conversation_id;
        if (
          !session &&
          typeof key === "string" &&
          /^[a-zA-Z0-9][\w-]{0,149}$/.test(key) &&
          Object.hasOwn(resume, name)
        ) {
          emit({ type: "resume", text: resume[name] + " " + key });
          session = true;
        }
        if (
          ["error", "turn.failed"].includes(v.type) ||
          v.is_error ||
          (v.event === "result" && v.result?.status !== "SUCCESS")
        ) {
          failed = true;
          text = /login|sign in|oauth|unauthenticated/i.test(raw)
            ? "需登录，请在系统终端完成登录"
            : "Agent 返回错误，请检查模型与额度";
          isErr = true;
        } else if (
          v.type === "item.completed" &&
          v.item?.type === "agent_message"
        )
          text = v.item.text;
        else if (v.type === "assistant" && Array.isArray(v.message?.content))
          text = v.message.content
            .filter((c: { type: string }) => c.type === "text")
            .map((c: { text: string }) => c.text)
            .join("");
        else if (v.type === "text") text = v.part?.text;
        else if (v.type === "message" && v.role === "assistant")
          text = v.content;
        else if (v.type === "result" && !answered) text = v.result;
        else if (v.event === "result") text = v.result?.response;
        else if (v.type === "turn.started")
          emit({ type: "status", text: "正在处理…" });
        else if (!v.type) text = v.response ?? v.answer;
      } else if (typeof v === "string") text = v;
    }
    if (typeof text === "string" && text) {
      if (!isErr) answered = true;
      emit({
        type: isErr ? "stderr" : "stdout",
        text: stripVTControlCharacters(text) + "\n",
      });
    }
  }
  function push(data: Buffer, side: boolean) {
    const parts = (
      (side ? err : out) + (side ? stderr : stdout).write(data)
    ).split(/\r?\n/);
    const rest = parts.pop()!;
    if (side) err = rest;
    else out = rest;
    for (const part of parts) line(part, side);
  }
  return {
    stream: (data: Buffer) => push(data, false),
    stderr: (data: Buffer) => push(data, true),
    finish() {
      line(out + stdout.end());
      line(err + stderr.end(), true);
      return answered && !failed;
    },
  };
}
export class AgentTerminal {
  private active?: AbortController;
  constructor(
    private p: Project,
    private catalog: AgentCatalog,
  ) {}
  cancel() {
    this.active?.abort();
  }
  async run(
    input: unknown,
    emit: Emit,
    disconnect = new AbortController().signal,
  ) {
    const d = request.parse(input),
      p = this.p,
      s = p.state,
      settings = this.catalog.settings;
    check(
      !s.readOnly && !p.tx.pending && s.revision === d.expectedRevision,
      "只读或版本变化",
      403,
    );
    check(settings.policy.mode === "trusted", "严格沙箱下请使用对话模式", 403);
    check(!this.active, "已有终端任务");
    const excerpts = d.refs.map((ref) => {
      const b = s.blocks.find((b) => b.blockId === ref.blockId);
      check(
        b && b.hash === ref.hash && (!ref.quote || b.raw.includes(ref.quote)),
        "引用已过期",
      );
      return ref.quote ?? b.raw;
    });
    const paper = d.paper
      ? s.blocks
          .filter((b) => !["layout", "preamble", "verbatim"].includes(b.type))
          .map(
            (b) =>
              b.lang +
              " · " +
              b.nodes
                .filter((n) =>
                  ["text", "math", "cite", "glyph"].includes(n.kind),
                )
                .map((n) => n.key ?? n.raw)
                .join(""),
          )
          .join("\n\n")
      : "";
    const prompt = [...excerpts, paper, d.message].filter(Boolean).join("\n\n");
    check(Buffer.byteLength(prompt) < 512000, "正文过长，请仅引用当前段落");
    const controller = (this.active = new AbortController()),
      signal = AbortSignal.any([
        controller.signal,
        disconnect,
        AbortSignal.timeout(600000),
      ]);
    let started = false;
    const runId = uid();
    try {
      signal.throwIfAborted();
      const selection = await this.catalog.selection(
        d.provider,
        d.role,
        d.selection,
      );
      const c = await this.catalog.selectLocal(
        d.provider,
        d.binding,
        d.auto,
        signal,
      );
      check(
        !p.state.readOnly &&
          s.revision === p.state.revision &&
          settings.policy.mode === "trusted",
        "项目状态已变化",
      );
      signal.throwIfAborted();
      if (selection)
        check(c.id === d.provider, "备用入口无法指定模型，已暂停发送");
      const audit = [
        d.role,
        c.id,
        selection?.modelId ?? (c.id === "codex" ? codexModel : "本机默认模型"),
        selection?.reasoningEffort ?? "标准",
      ].join(" · ");
      p.event("TerminalStarted", audit, runId);
      emit({ type: "status", text: audit });
      started = true;
      emit({
        type: "status",
        text: "信任本机模式 · 已记录原稿哈希",
      });
      await guard(p, async () => {
        const temp = fs.realpathSync(
          fs.mkdtempSync(path.join(os.tmpdir(), "paper-console-")),
        );
        try {
          const native = nativeAgent(c.id);
          const cwd = native ? (inferredRoot(d.message) ?? p.root) : temp;
          const env = nativeEnv();
          const launch = native
            ? nativeLaunch(c, cwd, temp, prompt, selection)
            : localArgs(c, temp, cwd, prompt, env, "", selection);
          const cmd = native
            ? c.id === "codex"
              ? { bin: c.bin, args: launch.args }
              : protect(c.bin, launch.args, [], p.root)
            : protect(
                c.bin,
                launch.args,
                [p.root, ...settings.protectedRoots],
                cwd,
              );
          const lines = outputLines(c.id, (f) => {
            if (
              f.type === "stderr" &&
              /需登录|please (?:log in|sign in)|unauthenticated|login required/i.test(
                f.text,
              )
            )
              this.catalog.loginStatus(d.binding, true);
            emit(f);
          });
          if (c.protocol === "acp") {
            await runAcp(
              cmd.bin,
              cmd.args,
              cwd,
              env,
              signal,
              prompt,
              z.string(),
              true,
              (text) =>
                emit({ type: "stdout", text: stripVTControlCharacters(text) }),
              lines.stderr,
            );
            lines.finish();
          } else {
            const result = await execute(cmd.bin, cmd.args, cwd, {
              env,
              signal,
              timeout: 600000,
              limit: 4000000,
              input: launch.input,
              stream: lines.stream,
              stderr: lines.stderr,
            });
            check(lines.finish() && result.code === 0, "未收到有效回答");
          }
          signal.throwIfAborted();
        } finally {
          fs.rmSync(temp, { recursive: true, force: true });
        }
      });
      this.catalog.loginStatus(d.binding, false);
      p.event("TerminalCompleted", audit, runId);
      if (!p.state.readOnly && !p.state.guarded) {
        await p
          .internal((s) => {
            s.terminalRuns = [
              ...(s.terminalRuns ?? []).slice(-99),
              {
                runId,
                role: d.role,
                provider: c.id,
                model:
                  selection?.modelId ??
                  (c.id === "codex" ? codexModel : "本机默认模型"),
                reasoningEffort: selection?.reasoningEffort,
                binding: d.binding,
                created: new Date().toISOString(),
              },
            ];
          })
          .catch(() =>
            emit({ type: "status", text: "未能保存本次终端运行记录" }),
          );
      }
      emit({ type: "done", text: "运行结束 · 已核对原稿，未变动" });
    } catch (e) {
      p.event("TerminalFailed", d.provider, runId);
      emit({
        type: "error",
        text:
          e instanceof LocalError
            ? e.message
            : !started
              ? "入口不可用、授权已变化或请求已取消，未启动进程"
              : signal.aborted
                ? "已停止 · 原稿校验通过"
                : "任务未完成，请检查本机登录、连接和输出。原稿校验通过。",
      });
    } finally {
      this.active = undefined;
    }
  }
}

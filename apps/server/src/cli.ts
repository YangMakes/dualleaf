import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  review,
  output,
  type RunSnapshot,
  type Task,
  type Session,
} from "@paper/shared";
import { Frames, promptFor, resolveBin, verifySession } from "./codex";
import type { Provider, Stream } from "./runner";
import { execute, cleanEnv } from "./process";
import { check } from "./security";

type Name = "agy" | "opencode";
export class CliEvents extends Frames {
  private result: () => unknown;
  constructor(
    base: Omit<Session, "thread_id">,
    emit: Stream,
    resume?: Session,
  ) {
    let thread = "",
      text = "",
      done = false;
    if (resume) verifySession(base, resume);
    super((e) => {
      const part = e.part as Record<string, unknown> | undefined;
      const sid =
        e.sessionID ?? e.session_id ?? e.conversation_id ?? e.conversationId;
      if (sid) {
        check(
          typeof sid === "string" &&
            (!thread || thread === sid) &&
            (!resume || sid === resume.thread_id),
        );
        if (!thread) {
          thread = sid;
          const session = { ...base, thread_id: thread };
          verifySession(base, session);
          emit("SessionBound", thread, session);
        }
      }
      check(e.type !== "error" && !e.is_error && !e.error, "CLI 失败");
      if (e.type === "assistant") {
        const message = e.message as {
          content?: { type: string; text?: string }[];
        };
        for (const part of message?.content ?? []) {
          if (part.type === "text" && part.text)
            emit("TextDelta", part.text.slice(0, 500));
          if (part.type === "tool_use") emit("ToolStarted");
        }
      }
      if (e.type === "text" || e.type === "text_delta") {
        const chunk = part?.text ?? e.text ?? e.delta;
        check(typeof chunk === "string");
        text += chunk;
        emit("TextDelta", chunk.slice(0, 500));
      }
      if (e.type === "tool_use" || e.type === "tool_start") emit("ToolStarted");
      if (e.type === "tool_result") emit("ToolCompleted");
      if (e.type === "result") {
        check(!done && (typeof e.result === "string" || e.structured_output));
        text = e.structured_output
          ? JSON.stringify(e.structured_output)
          : String(e.result);
        done = true;
      }
      if (e.type === "step_finish" && part?.reason === "stop") done = true;
      if (e.usage || part?.tokens) emit("UsageReported");
    });
    this.result = () => {
      check(thread && done && text, "CLI 结果不完整");
      return (base.role === "reviewer" ? review : output).parse(
        JSON.parse(text),
      );
    };
  }
  finish() {
    this.end();
    return this.result();
  }
}
export class LocalCli implements Provider {
  constructor(
    readonly name: Name,
    readonly projectId: string,
  ) {}
  private args(resume?: Session) {
    return this.name === "agy"
      ? [
          "--print=Respond to the supplied stdin data.",
          "--output-format",
          "stream-json",
          "--mode",
          "plan",
          "--sandbox",
          "--no-server",
          "--disable-slash-commands",
          ...(resume ? ["--conversation", resume.thread_id] : []),
        ]
      : [
          "run",
          "--standalone",
          "--format",
          "json",
          ...(resume ? ["--session", resume.thread_id] : []),
        ];
  }
  private launch(cwd: string) {
    const { bin, args } = resolveBin(this.name);
    return {
      bin,
      args,
      env: { ...cleanEnv(), HOME: cwd, USERPROFILE: cwd, TMPDIR: cwd },
    };
  }
  async detect() {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "paper-detect-"));
    try {
      const { bin, args, env } = this.launch(cwd);
      const r = await execute(bin, [...args, "--version"], cwd, { env });
      const version = (r.out + r.err).match(
        /\d+\.\d+\.\d+(?:[-+][\w.]+)?/,
      )?.[0];
      check(r.code === 0 && version, "版本不兼容");
      return { path: bin, version };
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  }
  // The native CLI itself attempts a log write outside the workspace.
  // The outer test guard permits the canary but denies networking and other
  // writes. A setup failure or absence of a log is never a positive proof.
  async probe() {
    const dir = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), "paper-" + this.name + "-")),
    );
    const cwd = path.join(dir, "work"),
      home = path.join(dir, "home");
    try {
      if (process.platform !== "darwin") return "unverified";
      fs.mkdirSync(cwd);
      fs.mkdirSync(home);
      const { bin, env } = this.launch(home);
      const file = path.join(
        home,
        this.name === "agy"
          ? "canary.log"
          : ".local/share/opencode/log/opencode.log",
      );
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "control\n", { flag: "wx" });
      const q = JSON.stringify;
      const guard = `(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath ${q(dir)}) (literal "/dev/null"))(deny file-read* (subpath ${q(os.homedir())}))(allow file-read* (literal ${q(fs.realpathSync(bin))}))`;
      const args =
        this.name === "agy"
          ? [
              "--no-server",
              "--sandbox",
              "--mode",
              "plan",
              "--log-file",
              file,
              "--output-format",
              "stream-json",
              "--print-timeout",
              "2s",
              "--print=probe",
            ]
          : this.args();
      await execute("/usr/bin/sandbox-exec", ["-p", guard, bin, ...args], cwd, {
        env,
        timeout: 5000,
      }).catch(() => undefined);
      return fs.readFileSync(file, "utf8") !== "control\n"
        ? "writable"
        : "unverified";
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  readonly capabilities = {
    level: "L3",
    stream: true,
    resume: true,
    permissionMode: "unverified",
    remote: true,
  } as const;
  async healthCheck() {
    let bin;
    try {
      bin = resolveBin(this.name).bin;
    } catch {
      return { status: "未安装", version: "", level: "L3" as const };
    }
    const info = await this.detect().catch(() => ({
      path: bin,
      version: "未知版本",
    }));
    return {
      ...info,
      level: this.capabilities.level,
      probe: await this.probe().catch(() => "unverified"),
      status: "已安装 · 当前环境无法保证原稿隔离",
    };
  }
  async run(
    snap: RunSnapshot,
    t: Task,
    emit: Stream,
    signal: AbortSignal,
    resume?: Session,
  ) {
    const info = await this.healthCheck();
    const base = {
      projectId: this.projectId,
      version: info.version,
      provider: this.name,
      role: snap.role,
      sandbox: "read-only",
      permissionMode: "structured_readonly",
    } as const;
    if (resume) verifySession(base, resume);
    check(
      String(info.level) === "L2" && info.status === "可用" && t.remoteConsent,
      "当前环境无法保证原稿隔离",
    );
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "paper-cli-"));
    try {
      const frames = new CliEvents(base, emit, resume),
        { bin, args, env } = this.launch(cwd);
      const r = await execute(bin, [...args, ...this.args(resume)], cwd, {
        env,
        signal,
        timeout: 180000,
        stream: (b) => frames.push(b),
        input:
          promptFor(snap, t) +
          "\n" +
          JSON.stringify(
            z.toJSONSchema(snap.role === "reviewer" ? review : output),
          ),
      });
      check(r.code === 0, "CLI 运行失败");
      return frames.finish();
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  }
}
export class AgyProvider extends LocalCli {
  constructor(id: string) {
    super("agy", id);
  }
}
export class OpenCodeProvider extends LocalCli {
  constructor(id: string) {
    super("opencode", id);
  }
}

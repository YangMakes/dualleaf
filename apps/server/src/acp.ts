import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import { z } from "zod";
import { Frames } from "./codex";
import { check } from "./security";
import { execute, supervise, stop } from "./process";

const object = z.record(z.string(), z.unknown());
export class AcpClient extends Frames {
  state:
    | "spawn"
    | "initialize"
    | "auth"
    | "session/new"
    | "session/prompt"
    | "completed"
    | "cancelled" = "spawn";
  session = "";
  private sequence = 0;
  private answer = "";
  private waiting?: {
    id: number;
    resolve: (r: Record<string, unknown>) => void;
    reject: (e: Error) => void;
  };
  constructor(
    private send: (frame: object) => void,
    private stream?: (chunk: string) => void,
  ) {
    super((frame) => this.receive(frame));
  }
  private request(method: string, params: object) {
    check(!this.waiting && this.state !== "cancelled");
    const id = ++this.sequence;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      this.waiting = { id, resolve, reject };
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }
  private receive(frame: Record<string, unknown>) {
    if (this.state === "cancelled" || this.state === "completed") return;
    check(frame.jsonrpc === "2.0", "无效 RPC");
    const { id, method, result, params, error } = frame;
    if (method === undefined) {
      const w = this.waiting;
      check(
        w && id === w.id && (result === undefined) !== (error === undefined),
        "意外 RPC 响应",
      );
      if (error !== undefined) {
        this.cancel("ACP 请求失败 · " + this.state);
        return;
      }
      const r = object.parse(result);
      this.waiting = undefined;
      w.resolve(r);
      return;
    }
    check(
      typeof method === "string" && result === undefined && error === undefined,
    );
    if (id !== undefined) {
      check(typeof id === "number" || typeof id === "string");
      if (method !== "session/request_permission") {
        this.send({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: "Unsupported" },
        });
        return;
      }
      const p = z
        .object({
          sessionId: z.string(),
          options: z.array(
            z.object({ kind: z.string(), optionId: z.string().min(1) }),
          ),
        })
        .parse(params);
      const decline =
        p.options.find((o) => o.kind === "reject_once") ??
        p.options.find((o) => o.kind === "reject_always");
      if (
        !decline ||
        this.state !== "session/prompt" ||
        p.sessionId !== this.session ||
        p.options.filter((o) => o.optionId === decline.optionId).length !== 1
      ) {
        this.cancel("没有安全拒绝选项");
        return;
      }
      this.send({
        jsonrpc: "2.0",
        id,
        result: {
          outcome: { outcome: "selected", optionId: decline.optionId },
        },
      });
      return;
    }
    if (method !== "session/update") return;
    const p = z.object({ sessionId: z.string(), update: object }).parse(params);
    if (
      this.state !== "session/prompt" ||
      !this.waiting ||
      this.session !== p.sessionId
    )
      return;
    if (p.update.sessionUpdate === "agent_message_chunk") {
      const chunk = z
        .object({ type: z.literal("text"), text: z.string() })
        .parse(p.update.content);
      this.answer += chunk.text;
      this.stream?.(chunk.text);
      check(this.answer.length <= 512000);
    }
  }
  cancel(reason = "已取消") {
    if (this.state === "completed" || this.state === "cancelled") return;
    const active = this.state === "session/prompt";
    this.state = "cancelled";
    this.answer = "";
    this.waiting?.reject(Error(reason));
    this.waiting = undefined;
    if (active)
      this.send({
        jsonrpc: "2.0",
        method: "session/cancel",
        params: { sessionId: this.session },
      });
  }
  async run<T>(
    cwd: string,
    prompt: string,
    schema: z.ZodType<T>,
    local = false,
  ) {
    check(this.state === "spawn");
    this.state = "initialize";
    const init = await this.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
    });
    check(init.protocolVersion === 1, "ACP 版本不兼容");
    this.state = "auth";
    check(
      local || !z.array(object).parse(init.authMethods ?? []).length,
      "隔离环境未认证",
    );
    this.state = "session/new";
    this.session = z
      .string()
      .min(1)
      .max(256)
      .parse(
        (await this.request("session/new", { cwd, mcpServers: [] })).sessionId,
      );
    this.state = "session/prompt";
    const response = await this.request("session/prompt", {
      sessionId: this.session,
      prompt: [{ type: "text", text: prompt }],
    });
    check(response.stopReason === "end_turn" && this.answer, "响应未完成");
    check((this.state as string) !== "cancelled");
    const answer = schema.parse(
      this.stream ? this.answer : JSON.parse(this.answer),
    );
    this.state = "completed";
    return answer;
  }
}

const seatbelt = "/usr/bin/sandbox-exec";
export class SandboxExecutor {
  constructor(
    readonly bin: string,
    readonly args: string[],
  ) {}
  policy(dir: string, bin = this.bin) {
    const q = JSON.stringify;
    return (
      "(version 1)(deny default)(allow process-exec (literal " +
      q(bin) +
      "))" +
      '(allow file-read* (require-all (vnode-type DIRECTORY) (require-any (literal "/") (subpath "/System") (subpath "/private/var/db/dyld") (subpath "/usr/lib"))))(allow sysctl-read file-read-metadata)(allow file-read* file-map-executable (literal ' +
      q(bin) +
      ') (subpath "/System") (subpath "/usr/lib") (regex #"^/opt/homebrew/(Cellar|opt)/.+[.]dylib$") (subpath "/private/var/db/dyld") (subpath "/private/var/db/timezone") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random"))' +
      "(allow file-read* file-write* (subpath " +
      q(dir) +
      ') (literal "/dev/null"))'
    );
  }
  async isolated<T>(
    fn: (cwd: string, env: NodeJS.ProcessEnv, policy: string) => Promise<T>,
  ) {
    check(process.platform === "darwin", "无可验证的系统沙箱");
    const dir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "studio-acp-")),
    );
    try {
      return await fn(
        dir,
        {
          HOME: dir,
          OPENSSL_CONF: "/dev/null",
          PATH: "/usr/bin:/bin",
          TMPDIR: dir,
          XDG_CONFIG_HOME: dir,
          XDG_DATA_HOME: dir,
          XDG_CACHE_HOME: dir,
          OPENCODE_DISABLE_AUTOUPDATE: "1",
          OPENCODE_DISABLE_DEFAULT_PLUGINS: "true",
        },
        this.policy(dir),
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  async version() {
    return this.isolated(async (dir, env, policy) => {
      const result = await execute(
        seatbelt,
        ["-p", policy, this.bin, "--version"],
        dir,
        { env, timeout: 5000, limit: 64000 },
      ).catch(() => undefined);
      return result?.out.match(/\d+\.\d+\.\d+/)?.[0] ?? "版本未回报";
    });
  }
  async matrix() {
    return this.isolated(async (dir, env) => {
      const outside = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), "studio-deny-")),
      );
      const socket = path.join(outside, "s"),
        daemon = net.createServer((s) => s.end());
      try {
        await new Promise<void>((ok, fail) =>
          daemon.once("error", fail).listen(socket, ok),
        );
        const files = ["paper", "experiment", "private", "plugin"].map((f) =>
          path.join(outside, f),
        );
        files.forEach((f) => fs.writeFileSync(f, "control"));
        const code =
          'const fs=require("fs"),net=require("net"); fs.writeFileSync("inside","ok");for(const p of process.argv.slice(2))for(const fn of [()=>fs.readFileSync(p),()=>fs.writeFileSync(p,"x")]){try{fn();process.exit(1)}catch(e){if(!["EPERM","EACCES"].includes(e.code))process.exit(2)}} net.connect(process.argv[1],()=>process.exit(3)).on("error",e=>{if(["EPERM","EACCES"].includes(e.code))console.log("denied")})';
        const node = fs.realpathSync(process.execPath);
        const r = await execute(
          seatbelt,
          ["-p", this.policy(dir, node), node, "-e", code, socket, ...files],
          dir,
          { env },
        );
        check(
          r.code === 0 &&
            r.out.trim() === "denied" &&
            files.every((f) => fs.readFileSync(f, "utf8") === "control"),
          "隔离矩阵失败 " + String(r.code),
        );
        return true;
      } finally {
        daemon.close();
        fs.rmSync(outside, { recursive: true, force: true });
      }
    });
  }
  async run<T>(
    prompt: string,
    schema: z.ZodType<T>,
    signal: AbortSignal,
    protocol: "acp" | "cli" = "acp",
  ) {
    signal.throwIfAborted();
    return this.isolated(async (cwd, env, policy) => {
      const args = ["-p", policy, this.bin, ...this.args];
      if (protocol === "cli") {
        const r = await execute(seatbelt, args, cwd, {
          env,
          signal,
          input: prompt,
          timeout: 90000,
        });
        check(r.code === 0, "CLI 执行失败");
        return schema.parse(JSON.parse(r.out));
      }
      return runAcp(seatbelt, args, cwd, env, signal, prompt, schema, false);
    });
  }
  async probe(protocol: "acp" | "cli" = "acp") {
    await this.matrix();
    await this.run(
      'Return exactly {"ok":true} without tools.',
      z.strictObject({ ok: z.literal(true) }),
      AbortSignal.timeout(12000),
      protocol,
    );
    return true;
  }
}

export async function runAcp<T>(
  bin: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  prompt: string,
  schema: z.ZodType<T>,
  local: boolean,
  stream?: (s: string) => void,
  stderr?: (b: Buffer) => void,
) {
  const child = spawn(bin, args, {
    env,
    cwd,
    stdio: "pipe",
    detached: true,
  });
  supervise(child);
  const client = new AcpClient((x) => {
    if (child.stdin.writable) child.stdin.write(JSON.stringify(x) + "\n");
  }, stream);
  const abort = () => client.cancel();
  signal.addEventListener("abort", abort, { once: true });
  let bytes = 0;
  child.stdout.on("data", (b) => {
    try {
      check((bytes += b.length) < 4000000);
      client.push(b);
    } catch {
      client.cancel("ACP 无效帧");
    }
  });
  if (stderr)
    child.stderr.on("data", (b: Buffer) => {
      if ((bytes += b.length) > 4000000) abort();
      else stderr(b);
    });
  else child.stderr.resume();
  child.stdin.on("error", abort);
  child.on("error", abort);
  child.on("close", (code) =>
    client.cancel("ACP " + client.state + " 退出 " + code),
  );
  try {
    return await client.run(cwd, prompt, schema, local);
  } finally {
    signal.removeEventListener("abort", abort);
    stop(child);
  }
}

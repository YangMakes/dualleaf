import { modelArgs, type Invocation } from "./modelArgs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import { executables, type AgentRole } from "@paper/shared";
import { discover, trusted } from "./binaries";
import { check, sha } from "./security";
import { cleanEnv, execute } from "./process";
import { runAcp } from "./acp";
import { CodexProvider } from "./codex";
import { codexModel } from "./inference";
import type { Project } from "./project";

export function fileHash(file: string) {
  const hash = createHash("sha256"),
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const data = Buffer.allocUnsafe(131072);
    let n;
    while ((n = fs.readSync(fd, data))) hash.update(data.subarray(0, n));
    return hash.digest("hex");
  } finally {
    fs.closeSync(fd);
  }
}
const signatures = new Map<string, { stamp: string; hash: string }>();
function signature(file: string) {
  const st = fs.statSync(file, { bigint: true }),
    stamp = [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join("-");
  check(st.isFile() && !(Number(st.mode) & 2));
  const cached = signatures.get(file);
  if (cached?.stamp === stamp) return cached.hash;
  const hash = fileHash(file);
  signatures.set(file, { hash, stamp });
  return hash;
}
export type Command = {
  id: string;
  bin: string;
  args: string[];
  protocol: "cli" | "acp";
  identity: string;
  address: string;
};
// Bind remembered disclosure to changes in known model routing settings.
// Only inspect filesystem metadata. Never load the provider's credential files.
function configStamp(binary: string) {
  const paths: Record<string, string[]> = {
    claude: [".claude/settings.json"],
    gemini: [".gemini/settings.json"],
    codex: [".codex/config.toml"],
    opencode: [
      ".config/opencode/opencode.json",
      ".config/opencode/opencode.jsonc",
      ".local/state/opencode/model.json",
    ],
    agy: [".gemini/antigravity/cli/config.json", ".agy/config.json"],
    zcode: [".zcode/settings.json", ".zcode/config.json"],
  };
  return (paths[binary] ?? []).map((name) => {
    const st = fs.statSync(path.join(os.homedir(), name), {
      throwIfNoEntry: false,
    });
    return st ? [name, st.ino, st.size, st.mtimeMs] : null;
  });
}
export function installed(id: string): Command | undefined {
  const d = executables.find((x) => x.id === id);
  if (
    !d?.binary ||
    ![
      "codex",
      "claude",
      "agy",
      "opencode",
      "gemini",
      "zcode",
      "qwen",
      "kimi",
    ].includes(d.binary)
  )
    return;
  const address = discover(d.binary);
  if (!address) return;
  let bin = address,
    args = [...(d.args ?? [])];
  if (id === "zcode" && fs.statSync(address).size < 1024) {
    const shim = fs.readFileSync(address, "utf8");
    check(
      /^#!\/usr\/bin\/env sh\nexec "[^"\n]+\/bin\/node" "\$HOME\/\.zcode\/runtime\/current\/bin\/zcode\.mjs" "\$@"\n?$/.test(
        shim,
      ),
    );
    const js = fs.realpathSync(
      path.join(os.homedir(), ".zcode/runtime/current/bin/zcode.mjs"),
    );
    check(
      js.startsWith(path.join(os.homedir(), ".zcode/runtime/releases/")) &&
        js.endsWith("/bin/zcode.mjs"),
    );
    bin = fs.realpathSync(process.execPath);
    args = [js];
  } else if (
    id === "qwen" &&
    address.includes("/@qwen-code/qwen-code/") &&
    address.endsWith(".js")
  ) {
    bin = fs.realpathSync(process.execPath);
    args = [address];
  } else if (id === "gemini" && address.endsWith("/gemini.js")) {
    check(address.includes("/@google/gemini-cli/"));
    bin = fs.realpathSync(process.execPath);
    args = [address];
  } else bin = trusted(d.binary);
  const identity = sha(
    JSON.stringify([
      "trusted-v1",
      configStamp(d.binary),
      id,
      address,
      signature(address),
      bin,
      signature(bin),
      args,
      bin !== address ? signature(args[0]) : null,
      id === "codex" ? codexModel : null,
    ]),
  );
  return {
    id,
    address,
    bin,
    args,
    identity,
    protocol: d.protocol === "acp" ? "acp" : "cli",
  };
}
function paperHash(dir: string) {
  const h = createHash("sha256");
  function walk(p: string) {
    for (const name of fs.readdirSync(p).sort()) {
      if ([".paper-workbench", ".git"].includes(name)) continue;
      const f = path.join(p, name),
        st = fs.lstatSync(f);
      h.update(
        JSON.stringify([
          path.relative(dir, f),
          st.isFile()
            ? fileHash(f)
            : st.isSymbolicLink()
              ? fs.readlinkSync(f)
              : null,
        ]),
      );
      if (st.isDirectory()) walk(f);
    }
  }
  walk(dir);
  return h.digest("hex");
}
export async function guard<T>(p: Project, fn: () => Promise<T>) {
  const before = paperHash(p.root);
  try {
    return await fn();
  } finally {
    let intact = false;
    try {
      intact = before === paperHash(p.root);
    } catch {}
    if (!intact) {
      const warning =
        "原稿完整性告警 · 本机任务期间论文目录发生变化或无法校验，已丢弃结果。请核对外部修改。";
      p.event("IntegrityAlert", warning);
      throw new LocalError(warning);
    }
  }
}
export class LocalError extends Error {}
export function protect(
  bin: string,
  args: string[],
  protectedDirs: string[],
  repo?: string,
) {
  if (process.platform !== "darwin") return { bin, args };
  const policy = [
    "(version 1)(allow default)",
    ...new Set(
      protectedDirs.map(
        (p) =>
          "(deny file-read* file-write* (subpath " + JSON.stringify(p) + "))",
      ),
    ),
    repo ? "(deny file-write* (subpath " + JSON.stringify(repo) + "))" : "",
  ].join("\n");
  return { bin: "/usr/bin/sandbox-exec", args: ["-p", policy, bin, ...args] };
}
export function failure(message: string): never {
  if (/codingplan|subscription|insufficient|quota exceeded/i.test(message))
    throw new LocalError("模型订阅或额度不可用，请在本机 Agent 检查套餐");
  if (
    /login|log in|sign in|oauth|authorization|unauthenticated|authentication required/i.test(
      message,
    )
  )
    throw new LocalError("请先在本机终端完成该 Agent 的登录授权");
  throw new LocalError("本机 Agent 调用未完成，请检查登录、模型配置和目录信任");
}
export function decode(
  id: string,
  out: string,
  onThread: (id: string) => void,
  reported?: (model: string) => void,
  summary?: (value: string) => void,
  plain = false,
) {
  let answer = "",
    thread = "";
  if (id === "kimi" && plain) return out.trim();
  if (id === "kimi")
    return JSON.parse(
      out.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1"),
    );
  if (id === "qwen") id = "gemini";
  if (id === "codex" && plain) {
    let done = false;
    for (const line of out.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const f = JSON.parse(line);
      if (f.type === "thread.started") thread = f.thread_id;
      if (f.type === "item.completed" && f.item?.type === "agent_message")
        answer = f.item.text;
      if (f.type === "turn.failed") failure(line);
      if (f.type === "turn.completed") done = true;
    }
    if (!done) failure(out);
  } else if (id === "zcode") {
    const v = JSON.parse(out);
    if (typeof v.model === "string") reported?.(v.model);
    answer = v.response;
    thread = v.sessionId;
  } else if (["claude", "agy", "opencode", "gemini"].includes(id)) {
    let done = false;
    for (const line of out.trim().split(/\r?\n/)) {
      if (!line.trim()) continue;
      const f = JSON.parse(line);
      const brief =
        f.reasoning_summary ??
        f.result?.reasoning_summary ??
        f.reasoning_content;
      if (typeof brief === "string") summary?.(brief.slice(0, 6000));
      if (typeof f.model === "string") reported?.(f.model);
      if (f.type === "error" || f.is_error) failure(line);
      if (id === "agy" && f.event === "result") {
        if (f.result.status !== "SUCCESS") failure(line);
        answer = f.result.response;
        thread = f.result.conversation_id;
        done = true;
      } else if (id === "opencode") {
        if (f.type === "text") {
          answer = f.part.text;
          thread = f.sessionID;
        }
        if (f.type === "step_finish" && f.part.reason === "stop") done = true;
      } else if (id === "claude" && f.type === "result") {
        answer = f.result;
        thread = f.session_id;
        done = f.subtype === "success";
      } else if (id === "gemini") {
        if (f.type === "init") thread = f.session_id;
        if (f.type === "message" && f.role === "assistant") answer += f.content;
        if (f.type === "result") done = f.status === "success";
      }
    }
    if (!done) failure(out);
  } else return JSON.parse(out);
  if (thread && /^[\w-]{1,150}$/.test(thread)) onThread(thread);
  check(typeof answer === "string" && answer.trim());
  if (plain) return answer;
  return JSON.parse(
    answer.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1"),
  );
}
export async function runLocal(
  c: Command,
  p: Project,
  protectedDirs: string[],
  role: AgentRole,
  spec: z.ZodType,
  prompt: string,
  signal: AbortSignal,
  onThread: (id: string) => void,
  options: Invocation = {},
  repo?: string,
) {
  return guard(p, async () => {
    const wrap = (bin: string, args: string[]) =>
      protect(bin, args, [p.root, ...protectedDirs], repo);
    if (c.id === "codex")
      return new CodexProvider(p.state.projectId).structured(
        role,
        true,
        spec,
        prompt,
        (_type, _msg, s) => {
          if (s) onThread(s.thread_id);
        },
        signal,
        undefined,
        options.selection?.modelId ?? codexModel,
        { repo },
        options.selection?.reasoningEffort,
        options.summary,
      );
    const temp = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "paper-local-")),
    );
    try {
      const cwd = repo ?? temp,
        env: NodeJS.ProcessEnv = {
          ...cleanEnv(),
          NO_BROWSER: "true",
          BROWSER: "/usr/bin/false",
          PATH: [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            process.env.PATH ?? "/usr/bin:/bin",
          ].join(path.delimiter),
        };
      let input =
        prompt +
        "\nReturn only one valid JSON object matching this schema (no fences): " +
        JSON.stringify(z.toJSONSchema(spec));
      // Only the Analyst's fixed directory scan contains no user data. Keep all other prompts off argv.
      const staticScan =
        repo && role === "analyst" && prompt.endsWith("\n{}") ? input : "";
      const launch = localArgs(
        c,
        temp,
        cwd,
        input,
        env,
        staticScan,
        options.selection,
      );
      const args = launch.args;
      input = launch.input;
      const cmd = wrap(c.bin, args);
      if (c.protocol === "acp")
        return await runAcp(
          cmd.bin,
          cmd.args,
          cwd,
          env,
          signal,
          input,
          spec,
          true,
        );
      const r = await execute(cmd.bin, cmd.args, cwd, {
        env,
        signal,
        input,
        limit: 16000000,
        timeout: repo ? 600000 : 180000,
      });
      if (r.code !== 0) failure(r.err + r.out);
      try {
        return spec.parse(
          decode(c.id, r.out, onThread, options.reported, options.summary),
        );
      } catch (e) {
        if (e instanceof LocalError) throw e;
        throw new LocalError("本机 Agent 未返回有效的结构化结果，未切换模型");
      }
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
}

export function localArgs(
  c: Command,
  temp: string,
  cwd: string,
  input: string,
  env: NodeJS.ProcessEnv,
  staticScan = "",
  selection?: import("@paper/shared").ModelChoice,
) {
  const args = [...c.args],
    request = path.join(temp, "request.txt");
  if (c.id === "agy" || c.id === "zcode") {
    if (!staticScan)
      fs.writeFileSync(request, input, { mode: 0o600, flag: "wx" });
    input = "";
  }
  if (c.id === "kimi") args.push("--print", "--output-format", "text");
  if (c.id === "claude")
    args.push(
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--permission-mode",
      "plan",
      "--tools",
      "Read,Glob,Grep",
      "--add-dir",
      cwd,
    );
  if (c.id === "gemini" || c.id === "qwen")
    args.push(
      "-p",
      "Follow the request on stdin.",
      "--approval-mode",
      "plan",
      "--output-format",
      "stream-json",
    );
  if (c.id === "agy")
    args.push(
      "--print=" +
        (staticScan ||
          "Read and follow the task in " + request + " using read-only tools."),
      "--output-format",
      "stream-json",
      "--mode",
      "plan",
      "--no-server",
      "--add-dir",
      staticScan ? cwd : temp,
    );
  if (c.id === "opencode")
    args.push("run", "--standalone", "--format", "json", "--agent", "plan");
  if (c.id === "zcode")
    args.push(
      "-p",
      ...(staticScan
        ? [staticScan]
        : ["Follow the task in attached request.txt.", "--attach", request]),
      "--cwd",
      cwd,
      "--mode",
      "plan",
      "--json",
      "--disallowed-tools",
      "Bash Edit Write",
    );
  args.push(...modelArgs(c.id, selection));
  if (c.id === "opencode" || c.id === "acp-opencode")
    env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
      permission: {
        "*": "deny",
        read: "allow",
        glob: "allow",
        grep: "allow",
        list: "allow",
      },
    });
  return { args, input };
}

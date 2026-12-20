import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { pastedDirectory, type ModelChoice } from "@paper/shared";
import { modelArgs, type Invocation } from "./modelArgs";
import { check } from "./security";
import { codexModel } from "./inference";
import { cleanEnv, execute } from "./process";
import {
  decode,
  failure,
  guard,
  LocalError,
  protect,
  type Command,
} from "./local";
import type { Project } from "./project";

// Only resolve a directory supplied by the user. Never infer a new scope from
// an assistant response, a quoted article, or a saved project transcript.
export function chatRoot(root: string, directory?: string) {
  if (!directory) return root;
  const dir = directory.startsWith("~/")
    ? path.join(os.homedir(), directory.slice(2))
    : directory;
  check(path.isAbsolute(dir), "请选择完整的工作目录");
  try {
    const file = fs.realpathSync.native(dir);
    if (fs.statSync(file).isDirectory()) return file;
    if (fs.statSync(file).isFile()) return path.dirname(file);
  } catch {}
  throw new LocalError("找不到该工作目录，请检查路径或点文件夹按钮重新选择");
}
// A path in prose may be an example, a glob, or a file that does not exist yet.
// It must never prevent the agent from receiving the message.
export function inferredRoot(text: string) {
  const guess = pastedDirectory(text);
  if (!guess) return;
  try {
    return chatRoot("", guess);
  } catch {
    return;
  }
}
export function nativeLaunch(
  c: Command,
  cwd: string,
  temp: string,
  input: string,
  selection?: ModelChoice,
  resume?: string,
) {
  const args = [...c.args],
    model = modelArgs(
      c.id,
      selection ?? (c.id === "codex" ? { modelId: codexModel } : undefined),
    );
  switch (c.id) {
    case "codex":
      args.push(
        "exec",
        ...(resume ? ["resume"] : ["--cd", cwd]),
        "--skip-git-repo-check",
        "--json",
        ...model,
        ...(resume ? [resume] : []),
        "-",
      );
      break;
    case "claude":
      args.push(
        "-p",
        "--output-format",
        "stream-json",
        "--verbose",
        ...model,
        ...(resume ? ["--resume", resume] : []),
      );
      break;
    case "opencode":
      args.push(
        "run",
        "--format",
        "json",
        ...model,
        ...(resume ? ["--session", resume] : []),
      );
      break;
    case "gemini":
    case "qwen":
      args.push(
        "-p",
        "Follow the request on stdin.",
        "--output-format",
        "stream-json",
        ...model,
      );
      break;
    case "kimi":
      args.push("--print", "--output-format", "text", ...model);
      break;
    case "agy":
      args.push(
        "--print=",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        ...model,
        ...(resume ? ["--conversation", resume] : []),
      );
      input =
        JSON.stringify({
          event: "user",
          message: { role: "user", content: input },
        }) + "\n";
      break;
    case "zcode": {
      const file = path.join(temp, "request.txt");
      fs.writeFileSync(file, input, { flag: "wx", mode: 0o600 });
      args.push(
        "-p",
        "Follow the task in attached request.txt.",
        "--attach",
        file,
        "--cwd",
        cwd,
        "--json",
        ...model,
      );
      input = "";
      break;
    }
    default:
      throw new LocalError("当前入口不支持原生对话");
  }
  // Codex exec uses its own sandbox. Other launchers keep the manuscript
  // write fence on macOS, without a tool allowlist or a read fence.
  return { args, input };
}
export function nativeEnv() {
  return {
    ...cleanEnv(),
    PATH: [
      ...(process.platform === "darwin"
        ? ["/opt/homebrew/bin", "/usr/local/bin"]
        : []),
      process.env.PATH,
    ]
      .filter(Boolean)
      .join(path.delimiter),
  };
}
export async function nativeChat(
  c: Command,
  p: Project,
  cwd: string,
  message: string,
  options: Invocation,
  signal: AbortSignal,
  resume?: string,
) {
  return guard(p, async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), "paper-native-"));
    try {
      const launch = nativeLaunch(
        c,
        cwd,
        temp,
        message,
        options.selection,
        resume,
      );
      const cmd =
        c.id === "codex"
          ? { bin: c.bin, args: launch.args }
          : protect(c.bin, launch.args, [], p.root);
      const r = await execute(cmd.bin, cmd.args, cwd, {
        env: nativeEnv(),
        input: launch.input,
        signal,
        timeout: 600000,
        limit: 32000000,
      });
      if (r.code !== 0) failure(r.err + r.out);
      let thread: string | undefined;
      try {
        const text = decode(
          c.id,
          r.out,
          (t) => (thread = t),
          options.reported,
          options.summary,
          true,
        );
        return { text, thread };
      } catch (e) {
        if (e instanceof LocalError) throw e;
        throw new LocalError(
          "未收到有效的原生对话回复，请检查 Agent 版本与登录状态",
        );
      }
    } finally {
      fs.rmSync(temp, { force: true, recursive: true });
    }
  });
}

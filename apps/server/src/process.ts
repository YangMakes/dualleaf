import { spawn, type ChildProcess } from "node:child_process";
import { check } from "./security";
const live = new Set<ChildProcess>();
let stopping = false;
export function supervise(child: ChildProcess) {
  live.add(child);
  child.once("close", () => live.delete(child));
  if (stopping) stop(child);
}
export async function stopProcesses() {
  stopping = true;
  for (const c of live) stop(c);
  await new Promise((r) => setTimeout(r, 700));
}
export function cleanEnv() {
  return Object.fromEntries(
    [
      "HOME",
      "USER",
      "PATH",
      "LANG",
      "TMPDIR",
      "TMP",
      "TEMP",
      "SystemRoot",
      "USERPROFILE",
      "LOCALAPPDATA",
      "APPDATA",
      "PATHEXT",
    ].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : [])),
  );
}
export function stop(child: ChildProcess) {
  const pid = child.pid;
  if (!pid) return;
  function kill(force: boolean) {
    try {
      if (process.platform === "win32") {
        if (child.exitCode === null && child.signalCode === null)
          spawn(
            "taskkill",
            ["/pid", String(pid), "/t", ...(force ? ["/f"] : [])],
            { windowsHide: true, env: cleanEnv() },
          ).on("error", () => child.kill());
      } else process.kill(-pid!, force ? "SIGKILL" : "SIGTERM");
    } catch {
      /* already gone */
    }
  }
  kill(false);
  setTimeout(() => kill(true), 600).unref();
}
export function execute(
  bin: string,
  args: string[],
  cwd: string,
  opts: {
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
    timeout?: number;
    limit?: number;
    input?: string;
    stream?: (b: Buffer) => void;
    stderr?: (b: Buffer) => void;
    monitor?: () => void;
  } = {},
) {
  const { signal } = opts;
  signal?.throwIfAborted();
  return new Promise<{ code: number | null; out: string; err: string }>(
    (resolve, reject) => {
      const child = spawn(bin, args, {
        cwd,
        env: opts.env ?? cleanEnv(),
        detached: process.platform !== "win32",
        windowsHide: true,
        stdio: "pipe",
      });
      supervise(child);
      let bytes = 0,
        failed: Error | undefined;
      const stdout: Buffer[] = [],
        stderr: Buffer[] = [];
      function abort() {
        if (!failed) {
          failed = Error("进程已取消、超时或输出不符合限制");
          stop(child);
        }
      }
      signal?.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(abort, opts.timeout ?? 8000);
      const monitor = opts.monitor
        ? setInterval(() => {
            try {
              opts.monitor!();
            } catch {
              abort();
            }
          }, 150)
        : undefined;
      for (const pipe of [child.stdout, child.stderr])
        pipe.on("data", (b: Buffer) => {
          if (failed) return;
          try {
            check((bytes += b.length) <= (opts.limit ?? 2000000));
            if (pipe === child.stdout && opts.stream) opts.stream(b);
            else if (pipe === child.stderr && opts.stderr) opts.stderr(b);
            else (pipe === child.stdout ? stdout : stderr).push(b);
          } catch {
            abort();
          }
        });
      child.on("error", () => {
        failed = Error("进程启动失败");
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        clearInterval(monitor);
        signal?.removeEventListener("abort", abort);
        if (failed) reject(failed);
        else
          resolve({
            code,
            out: Buffer.concat(stdout).toString(),
            err: Buffer.concat(stderr).toString(),
          });
      });
      child.stdin.on("error", () => {});
      child.stdin.end(opts.input);
    },
  );
}

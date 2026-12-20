import type { Protocol } from "@paper/shared";
import { encode, decode, suffix } from "./wire";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import https from "node:https";
import { lookup } from "node:dns/promises";
import { isIP, BlockList } from "node:net";
import { z } from "zod";
import {
  connection,
  output,
  type Connection,
  type RunSnapshot,
  type Task,
} from "@paper/shared";
import { check, safe, sha, uid } from "./security";
import { execute } from "./process";
import { promptFor } from "./codex";
import type { Provider, Stream } from "./runner";

const blocked = new BlockList();
for (const subnet of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/3",
  "168.63.129.16/32",
  "2001::/23",
  "2001:db8::/32",
  "2002::/16",
  "3fff::/20",
]) {
  const [addr, n] = subnet.split("/");
  blocked.addSubnet(addr, +n, isIP(addr) === 6 ? "ipv6" : "ipv4");
}
export function publicIP(ip: string) {
  const v = isIP(ip);
  return (
    (v === 4 ||
      (v === 6 && /^[23][a-f\d]{3}:/i.test(ip) && !ip.includes("%"))) &&
    !blocked.check(ip, v === 6 ? "ipv6" : "ipv4")
  );
}
export async function destination(
  c: Connection,
  port: number,
  resolve = async (h: string) =>
    (await lookup(h, { all: true })).map((a) => a.address),
  protocol: Protocol = "openai_chat",
) {
  const u = new URL(c.endpoint);
  check(
    u.href === c.endpoint &&
      !u.username &&
      !u.password &&
      !u.hash &&
      !u.search &&
      new RegExp("^/(?:[A-Za-z0-9_-]+/)*" + suffix[protocol] + "$").test(
        u.pathname,
      ),
    "请使用与协议匹配的规范完整地址",
  );
  const local = c.mode === "local_endpoint";
  if (local) {
    check(
      ["http:", "https:"].includes(u.protocol) &&
        ["127.0.0.1", "[::1]"].includes(u.hostname) &&
        Number(u.port) > 0 &&
        Number(u.port) !== port,
      "仅允许指定本机回环端口，禁止工作台端口",
    );
    return { u, address: u.hostname.replace(/[\[\]]/g, "") };
  }
  check(
    u.protocol === "https:" &&
      (!u.port || Number(u.port) >= 1024) &&
      /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(
        u.hostname,
      ) &&
      !u.hostname.endsWith(".local"),
    "需要 HTTPS 公网域名",
  );
  const addresses = await resolve(u.hostname);
  check(addresses.length && addresses.every(publicIP), "拒绝非公网地址");
  return { u, address: addresses[0] };
}

export interface CredentialStore {
  get(ref: string): Promise<string | undefined>;
  put(ref: string, key: string): Promise<string>;
  clear(ref: string): Promise<void>;
}
export class Credentials implements CredentialStore {
  private memory = new Map<string, string>();
  constructor(private keychain = process.platform === "darwin") {}
  private async security(args: string[], input?: string) {
    if (!this.keychain) return;
    return execute("/usr/bin/security", args, os.tmpdir(), {
      input,
      limit: 8192,
    }).catch(() => undefined);
  }
  private async windows(ref: string, key?: string, clear = false) {
    check(/^[a-f0-9]{64}$/.test(ref));
    const home = fs.realpathSync.native(os.homedir());
    const dir = safe(home, ".paper-studio/credentials");
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = safe(dir, ref + ".dpapi");
    if (clear) {
      fs.rmSync(file, { force: true });
      return;
    }
    if (!key && !fs.existsSync(file)) return;
    // No dynamic expressions or sensitive argv. The DPAPI blob is bound to CurrentUser.
    const exe = path.join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    const cmd =
      "Add-Type -AssemblyName System.Security; $v=[Console]::In.ReadToEnd(); " +
      (key
        ? '[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($v),$null,"CurrentUser"))'
        : '[Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($v),$null,"CurrentUser"))');
    const r = await execute(
      exe,
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", cmd],
      os.tmpdir(),
      { input: key ?? fs.readFileSync(file, "utf8"), limit: 8192 },
    );
    check(r.code === 0 && r.out.trim(), "系统凭据不可用");
    if (!key) return r.out.trim();
    const tmp = file + "." + uid();
    fs.writeFileSync(tmp, r.out.trim(), { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, file);
  }
  async get(ref: string) {
    const key = this.memory.get(ref);
    if (key) return key;
    if (process.platform === "win32") return this.windows(ref);
    const r = await this.security([
      "find-generic-password",
      "-s",
      "PaperStudio",
      "-a",
      ref,
      "-w",
    ]);
    return r?.code === 0 ? r.out.trim() : undefined;
  }
  async put(ref: string, key: string) {
    check(
      /^[a-f0-9]{64}$/.test(ref) && /^[A-Za-z0-9_./+=:-]{1,1024}$/.test(key),
      "密钥格式不支持",
    );
    if (process.platform === "win32") {
      await this.windows(ref, key);
      check((await this.get(ref)) === key, "DPAPI 存储失败");
      return "Windows DPAPI";
    }
    // Interactive security reads its command from a pipe. Never put the key in argv.
    const r = await this.security(
      ["-i"],
      "add-generic-password -U -s PaperStudio -a " + ref + " -w " + key + "\n",
    );
    this.memory.delete(ref);
    if (r?.code === 0 && (await this.get(ref)) === key) return "系统钥匙串";
    this.memory.set(ref, key);
    return "仅本次会话";
  }
  async clear(ref: string) {
    this.memory.delete(ref);
    if (process.platform === "win32") await this.windows(ref, undefined, true);
    await this.security([
      "delete-generic-password",
      "-s",
      "PaperStudio",
      "-a",
      ref,
    ]);
    check(!(await this.get(ref)), "凭据删除失败");
  }
}
const stored = connection.extend({
  credentialRef: z.string().regex(/^[a-f0-9]{64}$/),
});
const reference = (c: Connection) =>
  sha(JSON.stringify([c.mode, c.endpoint, c.model]));
import { LocalPolicy } from "./policy";
export class Settings {
  readonly needsLogin = new Set<string>();
  readonly protectedRoots = new Set<string>();
  readonly policy: LocalPolicy;
  constructor(
    readonly port: () => number,
    readonly vault: CredentialStore = new Credentials(),
    readonly home = fs.realpathSync.native(os.homedir()),
    initial: "strict" | "trusted" = "strict",
  ) {
    this.policy = new LocalPolicy(home, initial);
  }
  private file() {
    return safe(this.home, ".paper-studio/providers.json");
  }
  read() {
    const f = this.file();
    if (!fs.existsSync(f)) return;
    const { credentialRef, ...config } = stored.parse(
      JSON.parse(fs.readFileSync(f, "utf8")),
    );
    check(reference(config) === credentialRef, "连接已变化，请重新确认");
    return { config, credentialRef, binding: sha(JSON.stringify(config)) };
  }
  async configure(input: unknown) {
    const { confirm, ...config } = connection
      .extend({ confirm: z.literal(true) })
      .parse(input);
    check(
      config.mode !== "cloud_https" ||
        (config.pricePerMillion > 0 && config.maxCost > 0),
      "云端需要确认非零单价和单次预算",
    );
    await destination(config, this.port());
    const file = this.file(),
      tmp = file + "." + uid();
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      tmp,
      JSON.stringify({ ...config, credentialRef: reference(config) }, null, 2),
      { flag: "wx", mode: 0o600 },
    );
    fs.renameSync(tmp, file);
  }
}
export function parseReply(bytes: Buffer, key?: string) {
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const data = JSON.parse(raw);
  check(
    Array.isArray(data.choices) &&
      data.choices.length === 1 &&
      data.choices[0].finish_reason === "stop",
  );
  const msg = data.choices[0].message;
  check(
    !msg.tool_calls &&
      !msg.function_call &&
      !msg.refusal &&
      typeof msg.content === "string",
  );
  const value = output.parse(JSON.parse(msg.content));
  check(!key || !JSON.stringify(value).includes(key));
  const spans = new Set<string>();
  for (const p of value.proposals) {
    const k = p.blockId + ":" + p.span;
    check(
      !spans.has(k) &&
        p.operation === "replace_text_span" &&
        !/(.{4,128})\1{5}/u.test(p.text),
    );
    spans.add(k);
  }
  return value;
}
export async function complete(
  c: Connection,
  port: number,
  prompt: string,
  signal: AbortSignal,
  key?: string,
  wire?: {
    protocol: Protocol;
    only?: string[];
    maxInput?: number;
  } & import("./wire").WireOptions,
) {
  const protocol = wire?.protocol ?? "openai_chat";
  const {
    body,
    path: extra,
    output,
    headers,
  } = encode(c, protocol, prompt, key, wire?.only, wire);
  const size = Buffer.byteLength(body);
  check(
    size <= (wire?.maxInput ?? 512000) &&
      (size + 128 + output) * c.pricePerMillion <= c.maxCost * 1e6,
    "超过单次上下文或费用预算",
  );
  try {
    const { u, address } = await destination(c, port, undefined, protocol);
    signal.throwIfAborted();
    const data = await new Promise<Buffer>((ok, fail) => {
      // Connect to the checked literal address, retaining the verified TLS hostname.
      const req = (u.protocol === "https:" ? https : http).request(
        {
          hostname: address,
          servername:
            isIP(address) && c.mode === "local_endpoint"
              ? undefined
              : u.hostname,
          port: u.port || 443,
          path: u.pathname + extra,
          method: "POST",
          agent: false,
          signal,
          rejectUnauthorized: true,
          headers: {
            Host: u.host,
            "Content-Type": "application/json",
            "Content-Length": size,
            ...headers,
          },
        },
        (res) => {
          res.on("error", fail);
          if (res.statusCode !== 200) {
            res.destroy();
            fail();
            return;
          }
          const chunks: Buffer[] = [];
          let n = 0;
          res.on("data", (b: Buffer) => {
            if ((n += b.length) > c.maxBytes) {
              res.destroy();
              fail();
            } else chunks.push(b);
          });
          res.on("end", () =>
            res.complete ? ok(Buffer.concat(chunks)) : fail(),
          );
        },
      );
      req.on("error", fail);
      req.end(body);
    });
    return wire ? decode(data, protocol, key, wire) : parseReply(data, key);
  } catch {
    throw Error("翻译请求失败、超限或结果不完整，已拒绝提案");
  }
}
export class OpenAICompatibleProvider implements Provider {
  constructor(private settings: Settings) {}
  async run(snap: RunSnapshot, t: Task, _emit: Stream, signal: AbortSignal) {
    signal.throwIfAborted();
    const item = this.settings.read();
    check(
      item &&
        t.binding === item.binding &&
        t.remoteConsent &&
        snap.role === "translator" &&
        !t.resume,
      "请重新授权当前翻译服务",
    );
    const { config: c, credentialRef } = item;
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(c.timeoutMs)]);
    const run = async () => {
      const key = await this.settings.vault.get(credentialRef);
      check(key || c.mode === "local_endpoint", "请在服务端配置凭据");
      check(this.settings.read()?.binding === item.binding, "连接已变更");
      return complete(
        c,
        this.settings.port(),
        promptFor(snap, t) +
          '\nReturn JSON {"proposals":[{"blockId":"...","operation":"replace_text_span","span":0,"text":"..."}]}',
        timeout,
        key,
      );
    };
    return Promise.race([
      run(),
      new Promise<never>((_, fail) =>
        timeout.addEventListener("abort", () => fail(Error("翻译超时或取消")), {
          once: true,
        }),
      ),
    ]);
  }
}

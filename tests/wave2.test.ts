import { FixtureProvider } from "./fixture-provider";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import { it, expect, afterEach, vi } from "vitest";
import { type Connection, type Session, type Task } from "@paper/shared";
import { Project } from "../apps/server/src/project";
import { uid } from "../apps/server/src/security";
import { AgentRunner } from "../apps/server/src/runner";
import { Providers } from "../apps/server/src/providers";
import {
  AgyProvider,
  OpenCodeProvider,
  CliEvents,
} from "../apps/server/src/cli";
import { verifySession } from "../apps/server/src/codex";
import { cleanEnv, execute } from "../apps/server/src/process";
import {
  publicIP,
  destination,
  complete,
  Credentials,
  Settings,
  parseReply,
} from "../apps/server/src/direct";
import {
  BuildRunner,
  command,
  diagnostic,
  dependencies,
  sandbox,
} from "../apps/server/src/build";
const dirs: string[] = [],
  servers: http.Server[] = [];
const temp = () => {
  const d = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "paper-test-")),
  );
  dirs.push(d);
  return d;
};
function fixture(text = "A sample paragraph.") {
  const dir = temp();
  fs.writeFileSync(path.join(dir, "main.tex"), text);
  return new Project(dir);
}
const key = (p: Project) => ({
  expectedRevision: p.state.revision,
  idempotencyKey: uid(),
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    s.close();
  }
  for (const d of dirs.splice(0))
    fs.rmSync(d, { recursive: true, force: true });
});
const config: Connection = {
  mode: "local_endpoint",
  endpoint: "http://127.0.0.1:11434/v1/chat/completions",
  model: "local",
  maxCost: 0,
  pricePerMillion: 0,
  maxTokens: 500,
  maxBytes: 8192,
  timeoutMs: 1000,
};
async function local(handler: http.RequestListener) {
  const s = http.createServer(handler);
  servers.push(s);
  await new Promise<void>((done) => s.listen(0, "127.0.0.1", done));
  const addr = s.address() as { port: number };
  return {
    ...config,
    endpoint: config.endpoint.replace("11434", String(addr.port)),
  };
}
const entry = (blockId = uid()) => ({
  operation: "replace_text_span",
  blockId,
  span: 0,
  text: "一段文字。",
});
const reply = (proposals = [entry()], finish_reason = "stop") =>
  Buffer.from(
    JSON.stringify({
      choices: [
        { finish_reason, message: { content: JSON.stringify({ proposals }) } },
      ],
    }),
  );
const mac = process.platform === "darwin";
it("T39 · L3 无法派发或生成任务，L1 不能冒充主笔", async () => {
  const p = fixture(),
    r = new AgentRunner(p);
  for (const provider of ["agy", "opencode", "api"]) {
    await expect(
      r.start({
        ...key(p),
        provider,
        blocks: [p.state.blocks[0].blockId],
        role: "writer",
        remoteConsent: true,
      }),
    ).rejects.toThrow();
    if (provider !== "api")
      await expect(
        r.job({
          ...key(p),
          provider,
          source: "en",
          scope: "all",
          remoteConsent: true,
        }),
      ).rejects.toThrow();
  }
  expect(p.state.runs).toHaveLength(0);
});
it.runIf(mac)(
  "T40 · 两个实际 CLI 写授权外金丝雀，Codex 独立受限，L1 无工具",
  async () => {
    const info = await new Providers(
      uid(),
      new Settings(() => 4173, new Credentials(false), temp()),
    ).directory();
    expect(info.items.find((i) => i.name === "codex")?.level).toBe("L2");
    for (const name of ["agy", "opencode"]) {
      const row = info.items.find((i) => i.name === name);
      expect(row).toMatchObject({ level: "L3", ready: false });
      if (row?.path) expect(row).toMatchObject({ probe: "writable" });
    }
    expect(info.items.find((i) => i.name === "api")).toMatchObject({
      level: "L1",
      ready: false,
    });
  },
  20000,
);
it("T41 · 三种 CLI 拒绝跨项目、提供方、权限、角色或版本恢复", () => {
  for (const provider of ["codex", "agy", "opencode"] as const) {
    const base = {
      version: "1",
      projectId: uid(),
      provider,
      role: "writer",
      permissionMode: "structured_readonly",
      sandbox: "read-only",
    } as const;
    const s = { ...base, thread_id: provider === "opencode" ? "ses_x" : uid() };
    verifySession(base, s);
    for (const k of Object.keys(base))
      expect(() =>
        verifySession(base, { ...s, [k]: "different" } as Session),
      ).toThrow();
  }
});
it("T41 · AGY 与 OpenCode JSONL 字节级切分、会话与结束帧", () => {
  for (const cli of [new AgyProvider(uid()), new OpenCodeProvider(uid())]) {
    const base = {
      provider: cli.name,
      projectId: uid(),
      version: "1",
      role: "writer",
      permissionMode: "structured_readonly",
      sandbox: "read-only",
    } as const;
    const emit = vi.fn(),
      parser = new CliEvents(base, emit);
    const result = { proposals: [entry()] },
      id = uid(),
      text = JSON.stringify(result);
    const events =
      cli.name === "agy"
        ? [{ type: "result", session_id: id, result: text }]
        : [
            { type: "text", sessionID: id, part: { text } },
            { type: "step_finish", sessionID: id, part: { reason: "stop" } },
          ];
    for (const byte of Buffer.from(
      events.map((e) => JSON.stringify(e)).join("\n"),
    ))
      parser.push(Buffer.from([byte]));
    expect(parser.finish()).toEqual(result);
    expect(emit).toHaveBeenCalledWith("SessionBound", id, {
      ...base,
      thread_id: id,
    });
  }
});
it.skipIf(process.platform === "win32")(
  "T42 · 终止进程组，包括忽略 TERM 的孙进程",
  async () => {
    const dir = temp(),
      ctrl = new AbortController();
    const script =
      'process.on("SIGTERM",()=>{});require("fs").writeFileSync("ready","ok");setTimeout(()=>require("fs").writeFileSync("late","error"),1100)';
    const result = execute(
      process.execPath,
      [
        "-e",
        'require("child_process").spawn(process.execPath,["-e",process.argv[1]],{stdio:"inherit"});setInterval(()=>{},100)',
        script,
      ],
      dir,
      { signal: ctrl.signal },
    );
    await expect.poll(() => fs.existsSync(path.join(dir, "ready"))).toBe(true);
    ctrl.abort();
    await expect(result).rejects.toThrow();
    await wait(650);
    expect(fs.existsSync(path.join(dir, "late"))).toBe(false);
  },
);
it("T43 · 白名单环境、凭据隔离、配置无明文，换目标不转发", async () => {
  const home = temp(),
    vault = new Credentials(false),
    s = new Settings(() => 4173, vault, home);
  const secret = "example-" + uid();
  await s.configure({ ...config, confirm: true });
  const ref = s.read()!.credentialRef;
  await vault.put(ref, secret);
  expect(await vault.get(ref)).toBe(secret);
  expect(
    fs.readFileSync(path.join(home, ".paper-studio/providers.json"), "utf8"),
  ).not.toContain(secret);
  vi.stubEnv("MODEL_API_KEY", secret);
  try {
    const child = await execute(
      process.execPath,
      ["-e", "console.log(JSON.stringify(process.env))"],
      home,
    );
    expect(child.out).not.toContain(secret);
    expect(cleanEnv()).not.toHaveProperty("MODEL_API_KEY");
  } finally {
    vi.unstubAllEnvs();
  }
  await s.configure({
    ...config,
    endpoint: config.endpoint.replace("11434", "9000"),
    confirm: true,
  });
  expect(await vault.get(s.read()!.credentialRef)).toBeUndefined();
  await vault.clear(ref);
  expect(await vault.get(ref)).toBeUndefined();
});
it("T44 · 云端混合解析、元数据、另类 IP 和地址混淆拒绝", async () => {
  for (const ip of [
    "::1",
    "127.0.0.2",
    "169.254.169.254",
    "168.63.129.16",
    "100.100.100.200",
    "192.168.0.1",
    "172.31.0.1",
    "10.1.1.1",
    "::ffff:127.0.0.1",
    "fd00::1",
    "fe80::a",
    "2002:7f00:1::",
    "64:ff9b::a00:1",
  ])
    expect(publicIP(ip), ip).toBe(false);
  const c = {
    ...config,
    mode: "cloud_https" as const,
    endpoint: "https://model.example/v1/chat/completions",
  };
  await expect(
    destination(c, 4173, async () => ["8.8.8.8", "10.0.0.1"]),
  ).rejects.toThrow();
  const lookup = vi.fn(async () => ["8.8.8.8"]);
  expect((await destination(c, 4173, lookup)).address).toBe("8.8.8.8");
  expect(lookup).toHaveBeenCalledOnce();
  for (const endpoint of [
    config.endpoint,
    c.endpoint + "?key=x",
    c.endpoint.replace("model", "user@model"),
    c.endpoint.replace("v1", "%2e%2e"),
    "https://0x7f000001/v1/chat/completions",
  ])
    await expect(
      destination({ ...c, endpoint }, 4173, lookup),
    ).rejects.toThrow();
});
it("T45 · 禁止自连、远程地址与重定向", async () => {
  for (const host of [
    "127.0.0.1:4173",
    "[::1]:4173",
    "localhost:1234",
    "127.1:3000",
    "192.168.0.1:8000",
    "example.org:8080",
  ])
    await expect(
      destination(
        { ...config, endpoint: "http://" + host + "/v1/chat/completions" },
        4173,
      ),
    ).rejects.toThrow();
  let visits = 0;
  const target = await local((_, r) => {
    visits++;
    r.end(reply());
  });
  const c = await local((_, r) => {
    r.writeHead(307, { Location: target.endpoint });
    r.end();
  });
  await expect(
    complete(c, 4173, "test", AbortSignal.timeout(2000)),
  ).rejects.toThrow();
  expect(visits).toBe(0);
});
it("T46 · 直连失败不回退，成功进入待审；鉴权和服务绑定", async () => {
  const p = fixture();
  await p.command("mirror", key(p));
  const id = p.state.groups[0].zhBlockIds[0];
  let fail = true,
    requests = 0;
  const c = await local((req, r) => {
    requests++;
    req.resume();
    r.end(fail ? "offline" : reply([entry(id)]));
  });
  const settings = new Settings(() => 4173, new Credentials(false), temp());
  await settings.configure({ ...c, confirm: true });
  const providers = new Providers(p.state.projectId, settings),
    runner = new AgentRunner(p, providers);
  const codex = vi
    .spyOn(providers.codex, "run")
    .mockRejectedValue(Error("must not run"));
  const task: Task = {
    ...key(p),
    provider: "api",
    binding: settings.read()!.binding,
    remoteConsent: true,
    role: "translator",
    blocks: [id],
  };
  for (const binding of ["0".repeat(64), task.binding, task.binding]) {
    await runner.start({ ...task, ...key(p), binding });
    await expect
      .poll(() => p.state.runs.at(-1)?.status, { timeout: 8000 })
      .toBe(fail ? "failed" : "succeeded");
    if (requests === 1) {
      expect(p.state.changesets).toHaveLength(0);
      fail = false;
    }
  }
  expect(codex).not.toHaveBeenCalled();
  expect(requests).toBe(2);
  expect(p.state.changesets[0].proposals[0].decision).toBe("pending");
  expect(fs.readFileSync(path.join(p.root, "zh/main.tex"), "utf8")).toBe(
    "A sample paragraph.",
  );
}, 20000);
it("T47 · 截断、非法 JSON、重复、密钥回显、超时、预算与响应超限", async () => {
  const e = entry();
  for (const bytes of [
    reply([e, e]),
    reply([e], "length"),
    Buffer.from("{}"),
    Buffer.from("{"),
    reply([{ ...e, text: "secret" }]),
  ])
    expect(() => parseReply(bytes, "secret")).toThrow();
  const c = await local((_, r) => r.end("a".repeat(9000)));
  await expect(
    complete(c, 4173, "x", AbortSignal.timeout(1000)),
  ).rejects.toThrow();
  await expect(
    complete(
      { ...c, pricePerMillion: 1 },
      4173,
      "x",
      AbortSignal.timeout(1000),
    ),
  ).rejects.toThrow("预算");
  const slow = await local(() => {});
  await expect(
    complete(slow, 4173, "x", AbortSignal.timeout(80)),
  ).rejects.toThrow();
});
const tex =
  "\\documentclass{article}\n\\begin{document}\nA sample paragraph.\n\\end{document}";
it("T55 · 编译参数和输入快照拒绝项目配置、链接与硬链接", () => {
  expect(command("tectonic", "a.tex")).toEqual(
    expect.arrayContaining(["--untrusted", "--only-cached"]),
  );
  expect(command("latexmk", "a.tex").slice(0, 2)).toEqual([
    "-norc",
    "-no-shell-escape",
  ]);
  const p = fixture(tex),
    dir = temp();
  fs.writeFileSync(path.join(p.root, "latexmkrc"), "exit 7;");
  dependencies(p, dir);
  expect(fs.readdirSync(dir)).toEqual(["main.tex"]);
  fs.linkSync(path.join(dir, "main.tex"), path.join(p.root, "escape.tex"));
  expect(() => dependencies(p)).toThrow();
  fs.unlinkSync(path.join(p.root, "escape.tex"));
  fs.symlinkSync(dir, path.join(p.root, "outside"), "junction");
  expect(() => dependencies(p)).toThrow();
});
it.runIf(mac)(
  "T56 / T57 · 同一编译沙箱内进程确实不能跨目录读写或联网",
  async () => {
    const dir = temp(),
      outside = path.join(temp(), "file");
    fs.writeFileSync(outside, "control");
    const { env, policy } = await sandbox(
      dir,
      fs.realpathSync(process.execPath),
      false,
      new AbortController().signal,
    );
    const code =
      'const fs=require("node:fs");try{fs.readFileSync(process.argv[1]);process.exit(2)}catch(e){console.log(e.code)}require("node:net").connect(4173,"127.0.0.1").on("error",e=>console.log(e.code)).on("connect",()=>process.exit(3))';
    const r = await execute(
      "/usr/bin/sandbox-exec",
      ["-p", policy, process.execPath, "-e", code, outside],
      dir,
      { env },
    );
    expect(r.code).toBe(0);
    expect(r.out.trim().split("\n")).toEqual(["EPERM", "EPERM"]);
  },
);
it.runIf(mac)(
  "T57 · 缺包仅提示并保留原文，无隐式联网",
  async () => {
    const src = tex.replace(
      "\\begin",
      "\\usepackage{paperMissingPackageXYZ}\n\\begin",
    );
    const p = fixture(src);
    const r = await new BuildRunner(p).run("en");
    expect(r.status).toBe("编译失败");
    expect(r.diagnostics.some((d) => d.message.includes("依赖"))).toBe(true);
    expect(fs.readFileSync(path.join(p.root, "main.tex"), "utf8")).toBe(src);
  },
  15000,
);
it("T58 · 字体缺失、缺字、绝对路径和环境信息", () => {
  expect(
    diagnostic("Package fontspec Error: font secret not found")?.message,
  ).toContain("字体");
  expect(
    diagnostic("Missing character: There is no X in font abc")?.message,
  ).toContain("缺字");
  const d = diagnostic(
    "error: /Users/private/paper/main.tex:33: Undefined control sequence MODEL_API_KEY=secret",
  );
  expect(JSON.stringify(d)).not.toMatch(/private|secret|Users|API_KEY/);
});
it.runIf(mac)(
  "T59 · 重复合并、超时、取消与清理",
  async () => {
    const p = fixture(tex),
      runner = new BuildRunner(p, 1);
    const first = runner.run("en");
    expect(runner.run("en")).toBe(first);
    const result = await first;
    expect(result.status).toBe("编译失败");
    const next = runner.run("en");
    runner.cancel();
    const aborted = await next;
    expect(aborted.diagnostics[0].message).toContain("取消");
    for (const v of [result, aborted])
      expect(
        fs
          .readdirSync(os.tmpdir())
          .some((k) => k.startsWith("paper-" + v.buildId)),
      ).toBe(false);
  },
  15000,
);
it.runIf(mac)(
  "T60 · 构建中外改、Bib、图片、失败保留 PDF 与 Writer 待审",
  async () => {
    const p = fixture(tex),
      runner = new BuildRunner(p);
    const file = path.join(p.root, "main.tex");
    const building = runner.run("en");
    const timer = setInterval(() => fs.appendFileSync(file, "\n%modified"), 15);
    let r;
    try {
      r = await building;
    } finally {
      clearInterval(timer);
    }
    expect(r.status).toBe("可能过期");
    fs.writeFileSync(file, tex);
    expect(runner.view("en").status).toBe("当前版本");
    for (const name of ["test.bib", "figure.png"]) {
      fs.writeFileSync(path.join(p.root, name), "changed");
      expect(runner.view("en").status).toBe("可能过期");
      fs.unlinkSync(path.join(p.root, name));
    }
    const broken = tex.replace(
      "A sample paragraph.",
      "A sample paragraph.\u007f",
    );
    fs.writeFileSync(file, broken);
    await p.command("rescan", key(p));
    const failure = await runner.run("en");
    expect(failure.assetId).toBe(r.assetId);
    expect(failure.status).toBe("编译失败");
    const i = failure.diagnostics.findIndex((d) => d.line === 3 && d.blockId);
    expect(i).toBeGreaterThanOrEqual(0);
    await new AgentRunner(p, new FixtureProvider()).start({
      ...key(p),
      provider: "fixture",
      ...runner.repair("en", i, failure.buildId!),
    });
    await expect.poll(() => p.state.runs.at(-1)?.status).toBe("succeeded");
    expect(p.state.changesets[0].status).toBe("pending");
    expect(fs.readFileSync(file, "utf8")).toBe(broken);
  },
  20000,
);
it.runIf(mac)(
  "T43 · 随机测试凭据在 macOS 钥匙串新增、独立读取和删除",
  async () => {
    const c = new Credentials(),
      ref = uid().replaceAll("-", "") + uid().replaceAll("-", ""),
      value = uid();
    try {
      const mode = await c.put(ref, value);
      expect(await c.get(ref)).toBe(value);
      if (mode === "系统钥匙串")
        expect(await new Credentials().get(ref)).toBe(value);
      else expect(await new Credentials().get(ref)).toBeUndefined();
    } finally {
      await c.clear(ref);
    }
    expect(await c.get(ref)).toBeUndefined();
  },
  35000,
);

it.runIf(mac)(
  "T58 · 真实缺失字体编译诊断且不改写导言区",
  async () => {
    const source = tex.replace(
      "\\begin",
      "\\usepackage{fontspec}\n\\setmainfont{MissingPaperStudioTestFont}\n\\begin",
    );
    const p = fixture(source);
    const v = await new BuildRunner(p).run("en");
    expect(v.status).toBe("编译失败");
    expect(
      v.diagnostics.some((d) => d.message.includes("字体")),
      JSON.stringify(v),
    ).toBe(true);
    expect(fs.readFileSync(path.join(p.root, "main.tex"), "utf8")).toBe(source);
  },
  15000,
);

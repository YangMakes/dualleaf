import {
  ModelDiscoveryService,
  validateChoice,
  modelList,
  apiKey,
} from "./models";
import type { Invocation } from "./modelArgs";
import type { ModelChoice, ModelCatalog } from "@paper/shared";
import os from "node:os";
import { execute } from "./process";
import { agentUI, type AgentUI } from "@paper/shared";
import { z } from "zod";
import fs from "node:fs";
import path from "node:path";
import {
  agentId,
  connection,
  executables,
  protocols,
  services,
  roles,
  type State,
  type Bindings,
  type AgentRole,
  type ProviderInfo,
  type VerifiedCapabilities,
  type ModelProfile,
  type ProviderConnection,
} from "@paper/shared";
import { check, sha, safe, uid } from "./security";
import { installed, runLocal, protect, type Command } from "./local";
import { codexModel } from "./inference";
import type { Project } from "./project";
import { SandboxExecutor } from "./acp";
import { identity, codexRoute } from "./inference";
import { Settings, complete, destination } from "./direct";
import { gateway } from "./wire";

export const register = z.discriminatedUnion("family", [
  z.strictObject({
    family: z.literal("binary"),
    binary: z.string().regex(/^[a-zA-Z0-9][\w-]{0,60}$/),
    protocol: z.enum(["acp", "cli"]),
    args: z
      .array(
        z.enum([
          "acp",
          "--stdio",
          "--process-per-session",
          "--json",
          "--no-tools",
          "--no-server",
          "--read-only",
        ]),
      )
      .max(6),
    confirm: z.literal(true),
  }),
  z.strictObject({
    family: z.literal("api"),
    preset: agentId,
    protocol: z.enum(protocols),
    config: connection,
    only: z.array(z.string().min(1).max(64)).max(12),
    contextTokens: z.int().min(4096).max(2000000).optional(),
    confirm: z.literal(true),
  }),
]);
type RecordEntry = {
  id: string;
  spec: z.infer<typeof register>;
  address: string;
  identity: string;
  verified?: VerifiedCapabilities;
};
const digest = (x: unknown) => sha(JSON.stringify(x));
import { discover, trusted } from "./binaries";
export { discover, trusted };
const verified = new WeakMap<Settings, Map<string, string>>();
export function migrate(s: State): Bindings {
  return Object.fromEntries(
    roles.map((role) => {
      const ref = s.bindings?.[role];
      return [
        role,
        ref && ref.connectionId !== "mock" && ref.profileId !== "mock"
          ? z
              .strictObject({ connectionId: agentId, profileId: agentId })
              .parse(ref)
          : { connectionId: "unbound", profileId: "unbound" },
      ];
    }),
  ) as Bindings;
}
export function apiBudget(
  c: { model: string; maxTokens: number },
  tokens?: number,
) {
  const window =
    tokens ??
    (/gemini-2.5|gemini-3|gpt-4.1/i.test(c.model)
      ? 1000000
      : /claude|gpt-5/i.test(c.model)
        ? 200000
        : /deepseek|qwen|kimi|gpt-4o|glm-/i.test(c.model)
          ? 128000
          : 64000);
  return Math.min(1800000, Math.max(0, window - c.maxTokens - 3072) * 2);
}
const discovery = new WeakMap<Settings, ModelDiscoveryService>();
export class AgentCatalog {
  get discovery() {
    let d = discovery.get(this.settings);
    if (!d) {
      d = new ModelDiscoveryService(this.settings.home);
      discovery.set(this.settings, d);
    }
    return d;
  }
  async models(refresh = false) {
    const list: ModelCatalog = { ...(await this.discovery.list(refresh)) };
    await Promise.all(
      this.entries().map(async (r) => {
        const a = r.spec;
        if (a.family !== "api") return;
        const key = apiKey(a.preset, a.protocol);
        let ids = (list[key] ?? []).map((x) => x.id);
        if (a.config.mode === "local_endpoint" && this.authorized(r))
          try {
            const local = await this.discovery.local(
              r.identity,
              a.config,
              this.settings.port(),
              a.protocol,
              refresh,
            );
            if (local.length) ids = local;
          } catch {}
        list[r.id] = modelList(key, ids, a.config.model);
      }),
    );
    return list;
  }
  async selection(id: string, role: AgentRole, explicit?: ModelChoice) {
    const choices = this.ui.choices,
      choice =
        choices?.[role] ??
        (role === "translator" ? choices?.writer : undefined);
    let selected =
      explicit ?? (choice?.agent === id ? choice.selection : undefined);
    if (!selected && choice?.agent === id && id !== "api") {
      const d = await this.discovery.list();
      const row = d[id]?.find((m) => m.isDefault);
      if (row)
        selected = {
          modelId: row.id,
          reasoningEffort: row.defaultEffort as ModelChoice["reasoningEffort"],
        };
    }
    if (!selected) return;
    let key = id;
    if (id.startsWith("agent-")) {
      const a = this.get(id).spec;
      check(a.family === "api", "该入口仅支持默认模型");
      key = apiKey(a.preset, a.protocol);
      gateway({ ...a.config, model: selected.modelId }, a.protocol, a.only);
    }
    const rows = await this.discovery.list();
    return validateChoice(key, rows[key] ?? [], selected);
  }

  constructor(
    readonly settings: Settings,
    readonly project?: Project,
  ) {
    if (!verified.has(settings)) verified.set(settings, new Map());
  }
  private authorized(r: RecordEntry) {
    return (
      !!r.verified &&
      r.identity === r.verified.identity &&
      verified.get(this.settings)?.get(r.id) === digest(r)
    );
  }
  private get file() {
    return safe(this.settings.home, ".paper-studio/agents.json");
  }
  entries(): RecordEntry[] {
    if (!fs.existsSync(this.file)) return [];
    const a: RecordEntry[] = JSON.parse(fs.readFileSync(this.file, "utf8"));
    return a.map((r) => ({
      ...r,
      id: agentId.parse(r.id),
      spec: register.parse(r.spec),
    }));
  }
  private put(r: RecordEntry) {
    const rows = this.entries().filter((x) => x.id !== r.id);
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const temp = this.file + "." + uid();
    fs.writeFileSync(temp, JSON.stringify([...rows, r]), {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    fs.renameSync(temp, this.file);
  }
  connection(r: RecordEntry): ProviderConnection {
    const a = r.spec;
    return {
      id: r.id,
      definitionId: a.family === "binary" ? a.binary : a.preset,
      address: r.address,
      credentialRef:
        a.family === "api" ? digest([r.id, r.identity]) : undefined,
    };
  }
  async register(input: unknown) {
    const spec = register.parse(input),
      id = "agent-" + uid();
    let address: string, fingerprint: string;
    if (spec.family === "api") {
      const c = spec.config;
      check(
        spec.preset === "custom" ||
          services.some(
            (p) =>
              p.id === spec.preset &&
              p.endpoint === c.endpoint &&
              p.protocol === spec.protocol,
          ),
        "修改地址请使用自定义 API",
      );
      check(
        c.mode === "local_endpoint" || (c.pricePerMillion > 0 && c.maxCost > 0),
        "云端需配置单价与预算",
      );
      gateway(c, spec.protocol, spec.only);
      await destination(c, this.settings.port(), undefined, spec.protocol);
      address = c.endpoint;
      fingerprint = digest([id, spec]);
    } else {
      address = trusted(spec.binary);
      fingerprint = identity(address, "native", spec.args);
    }
    this.put({ id, spec, address, identity: fingerprint });
    return id;
  }
  get(id: string) {
    const r = this.entries().find((x) => x.id === id);
    check(r, "连接不存在");
    const a = r.spec;
    check(
      a.family === "binary"
        ? trusted(a.binary) === r.address &&
            identity(r.address, "native", a.args) === r.identity
        : r.address === a.config.endpoint && digest([id, a]) === r.identity,
      "程序或配置已变化，请重新登记",
    );
    return r;
  }
  profile(r: RecordEntry): ModelProfile {
    const a = r.spec;
    return {
      id: r.id,
      model: a.family === "api" ? a.config.model : "隔离进程 · 默认模型未知",
      budget:
        a.family === "api" && this.settings.policy.mode === "trusted"
          ? apiBudget(a.config, a.contextTokens)
          : 96000,
      output: "json",
      destination:
        a.family !== "api" || a.config.mode === "local_endpoint"
          ? "unknown"
          : a.only.length
            ? "gateway_restricted"
            : "remote_declared",
      downstream: a.family === "api" ? a.only : undefined,
    };
  }
  async probe(id: string) {
    let row = this.entries().find((x) => x.id === id);
    if (!row) {
      const d = executables.find((x) => x.id === id && x.protocol === "acp");
      check(d?.binary);
      const spec = register.parse({
        family: "binary",
        binary: d.binary,
        args: d.args,
        protocol: d.protocol,
        confirm: true,
      });
      const address = trusted(d.binary);
      row = {
        id,
        address,
        identity: identity(address, "native", d.args!),
        spec,
      };
      this.put(row);
    }
    const r = this.get(row.id),
      a = r.spec;
    const v: VerifiedCapabilities = {
      identity: r.identity,
      version: a.family === "api" ? a.config.model : r.identity.slice(0, 12),
      level: a.family === "api" ? "L1" : "L3",
      ready: false,
      protocol: false,
      isolated: false,
      authenticated: false,
      reason: "尚未验证",
    };
    try {
      if (a.family === "binary") {
        const box = new SandboxExecutor(r.address, a.args);
        v.isolated = await box.matrix();
        v.version = await box.version();
        await box.run(
          'Return exactly {"ok":true} without tools.',
          z.strictObject({ ok: z.literal(true) }),
          AbortSignal.timeout(12000),
          a.protocol,
        );
        v.level = "L2";
      } else {
        const probe = z.strictObject({ ok: z.literal(true) });
        await this.invoke(
          r,
          probe,
          'Return JSON {"ok":true}',
          AbortSignal.timeout(15000),
        );
        v.isolated = true;
      }
      v.ready = v.authenticated = v.protocol = true;
      v.reason = "零工具探针通过";
    } catch (e) {
      const msg = String((e as Error).message);
      v.protocol = msg === "隔离环境未认证";
      v.reason = /^(ACP |隔离|请先配置)/.test(msg) ? msg : "协议或认证未通过";
    }
    this.get(r.id);
    const result = { ...r, verified: v };
    this.put(result);
    verified.get(this.settings)!.set(r.id, digest(result));
    return v;
  }
  private async invoke(
    r: RecordEntry,
    spec: z.ZodType,
    prompt: string,
    signal: AbortSignal,
    options: Invocation = {},
  ) {
    const a = r.spec;
    const body =
      prompt + "\nJSON schema: " + JSON.stringify(z.toJSONSchema(spec));
    if (a.family === "binary")
      return new SandboxExecutor(r.address, a.args).run(
        body,
        spec,
        AbortSignal.any([signal, AbortSignal.timeout(180000)]),
        a.protocol,
      );
    const key = await this.settings.vault.get(
      this.connection(r).credentialRef!,
    );
    check(key || a.config.mode === "local_endpoint", "请先配置凭据");
    const config = {
      ...a.config,
      model: options.selection?.modelId ?? a.config.model,
    };
    const answer = await complete(
      config,
      this.settings.port(),
      body,
      AbortSignal.any([signal, AbortSignal.timeout(a.config.timeoutMs)]),
      key,
      {
        ...a,
        effort: options.selection?.reasoningEffort,
        summary: options.summary,
        reported: options.reported,
        maxInput: Math.max(
          512000,
          apiBudget(config, a.contextTokens) * 2 + 8192,
        ),
      },
    );
    return spec.parse(answer);
  }
  target(r: RecordEntry) {
    const p = this.profile(r);
    return (
      r.address +
      " · " +
      p.destination +
      (p.downstream?.length ? " / " + p.downstream.join(", ") : "")
    );
  }
  command(id: string) {
    const builtin = installed(id);
    if (builtin) return builtin;
    if (!id.startsWith("agent-")) return;
    const r = this.get(id);
    if (r.spec.family === "binary")
      return {
        id,
        bin: r.address,
        address: r.address,
        protocol: r.spec.protocol,
        args: r.spec.args,
        identity: digest(["trusted", r.identity]),
      };
  }
  loginStatus(binding: string | undefined, needed: boolean) {
    if (!binding || this.settings.needsLogin.has(binding) === needed) return;
    if (needed) this.settings.needsLogin.add(binding);
    else this.settings.needsLogin.delete(binding);
    this.project?.event("AgentStatus");
  }
  get ui(): AgentUI {
    const f = safe(this.settings.home, ".paper-studio/agent-ui.json");
    if (!fs.existsSync(f)) return { view: "chat", transport: {} };
    const v = agentUI.parse(JSON.parse(fs.readFileSync(f, "utf8")));
    for (const r of roles)
      if (v.choices?.[r]?.agent === "mock") delete v.choices[r];
    return v;
  }
  saveUI(input: unknown) {
    const v = agentUI.parse(input);
    check(
      !roles.some((r) => v.choices?.[r]?.agent === "mock"),
      "请选择真实服务",
    );
    const f = safe(this.settings.home, ".paper-studio/agent-ui.json");
    fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
    const tmp = f + "." + uid();
    fs.writeFileSync(tmp, JSON.stringify(v), { flag: "wx", mode: 0o600 });
    fs.renameSync(tmp, f);
    return v;
  }
  // Only probe command syntax. Never retry a prompt that may already have reached inference.
  async selectLocal(
    id: string,
    binding: string,
    auto: boolean,
    signal: AbortSignal,
  ): Promise<Command> {
    const cmd = this.command(id);
    check(
      cmd &&
        cmd.identity === binding &&
        this.settings.policy.mode === "trusted",
      "请重新检查本机 Agent 身份",
    );
    if (!auto || !["opencode", "agy"].includes(id)) return cmd;
    const temp = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "studio-check-")),
    );
    try {
      const test = protect(
        cmd.bin,
        [...(id === "opencode" ? ["run"] : []), "--help"],
        [...this.settings.protectedRoots],
      );
      const r = await execute(test.bin, test.args, temp, {
        signal,
        timeout: 5000,
        limit: 150000,
      }).catch(() => undefined);
      signal.throwIfAborted();
      check(
        this.command(id)?.identity === binding &&
          this.settings.policy.mode === "trusted",
        "本机配置变化",
      );
      if (r && supportsNative(id, r.out + r.err)) return cmd;
      const alternative = this.command("acp-" + id);
      if (
        alternative &&
        alternative.address === cmd.address &&
        alternative.bin === cmd.bin
      )
        return alternative;
      return cmd;
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }
  async route(
    project: string,
    id: string,
    p = this.project,
    options: Invocation = {},
  ) {
    const selected = options.selection;
    const reasoningEffort = selected?.reasoningEffort;
    if (this.settings.policy.mode === "trusted") {
      const c = this.command(id);
      if (c)
        return {
          connection: id,
          ...(reasoningEffort ? { reasoningEffort } : {}),
          model:
            selected?.modelId ?? (id === "codex" ? codexModel : "本机默认模型"),
          destination:
            id === "codex"
              ? "OpenAI · 远程推理"
              : id + " · 继承本机登录与配置，可能远程推理",
          identity: c.identity,
          run: async (
            role: AgentRole,
            spec: z.ZodType,
            prompt: string,
            signal: AbortSignal,
            onThread: (id: string) => void,
            repo?: string,
          ) => {
            check(
              p &&
                p.state.projectId === project &&
                this.settings.policy.mode === "trusted" &&
                this.command(id)?.identity === c.identity,
              "本机授权已失效",
            );
            if (repo)
              check(
                repo === p.materials.directory() &&
                  (role === "analyst" || role === "writer"),
              );
            const result = await runLocal(
              c,
              p,
              [...this.settings.protectedRoots],
              role,
              spec,
              prompt,
              signal,
              onThread,
              options,
              repo,
            );
            check(
              this.settings.policy.mode === "trusted" &&
                this.command(id)?.identity === c.identity,
              "本机授权已变化",
            );
            return result;
          },
        };
    }
    if (id === "codex") {
      check(this.settings.policy.mode === "strict", "未找到受支持的本机 Codex");
      return codexRoute(project, selected);
    }
    const r = this.get(id);
    check(this.authorized(r) && r.verified?.ready, "尚未通过探针，不能派发");
    return {
      connection: id,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      model: selected?.modelId ?? this.profile(r).model,
      destination: this.target(r),
      identity: r.identity,
      run: async (
        _role: AgentRole,
        spec: z.ZodType,
        prompt: string,
        signal: AbortSignal,
        _thread: (id: string) => void,
      ) => {
        const fresh = this.get(id);
        check(
          this.authorized(fresh) &&
            fresh.verified?.ready &&
            fresh.identity === r.identity,
        );
        return this.invoke(r, spec, prompt, signal, options);
      },
    };
  }
  directory(): ProviderInfo[] {
    const rows = this.entries();
    const items: ProviderInfo[] = executables
      .filter(
        (d) =>
          !rows.some((x) => x.id === d.id) &&
          (d.id !== "codex" || this.settings.policy.mode === "trusted"),
      )
      .map((d) => {
        const file = discover(d.binary!);
        return {
          name: d.id,
          label: d.name,
          protocol: d.protocol,
          path: file,
          status: file ? "已发现 · 待验证" : "未发现",
          ready: false,
          target: "未授权",
          version: "",
          level: "L3",
        };
      });
    for (const row of rows) {
      let valid = true;
      try {
        this.get(row.id);
      } catch {
        valid = false;
      }
      const v = valid && this.authorized(row) ? row.verified : undefined,
        a = row.spec;
      items.push({
        name: row.id,
        localEndpoint: a.family === "api" && a.config.mode === "local_endpoint",
        label:
          a.family === "api"
            ? (services.find((p) => p.id === a.preset)?.name ?? "自定义 API")
            : (executables.find((d) => d.id === row.id)?.name ?? a.binary),
        protocol: a.protocol,
        profile: this.profile(row),
        verified: v,
        level: v?.level ?? (a.family === "api" ? "L1" : "L3"),
        target: this.target(row),
        version:
          a.family === "binary" ? (v?.version ?? "") : this.profile(row).model,
        path: a.family === "binary" ? row.address : undefined,
        binding: row.identity,
        ready: !!v?.ready,
        status: valid ? (v?.reason ?? "已登记 · 未验证") : "身份变化，已停用",
      });
    }
    if (this.settings.policy.mode === "trusted")
      for (const x of items) {
        if (x.protocol !== "cli" && x.protocol !== "acp") continue;
        try {
          const cmd = this.command(x.name);
          if (!cmd) continue;
          x.trusted = true;
          x.ready = true;
          x.status = this.settings.needsLogin.has(cmd.identity)
            ? "需登录"
            : "本机信任 · 可执行";
          x.binding = cmd.identity;
          x.target =
            x.name === "codex"
              ? "OpenAI · " + codexModel
              : "本机配置 · 可能远程推理";
          x.profile = {
            id: x.name,
            model: x.name === "codex" ? codexModel : "默认模型",
            budget: 96000,
            output: "json",
            destination: x.name === "codex" ? "remote_declared" : "unknown",
          };
        } catch {
          x.ready = false;
          x.status = "入口变化或不支持";
        }
      }
    return items;
  }
}

export function supportsNative(name: string, help: string) {
  return (
    name === "agy"
      ? ["--no-server", "--mode", "--output-format"]
      : ["--standalone", "--agent", "--format"]
  ).every((flag) => help.includes(flag));
}

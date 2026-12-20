import { guard } from "./local";
import { AgentCatalog } from "./catalog";
import { promptFor } from "./codex";
import { codexModel, identity } from "./inference";
import { output, review } from "@paper/shared";
import type {
  Directory,
  ProviderInfo,
  RunSnapshot,
  Session,
  Task,
} from "@paper/shared";
import { AgyProvider, OpenCodeProvider } from "./cli";
import { CodexProvider } from "./codex";
import { Settings, OpenAICompatibleProvider } from "./direct";
import type { Provider, Stream } from "./runner";
import { check } from "./security";

export class Providers implements Provider {
  readonly catalog: AgentCatalog;
  readonly codex: CodexProvider;
  readonly agy: AgyProvider;
  readonly opencode: OpenCodeProvider;
  readonly api: OpenAICompatibleProvider;
  constructor(
    private projectId: string,
    private settings: Settings,
    project?: import("./project").Project,
  ) {
    this.catalog = new AgentCatalog(settings, project);
    this.codex = new CodexProvider(projectId);
    this.agy = new AgyProvider(projectId);
    this.opencode = new OpenCodeProvider(projectId);
    this.api = new OpenAICompatibleProvider(settings);
  }
  async directory(): Promise<Directory> {
    const mode = this.settings.policy.mode;
    const item = this.settings.read(),
      c = item?.config;
    const credential =
      item && (await this.settings.vault.get(item.credentialRef))
        ? "•••• 已配置"
        : "未配置";
    const ready = Boolean(
      c && (c.mode === "local_endpoint" || credential.startsWith("•")),
    );
    const items: ProviderInfo[] = [
      {
        name: "api",
        version: c?.model ?? "",
        level: "L1",
        ready,
        status: ready ? "可用" : c ? "需配置密钥" : "未配置",
        target: c
          ? (c.mode === "local_endpoint"
              ? "本地推理入口（下游未核验）"
              : "远程推理") +
            " / " +
            c.endpoint
          : "直连翻译 · 本地推理或远程推理",
      },
    ];
    const extra = this.catalog.directory();
    if (mode === "trusted")
      return {
        mode,
        ui: this.catalog.ui,
        items: [...extra, ...items],
        connection: c,
        binding: item?.binding,
        credential,
      };
    const [codex, agy, opencode] = await Promise.all([
      this.codex.healthCheck(),
      this.agy.healthCheck(),
      this.opencode.healthCheck(),
    ]);
    items.splice(
      0,
      0,
      {
        ...codex,
        name: "codex",
        level: "capabilities" in codex && codex.capabilities ? "L2" : "L3",
        ready: codex.status === "可用",
        target: "本机调用入口 · 远程推理 / OpenAI",
      },
      {
        ...agy,
        name: "agy",
        ready: false,
        target: "本机调用入口 · Google AGY / 推理未核验",
      },
      {
        ...opencode,
        name: "opencode",
        ready: false,
        target: "本机调用入口 · OpenCode / 推理未核验",
      },
    );
    for (const [k, v] of [
      ["agy", "AGY CLI"],
      ["opencode", "OpenCode CLI"],
    ]) {
      const row = items.find((i) => i.name === k)!;
      row.label = v;
      row.protocol = "cli";
    }
    const itemCodex = items.find((i) => i.name === "codex")!;
    itemCodex.label = "Codex CLI";
    itemCodex.protocol = "cli";
    if (itemCodex.path) {
      itemCodex.binding = identity(itemCodex.path, itemCodex.version, [
        "exec",
        "read-only",
        "no-tools",
        codexModel,
      ]);
      itemCodex.profile = {
        model: codexModel,
        id: "codex",
        budget: 96000,
        output: "json",
        destination: "remote_declared",
      };
    }
    for (const x of extra)
      if (!items.some((i) => i.name === x.name)) items.push(x);
    return {
      mode,
      ui: this.catalog.ui,
      items,
      connection: c,
      binding: item?.binding,
      credential,
    };
  }
  checkRoute(name: string, binding?: string) {
    if (
      (name === "codex" && this.settings.policy.mode === "strict") ||
      name === "api"
    )
      return;
    const row = this.catalog.directory().find((x) => x.name === name);
    check(row?.ready && row.binding === binding, "未通过连接验证或授权已失效");
  }
  async run(
    snap: RunSnapshot,
    t: Task,
    emit: Stream,
    signal: AbortSignal,
    resume?: Session,
  ) {
    check(t.remoteConsent, "需要确认推理服务");
    check(Buffer.byteLength(JSON.stringify(snap)) < 512000, "超出上下文预算");
    if (t.provider === "api") return this.api.run(snap, t, emit, signal);
    const route = await this.catalog.route(
      this.projectId,
      t.provider,
      undefined,
      { selection: t.selection },
    );
    check(
      t.binding === route.identity ||
        (!t.binding &&
          t.provider === "codex" &&
          this.settings.policy.mode === "strict"),
      "请重新确认服务身份",
    );
    if (t.provider === "codex" && this.settings.policy.mode === "trusted") {
      const p = this.catalog.project;
      check(p);
      return guard(p, () =>
        this.codex.structured(
          snap.role,
          true,
          snap.role === "reviewer" ? review : output,
          promptFor(snap, t),
          emit,
          signal,
          resume,
          route.model,
          {},
          route.reasoningEffort,
        ),
      );
    }
    if (t.provider === "codex" && this.settings.policy.mode === "strict")
      return this.codex.structured(
        snap.role,
        true,
        snap.role === "reviewer" ? review : output,
        promptFor(snap, t),
        emit,
        signal,
        resume,
        route.model,
        undefined,
        route.reasoningEffort,
      );
    check(!resume, "不允许复用会话");
    return route.run(
      snap.role,
      snap.role === "reviewer" ? review : output,
      promptFor(snap, t),
      signal,
      () => {},
    );
  }
}

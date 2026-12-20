import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterEach, it, expect, vi } from "vitest";
import {
  modelChoice,
  services,
  type Connection,
  type ModelCatalog,
  type Protocol,
} from "@paper/shared";
import { AgentCatalog } from "../apps/server/src/catalog";
import { Settings } from "../apps/server/src/direct";
import { Conversation } from "../apps/server/src/conversation";
import { Project } from "../apps/server/src/project";
import { ResearchStudio } from "../apps/server/src/research";
import { serve } from "../apps/server/src/http";
import { modelArgs } from "../apps/server/src/modelArgs";
import {
  ModelDiscoveryService,
  validateChoice,
  parseOrca,
  codexDefaults,
  loopbackModels,
} from "../apps/server/src/models";
import { localArgs } from "../apps/server/src/local";
import { encode, decode } from "../apps/server/src/wire";
import { sha } from "../apps/server/src/security";
import { selectedModel, preferred } from "../apps/web/src/agents";
const dirs: string[] = [];
function home() {
  const h = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "m67-")));
  dirs.push(h);
  return h;
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const h of dirs.splice(0))
    fs.rmSync(h, { recursive: true, force: true });
});
const orca = JSON.stringify({
  ok: true,
  result: [
    {
      agent: "antigravity",
      models: [
        {
          id: "gemini-4-neon",
          label: "Neon",
          efforts: [{ value: "high" }, { value: "low" }, { value: "bad" }],
          isDefault: true,
          defaultEffort: "high",
          secret: "hidden",
        },
      ],
    },
  ],
});
const offline = () => new ModelDiscoveryService(home(), async () => "");

it("M6.7 GET models authenticated directory, four CLIs and thirteen service catalogs", async () => {
  const h = home(),
    server = await serve(0, h, false, undefined, undefined, undefined, h);
  try {
    const service = new AgentCatalog(server.settings).discovery;
    vi.spyOn(service, "list").mockResolvedValue(await offline().list());
    const origin = "http://127.0.0.1:" + server.port;
    const url = origin + "/api/models";
    expect((await fetch(url)).ok).toBe(false);
    const { token } = await fetch(origin + "/api/session", {
      method: "POST",
      headers: { origin, "X-Paper-Client": "studio" },
    }).then((r) => r.json());
    const d: ModelCatalog = await fetch(url, {
      headers: { Authorization: "Bearer " + token },
    }).then((r) => r.json());
    for (const id of [
      "codex",
      "agy",
      "claude",
      "opencode",
      ...services.map((s) => "api:" + s.id),
    ]) {
      expect(d[id].length).toBeGreaterThan(1);
      expect(d[id].filter((m) => m.isDefault)).toHaveLength(1);
      for (const m of d[id])
        if (m.defaultEffort)
          expect(m.efforts.some((e) => e.value === m.defaultEffort)).toBe(true);
    }
    expect(d["api:deepseek"].map((m) => m.id)).toContain("deepseek-reasoner");
  } finally {
    await server.close();
  }
});
it("M6.7 Orca aliases, bounded effort values, concurrent cache and manual invalidation", async () => {
  const read = vi.fn(async (key: string) => (key === "orca" ? orca : ""));
  const svc = new ModelDiscoveryService(home(), read);
  const [a, b] = await Promise.all([svc.list(), svc.list()]);
  expect(a).toBe(b);
  expect(a.agy[0].label).toBe("Neon");
  expect(a.agy[0].efforts.map((x) => x.value)).toEqual(["high", "low"]);
  expect(JSON.stringify(parseOrca(orca))).not.toContain("hidden");
  expect(read.mock.calls.filter((c) => c[0] === "orca")).toHaveLength(1);
  await svc.list(true);
  expect(read.mock.calls.filter((c) => c[0] === "orca")).toHaveLength(2);
});
it("M6.7 Standalone discovery ignores credentials, nested TOML and prose", async () => {
  const h = home();
  fs.mkdirSync(path.join(h, ".codex"));
  fs.writeFileSync(
    path.join(h, ".codex/config.toml"),
    'model="gpt-6-astra"\nmodel_reasoning_effort="high"\nkey="fake_secret"\n[project]\nmodel="wrong"',
  );
  expect(codexDefaults(h)).toEqual({
    model: "gpt-6-astra",
    model_reasoning_effort: "high",
  });
  const d = await new ModelDiscoveryService(h, async (name) =>
    name === "opencode"
      ? "lab/custom\nverbose message"
      : name === "gemini"
        ? "gemini-test (test)\n  Context limit: 1024"
        : "broken",
  ).list();
  expect(d.opencode.map((m) => m.id)).toEqual(["lab/custom"]);
  expect(d.gemini[0].id).toBe("gemini-test");
  expect(JSON.stringify(d)).not.toContain("fake_secret");
});
it("M6.7 Agent fallback avoids mock and picks correct per-role selection", async () => {
  const items = ["mock", "agy", "codex"].map((name) => ({
    name,
    level: "L2" as const,
    version: "1",
    ready: true,
    status: "可用",
    target: "",
  }));
  const d = {
    items,
    ui: {
      view: "chat" as const,
      transport: {},
      choices: {
        reviewer: {
          agent: "agy",
          surface: "chat" as const,
          selection: {
            modelId: "gemini-4-neon",
            reasoningEffort: "high" as const,
          },
        },
      },
    },
  };
  expect(preferred(d, "writer", "mock")?.name).toBe("codex");
  expect(preferred(d, "reviewer", "mock")?.name).toBe("agy");
  const list = await offline().list();
  expect(selectedModel(d, list, "reviewer", "agy")?.reasoningEffort).toBe(
    "high",
  );
  expect(selectedModel(d, list, "writer", "agy")?.reasoningEffort).not.toBe(
    "high",
  );
});
it("M6.7 Invalid model ids and cross-model efforts rejected before dispatch", async () => {
  const d = await offline().list();
  for (const modelId of [
    "--help",
    "../secret",
    "foo#bar",
    "a\n-b",
    "https://test",
  ])
    expect(modelChoice.safeParse({ modelId }).success).toBe(false);
  expect(() =>
    validateChoice("agy", d.agy, {
      modelId: "gemini-4-carbon",
      reasoningEffort: "max",
    }),
  ).toThrow();
  expect(() => validateChoice("zcode", [], { modelId: "z" })).toThrow();
  expect(() => validateChoice("acp-agy", [], { modelId: "z" })).toThrow();
  expect(() =>
    validateChoice("opencode", [], { modelId: "no-prefix" }),
  ).toThrow();
  expect(
    validateChoice("codex", d.codex, { modelId: "lab-model" }).modelId,
  ).toBe("lab-model");
});
it("M6.7 Codex concrete argv model and quoted effort", () => {
  expect(
    modelArgs("codex", { modelId: "gpt-6.3-astra", reasoningEffort: "low" }),
  ).toEqual(["-m", "gpt-6.3-astra", "-c", 'model_reasoning_effort="low"']);
});
it.each(["claude", "agy", "gemini", "opencode"])(
  "M6.7 materialized %s launch arguments",
  (id) => {
    const h = home(),
      modelId = id === "opencode" ? "lab/foo" : "abc";
    const { args } = localArgs(
      { id, bin: "test", protocol: "cli", args: [], identity: "", address: "" },
      h,
      h,
      "sample",
      {},
      "",
      { modelId, reasoningEffort: id === "gemini" ? undefined : "high" },
    );
    if (id === "opencode")
      expect(args.slice(-2)).toEqual(["--model", "lab/foo#high"]);
    else if (id === "gemini") expect(args.slice(-2)).toEqual(["-m", "abc"]);
    else expect(args.slice(-4)).toEqual(["--model", "abc", "--effort", "high"]);
  },
);
const c: Connection = {
  mode: "local_endpoint",
  model: "gpt-5.4",
  endpoint: "http://127.0.0.1:31111/v1/chat/completions",
  maxCost: 0,
  maxBytes: 100000,
  pricePerMillion: 0,
  maxTokens: 1200,
  timeoutMs: 2000,
};
const body = (
  protocol: Protocol,
  preset: string,
  effort = "high",
  model = c.model,
) =>
  JSON.parse(
    encode({ ...c, model }, protocol, "test", undefined, [], { effort, preset })
      .body,
  );
it("M6.7 Chat and Responses use distinct reasoning syntax", () => {
  expect(body("openai_chat", "openai")).toMatchObject({
    model: c.model,
    reasoning_effort: "high",
  });
  expect(body("openai_responses", "openai")).toMatchObject({
    model: c.model,
    reasoning: { effort: "high" },
  });
  expect(body("openai_chat", "openai", "off")).not.toHaveProperty(
    "reasoning_effort",
  );
});
it("M6.7 native Chinese inference switches and Ollama flags", () => {
  expect(body("openai_chat", "dashscope", "on").enable_thinking).toBe(true);
  for (const key of ["glm", "ark", "moonshot"])
    expect(body("openai_chat", key, "off").thinking).toEqual({
      type: "disabled",
    });
  expect(body("ollama_native", "ollama", "on").think).toBe(true);
});
it("M6.7 Anthropic budgets and Gemini per-generation options", () => {
  for (const [level, budget] of Object.entries({
    low: 2048,
    medium: 8192,
    high: 16384,
    max: 32768,
  })) {
    const b = body("anthropic_messages", "anthropic", level, "claude-opus-4-6");
    expect(b.thinking).toEqual({ type: "enabled", budget_tokens: budget });
    expect(b.max_tokens).toBeGreaterThan(budget);
  }
  const model = "gemini-3-flash-preview";
  expect(encode({ ...c, model }, "gemini_generate_content", "test").path).toBe(
    "/" + model + ":generateContent",
  );
  expect(
    body("gemini_generate_content", "gemini", "low", model).generationConfig
      .thinkingConfig,
  ).toEqual({ thinkingLevel: "LOW" });
  expect(
    body("gemini_generate_content", "gemini", "off", "gemini-2.5-flash")
      .generationConfig.thinkingConfig.thinkingBudget,
  ).toBe(0);
});
it("M6.7 only public answer enters JSON validation, provider summary separate", () => {
  const value = { answer: "test" },
    summary = vi.fn();
  const bytes = (data: unknown) => Buffer.from(JSON.stringify(data));
  expect(
    decode(
      bytes({
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: JSON.stringify(value),
              reasoning_content: "brief",
            },
          },
        ],
      }),
      "openai_chat",
      undefined,
      { summary },
    ),
  ).toEqual(value);
  expect(summary).toHaveBeenCalledWith("brief");
  expect(
    decode(
      bytes({
        stop_reason: "end_turn",
        content: [
          { type: "thinking", thinking: "brief" },
          { type: "text", text: JSON.stringify(value) },
        ],
      }),
      "anthropic_messages",
    ),
  ).toEqual(value);
  expect(() =>
    decode(
      bytes({
        choices: [
          {
            finish_reason: "stop",
            message: { tool_calls: [{}], content: "{}" },
          },
        ],
      }),
      "openai_chat",
    ),
  ).toThrow();
});
it("M6.7 local catalog protects studio port and cloud destinations", async () => {
  await expect(loopbackModels(c, 31111, "openai_chat")).rejects.toThrow();
  await expect(
    loopbackModels({ ...c, mode: "cloud_https" }, 0, "openai_chat"),
  ).rejects.toThrow();
});
function project() {
  const dir = home();
  fs.writeFileSync(
    path.join(dir, "main.tex"),
    "\\documentclass{article}\n\\begin{document}\nToy.\n\\end{document}",
  );
  const p = new Project(dir),
    cat = new AgentCatalog(
      new Settings(() => 0, undefined, home(), "trusted"),
      p,
    );
  return { p, cat };
}
it("M6.7 remembered grant tied to project, binding, role, skill, model and effort", () => {
  const { p, cat } = project(),
    chat = new Conversation(p, cat);
  const grant = {
    provider: "agent-cloud",
    binding: sha("a"),
    role: "writer",
    selection: { modelId: "gpt-5.4", reasoningEffort: "medium" },
  };
  expect(chat.grant(grant).allowed).toBe(false);
  chat.grant(grant).save();
  expect(chat.grant(grant).allowed).toBe(true);
  for (const delta of [
    { binding: sha("b") },
    { role: "reviewer" },
    { terms: true },
    { selection: { modelId: "gpt-5.4-mini" } },
    { selection: { ...grant.selection, reasoningEffort: "high" } },
  ])
    expect(chat.grant({ ...grant, ...delta }).allowed).toBe(false);
  cat.settings.policy.reset();
  expect(chat.grant(grant).allowed).toBe(false);
});
it("M6.7 research and reviewer manifests carry the pinned selection", async () => {
  const { p, cat } = project();
  vi.spyOn(cat.discovery, "list").mockResolvedValue(await offline().list());
  vi.spyOn(cat, "command").mockImplementation((id) => ({
    bin: "test",
    address: "test",
    protocol: "cli",
    args: [],
    id,
    identity: sha("test"),
  }));
  const selection = { modelId: "gpt-6-astra", reasoningEffort: "high" };
  cat.saveUI({
    view: "chat",
    transport: {},
    choices: { reviewer: { agent: "codex", surface: "chat", selection } },
  });
  const { scope } = await new ResearchStudio(p, cat).prepare({ task: "audit" });
  expect(scope).toMatchObject({
    connection: "codex",
    model: selection.modelId,
    reasoningEffort: "high",
  });
});

it("未配置翻译时推荐主笔与对应模型，不继承会话，不替换失效的明确绑定", async () => {
  const { translatorRoute } = await import("../apps/web/src/agents");
  const d: import("@paper/shared").Directory = {
    mode: "trusted",
    items: [],
    ui: {
      view: "chat",
      transport: {},
      choices: {
        writer: {
          agent: "codex",
          selection: { modelId: "gpt-5.4", reasoningEffort: "high" },
          surface: "chat",
        },
      },
    },
  };
  expect(translatorRoute(d, "unbound", "codex")).toBe("codex");
  expect(selectedModel(d, {}, "translator", "codex")).toEqual({
    modelId: "gpt-5.4",
    reasoningEffort: "high",
  });
  expect(translatorRoute(d, "missing", "codex")).toBe("missing");
  expect(selectedModel(d, {}, "translator", "agy")).toBeUndefined();
  expect(preferred(d, "translator", "mock")).toBeUndefined();
});

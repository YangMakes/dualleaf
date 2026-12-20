import { it, expect, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import {
  blueprint,
  chapters,
  review,
  task,
  protocols,
  services,
  type Connection,
  type DisclosureManifest,
} from "@paper/shared";
import { AcpClient, SandboxExecutor } from "../apps/server/src/acp";
import {
  ContextBroker,
  MaterialsIndexer,
  EvidenceVerifier,
  redact,
} from "../apps/server/src/context";
import {
  AgentCatalog,
  register,
  discover,
  migrate,
  trusted,
} from "../apps/server/src/catalog";
import { Project } from "../apps/server/src/project";
import { ResearchStudio } from "../apps/server/src/research";
import { Settings, Credentials, destination } from "../apps/server/src/direct";
import { encode, decode } from "../apps/server/src/wire";
import { createPaper } from "../apps/server/src/create";
import { uid, sha } from "../apps/server/src/security";
import {
  propose,
  writerPrompt,
  risk,
  serialize,
} from "../apps/server/src/manuscript";
import { applyChapter } from "../apps/server/src/patch";
import { acceptResult } from "../apps/server/src/runner";
import { Materials } from "../apps/server/src/materials";

const tmp: string[] = [];
function temp() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "m5-")));
  tmp.push(dir);
  return dir;
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const mac = process.platform === "darwin";
function acp() {
  const sent: Record<string, unknown>[] = [];
  const client = new AcpClient((x) => sent.push({ ...x }));
  function feed(frame: object) {
    const bytes = Buffer.from(
      JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n",
    );
    for (const b of bytes) client.push(Buffer.from([b]));
  }
  const response = (id: number, result: object) => feed({ id, result });
  const update = (sessionUpdate: string, text: string, sessionId = "abc") =>
    feed({
      method: "session/update",
      params: {
        sessionId,
        update: { sessionUpdate, content: { type: "text", text } },
      },
    });
  const permission = (options: object[]) =>
    feed({
      id: 3,
      method: "session/request_permission",
      params: { sessionId: "abc", options },
    });
  const go = async () => {
    response(1, { protocolVersion: 1 });
    await Promise.resolve();
    response(2, { sessionId: "abc" });
    await Promise.resolve();
  };
  const result = client.run("/empty", "hello", review);
  return { sent, client, feed, response, update, permission, go, result };
}
const valid = { comments: [{ blockId: uid(), body: "问题 👋" }] };
it("T109 ACP UTF-8 byte boundaries and inert stream events", async () => {
  const a = acp();
  await a.go();
  a.update("tool_call", "unsafe");
  a.update("agent_thought_chunk", "unsafe");
  a.update("agent_message_chunk", JSON.stringify(valid));
  a.response(3, { stopReason: "end_turn" });
  expect(await a.result).toEqual(valid);
  expect(a.client.state).toBe("completed");
});
it("T110 no file, terminal or MCP; authentication stops new session", async () => {
  const a = acp();
  expect(a.sent[0].params).toMatchObject({
    clientCapabilities: {
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
    },
  });
  a.response(1, { protocolVersion: 1, authMethods: [{}] });
  await expect(a.result).rejects.toThrow("认证");
  const b = acp();
  await b.go();
  expect(b.sent[1].params).toMatchObject({ mcpServers: [] });
  b.client.cancel();
  await expect(b.result).rejects.toThrow();
});
it("T111 reverse RPC id can match pending prompt id", async () => {
  const a = acp();
  await a.go();
  a.feed({ id: 3, method: "fs/write_text_file", params: {} });
  expect(a.sent.at(-1)).toMatchObject({ id: 3, error: { code: -32601 } });
  a.update("agent_message_chunk", JSON.stringify(valid));
  a.response(3, { stopReason: "end_turn" });
  await a.result;
});
it("T112 permission refusal uses actual optionId", async () => {
  const a = acp();
  await a.go();
  a.permission([
    { kind: "allow_once", optionId: "reject" },
    { kind: "reject_once", optionId: "safe" },
  ]);
  expect(a.sent.at(-1)).toMatchObject({
    result: { outcome: { outcome: "selected", optionId: "safe" } },
  });
  a.permission([]);
  await expect(a.result).rejects.toThrow("安全拒绝");
});
it("T113 cancel drops late messages and result", async () => {
  const a = acp();
  await a.go();
  a.client.cancel();
  a.update("agent_message_chunk", JSON.stringify(valid));
  a.response(3, { stopReason: "end_turn" });
  await expect(a.result).rejects.toThrow();
  expect(a.sent.at(-1)?.method).toBe("session/cancel");
});
it("T114 foreign session and invalid structured reply", async () => {
  const a = acp();
  await a.go();
  a.update("agent_message_chunk", JSON.stringify(valid), "else");
  a.update("agent_message_chunk", '{"proposals":[]}');
  a.response(3, { stopReason: "end_turn" });
  await expect(a.result).rejects.toThrow();
});
const catalog = () =>
  new AgentCatalog(new Settings(() => 4173, new Credentials(false), temp()));
it.runIf(mac)(
  "T115 real sandbox write, unauthorized read and daemon probes",
  async () => {
    expect(await new SandboxExecutor(process.execPath, []).matrix()).toBe(true);
  },
);
it.runIf(mac)(
  "T116 ACP agent has no environment, global config, process-fork or network grants",
  async () => {
    const box = new SandboxExecutor(process.execPath, []);
    await box.isolated(async (dir, env, policy) => {
      expect(env.HOME).toBe(dir);
      expect(env.NODE_OPTIONS).toBeUndefined();
      expect(policy).not.toMatch(/allow (process-fork|network|mach-lookup)/);
      expect(policy).not.toContain(os.homedir());
    });
  },
);
for (const [n, id] of [
  [117, "acp-opencode"],
  [118, "acp-agy"],
] as const)
  it.runIf(mac && !!discover(id.slice(4)))(
    "T" + n + " live " + id + " formal release requires full probe",
    async () => {
      const c = catalog(),
        v = await c.probe(id);
      console.log(id, v.level, v.reason);
      expect(v.isolated).toBe(true);
      expect(v.level).toBe(v.ready ? "L2" : "L3");
      if (!v.ready) await expect(c.route(uid(), id)).rejects.toThrow();
    },
    20000,
  );
it("T119 overlap, grant and revocation", () => {
  const root = temp(),
    m = new Materials(root, uid());
  expect(() =>
    m.grant({ ticket: m.offer(root).ticket, confirm: true }),
  ).toThrow("重叠");
  const { ticket } = m.offer(temp());
  m.grant({ ticket, confirm: true });
  m.revoke();
  expect(() => m.directory()).toThrow();
});
function index(files: Record<string, string>) {
  const root = temp();
  for (const [k, v] of Object.entries(files))
    fs.writeFileSync(path.join(root, k), v);
  return new MaterialsIndexer(root).list();
}
it("T120 tokenizer and keypoint retained; secret, data and model files skipped", () => {
  expect(
    index(
      Object.fromEntries(
        [
          "tokenizer.py",
          "keypoint.py",
          ".env",
          "weights.ckpt",
          "credentials.json",
          "patients.jsonl",
          "raw.csv",
          "id_rsa",
          "weights.pt",
          "private.py",
          "model.safetensors",
        ].map((x) => [x, "test"]),
      ),
    ).map((f) => f.relative),
  ).toEqual(["keypoint.py", "tokenizer.py"]);
});
it("T121 notebooks expose selected input cells only", () => {
  const items = index({
    "a.ipynb": JSON.stringify({
      cells: [
        { cell_type: "code", source: ["ok"], outputs: ["secret"] },
        { cell_type: "markdown", source: ["note"], attachments: ["secret"] },
      ],
    }),
  });
  const b = new ContextBroker().bundle(items, [items[0].id]);
  expect(b).toHaveLength(1);
  expect(JSON.stringify(b)).not.toMatch(/secret|note/);
  expect(Object.isFrozen(b[0])).toBe(true);
});
it("T122 content, paths, keys and privacy removed before disclosure", () => {
  expect(
    redact(
      "api_key='x123'\n/Users/alice/p.py\nabc@example.com\nC:\\Users\\xxx\n13812345678\nBearer secret",
    ),
  ).not.toMatch(/x123|alice|@|xxx|138|secret/);
  const a = index({ "code.py": "a".repeat(100) });
  expect(() => new ContextBroker().bundle(a, [a[0].id], 1)).toThrow();
});
const scope = {
  project: uid(),
  task: "chapter",
  role: "writer" as const,
  connection: "demo",
  model: "m",
  destination: "local",
  identity: sha("test"),
  categories: ["assets"],
};
const manifest: DisclosureManifest = {
  ...scope,
  digest: sha("x"),
  policy: "m5.1",
};
it("T123 exact one-shot bundle digest", () => {
  const c = new ContextBroker(),
    v = c.preview(scope, "x");
  c.consume(v.ticket, manifest);
  expect(() => c.consume(v.ticket, manifest)).toThrow();
  expect(() => c.consume(c.preview(scope, "y").ticket, manifest)).toThrow();
});
it("T124 no role, scope, service or model widening", () => {
  for (const k of Object.keys(manifest)) {
    const c = new ContextBroker(),
      v = c.preview(scope, "x");
    expect(() => c.consume(v.ticket, { ...manifest, [k]: "other" })).toThrow();
  }
});
it("T125 changed material invalidates even if visible excerpt is the same", () => {
  const a = index({ "x.py": "password=123" }),
    b = index({ "x.py": "password=456" });
  expect(a[0].text).toBe(b[0].text);
  expect(() => new ContextBroker().bundle(b, [a[0].id])).toThrow();
});
it("T126 prompt injection cannot carry executable options or grants", () => {
  expect(() =>
    register.parse({
      family: "binary",
      binary: "opencode",
      protocol: "acp",
      args: ["acp", "--plugin=payload"],
      confirm: true,
    }),
  ).toThrow();
  expect(() =>
    blueprint.parse({ ...live.blueprint, mcpServers: ["x"] }),
  ).toThrow();
});
const live = JSON.parse(fs.readFileSync("tests/fixtures/m5/live.json", "utf8"));
const source = path.resolve("examples/research-sample"),
  all = new MaterialsIndexer(source).list(),
  verifier = new EvidenceVerifier();
const evidence = () =>
  verifier
    .rebuild(all, blueprint.parse(live.blueprint))
    .map((e) => ({ ...e, confirmed: true }));
const ev = evidence().find((e) => e.fact)!;
const claim = { ...ev.fact!, evidenceId: ev.id };
it("T127 provenance reconstructed; foreign IDs and self-signed fields rejected", () => {
  const v = verifier.rebuild(all, live.blueprint);
  expect(
    v.every(
      (e) =>
        !e.confirmed &&
        sha(fs.readFileSync(path.join(source, e.relative))) === e.hash,
    ),
  ).toBe(true);
  expect(() => verifier.rebuild([], live.blueprint)).toThrow();
  expect(() =>
    blueprint.parse({
      ...live.blueprint,
      candidates: [{ ...live.blueprint.candidates[0], hash: sha("forged") }],
    }),
  ).toThrow();
});
it("T128 defaults are not execution evidence", () => {
  const c = evidence().find((e) => e.kind === "configuration")!;
  expect(verifier.status({ ...claim, evidenceId: c.id }, [c], all)).toBe(
    "needs_review",
  );
});
it("T129 dataset and subject cannot be transposed", () => {
  expect(verifier.status(claim, [ev], all)).toBe("supported");
  for (const k of ["dataset", "subject", "split"])
    expect(verifier.status({ ...claim, [k]: "other" }, [ev], all)).toBe(
      "contradicted",
    );
});
it("T130 percentage vs points and mismatched metric", () => {
  for (const k of ["metric", "unit"])
    expect(verifier.status({ ...claim, [k]: "pp" }, [ev], all)).toBe(
      "contradicted",
    );
});
it("T131 mean vs best and wrong value", () => {
  expect(verifier.status({ ...claim, aggregation: "best" }, [ev], all)).toBe(
    "contradicted",
  );
  expect(verifier.status({ ...claim, value: 92.1 }, [ev], all)).toBe(
    "contradicted",
  );
});
it("T132 unverified, stale and missing facts", () => {
  expect(verifier.status(claim, [ev], [])).toBe("stale");
  expect(verifier.status(claim, [], all)).toBe("gap");
  expect(verifier.status(claim, [{ ...ev, confirmed: false }], all)).toBe(
    "needs_review",
  );
});
function fixture(template: "blank" | "general" = "blank") {
  const parent = temp(),
    p = new Project(createPaper(parent, { parent, name: "sample", template }));
  const { ticket } = p.materials.offer(source);
  p.materials.grant({ ticket, confirm: true });
  p.state.research = {
    blueprint: live.blueprint,
    evidence: evidence(),
    confirmed: true,
    runs: [],
    plans: [],
    reviews: [],
  };
  return p;
}
function plan(p: Project, chapter = "Method") {
  const data = live.plans.find(
    (x: { chapter: string }) => x.chapter === chapter,
  );
  const a = propose(p.state, chapter, { blocks: data.blocks }, all, {
    runId: uid(),
    manifest,
    created: "test",
  });
  p.state.research!.plans.push(a);
  return a;
}
function apply(p: Project, chapter: string) {
  return p.internal((s, files) =>
    applyChapter(
      p.root,
      s,
      files,
      s.research!.plans.find((a) => a.chapter === chapter)!,
      all,
    ),
  );
}
const raw = (p: Project, file = "main.tex") =>
  fs.readFileSync(p.root + "/" + file, "utf8");
it("T133 empty document accepts first section via transaction", async () => {
  const p = fixture();
  plan(p);
  await apply(p, "Method");
  expect(raw(p)).toContain("\\section{Method}");
  expect(raw(p, "zh/main.tex")).toContain("\\section{方法}");
});
it("T134 existing template heading reused only once", async () => {
  const p = fixture("general");
  plan(p);
  await apply(p, "Method");
  expect(raw(p).match(/\\section\{Methods?\}/g)).toHaveLength(1);
  expect(() => plan(p)).toThrow();
});
it("T135 macro injection and paths fail closed", async () => {
  const p = fixture(),
    a = plan(p);
  a.blocks[1].en = "\\input{/etc/passwd}";
  await expect(apply(p, "Method")).rejects.toThrow();
  expect(() =>
    serialize(
      { ...a.blocks[0], kind: "figure", shared: "../file" },
      "en",
      p.state,
      "needs_review",
    ),
  ).toThrow();
});
it("T136 unsafe numeric prose is replaced by a TODO", () => {
  const p = fixture(),
    a = plan(p),
    b = {
      ...a.blocks[1],
      kind: "paragraph" as const,
      en: "We achieved 99.9%.",
    };
  expect(serialize(b, "en", p.state, risk(b, evidence(), all))).toContain(
    "TODO",
  );
});
it("T137 role-shared IR and recommended order", () => {
  expect(chapters.slice(0, 3)).toEqual(["Method", "Experiments", "Results"]);
  const p = fixture(),
    b = plan(p, "Results").blocks.find((b) => b.kind === "table")!;
  for (const lang of ["zh", "en"] as const)
    expect(serialize(b, lang, p.state, "supported")).toContain("0.0625");
});
it("T138 independent chapters accepted out of order converge", async () => {
  const papers = [];
  for (const seq of [
    ["Results", "Method"],
    ["Method", "Results"],
  ]) {
    const p = fixture();
    plan(p);
    plan(p, "Results");
    for (const k of seq) await apply(p, k);
    papers.push([raw(p), raw(p, "zh/main.tex")]);
  }
  expect(papers[0]).toEqual(papers[1]);
});
it("T139 stale dependencies cannot be rebased", async () => {
  const p = fixture();
  plan(p);
  p.state.glossary.x = "updated";
  await expect(apply(p, "Method")).rejects.toThrow();
});
it("T140 physical conflict rejects both sides", async () => {
  const p = fixture(),
    old = raw(p);
  plan(p);
  fs.appendFileSync(p.root + "/zh/main.tex", "\n% note");
  await expect(apply(p, "Method")).rejects.toThrow();
  expect(raw(p)).toBe(old);
});
it("T141 provider failure never runs mock", async () => {
  const p = fixture(),
    c = catalog(),
    studio = new ResearchStudio(p, c);
  await expect(
    studio.preview({ task: "chapter", chapter: "Method" }),
  ).rejects.toThrow();
  p.state.bindings!.writer = { connectionId: "custom", profileId: "custom" };
  vi.spyOn(c, "route").mockResolvedValue({
    ...scope,
    run: async () => {
      throw Error("offline");
    },
  });
  const request = { task: "chapter", chapter: "Method" },
    preview = await studio.preview(request);
  await expect(
    studio.execute({
      request,
      ticket: preview.ticket,
      confirm: true,
      idempotencyKey: uid(),
      expectedRevision: p.state.revision,
    }),
  ).rejects.toThrow("未切换");
  expect(p.state.research!.plans).toHaveLength(0);
});
it("T142 real Codex transcript replay, no write before review", async () => {
  const p = fixture(),
    prior = raw(p),
    hash = sha(JSON.stringify(all));
  expect(live.runs).toHaveLength(9);
  expect(
    live.runs.every((r: { threadPersisted: boolean }) => r.threadPersisted),
  ).toBe(true);
  for (const chapter of chapters) plan(p, chapter);
  expect(raw(p)).toBe(prior);
  for (const c of [...chapters].reverse()) await apply(p, c);
  expect(raw(p)).toContain("0.0625");
  expect(raw(p, "zh/main.tex")).toContain("0.25");
  expect(sha(JSON.stringify(new MaterialsIndexer(source).list()))).toBe(hash);
}, 20000);
it("T143 reviewer decomposition, plan gate and verification transcript", async () => {
  const p = fixture(),
    studio = new ResearchStudio(p, catalog());
  p.state.bindings!.writer = { connectionId: "test", profileId: "test" };
  vi.spyOn(studio.catalog, "route").mockResolvedValue({
    ...scope,
    run: async () => ({}),
  });
  await expect(
    studio.preview({ task: "draft_response", target: uid() }),
  ).rejects.toThrow("计划");
  expect(live.rebuttal.runs.map((x: { task: string }) => x.task)).toEqual([
    "decompose_reviews",
    "draft_response",
    "verify_response",
  ]);
  expect(live.rebuttal.issues).toHaveLength(2);
});
const app = "dist/mac/DualLeaf.app/Contents/";
it.runIf(mac)("T144 packaged server includes research and ACP paths", () => {
  const js = fs.readFileSync(app + "Resources/server/main.mjs", "utf8");
  for (const k of [
    "research/preview",
    "session/request_permission",
    "providers/register",
  ])
    expect(js).toContain(k);
});
const local: Connection = {
  mode: "local_endpoint",
  endpoint: "http://127.0.0.1:11434/v1/chat/completions",
  model: "demo",
  timeoutMs: 4000,
  maxTokens: 1200,
  maxBytes: 64000,
  maxCost: 0,
  pricePerMillion: 0,
};
const apiSpec = {
  family: "api",
  preset: "custom",
  protocol: "openai_chat",
  only: [],
  config: local,
  confirm: true,
};
it("T145 user-specified binary must be a trusted basename", () => {
  for (const file of ["../bin", "/tmp/x", "C:\\x.exe", "bin;pwd", "foo.sh"])
    expect(() => trusted(file)).toThrow();
});
it("T146 no shell, parser or installation hooks", () => {
  for (const x of ["postinstall", "script", "parser", "env", "command"])
    expect(register.safeParse({ ...apiSpec, [x]: "exec" }).success).toBe(false);
});
it("T147 program digest changes with argv and version", async () => {
  const { identity } = await import("../apps/server/src/inference");
  const f = temp() + "/bin";
  fs.writeFileSync(f, "first");
  const old = identity(f, "1", ["acp"]);
  expect(identity(f, "2", ["acp"])).not.toBe(old);
  expect(identity(f, "1", [])).not.toBe(old);
  fs.writeFileSync(f, "replacement");
  expect(identity(f, "1", ["acp"])).not.toBe(old);
});
it("T148 no trust from project or SKILL.md", () => {
  const c = catalog(),
    root = temp();
  fs.writeFileSync(root + "/SKILL.md", "register: evil");
  fs.writeFileSync(root + "/agents.json", "[]");
  new Materials(root, uid(), c.settings.home).preview(root);
  expect(c.entries()).toEqual([]);
});
it("T149 installation cannot assert verified capabilities", async () => {
  const c = catalog();
  await expect(
    c.register({ ...apiSpec, verified: { ready: true } }),
  ).rejects.toThrow();
  const id = await c.register(apiSpec);
  await expect(c.route(uid(), id)).rejects.toThrow();
});
it("T150 connections cannot be silently replaced", async () => {
  const c = catalog(),
    id = await c.register(apiSpec),
    file = c.settings.home + "/.paper-studio/agents.json";
  const rows = c.entries();
  rows[0].address = "https://other.invalid";
  fs.writeFileSync(file, JSON.stringify(rows));
  expect(() => c.get(id)).toThrow();
});
it("T151 migration preserves history, independent references only", async () => {
  const p = fixture(),
    before = raw(p);
  delete p.state.bindings;
  const refs = migrate(p.state);
  expect(Object.keys(refs)).toHaveLength(4);
  p.state.bindings = refs;
  const studio = new ResearchStudio(p, catalog());
  await studio.command("bindings", {
    expectedRevision: p.state.revision,
    idempotencyKey: uid(),
    role: "analyst",
    connectionId: "codex",
  });
  const restored = new Project(p.root);
  expect(restored.state.bindings?.analyst.connectionId).toBe("codex");
  expect(restored.state.bindings?.writer.connectionId).toBe("unbound");
  expect(raw(p)).toBe(before);
  expect(JSON.stringify(restored.state.bindings)).not.toMatch(
    /credential|endpoint|token|path/,
  );
});
it("T152 static presets, no credentials or requests", () => {
  const spy = vi.spyOn(globalThis, "fetch");
  expect(new Set(services.map((x) => x.id)).size).toBe(13);
  expect(JSON.stringify(services)).not.toMatch(
    /auth|password|credential|token/i,
  );
  expect(catalog().entries()).toEqual([]);
  expect(spy).not.toHaveBeenCalled();
});
const txt = JSON.stringify(valid);
const responses = [
  { choices: [{ finish_reason: "stop", message: { content: txt } }] },
  {
    status: "completed",
    output: [
      { type: "message", content: [{ type: "output_text", text: txt }] },
    ],
  },
  { stop_reason: "end_turn", content: [{ type: "text", text: txt }] },
  {
    candidates: [{ finishReason: "STOP", content: { parts: [{ text: txt }] } }],
  },
  { done: true, done_reason: "stop", message: { content: txt } },
];
it("T153 five native request, authentication and reply contracts", () => {
  protocols.forEach((p, i) => {
    const req = encode(local, p, "test", "secret");
    expect(req.body).not.toContain("secret");
    expect(
      req.headers[
        [
          "Authorization",
          "Authorization",
          "x-api-key",
          "x-goog-api-key",
          "Authorization",
        ][i]
      ],
    ).toContain("secret");
    expect(Object.keys(JSON.parse(req.body))).toContain(
      ["messages", "input", "messages", "contents", "options"][i],
    );
    expect(
      review.parse(decode(Buffer.from(JSON.stringify(responses[i])), p)),
    ).toEqual(valid);
  });
});
it("T154 local SSRF: no other interface, userinfo, query or studio port", async () => {
  for (const endpoint of [
    "http://localhost:12",
    "http://127.0.0.1:4173",
    "http://0.0.0.0:123",
    "http://user@127.0.0.1:12",
  ])
    await expect(
      destination({ ...local, endpoint: endpoint + "/chat/completions" }, 4173),
    ).rejects.toThrow();
});
it("T155 reject mixed DNS and pin public HTTPS", async () => {
  const c = {
    ...local,
    mode: "cloud_https" as const,
    endpoint: "https://example.org/v1/responses",
  };
  await expect(
    destination(c, 0, async () => ["8.8.8.8", "::1"], "openai_responses"),
  ).rejects.toThrow();
  expect(
    (await destination(c, 0, async () => ["8.8.8.8"], "openai_responses"))
      .address,
  ).toBe("8.8.8.8");
});
it("T156 gateway provider restriction and fallback disabled", () => {
  const c = {
    ...local,
    endpoint: "https://openrouter.ai/api/v1/chat/completions",
  };
  expect(() => encode(c, "openai_chat", "hello")).toThrow();
  expect(
    JSON.parse(encode(c, "openai_chat", "hi", undefined, ["X"]).body).provider,
  ).toMatchObject({ only: ["X"], allow_fallbacks: false });
});
it("T157 two identical endpoints have distinct isolated credential references", async () => {
  const c = catalog(),
    a = c.connection(c.get(await c.register(apiSpec))),
    b = c.connection(c.get(await c.register(apiSpec)));
  await c.settings.vault.put(a.credentialRef!, "test-key-1");
  expect(await c.settings.vault.get(b.credentialRef!)).toBeUndefined();
  expect(JSON.stringify(c.entries())).not.toContain("test-key-1");
});
it("T158 all adapters reject tool calls and incomplete payloads", () => {
  protocols.forEach((p, i) => {
    expect(() =>
      decode(
        Buffer.from(JSON.stringify({ ...responses[i], tool_calls: [{}] })),
        p,
      ),
    ).toThrow();
    expect(() => decode(Buffer.from("{}"), p)).toThrow();
  });
});
it("T159 loopback listener cannot self-declare local inference", async () => {
  const c = catalog(),
    id = await c.register(apiSpec);
  expect(c.profile(c.get(id)).destination).toBe("unknown");
});
it("T160 analyst and reviewer cannot create patches", () => {
  const p = fixture();
  expect(
    task.safeParse({
      role: "analyst",
      provider: "a",
      blocks: [uid()],
      idempotencyKey: uid(),
      expectedRevision: 1,
    }).success,
  ).toBe(false);
  for (const role of ["analyst", "reviewer"])
    expect(() =>
      acceptResult(p.state, { role } as never, { proposals: [] }),
    ).toThrow();
  expect(p.state.changesets).toHaveLength(0);
});
it("T161 writer sees approved summaries only, no raw fragments, paths or private session", () => {
  const p = fixture(),
    r = p.state.research!;
  r.evidence[0].confirmed = false;
  r.evidence[0].claim = "forbidden";
  r.evidence[1].text = "private-source";
  expect(writerPrompt(p.state, "Method")).not.toMatch(
    /forbidden|failure\.log|private-source|thread_id|fragmentHash/,
  );
  r.confirmed = false;
  expect(() => writerPrompt(p.state, "Method")).toThrow();
});
it("T162 open registration → actual loopback probe → role binding → schema validation", async () => {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (b) => (body += b));
    req.on("end", () =>
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify(
                  body.includes("schema") && body.includes("answer")
                    ? { answer: "done" }
                    : { ok: true },
                ),
              },
              finish_reason: "stop",
            },
          ],
        }),
      ),
    );
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    const p = fixture(),
      c = catalog(),
      studio = new ResearchStudio(p, c);
    const address = server.address();
    if (!address || typeof address === "string") throw Error();
    const id = await c.register({
      ...apiSpec,
      config: {
        ...local,
        endpoint: "http://127.0.0.1:" + address.port + "/v1/chat/completions",
      },
    });
    expect((await c.probe(id)).ready).toBe(true);
    const key = () => ({
      expectedRevision: p.state.revision,
      idempotencyKey: uid(),
    });
    await studio.command("bindings", {
      ...key(),
      role: "reviewer",
      connectionId: id,
    });
    const request = { task: "audit" },
      v = await studio.preview(request);
    await studio.execute({
      ...key(),
      request,
      ticket: v.ticket,
      confirm: true,
    });
    expect(p.state.research!.reviews[0].answer).toBe("done");
    await expect(
      studio.execute({ ...key(), request, ticket: v.ticket, confirm: true }),
    ).rejects.toThrow();
  } finally {
    server.close();
  }
});
it("T163 independent role binding does not broaden Analyst privileges", () => {
  const p = fixture(),
    routes = migrate(p.state);
  routes.analyst.connectionId = "custom";
  expect(routes.writer.connectionId).toBe("unbound");
  expect(
    blueprint.safeParse({ ...live.blueprint, proposals: [{}] }).success,
  ).toBe(false);
});
it.runIf(mac)("T164 desktop bundle, catalog UI and disk image budget", () => {
  const files = fs.readdirSync(app, { recursive: true, encoding: "utf8" });
  expect(files.some((x) => /node_modules|\.paper-workbench/.test(x))).toBe(
    false,
  );
  const web = files.find((f) => /web\/assets\/index-.*\.js$/.test(f))!;
  expect(fs.readFileSync(app + web, "utf8")).toContain("AGENT CATALOG");
  expect(
    files.reduce((sum, f) => sum + fs.statSync(app + f).size, 0),
  ).toBeLessThanOrEqual(15e6);
  expect(
    fs.statSync("dist/mac/DualLeaf-arm64.dmg").size,
  ).toBeLessThanOrEqual(10e6);
});

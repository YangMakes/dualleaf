import { afterEach, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { roles } from "@paper/shared";
import { Project } from "../apps/server/src/project";
import { createPaper } from "../apps/server/src/create";
import { Settings } from "../apps/server/src/direct";
import { AgentCatalog, apiBudget } from "../apps/server/src/catalog";
import { ResearchStudio } from "../apps/server/src/research";
import { sha, uid } from "../apps/server/src/security";
import { ContextBroker, MaterialsIndexer } from "../apps/server/src/context";
import { excerpt, reconstruct, smart } from "../apps/server/src/repository";
import * as local from "../apps/server/src/local";
import { execute } from "../apps/server/src/process";
import { Providers } from "../apps/server/src/providers";
const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of dirs.splice(0))
    fs.rmSync(d, { recursive: true, force: true });
});
function fixture() {
  const home = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "trust-test-")),
  );
  dirs.push(home);
  const repo = path.join(home, "repo");
  fs.cpSync("examples/research-sample", repo, { recursive: true });
  const p = new Project(
    createPaper(home, { name: "paper", parent: home, template: "blank" }),
  );
  p.materials.grant({ ticket: p.materials.offer(repo).ticket, confirm: true });
  const settings = new Settings(() => 4173, undefined, home, "trusted");
  const catalog = new AgentCatalog(settings, p),
    studio = new ResearchStudio(p, catalog);
  const key = () => ({
    expectedRevision: p.state.revision,
    idempotencyKey: uid(),
  });
  const bind = (role: string, connectionId: string) =>
    studio.command("bindings", { ...key(), role, connectionId });
  return { home, repo, settings, catalog, studio, p, key, bind };
}
const bp = {
  question: "比较训练步数",
  method: "仿射回归",
  outline: ["结果"],
  candidates: [1, 2].map((i) => ({
    relative: "summary.jsonl",
    start: i,
    end: i,
    explanation: "MAE",
    claim: "实测",
  })),
};
const request = { task: "blueprint", reading: "direct" };
function installed() {
  vi.spyOn(local, "installed").mockImplementation((id) => ({
    id,
    address: "/controlled/" + id,
    bin: id,
    args: [],
    protocol: "cli",
    identity: sha(id),
  }));
}
it("T165 global mode persists outside projects and strict clears durable grants", () => {
  const { settings, home } = fixture();
  settings.policy.remember(sha("grant"), sha("scope"), home);
  const other = new Settings(() => 0, undefined, home);
  expect(other.policy.mode).toBe("trusted");
  expect(other.policy.has(sha("grant"))).toBe(true);
  other.policy.reset("strict");
  expect(settings.policy.mode).toBe("strict");
  expect(settings.policy.has(sha("grant"))).toBe(false);
  expect(fs.statSync(home + "/.paper-studio/security.json").mode & 0o777).toBe(
    0o600,
  );
});
it("T166 all six local commands can bind to all four roles without granting verified L2", async () => {
  installed();
  const { p, settings, bind } = fixture();
  const d = await new Providers(p.state.projectId, settings, p).directory();
  for (const id of ["codex", "agy", "opencode", "gemini", "claude", "zcode"]) {
    const row = d.items.find((x) => x.name === id);
    expect(row).toMatchObject({
      ready: true,
      trusted: true,
      status: "本机信任 · 可执行",
    });
    expect(row?.verified).toBeUndefined();
    for (const role of roles) await bind(role, id);
    expect(
      roles.every((role) => p.state.bindings?.[role].connectionId === id),
    ).toBe(true);
  }
});
it("T167 original L3 gates and 48 KB broker remain enforced after switching to strict", async () => {
  installed();
  const { catalog, settings, studio, bind } = fixture();
  await bind("analyst", "opencode");
  const ticket = await studio.preview(request);
  settings.policy.reset("strict");
  expect(catalog.directory().find((x) => x.name === "opencode")?.ready).toBe(
    false,
  );
  await expect(bind("analyst", "agy")).rejects.toThrow();
  await expect(studio.preview(request)).rejects.toThrow();
  expect(ticket.canRemember).toBe(true);
  expect(() =>
    new ContextBroker().bundle(
      [{ id: "a", text: "b".repeat(48001) } as never],
      ["a"],
    ),
  ).toThrow();
});
it("T168 direct reader uses real line ranges past the broker limits, rejects forged provenance and links", () => {
  const { repo } = fixture();
  const data = "print(1)\n".repeat(100000) + "last";
  fs.writeFileSync(repo + "/analysis.jl", data);
  const range = { relative: "analysis.jl", start: 100001, end: 100001 };
  expect(excerpt(repo, range)).toMatchObject({
    text: "last",
    hash: sha(data),
    fragmentHash: sha("last"),
  });
  fs.symlinkSync(repo + "/analysis.jl", repo + "/link");
  for (const relative of [
    "../paper/main.tex",
    "link",
    ".git/config",
    "/etc/passwd",
    ".env",
    "weights.pt",
  ])
    expect(() => excerpt(repo, { relative, start: 1, end: 1 })).toThrow();
  expect(() => excerpt(repo, { ...range, end: 100002 })).toThrow();
  expect(() =>
    reconstruct(repo, {
      ...bp,
      candidates: [{ ...bp.candidates[0], hash: "fake" }],
    }),
  ).toThrow();
});
it("T169 directory access is explicit, evidence starts unconfirmed, stored grants expire on change", async () => {
  installed();
  const { studio, p, repo, key, bind } = fixture(),
    run = vi.spyOn(local, "runLocal").mockResolvedValue(bp);
  await bind("analyst", "opencode");
  const v = await studio.preview(request);
  expect(v.remembered).toBe(false);
  const original = p.state.versions;
  await studio.execute({
    ...key(),
    request,
    confirm: true,
    remember: true,
    ticket: v.ticket,
  });
  expect(run.mock.calls[0].at(-1)).toBe(repo);
  expect(p.state.versions).toEqual(original);
  const r = p.state.research!;
  expect(r.evidence.map((e) => e.fact?.value)).toEqual([0.25, 0.0625]);
  expect(r.evidence.some((e) => e.confirmed)).toBe(false);
  const repeat = await studio.preview(request);
  expect(repeat.remembered).toBe(true);
  fs.appendFileSync(repo + "/summary.jsonl", " ");
  expect((await studio.preview(request)).remembered).toBe(false);
  await expect(
    studio.command("research/confirm", {
      ...key(),
      confirm: true,
      ids: [r.evidence[0].id],
    }),
  ).rejects.toThrow();
  await studio.command("materials/revoke", {});
  await expect(studio.preview(request)).rejects.toThrow();
});
it("T170 remembered chapter permission is scoped to writer, directory, assets and connection", async () => {
  installed();
  const { studio, p, key, bind } = fixture();
  vi.spyOn(local, "runLocal")
    .mockResolvedValueOnce(bp)
    .mockResolvedValueOnce({
      blocks: [
        {
          kind: "section",
          en: "Results",
          zh: "结果",
          shared: "",
          rows: [],
          evidenceIds: [],
        },
        {
          kind: "paragraph",
          en: "The configurations differ.",
          zh: "两次配置不同。",
          shared: "",
          rows: [],
          evidenceIds: [],
        },
      ],
    });
  for (const role of ["analyst", "writer"]) await bind(role, "agy");
  const v = await studio.preview(request);
  await studio.execute({
    ...key(),
    request,
    confirm: true,
    remember: true,
    ticket: v.ticket,
  });
  await studio.command("research/confirm", {
    ...key(),
    confirm: true,
    ids: p.state.research!.evidence.map((e) => e.id),
  });
  const chapter = { task: "chapter", chapter: "Results" };
  const w = await studio.preview(chapter);
  expect(w.remembered).toBe(false);
  const before = structuredClone(p.state.versions);
  await studio.execute({
    ...key(),
    request: chapter,
    confirm: true,
    remember: true,
    ticket: w.ticket,
  });
  expect(p.state.research?.plans[0].decision).toBe("pending");
  expect(
    (await studio.preview({ ...chapter, chapter: "Method" })).remembered,
  ).toBe(true);
  expect(p.state.versions).toEqual(before);
  await bind("writer", "opencode");
  expect((await studio.preview(chapter)).remembered).toBe(false);
});
it("T171 effective API window controls smart selection and sensitive content stays filtered", () => {
  const { repo } = fixture();
  fs.writeFileSync(repo + "/app.tsx", "const local = 1;\n".repeat(7000));
  fs.writeFileSync(repo + "/secret.pt", "weights");
  fs.writeFileSync(repo + "/.env", "sensitive");
  const items = new MaterialsIndexer(repo).list(true);
  const budget = apiBudget({ model: "custom", maxTokens: 4096 }, 128000);
  const result = smart(items, budget);
  expect(result.reduce((a, f) => a + f.text.length, 0)).toBeGreaterThan(48000);
  expect(result[0].category).toBe("aggregate");
  expect(result.some((f) => /secret|env/.test(f.relative))).toBe(false);
  expect(smart(items, 3000).length).toBeLessThan(result.length);
});
it("T172 manuscript additions, changes and deletions alert even on CLI failure", async () => {
  const { p } = fixture(),
    event = vi.spyOn(p, "event");
  for (const change of [
    () => fs.writeFileSync(p.root + "/extra", "x"),
    () => fs.unlinkSync(p.root + "/extra"),
    () => fs.appendFileSync(p.root + "/main.tex", "external"),
  ]) {
    await expect(
      local.guard(p, async () => {
        change();
        throw Error("CLI failed");
      }),
    ).rejects.toThrow("原稿完整性告警");
  }
  expect(
    event.mock.calls.filter((c) => c[0] === "IntegrityAlert"),
  ).toHaveLength(3);
});
it.runIf(process.platform === "darwin")(
  "T173 real child reads repository but cannot modify it or open manuscript",
  async () => {
    const { repo, p } = fixture();
    const cmd = local.protect(
      process.execPath,
      [
        "-e",
        'const fs=require("fs");fs.readFileSync("train.py");for(const f of [()=>fs.appendFileSync("train.py","x"),()=>fs.readFileSync(process.argv[1])]){try{f();process.exit(2)}catch(e){if(e.code!=="EPERM")throw e}}',
        p.root + "/main.tex",
      ],
      [p.root],
      repo,
    );
    expect((await execute(cmd.bin, cmd.args, repo)).code).toBe(0);
  },
);
it("T174 provider-specific terminal frames, failure states and no raw secrets in errors", () => {
  const answer = '{"ok":true}';
  const frames = {
    zcode: [{ response: answer }],
    agy: [{ event: "result", result: { status: "SUCCESS", response: answer } }],
    gemini: [
      { type: "message", role: "assistant", content: answer },
      { type: "result", status: "success" },
    ],
    opencode: [
      { type: "text", part: { text: answer } },
      { type: "step_finish", part: { reason: "stop" } },
    ],
    claude: [{ type: "result", subtype: "success", result: answer }],
  };
  for (const [id, events] of Object.entries(frames))
    expect(
      local.decode(
        id,
        events.map((x) => JSON.stringify(x)).join("\n"),
        () => {},
      ),
    ).toEqual({ ok: true });
  expect(() =>
    local.decode(
      "claude",
      '{"is_error":true,"result":"CodingPlan token secret"}',
      () => {},
    ),
  ).toThrow("模型订阅");
  expect(() =>
    local.decode("opencode", '{"type":"text","part":{"text":"{}"}}', () => {}),
  ).toThrow();
});

it("T175 per-project directory memory refuses replacement and revocation leaves other projects alone", () => {
  const { settings, repo, home } = fixture();
  const a = sha("a"),
    b = sha("b");
  settings.policy.remember(sha("A"), a, repo);
  settings.policy.remember(sha("B"), b, home);
  const loaded = new Settings(() => 0, undefined, home).policy;
  expect(loaded.directory(a)).toBe(repo);
  fs.renameSync(repo, repo + "-old");
  fs.mkdirSync(repo);
  expect(loaded.directory(a)).toBeUndefined();
  loaded.forget(a);
  expect(loaded.has(sha("B"))).toBe(true);
});
it("T176 a real loopback L1 request receives a window-sized redacted pack, never a directory grant", async () => {
  const { repo, catalog, bind, studio, p, key } = fixture();
  fs.writeFileSync(
    repo + "/simulation.exs",
    "value = 15\n".repeat(11000) + "\npassword=HIDDEN_VALUE",
  );
  const http = await import("node:http");
  let body = "";
  const server = http.createServer((req, res) => {
    body = "";
    req.on("data", (b) => {
      body += b;
    });
    req.on("end", () => {
      const id = JSON.parse(body)
        .messages.at(-1)
        .content.match(/"id":"([a-f0-9]{16})"/)?.[1];
      const answer = id
        ? {
            ...bp,
            candidates: [
              { fragmentId: id, claim: "结果", explanation: "实测" },
            ],
          }
        : { ok: true };
      res.end(
        JSON.stringify({
          choices: [
            {
              message: { content: JSON.stringify(answer) },
              finish_reason: "stop",
            },
          ],
        }),
      );
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error();
    const id = await catalog.register({
      family: "api",
      protocol: "openai_chat",
      preset: "custom",
      only: [],
      confirm: true,
      contextTokens: 128000,
      config: {
        mode: "local_endpoint",
        endpoint: "http://127.0.0.1:" + addr.port + "/v1/chat/completions",
        model: "local",
        maxTokens: 4096,
        timeoutMs: 4000,
        maxBytes: 64000,
        pricePerMillion: 0,
        maxCost: 0,
      },
    });
    expect((await catalog.probe(id)).ready).toBe(true);
    await bind("analyst", id);
    const v = await studio.preview(request);
    expect(v.content.length).toBeGreaterThan(96000);
    await studio.execute({
      ...key(),
      request,
      ticket: v.ticket,
      confirm: true,
    });
    expect(body).not.toContain(repo);
    expect(body).not.toContain("HIDDEN_VALUE");
    expect(p.state.research?.reading).toBe("smart");
    expect(p.state.research?.evidence[0].relative).toBe("summary.jsonl");
  } finally {
    server.close();
  }
});
it.runIf(process.platform === "darwin")(
  "T177 registered ACP and structured CLI have trusted dispatch, never self-certify in strict mode",
  async () => {
    const { catalog, settings } = fixture();
    const binary = ["opencode", "agy", "codex"].find((x) => local.installed(x));
    if (!binary) throw Error("Missing local test binary");
    for (const protocol of ["acp", "cli"]) {
      const id = await catalog.register({
        family: "binary",
        binary,
        protocol,
        args: protocol === "cli" ? ["--json"] : ["acp"],
        confirm: true,
      });
      const row = () => catalog.directory().find((d) => d.name === id);
      expect(row()).toMatchObject({ trusted: true, ready: true });
      settings.policy.reset("strict");
      expect(row()?.ready).toBe(false);
      settings.policy.reset("trusted");
    }
  },
  20000,
);
it("T178 explicit broker mode with a trusted CLI never grants the experiment working directory", async () => {
  installed();
  const { studio, bind, key } = fixture();
  const f = studio.index()[0];
  const run = vi
    .spyOn(local, "runLocal")
    .mockResolvedValue({
      ...bp,
      candidates: [{ fragmentId: f.id, claim: "abc", explanation: "abc" }],
    });
  await bind("analyst", "agy");
  const request = { task: "blueprint", ids: [f.id], reading: "broker" };
  const v = await studio.preview(request);
  expect(v.canRemember).toBe(false);
  await studio.execute({ ...key(), request, ticket: v.ticket, confirm: true });
  expect(run.mock.calls[0].at(-1)).toBeUndefined();
});

import { FixtureProvider } from "./fixture-provider";
import { it, expect, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Project } from "../apps/server/src/project";
import {
  AgentRunner,
  snapshot,
  acceptResult,
  plan,
} from "../apps/server/src/runner";
import {
  reviewTranslations,
  risks,
  replaceSpans,
  lock,
} from "../apps/server/src/translation";
import { TransactionManager, meta, json } from "../apps/server/src/transaction";
import { uid, sha } from "../apps/server/src/security";
import { probeIsolation } from "../apps/server/src/codex";
import { graph } from "../apps/server/src/latex";
import { tableIR } from "../apps/server/src/table";
import { serve } from "../apps/server/src/http";
import type { Proposal, State, Task } from "@paper/shared";
const dirs: string[] = [];
function fixture(files: Record<string, string | Buffer>) {
  const dir = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "m2-a ")),
  );
  dirs.push(dir);
  for (const [k, v] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, k)), { recursive: true });
    fs.writeFileSync(path.join(dir, k), v);
  }
  return dir;
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { force: true, recursive: true });
});
const key = (p: Project) => ({
  expectedRevision: p.state.revision,
  idempotencyKey: uid(),
});
const read = (p: Project, k = "zh/main.tex") =>
  fs.readFileSync(path.join(p.root, k), "utf8");
const prose = "We measure accuracy.\n\nThe model improves accuracy.";
async function seed(text = prose) {
  const p = new Project(fixture({ "main.tex": text }));
  await p.command("mirror", key(p));
  return p;
}
async function draft(p: Project, list = p.state.groups) {
  const t: Task = {
    ...key(p),
    blocks: list.flatMap((g) => g.zhBlockIds),
    role: "translator",
    provider: "fixture",
  };
  const snap = snapshot(p.state, t, uid());
  const v = await new FixtureProvider().run(
    snap,
    t,
    () => {},
    new AbortController().signal,
  );
  await p.internal((s, f) => {
    f[meta + "snapshots/" + snap.runId + ".json"] = json(snap);
    s.runs.push({
      runId: snap.runId,
      role: t.role,
      provider: t.provider,
      status: "succeeded",
      snapshotHash: sha(json(snap)),
      notes: [],
    });
  });
  await p.internal((s) => {
    acceptResult(s, snap, v);
  });
  return p.state.changesets.at(-1)!.proposals;
}
function review(p: Project, ps: Proposal[], single = false) {
  return reviewTranslations(p, {
    ...key(p),
    section: ps[0].translation!.lock.section,
    items: ps.map((x) => ({
      id: x.proposalId,
      version: x.translation!.version,
    })),
    single,
    decision: "accepted",
  });
}
it("T25 · 英文多文件冷启动、M1 状态迁移与去重", async () => {
  const p = new Project(
    fixture({
      "main.tex": "\\input{a}\n\\bibliography{refs}",
      "a.tex": prose,
      "refs.bib": "@article{x,title={Title}}",
    }),
  );
  const old = { ...p.state, schemaVersion: undefined, jobs: undefined };
  fs.writeFileSync(path.join(p.root, meta + "project.json"), json(old));
  const q = new Project(p.root);
  expect(q.state.groups[0].groupId).toBe(old.groups[0].groupId);
  expect(q.state.schemaVersion).toBe(2);
  await q.command("mirror", key(q));
  expect(read(q, "zh/a.tex")).toEqual(prose);
  expect(q.state.bib.x.title).toBe("Title");
  expect(read(q, meta + "objects/" + sha(prose))).toBe(prose);
  for (const k of fs.readdirSync(path.join(p.root, meta + "journals")))
    expect(read(p, meta + "journals/" + k)).not.toContain('"after":');
});
it("T26 · 中文独立入口和英文目录持久化，反向翻译", async () => {
  const raw = "\\section{引言}\n\\input{a}",
    p = new Project(
      fixture({ "zh/main.tex": raw, "zh/a.tex": "我们评估模型。" }),
    );
  expect(p.state.entries?.en).toBeUndefined();
  await expect(p.command("mirror", key(p))).rejects.toThrow();
  await p.command("mirror", { ...key(p), directory: "english" });
  const q = new Project(p.root);
  expect(q.state.entries?.en).toBe("english/main.tex");
  const r = new AgentRunner(q, new FixtureProvider());
  await r.job({ ...key(q), scope: "all", source: "zh", provider: "fixture" });
  await expect
    .poll(() => q.state.jobs![0].status, { timeout: 7000 })
    .toBe("done");
  await review(q, q.state.changesets[0].proposals);
  expect(read(q, "english/a.tex")).toBe("We evaluate the model.");
  expect(read(q)).toBe(raw);
}, 15000);
it("T27 · 拒绝重叠、私有、递归、大小写碰撞", async () => {
  const p = new Project(fixture({ "main.tex": prose, "Target/keep": "safe" }));
  for (const directory of [
    "target",
    "Target",
    "../en",
    "a/b",
    ".git",
    ".paper-workbench",
    "main.tex",
  ])
    await expect(
      p.command("mirror", { ...key(p), directory }),
    ).rejects.toThrow();
  expect(read(p, "Target/keep")).toBe("safe");
});
it("T28 · 多 Span 字节保真，重复与保护节点拒绝", async () => {
  const raw =
    "\ufeff  We use \\textbf{features} with $x$ \\cite[p.~3]{key}\\label{v} % note\r\n";
  const p = await seed(raw),
    ps = await draft(p);
  expect(read(p)).toBe(raw);
  const spans = ps[0].translation!.spans,
    b = p.state.blocks[1];
  expect(() => replaceSpans(b, [...spans, spans[0]])).toThrow();
  expect(() => replaceSpans(b, [...spans, { span: 1, text: "x" }])).toThrow();
  await review(p, ps);
  expect(read(p)).toBe(
    raw
      .replace("We use ", "我们使用 ")
      .replace("features", "特征")
      .replace(" with ", " 与 "),
  );
  expect(p.state.groups[0].syncBaseline).toBeUndefined();
});
for (const [name, k] of [
  ["T29 · 源改", "main.tex"],
  ["T30 · 目标改", "zh/main.tex"],
])
  it(name, async () => {
    const p = await seed(),
      ps = await draft(p);
    fs.writeFileSync(path.join(p.root, k), prose.replace("measure", "report"));
    await expect(review(p, ps)).rejects.toThrow();
    expect(read(p, k)).toContain("report");
    expect(p.state.groups.every((g) => !g.syncBaseline)).toBe(true);
  });
it("T31 · 重绑、术语、映射失效与确认配对", async () => {
  const p = await seed(),
    ps = await draft(p);
  await p.command("alignment/confirm-pair", {
    ...key(p),
    group: p.state.groups[0].groupId,
  });
  expect(p.state.groups[0].syncBaseline).toBeUndefined();
  await expect(review(p, ps)).rejects.toThrow();
  await p.command("glossary", { ...key(p), en: "model", zh: "模型" });
  expect(p.state.changesets[0].proposals[1].validationStatus).toBe(
    "conflicted",
  );
  await p.command("alignment/regroup", {
    ...key(p),
    mode: "split",
    groups: [p.state.groups[0].groupId],
  });
  await expect(review(p, ps)).rejects.toThrow();
});
it("T32 · 审核集合冻结，逐节采纳与幂等", async () => {
  const p = await seed(),
    ps = await draft(p, [p.state.groups[0]]);
  await draft(p, [p.state.groups[1]]);
  await review(p, ps);
  expect(read(p)).toBe("我们测量准确率。\n\nThe model improves accuracy.");
  expect(p.state.changesets[1].proposals[0].decision).toBe("pending");
});
it("T33 · 批量落盘中断后对象恢复，外部源变化阻止完成", async () => {
  const p = await seed(),
    ps = await draft(p);
  p.tx.faultAfter = 1;
  await expect(review(p, ps)).rejects.toThrow("断电");
  const q = new Project(p.root);
  fs.appendFileSync(path.join(p.root, "main.tex"), " external");
  expect(() => q.tx.recover(true)).toThrow("冲突");
  q.tx.recover(false);
  expect(read(q)).toBe(prose);
  expect(read(q, "main.tex")).toContain("external");
});
it("T34 · 252 块按预算切分、暂停后重启、断点续传", async () => {
  const p = await seed(
    Array.from({ length: 252 }, (_, i) => "We evaluate model " + i + ".").join(
      "\n\n",
    ),
  );
  const runner = new AgentRunner(p, new FixtureProvider());
  await runner.job({
    ...key(p),
    scope: "all",
    source: "en",
    provider: "fixture",
  });
  await expect
    .poll(() => p.state.jobs![0].batches[0].status, { timeout: 10000 })
    .toBe("done");
  await runner.control({
    ...key(p),
    job: p.state.jobs![0].id,
    action: "pause",
  });
  await expect
    .poll(() => p.state.jobs![0].batches.some((b) => b.status === "running"), {
      timeout: 5000,
    })
    .toBe(false);
  const q = new Project(p.root),
    r = new AgentRunner(q, new FixtureProvider());
  expect(q.state.jobs![0].status).toBe("paused");
  await r.control({ ...key(q), job: q.state.jobs![0].id, action: "resume" });
  await expect
    .poll(() => q.state.jobs![0].status, { timeout: 160000, interval: 300 })
    .toBe("done");
  expect(q.state.changesets.flatMap((c) => c.proposals)).toHaveLength(252);
  expect(q.state.jobs![0].batches[0].attempts).toBe(1);
  expect(read(q)).toBe(read(q, "main.tex"));
}, 180000);
it("T35 · 六类风险分离，禁止盲采", async () => {
  expect(
    risks(
      "not 1 kg \\cite{x} \\ref{a} model",
      "2 ms \\cite{y} \\ref{b}",
      { model: "模型" },
      "en",
    ),
  ).toHaveLength(6);
  const p = await seed(prose + "\n\nThe gain is 12 ms.");
  await p.command("glossary", { ...key(p), en: "gain", zh: "提升" });
  const ps = await draft(p);
  await expect(review(p, ps)).rejects.toThrow("风险");
  await review(p, ps.slice(0, 2));
  expect(read(p)).toContain("12 ms");
  await review(p, ps.slice(2), true);
  expect(read(p)).toContain("增益为 12 ms。");
});
it("T36 · 双侧外部变更保留原基线", async () => {
  const p = new Project(
    fixture({
      "main.tex": prose,
      "zh/main.tex": "我们测量准确率。\n\n模型提高准确率。",
    }),
  );
  await p.command("alignment/confirm-sync", {
    ...key(p),
    groups: [p.state.groups[0].groupId],
    mode: "confirm",
  });
  const base = p.state.groups[0].syncBaseline;
  for (const k of ["main.tex", "zh/main.tex"])
    fs.writeFileSync(path.join(p.root, k), read(p, k).replace("\n", " 12\n"));
  await p.command("rescan", key(p));
  expect(p.state.groups[0].contentStatus).toBe("both_modified");
  expect(p.state.groups[0].syncBaseline).toEqual(base);
  expect(() => lock(p.state, p.state.groups[0], "en")).toThrow();
});
it("T37 · 前台优先，后台可取消", async () => {
  const p = await seed(),
    r = new AgentRunner(p, new FixtureProvider());
  await r.job({ ...key(p), scope: "all", source: "en", provider: "fixture" });
  await r.job({
    ...key(p),
    scope: "group",
    group: p.state.groups[0].groupId,
    source: "en",
    provider: "fixture",
  });
  await expect
    .poll(() => p.state.runs.length, { timeout: 4000 })
    .toBeGreaterThan(0);
  expect(p.state.jobs![1].batches[0].runId).toBe(p.state.runs[0].runId);
  await r.control({ ...key(p), action: "cancel", job: p.state.jobs![0].id });
  await expect
    .poll(() => p.state.jobs![1].status, { timeout: 5000 })
    .toBe("done");
  expect(p.state.jobs![0].status).toBe("cancelled");
}, 10000);
it("T38 · 写后竞争与受限缺侧补齐", async () => {
  const p = await seed();
  fs.writeFileSync(
    path.join(p.root, "main.tex"),
    prose.replace("\n\n", "\n\nNew text.\n\n"),
  );
  await p.command("rescan", key(p));
  await p.command("insert_counterpart", {
    ...key(p),
    group: p.state.groups[1].groupId,
  });
  expect(read(p)).toContain("New text.");
  const tx = new TransactionManager(p.root);
  const rename = fs.renameSync;
  vi.spyOn(fs, "renameSync").mockImplementation((a, b) => {
    rename(a, b);
    if (b === path.join(p.root, "zh/main.tex"))
      fs.appendFileSync(path.join(p.root, "main.tex"), "x");
  });
  expect(() =>
    tx.commit(
      uid(),
      { "zh/main.tex": Buffer.from("changed") },
      { "main.tex": sha(read(p, "main.tex")) },
    ),
  ).toThrow("冲突");
  expect(tx.pending?.status).toBe("RECOVERY_REQUIRED");
});
it("T40 · Codex 真实沙箱读取成功、写入被拒绝", async () => {
  expect(await probeIsolation()).toBe(true);
}, 15000);
const fig = (name: string) =>
  String.raw`\begin{figure}\includegraphics{${name}}\end{figure}`;
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aXsAAAAASUVORK5CYII=",
  "base64",
);
it("T48 · 仅认证 assetId、拒绝 rel 与越界链接", async () => {
  const dir = fixture({
    "main.tex": [
      fig("x.png"),
      fig("../x.png"),
      fig(".git/x.png"),
      fig(".paper-workbench/x.png"),
      fig("link.png"),
    ].join("\n"),
    "x.png": png,
    ".git/x.png": png,
    ".paper-workbench/x.png": png,
  });
  fs.symlinkSync(
    path.join(fixture({ "x.png": png }), "x.png"),
    path.join(dir, "link.png"),
  );
  const server = await serve(0, dir),
    origin = "http://127.0.0.1:" + server.port;
  try {
    const auth = await fetch(origin + "/api/session", {
      method: "POST",
      headers: { origin, "x-paper-client": "studio" },
    });
    const headers = {
      origin,
      authorization: "Bearer " + (await auth.json()).token,
    };
    const s: State = await (
      await fetch(origin + "/api/projects/open", {
        method: "POST",
        headers,
        body: JSON.stringify({ path: dir }),
      })
    ).json();
    expect(s.blocks.filter((b) => b.assets?.[0]?.assetId)).toHaveLength(1);
    const url =
      origin +
      "/api/projects/" +
      s.projectId +
      "/assets/" +
      s.blocks[0].assets![0].assetId;
    expect((await fetch(url)).status).toBe(401);
    expect((await fetch(url + "?rel=main.tex", { headers })).status).toBe(400);
    const r = await fetch(url, { headers });
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await r.arrayBuffer())).toEqual(png);
  } finally {
    await server.close();
  }
});
it("T49 · 读取时再次校验图片和 PDF 魔数", () => {
  const p = new Project(
    fixture({
      "main.tex": fig("x.png") + fig("y.pdf"),
      "x.png": png,
      "y.pdf": "<html>",
    }),
  );
  fs.writeFileSync(path.join(p.root, "x.png"), "<svg/>");
  for (const b of p.state.blocks)
    expect(() => p.assets.get(b.assets![0].assetId!)).toThrow();
});
it("T50 · SVG 脚本不注册，含歧义路径不回退", () => {
  const p = new Project(
    fixture({
      "main.tex": "\\graphicspath{{a/}{b/}}\n" + fig("x.svg") + fig("y"),
      "x.svg": "<svg><script>alert()</script></svg>",
      "a/y.png": png,
      "b/y.png": png,
    }),
  );
  expect(
    p.state.blocks.filter((b) => b.assets).every((b) => !b.assets![0].assetId),
  ).toBe(true);
});
it("T51 · 大图像素与 PDF 大小限额", () => {
  const large = Buffer.from(png);
  large.writeUInt32BE(32000, 16);
  const dir = fixture({
    "main.tex": fig("x.png") + fig("x.pdf"),
    "x.png": large,
    "x.pdf": "%PDF-1.5",
  });
  fs.truncateSync(path.join(dir, "x.pdf"), 25 * 1024 * 1024);
  const p = new Project(dir);
  for (const b of p.state.blocks)
    expect(() => p.assets.get(b.assets![0].assetId!)).toThrow();
});
it("T52 · 双语独立 graphicspath、多子图、指定页与省略后缀", () => {
  const text =
    "\\graphicspath{{fig/}}\n\\begin{figure*}\\includegraphics[page=2,width=4cm]{x}\\includegraphics{x.png}\\end{figure*}";
  const s = graph(
    fixture({
      "main.tex": text,
      "zh/main.tex": text,
      "fig/x.pdf": "%PDF-1.5\n%%EOF",
      "fig/x.png": png,
      "zh/fig/x.png": png,
    }),
  );
  const [en, zh] = s.blocks.filter((b) => b.assets).map((b) => b.assets!);
  expect(en.map((x) => x.page)).toEqual([2, 1]);
  expect(en[0].assetId).toBe(sha("fig/x.pdf"));
  expect(zh[0].assetId).toBe(sha("zh/fig/x.png"));
  expect(zh[1].assetId).not.toBe(en[1].assetId);
});
it("T53 · 三线表保留跨列、局部分隔线、空格、数学和转义", () => {
  const t = tableIR(
    "\\begin{tabular}{lp{2cm}r}\\toprule\\multicolumn{2}{c}{A \\& B} & C\\\\\\cmidrule(lr){1-2}\\textbf{a} & & $x$\\\\\\bottomrule\\end{tabular}",
  );
  expect(t?.rows[0].cells[0].span).toBe(2);
  expect(t?.rows[1].rule).toEqual([[1, 2]]);
  expect(t?.rows[1].cells[1].nodes).toEqual([]);
  expect(t?.rows[1].cells[2].nodes[0].kind).toBe("math");
});
it("T54 · 复杂表、动态结构与列矛盾降级", () => {
  for (const raw of [
    "\\multirow{2}{*}{a}&b",
    "\\generate{a}&b",
    "1&2&3",
    "\\begin{tabular}{l}x\\end{tabular}&b",
    "\\multicolumn{3}{c}{oops}",
  ])
    expect(
      tableIR("\\begin{tabular}{lr}" + raw + "\\end{tabular}"),
    ).toBeUndefined();
});

it("T31 · 双向同步逐组采纳、基线篡改拒绝", async () => {
  const p = new Project(
    fixture({
      "main.tex": "We evaluate the model.",
      "zh/main.tex": "我们评估模型。",
    }),
  );
  const group = p.state.groups[0].groupId;
  const sync = () =>
    p.command("alignment/confirm-sync", {
      ...key(p),
      mode: "confirm",
      groups: [group],
    });
  await sync();
  const r = new AgentRunner(p, new FixtureProvider());
  for (const source of ["en", "zh"]) {
    const old = p.state.groups[0].syncBaseline;
    await r.job({
      ...key(p),
      provider: "fixture",
      scope: "group",
      source,
      group,
    });
    await expect
      .poll(() => p.state.jobs!.at(-1)!.status, { timeout: 5000 })
      .toBe("done");
    const ps = p.state.changesets.at(-1)!.proposals;
    await expect(review(p, ps)).rejects.toThrow("逐组");
    await review(p, ps, true);
    expect(p.state.groups[0].syncBaseline).toEqual(old);
    await sync();
  }
  const ps = await draft(p);
  fs.appendFileSync(
    path.join(
      p.root,
      meta +
        "baselines/" +
        p.state.groups[0].syncBaseline!.baselineId +
        ".json",
    ),
    " ",
  );
  await expect(review(p, ps, true)).rejects.toThrow("冲突");
}, 15000);
it("T34 · 三次失败停止，手动重跑使用新快照", async () => {
  const p = await seed(),
    r = new AgentRunner(p, new FixtureProvider());
  const mock = vi
    .spyOn(FixtureProvider.prototype, "run")
    .mockRejectedValue(Error("offline"));
  await r.job({ ...key(p), provider: "fixture", source: "en", scope: "all" });
  await expect
    .poll(() => p.state.jobs![0].status, { timeout: 9000 })
    .toBe("failed");
  expect(mock).toHaveBeenCalledTimes(3);
  mock.mockRestore();
  await r.control({ ...key(p), job: p.state.jobs![0].id, action: "retry" });
  await expect
    .poll(() => p.state.jobs![0].status, { timeout: 5000 })
    .toBe("done");
  expect(new Set(p.state.runs.map((r) => r.snapshotHash)).size).toBe(4);
  expect(read(p)).toBe(prose);
}, 18000);
it("T32 · N:M 不拆分、确认集合拒绝少选及版本篡改", async () => {
  const p = await seed();
  await p.command("alignment/regroup", {
    ...key(p),
    mode: "merge",
    groups: p.state.groups.map((g) => g.groupId),
  });
  const batches = plan(p.state, {
    ...key(p),
    provider: "fixture",
    source: "en",
    scope: "all",
  });
  expect(batches[0].groups).toHaveLength(1);
  const ps = await draft(p);
  expect(ps[0].atomicGroupId).toBe(ps[1].atomicGroupId);
  await expect(review(p, [ps[0]])).rejects.toThrow("拆分");
  const forged = structuredClone(ps);
  forged[0].translation!.version = sha("wrong");
  await expect(review(p, forged)).rejects.toThrow("集合");
  await review(p, ps);
  expect(read(p)).toBe("我们测量准确率。\n\n该模型提高了准确率。");
});

it("同步 · 旧版演示翻译在采纳及重开时隔离，保留审计记录", async () => {
  const p = await seed(),
    ps = await draft(p),
    before = read(p);
  await p.internal((s) => {
    s.runs[0].provider = "mock";
    s.bindings!.translator = { connectionId: "mock", profileId: "mock" };
    s.jobs!.push({
      id: uid(),
      scope: "group",
      provider: "mock",
      source: "en",
      batches: [],
      status: "paused",
    });
  });
  await expect(review(p, ps)).rejects.toThrow(/演示/);
  const q = new Project(p.root);
  expect(q.state.bindings!.translator.connectionId).toBe("unbound");
  expect(q.state.jobs![0].status).toBe("cancelled");
  expect(q.state.runs[0].provider).toBe("mock");
  expect(
    q.state.changesets[0].proposals.every((x) => x.decision === "rejected"),
  ).toBe(true);
  await expect(review(q, ps)).rejects.toThrow();
  expect(read(q)).toEqual(before);
});

it("同步 · 不允许旧服务、空绑定、未授权或未就绪连接启动任务", async () => {
  const p = await seed();
  const { Providers } = await import("../apps/server/src/providers");
  const { Settings } = await import("../apps/server/src/direct");
  const settings = new Settings(() => 4173, undefined, fixture({}), "trusted");
  const services = new Providers(p.state.projectId, settings, p),
    r = new AgentRunner(p, services);
  expect(
    (await services.directory()).items.some((i) => i.name === "mock"),
  ).toBe(false);
  for (const provider of ["mock", "unbound", "missing"]) {
    await expect(
      r.job({
        ...key(p),
        provider,
        remoteConsent: true,
        source: "en",
        scope: "all",
      }),
    ).rejects.toThrow();
    await expect(
      r.start({
        ...key(p),
        provider,
        role: "translator",
        remoteConsent: true,
        blocks: p.state.groups[0].zhBlockIds,
      }),
    ).rejects.toThrow();
  }
  await expect(
    r.job({ ...key(p), provider: "api", source: "en", scope: "all" }),
  ).rejects.toThrow(/授权/);
  expect(p.state.jobs).toEqual([]);
  expect(p.state.changesets).toEqual([]);
});

it("同步 · 单侧改字给出旧文，多片段标题拦截占位和中文回显，明确确认后更新基线", async () => {
  const original = "\\title{A Short Guide to\\\\Blue Garden Birds}";
  const p = new Project(
    fixture({
      "main.tex": original,
      "zh/main.tex": "\\title{蓝色花园鸟类简短指南}",
    }),
  );
  const b = p.state.blocks.find((x) => x.lang === "zh")!,
    g = p.state.groups[0];
  await p.command("blocks/" + b.blockId + "/edit", {
    ...key(p),
    expectedSourceHash: b.hash,
    spans: [
      {
        span: b.nodes.findIndex((n) => n.kind === "text"),
        text: "花园鸟类简短指南",
      },
    ],
  });
  const snap = snapshot(
    p.state,
    {
      ...key(p),
      role: "translator",
      blocks: g.enBlockIds,
      provider: "fixture",
    },
    uid(),
  );
  expect(snap.previousSources?.[g.groupId]).toEqual([b.raw]);
  const en = snap.blocks[0];
  const result = (text: string) => ({
    proposals: en.nodes.flatMap((n, span) =>
      n.kind === "text"
        ? [
            {
              span,
              blockId: en.blockId,
              operation: "replace_text_span",
              text: n.raw.includes("Blue") ? text : n.raw,
            },
          ]
        : [],
    ),
  });
  for (const label of [
    "Mock translation · garden birds",
    "模拟译文 · garden birds",
    "花园鸟类简短指南",
  ]) {
    expect(() => acceptResult(p.state, snap, result(label))).toThrow(
      /占位|夹带/,
    );
  }
  expect(p.state.changesets).toHaveLength(0);
  await p.internal((s, f) => {
    s.runs.push({
      runId: snap.runId,
      role: "translator",
      provider: "fixture",
      status: "succeeded",
      notes: [],
      snapshotHash: sha(json(snap)),
    });
    f[meta + "snapshots/" + snap.runId + ".json"] = json(snap);
    acceptResult(s, snap, result("Garden Birds"));
  });
  expect(read(p, "main.tex")).toBe(original);
  const candidate = p.state.changesets[0].proposals[0],
    t = candidate.translation!;
  await reviewTranslations(p, {
    ...key(p),
    items: [{ id: candidate.proposalId, version: t.version }],
    section: t.lock.section,
    decision: "accepted",
    single: true,
    confirmSync: true,
  });
  expect(read(p, "main.tex")).toBe(original.replace("Blue ", ""));
  expect(p.state.groups[0].contentStatus).toBe("unchanged");
  expect(new Project(p.root).state.groups[0].syncBaseline).toBeDefined();
});

it("旧提案隔离引发的内存对齐状态变化不阻塞中文标题首存、连续保存与重开", async () => {
  const p = new Project(
    fixture({
      "main.tex": "\\title{Garden Birds}\n\nWe measure accuracy.",
      "zh/main.tex": "\\title{花园鸟类}\n\n测量准确率。",
    }),
  );
  const paragraph = p.state.groups.find((g) =>
    p.state.blocks.some(
      (b) => b.blockId === g.enBlockIds[0] && b.type === "paragraph",
    ),
  )!;
  await draft(p, [paragraph]);
  await p.internal((s) => {
    s.runs[0].provider = "mock";
  });
  const old = read(p, meta + "alignment.json"),
    en = read(p, "main.tex");
  const q = new Project(p.root);
  expect(read(q, meta + "alignment.json")).toBe(old);
  expect(
    q.state.groups.find((g) => g.groupId === paragraph.groupId)
      ?.translationState,
  ).toBe("accepted");
  expect(
    JSON.parse(old).groups.find(
      (g: { groupId: string }) => g.groupId === paragraph.groupId,
    ).translationState,
  ).toBe("draft");
  for (const text of ["1花园鸟类", "花园鸟类图鉴"]) {
    const title = q.state.blocks.find(
      (b) => b.lang === "zh" && b.type === "title",
    )!;
    await q.command("blocks/" + title.blockId + "/edit", {
      ...key(q),
      expectedSourceHash: title.hash,
      spans: [{ span: title.nodes.findIndex((n) => n.kind === "text"), text }],
    });
    expect(read(q)).toBe("\\title{" + text + "}\n\n测量准确率。");
    expect(read(q, "main.tex")).toBe(en);
    expect(JSON.parse(read(q, meta + "alignment.json")).groups).toEqual(
      q.state.groups,
    );
  }
  const again = new Project(q.root);
  expect(again.state.changesets[0].proposals[0].decision).toBe("rejected");
  expect(again.state.revision).toBe(q.state.revision);
});
it.each(["打开前", "打开后"])(
  "对齐文件在%s被外部修改仍拦截，原稿不动，恢复原版本后可重试",
  async (when) => {
    const p = await seed();
    await draft(p);
    await p.internal((s) => {
      s.runs[0].provider = "mock";
    });
    const f = path.join(p.root, meta + "alignment.json"),
      saved = read(p, meta + "alignment.json"),
      external = saved + "\n",
      src = read(p, "main.tex");
    if (when === "打开前") fs.writeFileSync(f, external);
    const q = new Project(p.root);
    if (when === "打开后") fs.writeFileSync(f, external);
    const b = q.state.blocks.find(
      (b) => b.lang === "en" && b.type === "paragraph",
    )!;
    const save = () =>
      q.command("blocks/" + b.blockId + "/edit", {
        ...key(q),
        expectedSourceHash: b.hash,
        spans: [{ span: 0, text: "We evaluate accuracy." }],
      });
    await expect(save()).rejects.toThrow(/版本冲突 .*alignment.json/);
    expect(read(q, "main.tex")).toBe(src);
    expect(read(q, meta + "alignment.json")).toBe(external);
    fs.writeFileSync(f, saved);
    await save();
    expect(read(q, "main.tex")).toBe(src.replace("measure", "evaluate"));
  },
);

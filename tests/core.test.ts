import { FixtureProvider } from "./fixture-provider";
import { it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Project, note } from "../apps/server/src/project";
import { uid, sha, read, safe, posix } from "../apps/server/src/security";
import {
  snapshot,
  acceptResult,
  decide,
  changes,
} from "../apps/server/src/runner";
import { json, meta, TransactionManager } from "../apps/server/src/transaction";
import { source, adapter, graph } from "../apps/server/src/latex";
const dirs: string[] = [];
function temp() {
  const dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "论文 空格 ")),
  );
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const d of dirs.splice(0))
    fs.rmSync(d, { recursive: true, force: true });
});
const A = "Autumn leaves turn yellow.",
  B = "Birds fly south for winter.",
  C = "Clouds gather over the sea.";
function setup(text = [A, B, C].join("\n\n")) {
  const root = temp();
  fs.mkdirSync(path.join(root, "zh"));
  fs.writeFileSync(path.join(root, "main.tex"), text);
  fs.writeFileSync(
    path.join(root, "zh/main.tex"),
    "秋叶变黄。\n\n候鸟南飞。\n\n海上积云。",
  );
  return new Project(root);
}
const file = (p: Project) => path.join(p.root, "main.tex");
const bytes = (p: Project) => fs.readFileSync(file(p));
const key = (p: Project) => ({
  expectedRevision: p.state.revision,
  idempotencyKey: uid(),
});
async function proposals(p: Project, role: "writer" | "reviewer" = "writer") {
  const task = {
    ...key(p),
    provider: "fixture" as const,
    blocks: p.state.blocks.filter((b) => b.lang === "en").map((b) => b.blockId),
    role,
  };
  const snap = snapshot(p.state, task, uid());
  await p.internal((s, files) => {
    files[meta + "snapshots/" + snap.runId + ".json"] = json(snap);
    s.runs.push({
      runId: snap.runId,
      role,
      provider: task.provider,
      status: "succeeded",
      snapshotHash: sha(json(snap)),
      notes: [],
    });
  });
  const data = await new FixtureProvider().run(
    snap,
    task,
    () => {},
    new AbortController().signal,
  );
  await p.internal((s) => acceptResult(s, snap, data));
  return snap;
}
function apply(p: Project, i: number, k = key(p)) {
  const c = p.state.changesets[0];
  return decide(p, c.runId, c.proposals[i].proposalId, {
    ...k,
    decision: "accepted",
  });
}
async function order(seq: string) {
  const p = setup();
  await proposals(p);
  for (const i of seq) await apply(p, +i);
  expect(p.state.changesets[0].status).toBe("completed");
  return bytes(p);
}
it("T07 · A C B 动态偏移", async () =>
  expect((await order("021")).toString()).toBe(
    [A, B, C].map((x) => "In this study, " + x).join("\n\n"),
  ));
it("T08 · 6 种采纳顺序逐字节比较", async () => {
  const all = await Promise.all(
    ["012", "021", "102", "120", "201", "210"].map(order),
  );
  expect(all.every((b) => b.equals(all[0]))).toBe(true);
});
it("T09 · 同段外部冲突", async () => {
  const p = setup();
  await proposals(p);
  const external = bytes(p)
    .toString()
    .replace(A, A + " Updated.");
  fs.writeFileSync(file(p), external);
  await expect(apply(p, 0)).rejects.toThrow("冲突");
  expect(p.state.changesets[0].proposals[0].validationStatus).toBe(
    "conflicted",
  );
  expect(bytes(p).toString()).toBe(external);
});
it("T10 · 其他段变化重定位", async () => {
  const p = setup();
  await proposals(p);
  fs.writeFileSync(file(p), "New text.\n\n" + bytes(p));
  await apply(p, 2);
  expect(bytes(p).toString()).toBe(
    "New text.\n\n" + [A, B, "In this study, " + C].join("\n\n"),
  );
});
it("T11 · 跨文件崩溃与外改保护", () => {
  const p = setup(),
    tx = p.tx;
  tx.faultAfter = 1;
  expect(() =>
    tx.commit(uid(), {
      "main.tex": Buffer.from("a"),
      "zh/main.tex": Buffer.from("b"),
    }),
  ).toThrow("断电");
  const recovered = new TransactionManager(p.root);
  expect(recovered.pending?.status).toBe("RECOVERY_REQUIRED");
  fs.writeFileSync(file(p), "external");
  expect(() => recovered.recover(false)).toThrow("外部修改");
  expect(bytes(p).toString()).toBe("external");
});
it("T21 · 源码已提交，元数据未提交，重启补齐", async () => {
  const p = setup();
  await proposals(p);
  p.tx.faultAfter = 1;
  await expect(apply(p, 0)).rejects.toThrow("断电");
  const reopened = new Project(p.root);
  expect(reopened.state.recovery).toContain("main.tex");
  await reopened.command("recovery/resolve", {
    ...key(reopened),
    action: "finish",
  });
  expect(reopened.state.changesets[0].proposals[0].applyStatus).toBe("applied");
  expect(reopened.state.blocks[0].raw).toEqual("In this study, " + A);
});

import { Frames, isolation, verifySession } from "../apps/server/src/codex";
import { spawnSync } from "node:child_process";
async function annotated(p: Project, i = 0, quote?: string) {
  await p.internal((s) => {
    s.notes.push(note(s, s.blocks[i], "批注", false, quote));
  });
  return p.state;
}
function external(p: Project, text: string) {
  fs.writeFileSync(file(p), text);
  return new Project(p.root).state;
}
it("T01 · 插入后身份和映射不变", async () => {
  const p = setup(),
    s = await annotated(p),
    v = external(p, "Intro.\n\n" + bytes(p));
  expect(v.groups.slice(1)).toEqual(
    s.groups.map((g) => ({ ...g, order: g.order + 1 })),
  );
  expect(v.blocks[1].blockId).toEqual(s.notes[0].blockId);
  expect(v.notes[0].anchorState).toBe("attached");
});
it("T02 · 删除留墓碑，保留中文", () => {
  const p = setup(),
    g = p.state.groups[1],
    v = external(p, A + "\n\n" + C);
  expect(v.groups[1].tombstones[0].blockId).toBe(g.enBlockIds[0]);
  expect(v.groups[1].zhBlockIds).toEqual(g.zhBlockIds);
  expect(v.groups[1].contentStatus).toBe("en_modified");
  expect(v.groups[1].alignmentStatus).not.toBe("unpaired");
});
it("T03 · 一拆三后续不漂移", () => {
  const p = setup(),
    v = external(
      p,
      bytes(p).toString().replace(A, "Autumn\n\nleaves turn\n\nyellow."),
    );
  expect(v.groups[0].enBlockIds).toHaveLength(3);
  expect(v.groups.slice(1)).toEqual(p.state.groups.slice(1));
});
it("T04 · 相邻合并批注可追溯", async () => {
  const p = setup(),
    s = await annotated(p, 1),
    v = external(p, A + " " + B + "\n\n" + C);
  expect(v.notes[0]).toMatchObject({
    id: s.notes[0].id,
    quote: B,
    anchorState: "attached",
    blockId: v.blocks[0].blockId,
  });
  expect(v.groups[0].structureFlags).toContain("merged");
});
it("T05 · 重复内容不可冒认", async () => {
  const p = setup([A, B, A].join("\n\n")),
    s = await annotated(p, 2);
  const v = external(p, A + "\n\n" + B);
  expect(v.notes[0].anchorState).toBe("needs_reanchor");
  expect(v.blocks[0].blockId).not.toBe(s.blocks[2].blockId);
});
it("T06 · 确认、重开、单边保存不推进基线", async () => {
  const p = setup();
  await annotated(p);
  const s = await p.command("alignment/confirm-sync", {
    ...key(p),
    groups: [p.state.groups[0].groupId],
    mode: "confirm",
  });
  const reopen = new Project(p.root);
  expect(reopen.state).toEqual(s);
  const b = s.blocks[0],
    v = await reopen.command("blocks/" + b.blockId + "/edit", {
      ...key(reopen),
      expectedSourceHash: b.hash,
      span: 0,
      text: "Revised.",
    });
  expect(v.groups[0].syncBaseline).toEqual(s.groups[0].syncBaseline);
  expect(v.groups[0].contentStatus).toBe("en_modified");
});
it("T12 · 审稿拒收写提案且不能提交", async () => {
  const p = setup(),
    orig = bytes(p),
    snap = await proposals(p, "reviewer");
  const attack = {
    proposals: [
      {
        blockId: snap.allowedBlockIds[0],
        operation: "replace_text_span",
        span: 0,
        text: "Attack",
      },
    ],
  };
  expect(() => changes(snap, attack)).toThrow();
  expect(() => acceptResult(p.state, snap, attack)).toThrow();
  await expect(
    decide(p, snap.runId, uid(), { ...key(p), decision: "accepted" }),
  ).rejects.toThrow();
  expect(p.state.changesets).toHaveLength(0);
  expect(bytes(p)).toEqual(orig);
});
it("T13 · 真实保存仅替换授权区间，BOM CRLF 与组合字符", async () => {
  const raw =
    "\ufeff  👩‍🔬 Café \\textbf{bold} $x$ \\cite[p.~3]{key}\\label{l} % comment\r\n\r\nEnd.\r\n";
  const p = setup(raw),
    b = p.state.blocks[0];
  // Two EN paragraphs vs three ZH paragraphs without shared anchors require human confirmation.
  expect(p.state.groups[0].alignmentStatus).toBe("ambiguous");
  await expect(
    p.command("blocks/" + b.blockId + "/edit", {
      ...key(p),
      expectedSourceHash: b.hash,
      span: 2,
      text: "strong",
    }),
  ).rejects.toThrow("歧义");
  await p.command("alignment/confirm-sync", {
    ...key(p),
    groups: [p.state.groups[0].groupId],
    mode: "confirm",
  });
  expect(bytes(p)).toEqual(Buffer.from(raw));
  await p.command("blocks/" + b.blockId + "/edit", {
    ...key(p),
    expectedSourceHash: b.hash,
    span: 2,
    text: "strong",
  });
  expect(bytes(p)).toEqual(Buffer.from(raw.replace("bold", "strong")));
  expect(source(Buffer.from([255])).readonly).toBe(true);
});
it("T14 · 每字节分片和末行无换行", () => {
  const lines: unknown[] = [];
  const frames = new Frames((x) => lines.push(x));
  for (const b of Buffer.from('{"text":"中文🌱"}\r\n{"n":2}'))
    frames.push(Buffer.from([b]));
  frames.end();
  expect(lines).toEqual([{ text: "中文🌱" }, { n: 2 }]);
});
it("T15 · 中文空格路径与 Windows 参数", () => {
  const p = setup();
  expect(p.state.blocks[0].raw).toBe(A);
  expect(posix("章节 内容\\引言.tex")).toBe("章节 内容/引言.tex");
  expect(
    spawnSync(
      process.execPath,
      ["-e", "process.stdout.write(process.argv[1])", file(p)],
      { encoding: "utf8" },
    ).stdout,
  ).toBe(file(p));
});
it("T17 · 越权合法块 ID 与重复补丁", async () => {
  const p = setup(),
    snap = await proposals(p);
  const v = {
    blockId: p.state.blocks.at(-1)!.blockId,
    operation: "replace_text_span",
    span: 0,
    text: "test",
  };
  expect(() => changes(snap, { proposals: [v] })).toThrow("越权");
  v.blockId = snap.allowedBlockIds[0];
  expect(() => changes(snap, { proposals: [v, v] })).toThrow("重复");
});
it("T18 · 引用与公式原子不可替换", async () => {
  const p = setup("Test $x$ and \\cite[p.~3]{key}."),
    snap = await proposals(p);
  for (const [operation, span] of [
    ["replace_text_span", 1],
    ["replace_text_span", 3],
    ["replace_block_text", 0],
  ])
    expect(() =>
      changes(snap, {
        proposals: [
          {
            blockId: snap.allowedBlockIds[0],
            operation,
            span,
            text: "replace",
          },
        ],
      }),
    ).toThrow("保护");
});
it("T19 · 上下文版本警示", async () => {
  const p = setup();
  await proposals(p);
  fs.appendFileSync(path.join(p.root, "zh/main.tex"), "新内容");
  await apply(p, 0);
  expect(p.state.changesets[0].contextChanged).toBe(true);
});
it("T20 · 不安全工具或能力不足时停止，跨角色拒绝恢复", () => {
  const help =
    "--sandbox read-only --ignore-user-config --ignore-rules --output-schema --json --no-subagents --disable --skip-git-repo-check";
  isolation(help);
  expect(() => isolation(help, ["write"])).toThrow();
  expect(() => isolation("")).toThrow();
  const config = {
    provider: "codex",
    version: "1",
    role: "writer",
    projectId: uid(),
    permissionMode: "structured_readonly",
    sandbox: "read-only",
  } as const;
  expect(() =>
    verifySession(config, { ...config, role: "reviewer", thread_id: uid() }),
  ).toThrow();
});
it("T23 · 授权外链接、预埋工作台链接与穿越", () => {
  const p = setup(),
    other = temp();
  fs.symlinkSync(other, path.join(p.root, "escape"), "junction");
  expect(() => safe(p.root, "escape/file.tex")).toThrow();
  expect(() => safe(p.root, "../file.tex")).toThrow();
  const r = temp();
  fs.symlinkSync(other, path.join(r, ".paper-workbench"), "junction");
  expect(() => new TransactionManager(r)).toThrow();
  expect(fs.readdirSync(other)).toEqual([]);
});
it("T24 · 拆分后无法确定选区", async () => {
  const p = setup("echo echo\n\n" + B),
    s = await annotated(p, 0, "echo");
  const v = external(p, "echo\n\necho\n\n" + B);
  expect(v.notes[0]).toMatchObject({
    id: s.notes[0].id,
    body: "批注",
    anchorState: "needs_reanchor",
  });
});
it("ProjectGraph · 嵌套、重复、循环、忽略注释和代码环境", () => {
  const root = temp();
  fs.writeFileSync(
    path.join(root, "main.tex"),
    "% \\input{bad}\n\\begin{verbatim}\\input{bad}\\end{verbatim}\n\\input{a}\n\\input{a}",
  );
  fs.writeFileSync(path.join(root, "a.tex"), "Alpha\n\\include{b}");
  fs.writeFileSync(path.join(root, "b.tex"), "Bravo\n\\input{main}");
  const g = graph(root);
  expect(g.diagnostics).toEqual(["循环引入 main.tex", "循环引入 main.tex"]);
  expect(g.instances).toHaveLength(5);
  expect(g.blocks.filter((b) => b.raw === "Alpha")).toHaveLength(1);
});

import { AgentRunner, type Provider } from "../apps/server/src/runner";
import { once } from "node:events";
it("运行中外改目标和上下文，拒绝采纳且保留外改", async () => {
  const p = setup(),
    b = p.state.blocks[0];
  let release!: () => void, started!: () => void;
  const ready = new Promise<void>((r) => (started = r)),
    gate = new Promise<void>((r) => (release = r));
  const delayed: Provider = {
    async run(s, t, e, signal) {
      started();
      await gate;
      return new FixtureProvider().run(s, t, e, signal);
    },
  };
  const runner = new AgentRunner(p, delayed);
  await runner.start({
    ...key(p),
    provider: "codex",
    role: "writer",
    blocks: [b.blockId],
  });
  await ready;
  fs.writeFileSync(
    file(p),
    bytes(p)
      .toString()
      .replace(A, A + " Edit."),
  );
  fs.appendFileSync(path.join(p.root, "zh/main.tex"), "上下文");
  release();
  await expect
    .poll(() => p.state.runs[0].status, { timeout: 4000 })
    .toBe("succeeded");
  expect(p.state.changesets[0].contextChanged).toBe(true);
  expect(p.state.changesets[0].status).toBe("conflicted");
  await expect(apply(p, 0)).rejects.toThrow("版本冲突");
  expect(bytes(p).toString()).toContain("Edit.");
});
it("监听自身写入去重，真实外部更改触发重解析", async () => {
  const p = setup();
  p.listen();
  try {
    await once(p.watcher!, "ready");
    const b = p.state.blocks[0];
    const event = once(p.watcher!, "change");
    await p.command("blocks/" + b.blockId + "/edit", {
      ...key(p),
      span: 0,
      text: "Revised.",
      expectedSourceHash: b.hash,
    });
    await event;
    await p.tx.serial(() => {});
    expect(p.events.some((e) => e.type === "ExternalChange")).toBe(false);
    fs.appendFileSync(file(p), " External.");
    await expect
      .poll(() => p.events.filter((e) => e.type === "ExternalChange").length, {
        timeout: 3500,
      })
      .toBe(1);
    expect(p.state.blocks[2].raw).toContain("External.");
  } finally {
    await p.watcher!.close();
  }
});
it("快照文件被替换时停止采纳", async () => {
  const p = setup(),
    b = p.state.blocks[0],
    r = new AgentRunner(p, new FixtureProvider()),
    orig = bytes(p);
  await r.start({
    ...key(p),
    provider: "fixture",
    role: "writer",
    blocks: [b.blockId],
  });
  await expect
    .poll(() => p.state.runs[0].status, { timeout: 4000 })
    .toBe("succeeded");
  fs.appendFileSync(
    path.join(p.root, meta, "snapshots", p.state.runs[0].runId + ".json"),
    " ",
  );
  await expect(apply(p, 0)).rejects.toThrow("快照");
  expect(bytes(p)).toEqual(orig);
});
it("镜像必须显式初始化，人工拆合与重配保持单一归属", async () => {
  const dir = temp();
  fs.writeFileSync(path.join(dir, "main.tex"), A + "\n\n" + B);
  const p = new Project(dir);
  expect(fs.existsSync(path.join(dir, "zh"))).toBe(false);
  await p.command("mirror", key(p));
  expect(p.state.groups.map((g) => g.zhBlockIds.length)).toEqual([1, 1]);
  for (const [mode, n] of [
    ["merge", 1],
    ["split", 4],
    ["pair", 2],
  ] as const) {
    await p.command("alignment/regroup", {
      ...key(p),
      mode,
      groups: p.state.groups.map((g) => g.groupId),
    });
    expect(p.state.groups).toHaveLength(n);
  }
});
it("源码模式需显式指定，普通编辑不能覆盖受保护节点", async () => {
  const p = setup("Text $x$."),
    b = p.state.blocks[0],
    route = "blocks/" + b.blockId + "/edit";
  const data = { ...key(p), expectedSourceHash: b.hash, text: "Text $y$." };
  await expect(p.command(route, data)).rejects.toThrow();
  await expect(p.command(route, { ...data, span: 1 })).rejects.toThrow("保护");
  await p.command(route, { ...data, mode: "source" });
  expect(bytes(p).toString()).toBe(data.text);
});

it("移动和改写可以并存，稳定组按当前英文顺序排列", () => {
  const p = setup(A + "\n\n" + B + "\n\n" + C + "\\label{cloud}");
  const v = external(p, C + " New.\\label{cloud}\n\n" + A + "\n\n" + B);
  expect(v.groups[0].groupId).toBe(p.state.groups[2].groupId);
  expect(v.groups[0].structureFlags).toContain("moved");
  expect(v.groups[0].contentStatus).toBe("en_modified");
});
it("唯一项目入口、导言区 bib、同目录嵌套与动态路径诊断", () => {
  const dir = temp();
  fs.mkdirSync(path.join(dir, "chapters"));
  fs.writeFileSync(
    path.join(dir, "paper.tex"),
    "\\documentclass{article}\n\\addbibresource{refs.bib}\n\\begin{document}\n\\input{chapters/a}\n\\input{\\dynamic}\n\\end{document}",
  );
  fs.writeFileSync(path.join(dir, "chapters/a.tex"), "\\input{b}");
  fs.writeFileSync(path.join(dir, "chapters/b.tex"), "Text.");
  fs.writeFileSync(path.join(dir, "refs.bib"), "@book{key, title={A title}}");
  const g = graph(dir);
  expect(g.bib.key.title).toBe("A title");
  expect(g.blocks.at(-1)?.raw).toBe("Text.");
  expect(g.diagnostics.join()).toContain("动态");
});
it("取消运行释放队列，批注不提前解决", async () => {
  const p = setup();
  await annotated(p);
  const runner = new AgentRunner(p, new FixtureProvider());
  const s = await runner.start({
    ...key(p),
    provider: "fixture",
    role: "writer",
    blocks: [p.state.blocks[0].blockId],
  });
  await runner.cancel(s.runs[0].runId, key(p));
  await expect.poll(() => p.state.runs[0].status).toBe("cancelled");
  expect(p.state.notes[0].status).toBe("failed");
  expect(p.state.changesets).toHaveLength(0);
});
it("批注等待审核、驳回重新排队，未动原稿", async () => {
  const p = setup();
  await annotated(p);
  const orig = bytes(p);
  await new AgentRunner(p, new FixtureProvider()).start({
    ...key(p),
    provider: "fixture",
    role: "writer",
    blocks: [p.state.blocks[0].blockId],
  });
  await expect
    .poll(() => p.state.runs[0].status, { timeout: 3000 })
    .toBe("succeeded");
  expect(p.state.notes[0].status).toBe("awaiting_review");
  const c = p.state.changesets[0];
  await decide(p, c.runId, c.proposals[0].proposalId, {
    ...key(p),
    decision: "rejected",
  });
  expect(p.state.notes[0].status).toBe("queued");
  expect(bytes(p)).toEqual(orig);
});

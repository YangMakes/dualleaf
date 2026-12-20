import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { afterEach, vi, it, expect } from "vitest";
import { Project } from "../apps/server/src/project";
import { AgentCatalog } from "../apps/server/src/catalog";
import { Settings } from "../apps/server/src/direct";
import { Conversation } from "../apps/server/src/conversation";
import { uid, sha } from "../apps/server/src/security";
import { decide, plan } from "../apps/server/src/runner";
import { jobInput } from "@paper/shared";
import { sentences, pageLinks } from "../apps/web/src/reading";
import { tokenize } from "../apps/server/src/texTokens";

const homes: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of homes.splice(0))
    fs.rmSync(dir, { recursive: true, force: true });
});
function fixture(readonly = false) {
  const dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "studio-m6-")),
  );
  homes.push(dir);
  const root = path.join(dir, "sample"),
    file = path.join(root, "main.tex"),
    zh = path.join(root, "zh/main.tex");
  fs.mkdirSync(path.dirname(zh), { recursive: true });
  const doc = (s: string) =>
    "\\documentclass{article}\n\\begin{document}\n" + s + "\n\\end{document}\n";
  fs.writeFileSync(
    file,
    doc(
      "\\section{Method}\n\nWe use a multimodal large language model (MLLM) with exponential moving average (EMA).\n\nThe \\textbf{average} of $x$ is reported \\cite{zhang}.",
    ),
  );
  fs.writeFileSync(
    zh,
    doc(
      "\\section{方法}\n\n我们使用多模态大语言模型（MLLM），采用指数移动平均（EMA）。\n\n计算 $x$ 的\\textbf{均值}并汇报 \\cite{zhang}。",
    ),
  );
  const p = new Project(root, false, readonly),
    catalog = new AgentCatalog(
      new Settings(() => 4173, undefined, dir, "trusted"),
      p,
    ),
    chat = new Conversation(p, catalog);
  const key = () => ({
    expectedRevision: p.state.revision,
    idempotencyKey: uid(),
  });
  const b = p.state.blocks.find(
    (b) => b.lang === "en" && b.type === "paragraph",
  )!;
  const ref = { blockId: b.blockId, hash: b.hash };
  const conversation = uid();
  vi.spyOn(catalog, "route").mockResolvedValue({
    connection: "fixture",
    identity: sha("fixture"),
    model: "fixture",
    destination: "local",
    run: async (_role, _spec, prompt) => {
      const d = JSON.parse(prompt.split("\n").at(-1)!);
      return {
        answer: d.history.at(-1)?.question ?? "first",
        ...(d.refs.length
          ? {
              comments: d.refs.map((x: { blockId: string }) => ({
                blockId: x.blockId,
                body: "请核对",
              })),
            }
          : {}),
      };
    },
  });
  const send = (extra: object = {}) =>
    chat.send({
      ...key(),
      message: "讨论本段",
      role: "writer",
      provider: "fixture",
      remoteConsent: true,
      binding: sha("fixture"),
      conversation,
      refs: [],
      ...extra,
    });
  const terms = (action: string, extra: object = {}) =>
    p.command("glossary/candidates", { ...key(), action, ...extra });
  const route = (result: unknown) => {
    const run = vi.fn(
      async (_role: string, _schema: unknown, _prompt: string) => result,
    );
    vi.spyOn(catalog, "route").mockResolvedValue({
      connection: "test",
      identity: sha("test"),
      model: "model",
      destination: "local",
      run,
    });
    return run;
  };
  const real = { provider: "test", remoteConsent: true, binding: sha("test") };
  return { p, chat, send, ref, terms, key, route, real, file, zh, root };
}
it("M6 语句切分跳过缩写、公式、小数并保留所有偏移", () => {
  const raw =
    "Fig. 2 and Eq. 3, i.e. 2.5, follow Smith et al. in $x$. Why? Yes!";
  const parts = sentences(tokenize(raw, 7), "en");
  expect(parts.map((p) => p.node.raw).join("")).toBe(raw);
  for (const { node: n } of parts)
    expect(raw.slice(n.start - 7, n.end - 7)).toBe(n.raw);
  expect(parts.at(-1)?.sentence).toBe(2);
  expect(
    sentences(tokenize("首次。可用吗？可以！", 0), "zh").map((p) => p.sentence),
  ).toEqual([0, 1, 2]);
});
it("M6 PDF 章节双向定位拒绝重名猜测", () => {
  const { p } = fixture();
  const outline = [{ label: "1. Method", page: 2 }];
  const g = pageLinks(p.state, "en", outline)[0].group;
  expect(g).toBeTruthy();
  expect(
    pageLinks(p.state, "zh", [{ label: "1 方法", page: 4 }])[0].group,
  ).toBe(g);
  expect(
    pageLinks(p.state, "en", [...outline, ...outline])[0].group,
  ).toBeUndefined();
});
it("M6 只读打开离线发现标题、强调和缩写，不落元数据", async () => {
  const { p, root } = fixture(true);
  expect(p.state.termCandidates?.map((t) => [t.en, t.zh])).toEqual(
    expect.arrayContaining([
      ["Method", "方法"],
      ["average", "均值"],
      ["multimodal large language model", "多模态大语言模型"],
      ["exponential moving average", "指数移动平均"],
    ]),
  );
  await expect(p.guard(false)).rejects.toThrow();
  expect(fs.existsSync(path.join(root, ".paper-workbench"))).toBe(false);
});
it("M6 护航时阻断写入及对话，解除后恢复编辑", async () => {
  const { p, send, terms } = fixture();
  await p.guard(true);
  await expect(terms("all")).rejects.toThrow();
  await expect(send()).rejects.toThrow();
  await p.guard(false);
  await terms("all");
  expect(p.state.glossary.Method).toBe("方法");
});
it("M6 删除与自定义译法持久化，重扫和全锁不覆盖人工词条", async () => {
  const { p, terms, root } = fixture();
  await terms("dismiss", { en: "average" });
  await terms("lock", { en: "Method", pair: { en: "Method", zh: "方法论" } });
  expect(
    new Project(root).state.termCandidates?.some((x) => x.en === "average"),
  ).toBe(false);
  await terms("scan");
  await terms("all");
  expect(p.state.glossary).toMatchObject({ Method: "方法论", average: "均值" });
  expect(p.state.termCandidates).toHaveLength(0);
});
it("M6 改后增量重算和按方向同步待更新组", async () => {
  const { p, key } = fixture();
  const b = p.state.blocks.find(
    (x) => x.lang === "zh" && x.type === "section",
  )!;
  await p.command("blocks/" + b.blockId + "/edit", {
    ...key(),
    expectedSourceHash: b.hash,
    spans: [
      { span: b.nodes.findIndex((n) => n.kind === "text"), text: "实验方法" },
    ],
  });
  expect(p.state.termCandidates?.find((t) => t.en === "Method")?.zh).toBe(
    "实验方法",
  );
  const batches = (source: string) =>
    plan(
      p.state,
      jobInput.parse({
        ...key(),
        provider: "fixture",
        scope: "pending",
        source,
      }),
    );
  expect(batches("zh")[0].groups).toHaveLength(1);
  expect(() => batches("en")).toThrow();
});
for (const lang of ["zh", "en"])
  it(
    "M6 " + lang + " 多 Span 编辑仅改变授权文字，保留强调、公式与引用",
    async () => {
      const { p, key, file, zh } = fixture();
      const filename = lang === "zh" ? zh : file,
        b = p.state.blocks.find(
          (x) => x.lang === lang && x.raw.includes("$x$"),
        )!;
      const before = fs.readFileSync(filename, "utf8");
      const spans = b.nodes
        .flatMap((n, span) =>
          n.kind === "text" && n.raw.trim()
            ? [{ span, text: "New " + n.raw }]
            : [],
        )
        .slice(0, 2);
      expect(spans).toHaveLength(2);
      await p.command("blocks/" + b.blockId + "/edit", {
        ...key(),
        expectedSourceHash: b.hash,
        spans,
      });
      const after = b.nodes
        .map((n, i) => spans.find((x) => x.span === i)?.text ?? n.raw)
        .join("");
      expect(fs.readFileSync(filename, "utf8")).toBe(
        before.replace(b.raw, () => after),
      );
    },
  );
it("M6 混合编辑非法 Span 或过期版本原子失败", async () => {
  const { p, file, key } = fixture();
  const before = fs.readFileSync(file),
    b = p.state.blocks.find((x) => x.lang === "en" && x.raw.includes("$x$"))!;
  for (const [hash, span] of [
    [b.hash, b.nodes.findIndex((n) => n.kind === "math")],
    [b.hash, 0],
    [sha("old"), 2],
  ]) {
    await expect(
      p.command("blocks/" + b.blockId + "/edit", {
        ...key(),
        expectedSourceHash: hash,
        spans: [
          { span: 0, text: "valid " },
          { span, text: "no" },
        ],
      }),
    ).rejects.toThrow();
  }
  expect(fs.readFileSync(file)).toEqual(before);
});
it("M6 同角色多轮保留上下文，换角色或新对话不继承", async () => {
  const { send } = fixture();
  await send({ message: "记住甲乙丙" });
  expect((await send()).chat?.at(-1)?.answer).toContain("甲乙丙");
  expect((await send({ role: "reviewer" })).chat?.at(-1)?.answer).not.toContain(
    "甲乙丙",
  );
  expect(
    (await send({ conversation: uid() })).chat?.at(-1)?.answer,
  ).not.toContain("甲乙丙");
});
it("M6 选文仅发送引用部分，确认前原稿不变，采纳后局部替换", async () => {
  const { p, send, ref, key, file, real, route } = fixture();
  const before = fs.readFileSync(file, "utf8");
  const run = route({
    answer: "可改",
    proposals: [
      {
        operation: "replace_text_span",
        span: 0,
        text: "We adopt",
        blockId: ref.blockId,
      },
    ],
  });
  await send({ ...real, refs: [{ ...ref, quote: "We use" }] });
  expect(run.mock.calls[0][2]).not.toContain("MLLM");
  expect(run.mock.calls[0][2]).toContain("We use");
  const c = p.state.changesets[0];
  expect(fs.readFileSync(file, "utf8")).toBe(before);
  await decide(p, c.runId, c.proposals[0].proposalId, {
    ...key(),
    decision: "accepted",
  });
  expect(fs.readFileSync(file, "utf8")).toBe(
    before.replace("We use", "We adopt"),
  );
});
it("M6 过期引用、伪造选文、未授权连接与身份变化均拒绝调用", async () => {
  const { send, ref, route, real } = fixture(),
    run = route({ answer: "ok" });
  for (const input of [
    { refs: [{ ...ref, hash: sha("old") }] },
    { refs: [{ ...ref, quote: "missing" }] },
    { remoteConsent: undefined },
    { binding: sha("other") },
  ]) {
    await expect(send({ ...real, ...input })).rejects.toThrow();
  }
  expect(run).not.toHaveBeenCalled();
});
it("M6 只读审稿只生成待审批注，可单独入队", async () => {
  const { send, ref, p, key } = fixture();
  await send({ role: "reviewer", refs: [ref] });
  const n = p.state.notes[0];
  expect(n.status).toBe("awaiting_review");
  await p.command(
    "annotations",
    { ...key(), id: n.id, status: "queued" },
    "PATCH",
  );
  expect(p.state.notes[0].status).toBe("queued");
  expect(p.state.changesets).toHaveLength(0);
});
it("M6 职责隔离及越界模型结果不创建补丁，不静默模拟", async () => {
  const { send, p, ref, route, real } = fixture();
  route({
    answer: "ok",
    proposals: [
      {
        operation: "replace_text_span",
        blockId: uid(),
        span: 0,
        text: "escape",
      },
    ],
  });
  for (const role of ["reviewer", "analyst", "translator", "writer"])
    await expect(send({ ...real, role, refs: [ref] })).rejects.toThrow();
  expect(p.state.changesets).toHaveLength(0);
  expect(p.state.chat).toBeUndefined();
});
it("M6 深度提取只追加未锁定候选，同名去重，禁用模拟结果", async () => {
  const { send, p, terms, route, real } = fixture();
  await terms("all");
  const run = route({
    answer: "ok",
    terms: [
      { en: "METHOD", zh: "替换" },
      { en: "model", zh: "模型" },
      { en: "Model", zh: "重复" },
    ],
  });
  await expect(send({ provider: "mock", terms: true })).rejects.toThrow();
  await send({ ...real, terms: true });
  expect(run.mock.calls[0][2]).toContain("MLLM");
  expect(p.state.glossary.Method).toBe("方法");
  expect(p.state.termCandidates).toEqual([
    { en: "model", zh: "模型", origin: "AI" },
  ]);
});

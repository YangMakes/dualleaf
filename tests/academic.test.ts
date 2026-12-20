import { it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { adapter, source, graph } from "../apps/server/src/latex";
import { Project } from "../apps/server/src/project";
import { uid } from "../apps/server/src/security";
import { members, type Block } from "@paper/shared";
import { mathMacros } from "../apps/server/src/texTokens";

const temps: string[] = [];
function fixture(files: Record<string, string>) {
  const p = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "学术 对照 ")),
  );
  temps.push(p);
  for (const [name, raw] of Object.entries(files)) {
    const f = path.join(p, name);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, raw);
  }
  return p;
}
afterEach(() => {
  for (const d of temps.splice(0))
    fs.rmSync(d, { recursive: true, force: true });
});
function parse(raw: string) {
  const parts = adapter.parse(source(Buffer.from(raw)), "paper.tex", "1");
  return parts.filter((x): x is Block => "blockId" in x);
}

it("同级镜像 · 相对引入、共享 bib 与多文件跨语言映射", () => {
  const p = fixture({
    "latex/main.tex": String.raw`\section{Introduction}
Intro
\input{related}
\bibliography{references}`,
    "latex/related.tex": String.raw`\section{Related Work}
Prior \citep{a,b}.
\section{Experiments}
\begin{equation}\label{e}x=1\end{equation}`,
    "related.tex": "Wrong directory.",
    "latex/references.bib":
      "@article{a,title={First}}\n@book{b,title={Second}}",
    "latex_zh/main_zh.tex": String.raw`\section{引言}
引言正文
\section{相关工作}
译者补充。
 
前作 \citep{b,a}。
\section{实验}
\begin{equation}\label{e}x=1\end{equation}
\bibliography{../latex/references}`,
  });
  const g = graph(p);
  expect(g.entries).toEqual({
    en: "latex/main.tex",
    zh: "latex_zh/main_zh.tex",
  });
  expect(g.instances.filter((k) => k === "latex/references.bib")).toHaveLength(
    2,
  );
  expect(g.sources.has("related.tex")).toBe(false);
  expect(g.bib.b.title).toBe("Second");
  expect(g.diagnostics).toEqual([]);
  expect(fs.existsSync(path.join(p, ".paper-workbench"))).toBe(false);
  const s = new Project(p).state;
  for (const [x, y] of [
    ["Introduction", "引言"],
    ["Related Work", "相关工作"],
    ["Prior", "前作"],
    ["Experiments", "实验"],
    ["x=1", "x=1"],
  ]) {
    const block = s.blocks.find((b) => b.lang === "en" && b.raw.includes(x))!;
    const group = s.groups.find((r) => r.enBlockIds.includes(block.blockId))!;
    expect(group.zhBlockIds).toHaveLength(1);
    expect(
      s.blocks.find((b) => b.blockId === group.zhBlockIds[0])?.raw,
    ).toContain(y);
  }
  expect(new Set(s.groups.flatMap(members)).size).toBe(s.blocks.length);
  expect(new Project(p).state.groups).toEqual(s.groups);
});
it("en/zh 对照 · 阻止越界、镜像误引与符号链接", () => {
  const outside = fixture({ "bad.bib": "@article{bad,title={bad}}" });
  const p = fixture({
    "en/main.tex": String.raw`\input{../zh/main}
\includegraphics{ignored}
\input{../../outside}`,
    "zh/main.tex": String.raw`中文
\bibliography{../redirect/bad}
\bibliography{../../outside}`,
  });
  fs.symlinkSync(outside, path.join(p, "redirect"), "junction");
  const g = graph(p);
  expect(g.diagnostics).toHaveLength(4);
  expect(g.blocks.filter((b) => b.lang === "zh")).toHaveLength(1);
  expect(Object.keys(g.bib)).toEqual([]);
  expect(g.sources.size).toBe(2);
});
it("命令边界 · includegraphics、inputenc 不成为图依赖", () => {
  const p = fixture({
    "main.tex": String.raw`\includegraphics[width=2cm]{image}
\inputenc{utf8}
\include{body}`,
    "body.tex": "Real.",
  });
  const g = graph(p);
  expect(g.instances).toEqual(["main.tex", "body.tex"]);
  expect(g.diagnostics).toEqual([]);
});
it("ICML 标题 · 多层括号、星号、排版指令和无空行正文保持源码边界", () => {
  const text = String.raw`\twocolumn[{
\icmltitle{A \textbf{nested} title\\ on two lines}
\begin{icmlauthorlist}Authors\end{icmlauthorlist}
}]
\widowpenalty=10000
\section*{Introduction}
First paragraph.
\linespread{1.27}\selectfont
\subsection{Method}
Second paragraph.
\subsubsection*{Third}Body
\chapter*{Chapter}Next`;
  const blocks = parse(text);
  for (const b of blocks) expect(text.slice(b.start, b.end)).toBe(b.raw);
  const headings = blocks.filter((b) => /title|section|chapter/.test(b.type));
  expect(headings.map((b) => b.type)).toEqual([
    "title",
    "section",
    "subsection",
    "subsubsection",
    "chapter",
  ]);
  expect(blocks.some((b) => b.raw === "First paragraph.")).toBe(true);
  expect(headings[1].raw).toBe("\\section*{Introduction}");
  expect(headings[0].nodes.some((n) => n.kind === "opaque")).toBe(false);
  expect(blocks.some((b) => b.type === "paragraph" && b.raw === "Body")).toBe(
    true,
  );
  expect(parse("\\title{Title}Text")[0].raw).toBe("\\title{Title}");
  expect(blocks.find((b) => b.raw.includes("Authors"))?.type).toBe("layout");
});
it("学术环境 · 可编辑正文和不可编辑外壳、公式、引文、标签", async () => {
  for (const env of [
    "abstract",
    "quote",
    "proposition",
    "theorem",
    "corollary",
    "lemma",
    "proof",
  ]) {
    const raw =
      "\\begin{" +
      env +
      "}\\label{p}\r\nStudy $x$ \\citep{a,b}.\r\n\\end{" +
      env +
      "}";
    const [b] = parse(raw);
    expect(b.nodes.map((n) => n.raw).join("")).toEqual(raw);
    expect(b.nodes.filter((n) => n.kind === "opaque")).toHaveLength(0);
    const idx = b.nodes.findIndex((n) => n.raw === "Study ");
    expect(adapter.replace(b, idx, "Test ")).toEqual(
      raw.replace("Study", "Test"),
    );
    b.nodes.forEach((n, i) => {
      if (n.kind !== "text") expect(() => adapter.replace(b, i, "x")).toThrow();
    });
  }
  const raw =
    "\ufeff\\begin{abstract}\r\nStudy $x$ \\citep{a,b}.\r\n\\end{abstract}\r\n";
  const p = fixture({ "main.tex": raw }),
    project = new Project(p),
    b = project.state.blocks[0];
  await project.command("blocks/" + b.blockId + "/edit", {
    expectedRevision: project.state.revision,
    expectedSourceHash: b.hash,
    idempotencyKey: uid(),
    span: b.nodes.findIndex((n) => n.raw === "Study "),
    text: "Test ",
  });
  expect(fs.readFileSync(path.join(p, "main.tex"))).toEqual(
    Buffer.from(raw.replace("Study", "Test")),
  );
});
it("图表卡片 · 多图注完整保留嵌套公式、可选短标题及各自标签", () => {
  for (const env of ["figure", "figure*", "table", "table*", "algorithm"]) {
    const raw =
      "\\begin{" +
      env +
      "}[t]\n\\caption[Short]{See \\textbf{result} $x_{i}$ \\cite{a}.}\\label{a}\n\\caption{Second}\\label{b}\\end{" +
      env +
      "}";
    const [b] = parse(raw);
    expect(b.card).toBe(env.replace("*", ""));
    expect(b.captions?.map((c) => c.label)).toEqual(["a", "b"]);
    const nodes = b.captions![0].nodes;
    expect(nodes.map((n) => n.kind)).toEqual(
      expect.arrayContaining(["math", "cite"]),
    );
    nodes.forEach((n) => expect(raw.slice(n.start, n.end)).toBe(n.raw));
    expect(() => adapter.replace(b, 0, "new")).toThrow("保护");
  }
});
it("跨章节浮动表格按公共标签重排为 2:1，不掩盖正文", () => {
  const p = fixture({
    "main.tex": String.raw`\begin{table}\caption{A}\label{a}\end{table}
\begin{table*}\caption{B}\label{b}\end{table*}
\section{Methods}Text`,
    "zh/main.tex": String.raw`\section{方法}正文
\begin{table*}\caption{表甲}\label{a}\caption{表乙}\label{b}\end{table*}`,
  });
  const s = new Project(p).state;
  expect(
    s.groups.map((g) => [g.enBlockIds.length, g.zhBlockIds.length]),
  ).toEqual([
    [2, 1],
    [1, 1],
    [1, 1],
  ]);
});
it("安全符号与多键引用 · 行内导语可轻改，排版标点不变", () => {
  const raw = String.raw`\paragraph{Lead.} Text~10\% A\&B id\_1 -- --- \cite{a,b} \citep[p. 2]{a,b} \citet{a,b} \citeauthor{a,b} \citeyear{a,b}`;
  const [b] = parse(raw);
  expect(b.nodes.some((n) => n.kind === "opaque")).toBe(false);
  expect(b.nodes.filter((n) => n.kind === "glyph").map((n) => n.key)).toEqual([
    "\u00a0",
    "%",
    "&",
    "_",
    "–",
    "—",
  ]);
  expect(b.nodes.filter((n) => n.kind === "cite").map((n) => n.key)).toEqual(
    Array(5).fill("a,b"),
  );
  const i = b.nodes.findIndex(
    (n) => n.style === "paragraph" && n.kind === "text",
  );
  expect(adapter.replace(b, i, "New.")).toEqual(raw.replace("Lead.", "New."));
  expect(() => adapter.replace(b, i, "\\bad")).toThrow();
});
it("数学宏按语言隔离，只收集导言区无参命令，忽略注释", () => {
  const pre = String.raw`\newcommand{\R}{\mathcal{R}}
\renewcommand{\R}{\mathbb{R}}
\newcommand{\x}[1]{#1}
% \newcommand{\bad}{wrong}
\DeclareMathOperator{\osc}{osc}`;
  expect(mathMacros(pre)).toEqual({
    "\\R": "\\mathbb{R}",
    "\\osc": "\\operatorname{osc}",
  });
  const p = fixture({
    "main.tex": pre + "\n\\begin{document}$\\R$\\end{document}",
    "zh/main.tex": "\\newcommand{\\R}{X}\\begin{document}$\\R$\\end{document}",
  });
  expect(graph(p).macros.zh).toEqual({ "\\R": "X" });
  expect(graph(p).macros.en["\\R"]).toBe("\\mathbb{R}");
});

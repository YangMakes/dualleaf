import {
  draft,
  type Audit,
  type ManuscriptPlan,
  type State,
  type DraftBlock,
  type VerifiedEvidence,
  type Fragment,
  type Lang,
} from "@paper/shared";
import { check, read, sha } from "./security";
import { graph } from "./latex";
import { EvidenceVerifier } from "./context";
import { instructions } from "./inference";
const digest = (x: unknown) => sha(JSON.stringify(x));
const order = [
  "Title",
  "Abstract",
  "Introduction",
  "Related Work",
  "Method",
  "Experiments",
  "Results",
  "Conclusion",
];
const labels: Record<string, string> = {
  Title: "标题",
  Abstract: "摘要",
  Introduction: "引言",
  "Related Work": "相关工作",
  Method: "方法",
  Experiments: "实验",
  Results: "结果",
  Conclusion: "结论",
};
export function writerPrompt(s: State, chapter: string) {
  const r = s.research;
  check(r?.confirmed && r.blueprint, "请先人工确认证据与蓝图");
  return instructions(
    "Compose the " +
      chapter +
      " of a short academic paper. First block section, en exactly '" +
      chapter +
      "', zh exactly '" +
      labels[chapter] +
      "'. Then 1 or 2 short bilingual paragraph blocks with same meaning, plain text, no LaTeX. Do not state numeric results in prose. If evidence is missing, leave evidenceIds empty so the workbench marks a gap. Do not invent comparisons. Use evidenceIds of relevant facts in EVERY paragraph. Always rows:[], shared:'' except as specified. " +
      (chapter === "Method"
        ? "Only when the confirmed method specifies an equation, express it in shared using ASCII letters and simple arithmetic. Never invent an equation."
        : chapter === "Results"
          ? "If measurement records exist, add a table block, shared empty, rows empty, evidenceIds all observed aggregate IDs with measured facts. Workbench will insert factual values."
          : chapter === "Title"
            ? "Use one short title as paragraph."
            : "If relevant, use only the supplied citation keys, labels and figure IDs as shared. No fabricated citations.") +
      " For all blocks supply en and zh nonempty. English only in en.",
    {
      question: r.blueprint.question,
      method: r.blueprint.method,
      outline: r.blueprint.outline,
      resources: {
        citations: Object.keys(s.bib),
        labels: s.blocks.flatMap((b) =>
          [...b.raw.matchAll(/\\label\{([\w:.-]+)\}/g)].map((m) => m[1]),
        ),
        figures: s.blocks.flatMap((b) => b.assets?.map((a) => a.assetId) ?? []),
      },
      glossary: s.glossary,
      assets: r.evidence
        .filter((e) => e.confirmed)
        .map(({ id, claim, kind, fact }) => ({ id, claim, kind, fact })),
      prior: r.plans
        .filter((x) => x.decision === "accepted")
        .map((x) => x.blocks),
    },
  );
}
export function escapeText(raw: string) {
  check(
    !/[\\{}\r\n\x00-\x1f^~]|[\u202a-\u202e\u2066-\u2069]/.test(raw) &&
      raw.isWellFormed(),
    "仅允许纯文本",
  );
  return raw.replace(/[%$&#_]/g, "\\$&");
}
export function risk(
  b: DraftBlock,
  evidence: VerifiedEvidence[],
  current: Fragment[],
) {
  if (b.kind === "section") return "needs_review";
  if (
    /\d|[%‰]|百分点|百分之|DOI\b/i.test((b.en + " " + b.zh).normalize("NFKC"))
  )
    return "gap";
  if (b.kind === "subsection") return "needs_review";
  const ev = b.evidenceIds.map((id) =>
    evidence.find((e) => e.id === id && e.confirmed),
  );
  if (!ev.length || ev.some((e) => !e)) return "gap";
  if (
    ev.some((e) => !current.some((f) => f.id === e!.id && f.hash === e!.hash))
  )
    return "stale";
  if (b.kind === "table") {
    if (!ev.every((e) => e?.fact)) return "gap";
    if (new Set(b.evidenceIds).size !== ev.length) return "contradicted";
    const rows = ev.map((e) => Object.values(e!.fact!).map(String));
    if (b.rows.length && digest(rows) !== digest(b.rows)) return "contradicted";
    for (const e of ev) {
      const status = new EvidenceVerifier().status(
        { ...e!.fact!, evidenceId: e!.id },
        evidence,
        current,
      );
      if (status !== "supported") return status;
    }
    return "supported";
  }
  if (b.kind === "citation" && !ev.some((e) => e?.kind === "literature"))
    return "gap";
  return "needs_review";
}
export function serialize(b: DraftBlock, lang: Lang, s: State, status: string) {
  const t = escapeText(b[lang]);
  check(lang === "zh" || !/\p{Script=Han}/u.test(t), "请核对语言");
  check(!b.rows.length || b.kind === "table");
  check(
    !b.shared ||
      ["citation", "cross-reference", "equation", "figure"].includes(b.kind),
  );
  if (status === "gap")
    return lang === "zh" ? "[TODO: 待补实验证据]" : "[TODO: evidence required]";
  check(
    status === "supported" || status === "needs_review",
    "证据冲突或已过期",
  );
  switch (b.kind) {
    case "section":
    case "subsection":
      return "\\" + b.kind + "{" + t + "}";
    case "paragraph":
      return t;
    case "equation":
      check(/^[a-zA-Z +*/=()<>.-]{3,120}$/.test(b.shared), "公式不合法");
      return "\\[" + b.shared + "\\]";
    case "table": {
      const rows = b.evidenceIds.map((id) => {
        const f = s.research!.evidence.find((e) => e.id === id)?.fact;
        check(f);
        return [
          f.subject,
          f.dataset,
          f.split,
          f.metric,
          String(f.value),
          f.unit,
          f.aggregation,
        ]
          .map(escapeText)
          .join(" & ");
      });
      return [
        "\\begin{table}[ht]",
        "\\centering",
        "\\begin{tabular}{lllllll}",
        "Run & Data & Split & Metric & Value & Unit & Pool \\\\",
        "\\hline",
        ...rows.map((x) => x + " \\\\"),
        "\\end{tabular}",
        "\\caption{" + t + "}",
        "\\end{table}",
      ].join("\n");
    }
    case "figure": {
      const asset = s.blocks
        .flatMap((v) => v.assets ?? [])
        .find((a) => a.assetId === b.shared);
      check(
        asset &&
          /^[a-z0-9_-]+\.(pdf|png|jpg)$/i.test(asset.name) &&
          s.blocks.some(
            (v) =>
              v.lang === lang &&
              v.type === "preamble" &&
              v.raw.includes("{graphicx}"),
          ),
        "仅允许已登记插图",
      );
      return (
        "\\begin{figure}\\includegraphics[width=\\linewidth]{" +
        asset.name +
        "}\\caption{" +
        t +
        "}\\end{figure}"
      );
    }
    case "citation":
    case "cross-reference": {
      const k = b.shared;
      check(
        /^[\w:.-]{1,80}$/.test(k) &&
          (b.kind === "citation"
            ? Object.hasOwn(s.bib, k)
            : s.blocks.some(
                (v) => v.lang === lang && v.raw.includes("\\label{" + k + "}"),
              )),
        "引用不存在",
      );
      return (
        t + " \\" + (b.kind === "citation" ? "cite" : "ref") + "{" + k + "}"
      );
    }
  }
}
function dependency(s: State, parents: string[]) {
  const r = s.research!;
  return digest([
    s.glossary,
    s.termVersion,
    s.outline,
    r.blueprint,
    r.evidence.filter((e) => e.confirmed),
    parents.map(
      (id) =>
        r.plans.find((x) => x.audit.runId === id && x.decision === "accepted")
          ?.blocks,
    ),
  ]);
}
function validateChapter(s: State, chapter: string, blocks: DraftBlock[]) {
  check(
    order.includes(chapter) &&
      blocks[0].kind === "section" &&
      blocks[0].en === chapter &&
      blocks[0].zh === labels[chapter] &&
      blocks.slice(1).every((b) => b.kind !== "section"),
    "章节标题或结构不匹配",
  );
  check(
    !s.research!.plans.some(
      (x) => x.chapter === chapter && x.decision === "accepted",
    ),
    "重复章节",
  );
}
function slot(s: State, lang: Lang, chapter: string, src: string) {
  const file = s.entries![lang]!;
  const end = src.lastIndexOf("\\end{document}");
  check(
    end > src.indexOf("\\begin{document}") &&
      src.includes("\\begin{document}") &&
      src.split("\\end{document}").length === 2 &&
      !src.slice(0, end).split("\n").at(-1)!.trim(),
    "无法定位正文边界",
  );
  const headings = s.blocks.filter(
    (b) => b.lang === lang && ["title", "section", "chapter"].includes(b.type),
  );
  const find = (raw: string) =>
    order.find((c) =>
      [
        labels[c],
        c,
        c === "Method" ? "Methods" : "",
        c === "Introduction" ? "绪论" : "",
      ].includes(raw),
    );
  const mapped = headings.map((b) => ({
    b,
    name: find(b.raw.match(/\{([^{}]+)\}/)?.[1].trim() ?? "?"),
  }));
  const match = mapped.filter((m) => m.name === chapter);
  check(
    match.length <= 1 && !headings.some((b) => b.file !== file),
    "重复标题或多文件需人工定位",
  );
  if (chapter === "Title")
    check(!headings.some((b) => b.type === "title"), "已有标题，请人工合并");
  const target = match[0]?.b;
  if (target) {
    const next = s.blocks.find((b) => b.lang === lang && b.start >= target.end);
    check(!next || next.type === "section", "已有章节内容，请人工合并");
    return { offset: target.end, skip: true };
  }
  const later = mapped.find(
    (m) => m.name && order.indexOf(m.name) > order.indexOf(chapter),
  );
  return { offset: later?.b.start ?? end, skip: false };
}
export function propose(
  s: State,
  chapter: string,
  value: unknown,
  current: Fragment[],
  audit: Audit,
): ManuscriptPlan {
  check(
    s.format === "latex" &&
      s.entries?.zh &&
      s.entries.en &&
      s.research?.confirmed,
    "需双语 LaTeX 与已核对蓝图",
  );
  const { blocks } = draft.parse(value);
  validateChapter(s, chapter, blocks);
  check(
    !s.research.plans.some(
      (x) => x.chapter === chapter && x.decision === "pending",
    ),
    "已有待审核提案",
  );
  const parents = s.research.plans
    .filter((p) => p.decision === "accepted")
    .map((p) => p.audit.runId);
  return {
    blocks,
    chapter,
    decision: "pending",
    audit,
    parents,
    physical: { ...s.versions },
    dependency: dependency(s, parents),
    anchor: digest([s.entries, s.instances, s.documentId]),
    risks: blocks.map((b) => risk(b, s.research!.evidence, current)),
  };
}
export function chapterPatch(
  root: string,
  s: State,
  plan: ManuscriptPlan,
  current: Fragment[],
) {
  check(
    plan.decision === "pending" &&
      s.research?.confirmed &&
      plan.anchor === digest([s.entries, s.instances, s.documentId]) &&
      plan.dependency === dependency(s, plan.parents) &&
      digest(plan.physical) === digest(s.versions),
    "区间、依赖或物理版本已变化",
  );
  const { blocks } = draft.parse({ blocks: plan.blocks });
  validateChapter(s, plan.chapter, blocks);
  const risks = blocks.map((b) => risk(b, s.research!.evidence, current));
  check(
    digest(risks) === digest(plan.risks) && !risks.includes("stale"),
    "材料版本冲突",
  );
  const files: Record<string, Buffer> = {};
  for (const lang of ["en", "zh"] as const) {
    const file = s.entries![lang]!,
      bytes = read(root, file)!;
    check(sha(bytes) === plan.physical[file]?.split(":")[1], "文件版本冲突");
    const src = bytes.toString(),
      { offset, skip } = slot(s, lang, plan.chapter, src);
    const rendered = blocks
      .map((b, i) => serialize(b, lang, s, risks[i]))
      .slice(skip ? 1 : 0);
    if (
      plan.chapter === "Related Work" &&
      !blocks.some((b, i) => b.kind === "citation" && risks[i] !== "gap")
    )
      rendered.push(
        lang === "zh" ? "[TODO: 待补文献]" : "[TODO: references required]",
      );
    if (plan.chapter === "Title") {
      check(!skip && blocks.length === 2 && blocks[1].kind === "paragraph");
      rendered.splice(
        0,
        2,
        "\\title{" +
          rendered[1] +
          "}\n\\begin{center}\\textbf{" +
          rendered[1] +
          "}\\end{center}",
      );
    }
    files[file] = Buffer.from(
      src.slice(0, offset) +
        (skip ? "\n\n" : "") +
        rendered.join("\n\n") +
        "\n\n" +
        src.slice(offset),
    );
  }
  const candidate = graph(root, s.versions, files, undefined, s.mirrorEntries);
  check(
    digest(candidate.instances) === digest(s.instances) &&
      digest(candidate.diagnostics) === digest(s.diagnostics),
    "回解析结构异常",
  );
  const rest = [...candidate.blocks];
  for (const b of s.blocks) {
    const i = rest.findIndex(
      (v) => v.file === b.file && b.raw === v.raw && v.type === b.type,
    );
    check(i >= 0, "原文结构发生变化");
    rest.splice(i, 1);
  }
  check(
    rest.length &&
      rest.filter((b) => b.lang === "en").length ===
        rest.filter((b) => b.lang === "zh").length,
    "双语结构不一致",
  );
  return { candidate, files };
}

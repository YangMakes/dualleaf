import * as z from "@paper/shared";
import type {
  State,
  ReviewItem,
  Round,
  RunSnapshot,
  Task,
  Block,
} from "@paper/shared";
import { check, sha, uid, read } from "./security";
import { json, meta } from "./transaction";
import { authorize } from "./alignment";
import type { Materials } from "./materials";
import { readWord } from "./docx";
import { openPackage, pack, all } from "./opc";

const digest = (v: unknown) => sha(json(v));
export const rounds = (s: State) =>
  s.rebuttal?.submissions.flatMap((v) => v.rounds) ?? [];
const items = (s: State) => rounds(s).flatMap((r) => r.letter.items);
function quote(r: Round, reviewers: string[]) {
  return reviewers
    .map((k) => r.reviewers.find((x) => x.id === k)!.originalQuote)
    .join("\n\n");
}
const fingerprint = (b: Block) =>
  b.format === "docx" ? b.expectedNodeHash : b.hash;
function make(r: Round, ids: string[], issue: string): ReviewItem {
  const reviewers = [...new Set(ids)];
  const originalQuote = quote(r, reviewers);
  return {
    id: uid(),
    reviewers,
    originalQuote,
    issue,
    status: "待规划",
    appliedRevisionIds: [],
    evidence: [],
  };
}
export function reviewSnapshot(s: State, t: Task, runId: string): RunSnapshot {
  const reviewer = rounds(s)
    .flatMap((r) => r.reviewers)
    .find((v) => v.id === t.decompose);
  check(
    reviewer &&
      t.role === "reviewer" &&
      !t.resume &&
      !t.skill &&
      t.blocks.length === 1 &&
      t.blocks[0] === reviewer.id,
    "只允许拆解指定审稿原文",
  );
  const raw = reviewer.originalQuote;
  const b: Block = {
    format: "latex",
    file: "review.txt",
    type: "review",
    hash: sha(raw),
    raw,
    start: 0,
    end: raw.length,
    lang: "en",
    blockId: reviewer.id,
    fileRevisionId: reviewer.hash,
    readonly: true,
    nodes: [{ kind: "text", start: 0, end: raw.length, raw, hash: sha(raw) }],
  };
  t.instruction =
    "Split this reviewer report into individual actionable issues in Chinese. Use one comment per issue, always using the supplied blockId. Never invent facts, page numbers, changes or results.";
  return {
    runId,
    role: "reviewer",
    decompose: reviewer.id,
    allowedBlockIds: t.blocks,
    blocks: [b],
    annotations: [],
    versions: {},
    glossary: {},
    counterparts: [],
    protectedNodes: [],
  };
}
export function decomposition(
  s: State,
  snap: RunSnapshot,
  comments: z.ReviewResult["comments"],
) {
  const k = snap.decompose!,
    r = rounds(s).find((x) => x.reviewers.some((v) => v.id === k));
  check(
    r &&
      comments.length &&
      comments.length <= 50 &&
      comments.every((x) => x.blockId === k),
    "审稿拆解范围无效",
  );
  const old = r.letter.items.filter((x) => x.reviewers.includes(k));
  check(
    old.length === 1 &&
      !old[0].plan &&
      old[0].reviewers.length === 1 &&
      old[0].issue === snap.blocks[0].raw,
    "意见已处理，请人工调整",
  );
  r.letter.items.splice(
    r.letter.items.indexOf(old[0]),
    1,
    ...comments.map((x) => make(r, [k], x.body)),
  );
}
function evidence(s: State, x: ReviewItem) {
  return x.evidence
    .map((id) => s.outline?.evidence.find((e) => e.id === id && e.confirmed))
    .filter((e) => !!e);
}
function justified(s: State, x: ReviewItem) {
  const v = (x.reply ?? "").normalize("NFKC"),
    ev = evidence(s, x);
  if (
    !x.confirmed ||
    !v.trim() ||
    /TODO|待补|待核|待确认|\b(?:pp?|pages?|lines?)\.?\s*#?\s*\d|第?\s*[\d一二三四五六七八九十]+\s*[页行]/iu.test(
      v,
    )
  )
    return false;
  const asserts =
    /已|修改|新增|调整|改写|修订|更改|补充|实验|结果|提升|改进|增加|删[去除]|\b(?:we (?:have|now)|inserted|rewritten|replaced|expanded|provided|addressed|added|updated|included|revis\w*|chang\w*|modif\w*|clarified|corrected|removed|ran|conducted|experiments?|results?|improv\w*)\b/i.test(
      v,
    );
  if (x.intent === "explain" && asserts) return false;
  if (x.intent === "edit" && (!x.appliedRevisionIds.length || !ev.length))
    return false;
  if (ev.length !== x.evidence.length || digest(ev) !== x.evidenceHash)
    return false;
  if (
    /实验|结果|提升|experiments?|results?|improv/i.test(v) &&
    !ev.some((e) => ["log", "result"].includes(e.kind))
  )
    return false;
  if (
    [...v.matchAll(/\d+(?:\.\d+)?%?/g)].some(
      (m) =>
        !ev.some((e) =>
          e.text
            .normalize("NFKC")
            .match(/\d+(?:\.\d+)?%?/g)
            ?.includes(m[0]),
        ),
    )
  )
    return false;
  return true;
}
export function verifyReplies(s: State) {
  if (!s.rebuttal) return;
  check(s.rebuttal.documentId === s.documentId, "审稿案件身份不一致");
  for (const r of rounds(s)) {
    for (const a of r.reviewers)
      check(
        a.hash === digest([a.name, a.source, a.originalQuote]),
        "审稿原文已变化",
      );
    for (const x of r.letter.items) {
      check(x.originalQuote === quote(r, x.reviewers), "引文不一致");
      if (!x.plan) {
        x.status = "待规划";
        continue;
      }
      if (x.intent === "edit") {
        const block = s.blocks.find((b) => b.blockId === x.blockId);
        if (!x.noteId) {
          x.status =
            block && fingerprint(block) === x.planHash
              ? "计划已确认"
              : "待核验";
          continue;
        }
        const linked = s.changesets
          .filter((c) => c.notes.includes(x.noteId!))
          .flatMap((c) => c.proposals.filter((p) => p.blockId === x.blockId));
        const last = linked.at(-1);
        if (!last || last.decision === "pending") {
          x.status = "待修改";
          continue;
        }
        if (
          last.decision !== "accepted" ||
          last.applyStatus !== "applied" ||
          !last.appliedRevisionId ||
          !block ||
          block.readonly ||
          block.raw !== last.sourcePatch
        ) {
          x.status = "待核验";
          x.confirmed = false;
          continue;
        }
        if (!x.appliedRevisionIds.includes(last.appliedRevisionId)) {
          x.appliedRevisionIds = [last.appliedRevisionId];
          x.boundHash = fingerprint(block);
          x.confirmed = false;
        }
        if (fingerprint(block) !== x.boundHash) {
          x.confirmed = false;
          x.status = "待核验";
          continue;
        }
      }
      x.status = !x.reply ? "待回复" : justified(s, x) ? "已核验" : "待核验";
    }
  }
}
const escaped: Record<string, string> = {
  ":": "\\char58{}",
  "\\": "\\textbackslash{}",
  "{": "\\{",
  "}": "\\}",
  $: "\\$",
  "%": "\\%",
  "&": "\\&",
  "#": "\\#",
  _: "\\_",
  "^": "\\textasciicircum{}",
  "~": "\\textasciitilde{}",
  "<": "\\textless{}",
  ">": "\\textgreater{}",
};
export function letter(r: Round, format: "md" | "tex", final: boolean) {
  const tex = format === "tex";
  const clean = (v: string) => {
    const flat = v.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim();
    return tex
      ? flat.replace(/[\\{}$%&#_^~<>:]/g, (c) => escaped[c])
      : flat.replace(/[^\p{L}\p{N} ]/gu, (c) => "&#" + c.codePointAt(0) + ";");
  };
  const result = [
    tex ? "\\section*{Response Letter}" : "# Response Letter",
    clean(r.name) + (final ? "" : " · DRAFT"),
  ];
  for (const [i, x] of r.letter.items.entries()) {
    check(
      !final || x.status === "已核验",
      "存在待核验或待补项，不能导出已验证终稿",
    );
    const title =
      x.reviewers
        .map((k) => r.reviewers.find((v) => v.id === k)!.name)
        .join(" / ") +
      " · " +
      (i + 1);
    result.push(
      tex ? "\\subsection*{" + clean(title) + "}" : "## " + clean(title),
      (tex ? "\\textbf{Comment} " : "> ") + clean(x.originalQuote),
      clean(x.issue),
      (tex ? "\\textbf{Response} " : "**Response** ") +
        (x.status === "已核验" ? "" : "[TODO 待核验] ") +
        clean(x.reply ?? "待补回复"),
    );
  }
  return result.join("\n\n") + "\n";
}
function anonymous(data: Buffer) {
  const { trees, parts } = openPackage(data);
  for (const [k, t] of trees) {
    if (
      ["coreProperties", "Properties"].includes(t.name) &&
      /docProps|properties/i.test(k + " " + t.uri)
    ) {
      const raw = parts.get(k)!.toString();
      parts.set(k, Buffer.from(raw.slice(0, t.open) + raw.slice(t.close)));
      continue;
    }
    const tags = all(t).filter((x) => x.attrs.author || x.attrs.initials);
    if (!tags.length) continue;
    // Only rewrite attributes on actual XML start tags. A manuscript or
    // comment may itself contain literals such as author="example".
    const raw = parts.get(k)!.toString(),
      chunks: string[] = [];
    let previous = 0;
    for (const x of tags) {
      const tag = raw.slice(x.start, x.open);
      chunks.push(
        raw.slice(previous, x.start),
        tag.replace(
          /(\s+([^\s=]+)\s*=\s*)(?:"[^"]*"|'[^']*')/g,
          (match, prefix, name: string) =>
            /(?:^|:)(?:author|initials)$/.test(name) ? prefix + '""' : match,
        ),
      );
      previous = x.open;
    }
    chunks.push(raw.slice(previous));
    parts.set(k, Buffer.from(chunks.join("")));
  }
  check(
    ![...parts.keys()].some((k) =>
      /people\.xml|customXML\/|thumbnail\./i.test(k),
    ),
    "含人员、缩略图或自定义数据，请先用 Word 文档检查器清理",
  );
  const result = pack(parts);
  for (const tree of openPackage(result).trees.values())
    check(
      !all(tree).some((x) => x.attrs.author || x.attrs.initials),
      "仍有署名，请在 Word 核对",
    );
  return result;
}
type Files = Record<string, Buffer>;
export function respond(
  root: string,
  s: State,
  files: Files,
  route: string,
  input: unknown,
  materials: Materials,
  annotate: (b: Block, body: string) => z.Note,
) {
  if (route === "rebuttal/import") {
    const d = z.reviewImport.parse(input);
    const data = (s.rebuttal ??= {
      id: uid(),
      documentId: s.documentId!,
      submissions: [],
    });
    let v = data.submissions.find((x) => x.name === d.submission);
    if (!v) {
      v = {
        id: uid(),
        name: d.submission,
        versions: { ...s.versions },
        rounds: [],
      };
      data.submissions.push(v);
    }
    let r = v.rounds.find((x) => x.name === d.round);
    if (!r) {
      r = { id: uid(), name: d.round, reviewers: [], letter: { items: [] } };
      v.rounds.push(r);
    }
    const reviewer = {
      id: uid(),
      name: d.reviewer,
      source: d.source,
      originalQuote: d.originalQuote,
      hash: digest([d.reviewer, d.source, d.originalQuote]),
    };
    files[meta + "snapshots/" + reviewer.id + ".json"] = json(reviewer);
    r.reviewers.push(reviewer);
    r.letter.items.push(make(r, [reviewer.id], reviewer.originalQuote));
    return;
  }
  if (route === "rebuttal/arrange") {
    const d = z.arrangeItems.parse(input),
      r = rounds(s).find((x) => x.id === d.round);
    const old = r?.letter.items.filter((x) => d.items.includes(x.id));
    check(
      r && old?.length === d.items.length && old.every((x) => !x.plan),
      "只可调整同轮未确认条目",
    );
    const ids = old.flatMap((x) => x.reviewers);
    r.letter.items = r.letter.items
      .filter((x) => !old.includes(x))
      .concat(d.issues.map((y) => make(r, ids, y)));
    return;
  }
  if (route === "rebuttal/export" || route === "word/anonymous") {
    let file: string, bytes: Buffer, overwrite: string | undefined;
    if (route === "word/anonymous") {
      const d = z.exportWord.parse(input),
        f = s.entries?.[d.lang];
      check(s.format === "docx" && f, "仅限 Word");
      file = "exports/anonymous-" + s.documentId + "-" + d.lang + ".docx";
      bytes = anonymous(readWord(root, f));
      overwrite = d.overwriteHash;
    } else {
      const d = z.exportLetter.parse(input),
        r = rounds(s).find((x) => x.id === d.round);
      check(r && r.letter.items.length, "未找到该轮");
      verifyReplies(s);
      if (d.final)
        for (const x of r.letter.items) materials.verify(evidence(s, x));
      file =
        "exports/response-" +
        r.id +
        (d.final ? "-final" : "-draft") +
        "." +
        d.format;
      bytes = Buffer.from(letter(r, d.format, d.final));
      overwrite = d.overwriteHash;
    }
    const prior = read(root, file);
    check(
      (!prior && !overwrite) ||
        (prior && sha(prior) === overwrite && s.exports?.[file] === overwrite),
      "导出已存在或外部变动，请核对后确认覆盖",
    );
    files[file] = bytes;
    (s.exports ??= {})[file] = sha(bytes);
    s.lastExport = file;
    return;
  }
  const find = (id: string) => {
    const x = items(s).find((x) => x.id === id);
    check(x, "条目不存在");
    return x;
  };
  if (route === "rebuttal/plan") {
    const d = z.responsePlan.parse(input),
      x = find(d.item);
    check(!x.noteId || x.status === "待核验", "已有联动批注");
    if (x.noteId) {
      const previous = s.notes.find((n) => n.id === x.noteId);
      if (previous?.status === "queued") previous.status = "resolved";
    }
    const b = d.intent === "edit" ? authorize(s, d.blockId ?? "") : undefined;
    Object.assign(x, {
      plan: d.plan,
      intent: d.intent,
      blockId: b?.blockId,
      planHash: b ? fingerprint(b) : undefined,
      noteId: undefined,
      confirmed: false,
      appliedRevisionIds: [],
      boundHash: undefined,
    });
    return;
  }
  if (route === "rebuttal/dispatch") {
    const x = find(z.responseDispatch.parse(input).item);
    check(
      x.plan &&
        x.intent === "edit" &&
        x.blockId &&
        !x.noteId &&
        x.status === "计划已确认",
      "请先确认修改计划",
    );
    const b = authorize(s, x.blockId);
    check(fingerprint(b) === x.planHash, "正文已变，请重新确认计划");
    const n = annotate(b, x.plan);
    s.notes.push(n);
    x.noteId = n.id;
    return;
  }
  check(route === "rebuttal/reply", "未知审稿操作");
  const d = z.responseBody.parse(input),
    x = find(d.item);
  check(x.plan, "请先确认计划");
  x.evidence = d.evidence;
  x.reply = d.reply;
  x.confirmed = d.confirm;
  const ev = evidence(s, x);
  if (d.confirm) materials.verify(ev);
  x.evidenceHash = digest(ev);
}

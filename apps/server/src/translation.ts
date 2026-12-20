import {
  members,
  reviewInput,
  type State,
  type AlignmentGroup as Group,
  type TranslationLock,
  type Lang,
  type Block,
  type Proposal,
  type RunSnapshot,
} from "@paper/shared";
import { baseline } from "./structure";
import { hashes, groupFor, track, refresh } from "./alignment";
import { wordPatch } from "./docx";
import { graph } from "./latex";
import { tokenize } from "./texTokens";
import { check, sha, uid } from "./security";
import type { Project } from "./project";
import { authorize, replaceText } from "./patch";

export const ids = (g: Group, l: Lang) =>
  l === "en" ? g.enBlockIds : g.zhBlockIds;
export const other = (l: Lang) => (l === "en" ? "zh" : "en");
const digest = (x: unknown) => sha(JSON.stringify(x));
export function section(s: State, g: Group) {
  const headers = new Set(
    s.blocks
      .filter((b) => /^(chapter|(?:sub){0,2}section)$/.test(b.type))
      .map((b) => b.blockId),
  );
  return (
    s.groups
      .slice(0, g.order + 1)
      .reverse()
      .find((h) => members(h).some((k) => headers.has(k)))?.groupId ?? "front"
  );
}
export const translatable = (b: Block) =>
  !b.readonly &&
  !b.card &&
  !/^(preamble|layout|encoding|verbatim)$/.test(b.type) &&
  !b.nodes.some((n) => n.kind === "opaque" || n.style === "url") &&
  b.nodes.some((n) => n.kind === "text" && /\p{L}/u.test(n.raw));
export function lock(s: State, g: Group, source: Lang): TranslationLock {
  const targets = ids(g, other(source)),
    sources = ids(g, source);
  const set = (list: string[]) =>
    Object.fromEntries(list.map((id) => [id, authorize(s, id).hash]));
  check(
    targets.length &&
      sources.length &&
      !g.tombstones.length &&
      g.contentStatus !== "both_modified" &&
      g.alignmentStatus !== "ambiguous" &&
      members(g).every((id) => translatable(authorize(s, id))),
    "缺侧、冲突或结构不支持",
  );
  check(!g.seed || g.seed.target !== source, "占位不能作为译源");
  check(
    g.contentStatus !== other(source) + "_modified",
    "目标已改，请先核对方向",
  );
  return {
    wordEpoch: s.wordEpoch,
    groupId: g.groupId,
    source,
    section: section(s, g),
    readSet: set(sources),
    writeSet: set(targets),
    mapping: digest([
      g.mappingVersion,
      g.enBlockIds,
      g.zhBlockIds,
      g.alignmentStatus,
    ]),
    baseline: digest([g.syncBaseline ?? g.initial, g.baselineHash]),
    terms: digest([s.termVersion, s.glossary]),
    seeded:
      !!g.seed && hashes(g, s.blocks)[source === "en" ? 1 : 0] === g.seed.hash,
  };
}
export function current(s: State, l: TranslationLock) {
  try {
    const g = s.groups.find((g) => g.groupId === l.groupId);
    return !!g && digest(lock(s, g, l.source)) === digest(l);
  } catch {
    return false;
  }
}
export function translationStates(s: State) {
  const blocks = new Map(s.blocks.map((b) => [b.blockId, b]));
  const pending = s.changesets
    .flatMap((c) => c.proposals)
    .filter((p) => p.translation && p.decision === "pending");
  for (const g of s.groups) {
    const pair = hashes(g, s.blocks);
    const changed =
      g.seed && pair[g.seed.target === "en" ? 0 : 1] !== g.seed.hash;
    const proposals = pending.filter(
      (p) => p.translation!.lock.groupId === g.groupId,
    );
    const all = members(g).map((k) => blocks.get(k)!);
    g.translationState =
      !all.length ||
      all.some(
        (b) =>
          b.card ||
          /^(layout|preamble|display|equation|align|gather)\*?$/.test(b.type),
      )
        ? "excluded"
        : !all.every(translatable)
          ? "unsupported"
          : !g.enBlockIds.length || !g.zhBlockIds.length
            ? "missing"
            : proposals.some((p) => p.validationStatus === "valid")
              ? "draft"
              : g.accepted && digest(pair) === digest(g.accepted)
                ? "accepted"
                : changed ||
                    proposals.length ||
                    g.contentStatus === "both_modified"
                  ? "stale"
                  : g.seed
                    ? "seeded"
                    : digest(pair) === digest(g.accepted ?? g.initial) ||
                        (g.syncBaseline && g.contentStatus === "unchanged")
                      ? "accepted"
                      : "stale";
  }
}
export function replaceSpans(
  b: Block,
  spans: { span: number; text: string }[],
) {
  const edits = new Map<number, string>();
  for (const { span, text } of spans) {
    check(!edits.has(span), "重复 Span");
    replaceText(b, span, text);
    edits.set(span, text);
  }
  check(
    b.nodes.every((n, i) => n.kind !== "text" || !n.raw.trim() || edits.has(i)),
    "缺少文本 Span",
  );
  const raw = b.nodes.map((n, i) => edits.get(i) ?? n.raw).join("");
  if (b.format === "docx") return raw;
  const parsed = tokenize(raw, b.start);
  check(
    parsed.length === b.nodes.length &&
      parsed.every(
        (n, i) =>
          n.kind === b.nodes[i].kind &&
          n.raw === (edits.get(i) ?? b.nodes[i].raw),
      ),
    "保护节点变化",
  );
  return raw;
}
export function risks(
  from: string,
  to: string,
  terms: State["glossary"],
  source: Lang,
) {
  const reasons: string[] = [];
  for (const [name, re] of [
    ["数字", /[+-]?\d+(?:[.,]\d+)*(?:[eE][+-]?\d+)?/g],
    [
      "单位",
      /(?<=\d)\s*(?:[kMGmunµ]?Hz|[kMG]?B|[cmnuµ]?m(?:[²³])?|[muµ]?s|[km]?g|h|min|°C|[km]?W|V|dB|px|\\?%|秒|毫秒|千克|米|克)(?![a-z])/g,
    ],
    ["引用键", /\\cite\w*\*?(?:\[[^\]]*\])*\{[^{}]+\}/g],
    ["交叉引用", /\\(?:auto|eq)?ref\*?\{[^{}]+\}/g],
    [
      "否定关系",
      /\b(?:no|not|never|without|neither|cannot|\w+n['’]t)\b|不|无|未|没有|非|否/gi,
    ],
  ] as const) {
    const matches = (v: string) => (v.match(re) ?? []).map((x) => x.trim());
    const a = matches(from),
      b = matches(to);
    if (name === "否定关系" ? a.length !== b.length : digest(a) !== digest(b))
      reasons.push(
        name +
          "不一致 · " +
          (a.join(", ") || "∅") +
          " → " +
          (b.join(", ") || "∅"),
      );
  }
  for (const [en, zh] of Object.entries(terms)) {
    const [a, b] = source === "en" ? [en, zh] : [zh, en];
    if (
      from.toLowerCase().includes(a.toLowerCase()) &&
      !to.toLowerCase().includes(b.toLowerCase())
    )
      reasons.push("术语未对应 · " + a + " → " + b);
  }
  return reasons;
}
export function version(p: Proposal) {
  const t = p.translation!;
  return digest([
    p.proposalId,
    p.atomicGroupId,
    p.blockId,
    p.sourcePatch,
    t.lock,
    t.spans,
    t.risks,
  ]);
}
function validateTranslation(p: Proposal, b: Block) {
  const text = p.translation!.spans.map((x) => x.text).join(" ");
  check(
    !/mock\s+translation|模拟译文/iu.test(text),
    "检测到演示占位文字，已阻止同步，请重新生成",
  );
  if (
    b.lang === "en" &&
    (p.translation!.lock.seeded || !/\p{Script=Han}/u.test(b.raw))
  )
    check(
      !/\p{Script=Han}{4}/u.test(text),
      "英文译文中夹带中文原文，已拦截，请重新生成",
    );
}
export function finishTranslations(snap: RunSnapshot, ps: Proposal[]) {
  check(snap.blocks.length === ps.length, "翻译范围不全");
  for (const l of Object.values(snap.locks ?? {})) {
    const group = Object.keys(l.writeSet).map((id) =>
      ps.find((p) => p.blockId === id)!,
    );
    const from = Object.keys(l.readSet)
      .map((k) => snap.counterparts.find((b) => b.blockId === k)!.raw)
      .join("\n");
    const to = group.map((p) => p.sourcePatch).join("\n");
    const warnings = risks(from, to, snap.glossary, l.source),
      atomic = uid();
    check(
      group.some((p) => p.expectedSourceHash !== sha(p.sourcePatch)),
      "译文未变化",
    );
    for (const p of group) {
      validateTranslation(
        p,
        snap.blocks.find((b) => b.blockId === p.blockId)!,
      );
      p.atomicGroupId = atomic;
      p.translation!.risks = warnings;
      p.translation!.version = version(p);
    }
  }
}
export function reviewTranslations(project: Project, input: unknown) {
  const d = reviewInput.parse(input);
  return project.mutate(
    d,
    (s, files) => {
      const all = s.changesets.flatMap((c) =>
        c.proposals.map((p) => ({ c, p })),
      );
      const picks = d.items.map((x) => {
        const item = all.find(({ p }) => p.proposalId === x.id);
        check(
          item &&
            item.c.role === "translator" &&
            item.p.decision === "pending" &&
            item.p.translation?.version === x.version &&
            version(item.p) === x.version &&
            item.p.translation.lock.section === d.section,
          "审核集合已变化",
        );
        return item;
      });
      const selected = picks.map((x) => x.p);
      check(
        new Set(selected).size === selected.length &&
          (!d.single ||
            new Set(selected.map((p) => p.atomicGroupId)).size === 1),
        "单审只允许一个组",
      );
      for (const p of selected)
        check(
          all.every(
            (x) =>
              x.p.atomicGroupId !== p.atomicGroupId || selected.includes(x.p),
          ),
          "不可拆分对齐组",
        );
      if (d.decision === "rejected") {
        selected.forEach((p) => (p.decision = "rejected"));
        return;
      }
      for (const { c, p } of picks) {
        check(
          s.runs.some((r) => r.runId === c.runId && r.provider !== "mock"),
          "旧版演示译文已停用，请重新生成",
        );
        validateTranslation(p, authorize(s, p.blockId));
      }
      for (const p of selected) {
        const t = p.translation!,
          l = t.lock;
        const group = selected.filter(
          (x) => x.atomicGroupId === p.atomicGroupId,
        );
        check(
          group.length === Object.keys(l.writeSet).length &&
            Object.keys(l.writeSet).every((id) =>
              group.some((x) => x.blockId === id),
            ),
          "授权组不完整",
        );
        check(current(s, l), "双侧版本冲突");
        const from = Object.keys(l.readSet)
          .map((k) => authorize(s, k).raw)
          .join("\n");
        const to = Object.keys(l.writeSet)
          .map((k) => group.find((x) => x.blockId === k)!.sourcePatch)
          .join("\n");
        check(
          digest(t.risks) === digest(risks(from, to, s.glossary, l.source)),
          "风险标签已变化",
        );
      }
      const patches = new Map<string, string>(),
        groups = new Set<Group>();
      for (const { p, c } of picks) {
        const t = p.translation!,
          l = t.lock,
          snap = project.snapshot(c.runId);
        check(
          snap.role === "translator" &&
            snap.allowedBlockIds.includes(p.blockId) &&
            digest(snap.locks?.[l.groupId]) === digest(l) &&
            p.validationStatus === "valid" &&
            current(s, l),
          "双侧版本冲突",
        );
        check(
          d.single || (l.seeded && !t.risks.length),
          "风险或已有正文需逐组审核",
        );
        const b = authorize(s, p.blockId);
        check(
          !patches.has(p.blockId) &&
            l.writeSet[p.blockId] === b.hash &&
            replaceSpans(b, t.spans) === p.sourcePatch,
          "重复或非法补丁",
        );
        patches.set(b.blockId, p.sourcePatch);
        groups.add(groupFor(s, b.blockId)!);
      }
      if (s.format === "docx") {
        Object.assign(
          files,
          wordPatch(
            project.root,
            s,
            selected.flatMap((p) =>
              p.translation!.spans.map((x) => ({
                ...x,
                b: authorize(s, p.blockId),
              })),
            ),
          ),
        );
      } else {
        const live = graph(
          project.root,
          s.versions,
          {},
          undefined,
          s.mirrorEntries,
        );
        check(digest(live.versions) === digest(s.versions), "文件已更新");
        for (const b of s.blocks
          .filter((b) => patches.has(b.blockId))
          .sort((a, b) => b.start - a.start)) {
          const src =
            files[b.file]?.toString() ?? live.sources.get(b.file)!.text;
          files[b.file] = Buffer.from(
            src.slice(0, b.start) + patches.get(b.blockId) + src.slice(b.end),
          );
        }
        const next = graph(
          project.root,
          s.versions,
          files,
          undefined,
          s.mirrorEntries,
        );
        check(
          next.blocks.length === s.blocks.length &&
            next.blocks.every((b, i) => {
              const x = s.blocks[i];
              return (
                x.file === b.file &&
                x.type === b.type &&
                b.raw === (patches.get(x.blockId) ?? x.raw)
              );
            }) &&
            digest(next.instances) === digest(s.instances),
          "翻译改变结构",
        );
        track(s, next.blocks, Object.keys(files));
        s.versions = next.versions;
      }
      for (const g of groups) {
        delete g.seed;
        g.accepted = hashes(g, s.blocks);
        if (d.confirmSync) baseline(s, g, files);
      }
      if (d.confirmSync) refresh(s);
      for (const p of selected) {
        p.decision = "accepted";
        p.applyStatus = "applied";
        p.appliedRevisionId = authorize(s, p.blockId).fileRevisionId;
      }
    },
    true,
  );
}

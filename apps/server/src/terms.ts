import {
  type State,
  type TermCandidate,
  type Block,
  termPair,
  write,
} from "@paper/shared";
import { z } from "zod";
import { check } from "./security";

const norm = (s: string) =>
  s.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const plain = (b: Block) =>
  b.nodes
    .map((n) =>
      n.kind === "text"
        ? n.raw
        : n.kind === "glyph"
          ? n.key
          : n.raw.includes("\n")
            ? " "
            : "",
    )
    .join("")
    .replace(/\s+/g, " ")
    .trim();
function phrases(bs: Block[]) {
  return bs.flatMap((b) =>
    b.nodes
      .filter(
        (n) =>
          n.kind === "text" &&
          ["textbf", "emph", "paragraph", "textit"].includes(n.style ?? ""),
      )
      .map((n) => n.raw.trim().replace(/[：:。.]$/, "")),
  );
}
function definitions(en: string, zh: string) {
  const pairs: { en: string; zh: string }[] = [];
  for (const m of en.matchAll(/[（(]([A-Z][A-Z0-9-]{1,10})[)）]/g)) {
    const key = m[1],
      abbr = key.replaceAll("-", "");
    const words =
      en
        .slice(0, m.index)
        .trim()
        .match(/[A-Za-z]+(?:-[A-Za-z]+)*(?:\s+[A-Za-z]+(?:-[A-Za-z]+)*)*$/)?.[0]
        .split(/\s+/)
        .slice(-12) ?? [];
    const match = zh.match(new RegExp("[（(]\\s*" + key + "\\s*[)）]"));
    if (!match) continue;
    const name = zh
      .slice(0, match.index)
      .trim()
      .split(
        /[，。；：、！？（）()：\s]|采用|提出|使用|通过|引入|称为|我们|基于|一种|构建|利用/,
      )
      .at(-1)!;
    for (let i = words.length - 1; i >= 0; i--) {
      const phrase = words.slice(i).join(" ");
      if (
        [phrase.split(/[\s-]+/), words.slice(i)].some(
          (a) =>
            a
              .map((w) => w[0])
              .join("")
              .toUpperCase() === abbr,
        )
      ) {
        if (name.length >= 2 && name.length <= 32)
          pairs.push({ en: phrase, zh: name });
        break;
      }
    }
  }
  return pairs;
}
export function extract(s: State) {
  const result: TermCandidate[] = [],
    byId = new Map(s.blocks.map((b) => [b.blockId, b]));
  for (const group of s.groups) {
    if (
      group.alignmentStatus === "ambiguous" ||
      (group.seed && group.translationState === "seeded")
    )
      continue;
    const sides = [group.enBlockIds, group.zhBlockIds].map((ids) =>
      ids
        .map((k) => byId.get(k)!)
        .filter(
          (b) =>
            b &&
            !b.card &&
            !["layout", "preamble", "verbatim"].includes(b.type),
        ),
    );
    const [a, b] = sides;
    if (!a.length || !b.length) continue;
    const [en, zh] = sides.map((side) => side.map(plain).join(" "));
    const add = (origin: TermCandidate["origin"], en: string, zh: string) =>
      result.push({ en, zh, origin, group: group.groupId });
    if (
      a.length === 1 &&
      b.length === 1 &&
      /^(chapter|(?:sub){0,2}section)$/.test(a[0].type) &&
      b[0].type === a[0].type
    )
      add("标题", en, zh);
    const left = phrases(a),
      right = phrases(b);
    if (left.length === right.length)
      left.forEach((x, i) => add("强调", x, right[i]));
    for (const p of definitions(en, zh)) add("缩写", p.en, p.zh);
  }
  return result;
}
export function refreshTerms(s: State, extra: TermCandidate[] = []) {
  const used = new Set([
    ...Object.keys(s.glossary).map(norm),
    ...(s.dismissedTerms ?? []),
  ]);
  const ai = (s.termCandidates ?? []).filter((x) => x.origin === "AI");
  s.termCandidates = [...extract(s), ...ai, ...extra]
    .filter((t) => {
      const k = norm(t.en);
      if (
        used.has(k) ||
        Object.hasOwn(Object.prototype, k) ||
        !/[A-Za-z]{2}/.test(t.en) ||
        !/\p{Script=Han}/u.test(t.zh) ||
        t.en.length > 160 ||
        t.zh.length > 90 ||
        !termPair.safeParse({ en: t.en, zh: t.zh }).success
      )
        return false;
      used.add(k);
      return true;
    })
    .slice(0, 500);
}
const choice = write
  .extend({
    action: z.enum(["scan", "lock", "dismiss", "all"]),
    en: z.string().optional(),
    pair: termPair.optional(),
  })
  .strict();
export function updateTerms(s: State, input: unknown) {
  const d = choice.parse(input);
  if (d.action === "scan") {
    s.dismissedTerms = [];
    refreshTerms(s);
    return;
  }
  const selected = (s.termCandidates ?? []).filter(
    (t) => d.action === "all" || t.en === d.en,
  );
  check(selected.length && (!d.pair || d.action === "lock"), "候选已变化");
  for (const t of selected) {
    if (d.action === "dismiss" || (d.pair && norm(t.en) !== norm(d.pair.en)))
      (s.dismissedTerms ??= []).push(norm(t.en));
    if (d.action === "dismiss") continue;
    const { en, zh } = d.pair ?? t;
    check(
      !Object.hasOwn(Object.prototype, en) &&
        !Object.keys(s.glossary).some((k) => norm(k) === norm(en)),
      "已锁定同名术语",
    );
    s.glossary[en] = zh;
  }
  if (d.action !== "dismiss") s.termVersion = (s.termVersion ?? 0) + 1;
  refreshTerms(s);
}

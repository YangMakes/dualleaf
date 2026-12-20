import {
  members,
  type AlignmentGroup as Group,
  type State,
  type Block,
  type Note,
  type Lang,
} from "@paper/shared";
import { sha, uid, check } from "./security";
const key = (l: Lang) => (l === "en" ? "enBlockIds" : "zhBlockIds");
const ids = (bs: Block[]) => bs.map((b) => b.blockId);
export const groupFor = (s: State, id: string) =>
  s.groups.find((g) => members(g).includes(id));
export function hashes(g: Group, blocks: Block[]): [string, string] {
  const hash = (list: string[]) =>
    sha(list.map((id) => blocks.find((b) => b.blockId === id)!.hash).join(""));
  return [hash(g.enBlockIds), hash(g.zhBlockIds)];
}
export function make(en: string[], zh: string[], blocks: Block[]): Group {
  const g: Group = {
    groupId: uid(),
    order: 0,
    enBlockIds: en,
    zhBlockIds: zh,
    alignmentStatus: en.length && zh.length ? "provisional" : "unpaired",
    structureFlags: [],
    contentStatus: "unchanged",
    initial: ["", ""],
    tombstones: [],
  };
  g.initial = hashes(g, blocks);
  return g;
}
// Floats may move across section boundaries or be packed into one translated float.
// Treat only unique labels as anchors; the remaining prose follows the document sequence.
function pair(blocks: Block[]) {
  const groups: Group[] = [];
  const en = blocks.filter((b) => b.lang === "en"),
    zh = blocks.filter((b) => b.lang === "zh");
  const put = (a: Block[], b: Block[], ambiguous = false) => {
    const g = make(ids(a), ids(b), blocks);
    if (ambiguous) g.alignmentStatus = "ambiguous";
    groups.push(g);
  };
  const taken = new Set<Block>();
  const labels = (list: Block[]) => {
    const index = new Map<string, Block | null>();
    for (const b of list) {
      const keys = new Set([
        b.label,
        ...(b.captions || []).map((c) => c.label),
      ]);
      for (const k of keys) if (k) index.set(k, index.has(k) ? null : b);
    }
    return index;
  };
  const aKeys = labels(en),
    bKeys = labels(zh);
  const edges = new Map<Block, Set<Block>>();
  for (const [k, x] of aKeys) {
    const y = bKeys.get(k);
    if (!x?.card || x.card !== y?.card) continue;
    for (const [l, r] of [
      [x, y],
      [y, x],
    ]) {
      if (!edges.has(l)) edges.set(l, new Set());
      edges.get(l)!.add(r);
    }
  }
  for (const x of edges.keys()) {
    if (taken.has(x)) continue;
    const component = new Set([x]);
    for (const b of component) {
      taken.add(b);
      for (const v of edges.get(b)!) component.add(v);
    }
    const left = en.filter((b) => component.has(b)),
      right = zh.filter((b) => component.has(b));
    put(left, right, left.length > 1 && right.length > 1);
  }
  const features = (b: Block) => ({
    b,
    kind: b.card || b.type.replace(/\*$/, ""),
    cites: new Set(
      b.nodes
        .filter((n) => n.kind === "cite")
        .flatMap((n) => n.key!.split(",").map((k) => k.trim())),
    ),
    math: b.nodes
      .filter((n) => n.kind === "math")
      .map((n) => n.raw.replace(/\s/g, ""))
      .join("\0"),
    lead: b.nodes.some((n) => n.style === "paragraph"),
  });
  const sequence = (bs: Block[]) =>
    bs.filter((b) => !taken.has(b) && b.type !== "layout").map(features);
  const a = sequence(en),
    b = sequence(zh);
  function weight(i: number, j: number) {
    const x = a[i],
      y = b[j];
    if (x.kind !== y.kind) return 0;
    const common =
      x.b.label && aKeys.get(x.b.label) === x.b && bKeys.get(x.b.label);
    if (common && common !== y.b) return 0;
    if (common) return 100;
    const shared = [...x.cites].filter((k) => y.cites.has(k)).length;
    const citation = shared
      ? (30 * shared) / (x.cites.size + y.cites.size - shared)
      : 0;
    const formula = x.math && x.math === y.math ? 12 : 0;
    const base =
      x.kind === "paragraph"
        ? x.lead && y.lead
          ? 5
          : 0
        : /section|title|chapter/.test(x.kind)
          ? 25
          : 8;
    const score = base + citation + formula;
    return score ? score - Math.abs(i / a.length - j / b.length) : 0;
  }
  // Weighted common subsequence, with plain paragraph runs handled between anchors.
  const matrix = Array.from(
    { length: a.length + 1 },
    () => new Float64Array(b.length + 1),
  );
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) {
      matrix[i][j] = Math.max(
        matrix[i + 1][j],
        matrix[i][j + 1],
        matrix[i + 1][j + 1] + weight(i, j),
      );
    }
  function gap(left: Block[], right: Block[]) {
    const prose =
      left.every((x) => x.type === "paragraph") &&
      right.every((y) => y.type === "paragraph");
    if (prose && left.length && right.length && left.length !== right.length) {
      put(left, right, left.length > 1 && right.length > 1);
    } else if (prose && left.length === right.length)
      left.forEach((x, n) => put([x], [right[n]]));
    else {
      for (const x of left) put([x], []);
      for (const y of right) put([], [y]);
    }
  }
  let ai = 0,
    bj = 0;
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    const score = weight(i, j);
    if (score && matrix[i][j] === matrix[i + 1][j + 1] + score) {
      gap(
        a.slice(ai, i).map((x) => x.b),
        b.slice(bj, j).map((y) => y.b),
      );
      put([a[i].b], [b[j].b]);
      ai = ++i;
      bj = ++j;
    } else if (matrix[i + 1][j] >= matrix[i][j + 1]) i++;
    else j++;
  }
  gap(
    a.slice(ai).map((x) => x.b),
    b.slice(bj).map((y) => y.b),
  );
  // Keep typesetting material available in source mode, outside the matching scores.
  const before = new Map<Group | undefined, [Block[], Block[]]>();
  for (const list of [en, zh]) {
    let next: Group | undefined;
    for (const x of list.toReversed()) {
      if (x.type !== "layout") {
        next = groups.find((g) => members(g).includes(x.blockId));
        continue;
      }
      if (!before.has(next)) before.set(next, [[], []]);
      before.get(next)![x.lang === "en" ? 0 : 1].unshift(x);
    }
  }
  for (const [next, [l, r]] of before)
    groups.splice(
      next ? groups.indexOf(next) : groups.length,
      0,
      make(ids(l), ids(r), blocks),
    );
  const rank = new Map(blocks.map((x, i) => [x.blockId, i]));
  const ordered = groups
    .filter((g) => g.enBlockIds.length)
    .sort((u, v) => rank.get(u.enBlockIds[0])! - rank.get(v.enBlockIds[0])!);
  // Place Chinese-only material directly before its next surviving counterpart.
  const owner = new Map(
    groups.flatMap((g) => g.zhBlockIds.map((id) => [id, g] as const)),
  );
  let next: Group | undefined;
  for (const y of zh.toReversed()) {
    const g = owner.get(y.blockId)!;
    if (!g.enBlockIds.length && !ordered.includes(g))
      ordered.splice(next ? ordered.indexOf(next) : ordered.length, 0, g);
    next = g;
  }
  return ordered;
}

const compact = (a: Block[]) =>
  a
    .map((b) => b.raw)
    .join("")
    .replace(/\s/g, "");
function similarity(a: Block, b: Block) {
  const grams = (b: Block) =>
    new Set(Array.from(b.raw, (_, i) => b.raw.slice(i, i + 2)));
  const x = grams(a),
    y = grams(b);
  const refs = (b: Block) =>
    b.nodes
      .filter((n) => ["math", "cite", "ref"].includes(n.kind))
      .map((n) => n.hash)
      .join();
  return (
    (2 * [...x].filter((k) => y.has(k)).length) / (x.size + y.size) +
    (refs(a) && refs(a) === refs(b) ? 0.1 : 0)
  );
}
// LCS of unambiguous anchors via longest increasing subsequence
function stable(a: Block[], b: Block[]) {
  const rank = new Map(ids(a).map((k, i) => [k, i])),
    tails: number[] = [],
    back: number[] = [];
  const seq = b.filter((v) => rank.has(v.blockId));
  const order = seq.map((v) => rank.get(v.blockId)!);
  order.forEach((r, i) => {
    let lo = 0,
      hi = tails.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (order[tails[m]] < r) lo = m + 1;
      else hi = m;
    }
    back[i] = tails[lo - 1];
    tails[lo] = i;
  });
  const set = new Set<string>();
  for (let i = tails.at(-1); i !== undefined; i = back[i])
    set.add(seq[i].blockId);
  return set;
}
function flag(g: Group, f: Group["structureFlags"][number]) {
  if (!g.structureFlags.includes(f)) g.structureFlags.push(f);
}
export function track(s: State, next: Block[], trusted?: string | string[]) {
  const old = s.blocks;
  if (!s.groups.length) {
    s.groups = pair(next);
    s.blocks = next;
    refresh(s);
    return;
  }
  const used = new Set<Block>(),
    taken = new Set<Block>(),
    doubt = new Set<Block>();
  const link = (a: Block, b: Block) => {
    if (a.hash !== b.hash) {
      const g = groupFor(s, a.blockId);
      if (g && !g.syncBaseline && !g.initialText?.[a.lang]) {
        const side = g[key(a.lang)].map(
          (id) => old.find((x) => x.blockId === id)?.raw,
        );
        if (side.every((v): v is string => v !== undefined))
          (g.initialText ??= {})[a.lang] = side;
      }
    }
    b.blockId = a.blockId;
    used.add(a);
    taken.add(b);
  };
  const owner = (b: Block) => groupFor(s, b.blockId)!;
  for (const file of new Set([...old, ...next].map((b) => b.file))) {
    const a = old.filter((b) => b.file === file),
      b = next.filter((b) => b.file === file);
    if (!a.length || !b.length) continue;
    // Parser upgrades can change segmentation even when the file bytes are identical.
    const identical =
      a[0].fileRevisionId === b[0].fileRevisionId &&
      a.length === b.length &&
      a.every(
        (x, i) =>
          x.hash === b[i].hash &&
          x.lang === b[i].lang &&
          x.start === b[i].start &&
          x.end === b[i].end &&
          x.type === b[i].type,
      );
    if (
      identical ||
      (Array.isArray(trusted) ? trusted.includes(file) : file === trusted)
    ) {
      check(a.length === b.length, "结构变化，请重新扫描");
      a.forEach((x, i) => link(x, b[i]));
      continue;
    }
    for (const by of [
      (v: Block) =>
        v.format === "docx" && v.paragraphId
          ? "word:" + v.paragraphId
          : undefined,
      (v: Block) => v.label && v.type + v.label,
      (v: Block) => v.type + v.hash,
    ]) {
      for (const x of a) {
        const k = by(x);
        if (!k || used.has(x) || a.filter((v) => by(v) === k).length !== 1)
          continue;
        const matches = b.filter((v) => by(v) === k);
        if (matches.length === 1 && !taken.has(matches[0])) link(x, matches[0]);
      }
    }
    const anchored = stable(a, b);
    const context = (list: Block[], v: Block) => {
      const i = list.indexOf(v);
      return [
        list
          .slice(0, i)
          .reverse()
          .find((t) => anchored.has(t.blockId))?.blockId,
        list.slice(i + 1).find((t) => anchored.has(t.blockId))?.blockId,
      ].join("/");
    };
    for (const x of a.filter((x) => !used.has(x))) {
      const same = (list: Block[]) =>
        list.filter(
          (y) => x.hash === y.hash && context(list, y) === context(a, x),
        );
      const matches = same(b);
      if (
        matches.length === 1 &&
        same(a).length === 1 &&
        !taken.has(matches[0]) &&
        a.filter((y) => y.hash === x.hash).length ===
          b.filter((y) => y.hash === x.hash).length
      )
        link(x, matches[0]);
    }
    for (const x of a.filter((x) => !used.has(x))) {
      if (used.has(x)) continue;
      for (const y of b.filter((y) => !taken.has(y) && x.type === y.type)) {
        if (x.type !== "paragraph") continue;
        const range = (
          list: Block[],
          v: Block,
          set: Set<Block>,
          target: string,
        ) => {
          const parts: Block[] = [];
          for (const item of list.slice(list.indexOf(v))) {
            if (set.has(item) || item.type !== v.type) break;
            parts.push(item);
            if (compact(parts).length >= target.length) break;
          }
          return parts.length > 1 && compact(parts) === target
            ? parts
            : undefined;
        };
        const split = range(b, y, taken, compact([x])),
          merge = range(a, x, used, compact([y]));
        if (split || merge) {
          const g = owner(x),
            side = key(x.lang);
          link(x, y);
          if (split) {
            flag(g, "split");
            g[side].splice(g[side].indexOf(x.blockId), 1, ...ids(split));
            split.forEach((t) => taken.add(t));
          }
          if (merge) {
            flag(g, "merged");
            for (const z of merge.slice(1)) {
              used.add(z);
              const h = owner(z);
              h[side] = h[side].filter((k) => k !== z.blockId);
              if (h !== g) {
                g.enBlockIds.push(...h.enBlockIds);
                g.zhBlockIds.push(...h.zhBlockIds);
                g.tombstones.push(...h.tombstones);
                s.groups.splice(s.groups.indexOf(h), 1);
              }
              for (const n of s.notes)
                if (n.blockId === z.blockId) n.groupId = g.groupId;
            }
          }
          break;
        }
      }
    }
    const free = a.filter((x) => !used.has(x));
    const score = (x: Block, y: Block) =>
      x.type === y.type
        ? similarity(x, y) + (context(a, x) === context(b, y) ? 0.15 : 0)
        : 0;
    for (const x of free) {
      const matches = b
        .filter((y) => !taken.has(y))
        .map((y) => ({ y, r: score(x, y) }))
        .sort((p, q) => q.r - p.r);
      const best = matches[0];
      if (!best || best.r < 0.4) continue;
      if (
        best.r >= 0.72 &&
        best.r - (matches[1]?.r || 0) > 0.15 &&
        !free.some((z) => z !== x && score(z, best.y) >= best.r - 0.15) &&
        a.filter((z) => z.hash === x.hash).length === 1 &&
        b.filter((z) => z.hash === best.y.hash).length === 1
      )
        link(x, best.y);
      else {
        owner(x).alignmentStatus = "ambiguous";
        for (const m of matches) if (m.r >= 0.4) doubt.add(m.y);
      }
    }
    const stays = stable(a, b);
    for (const v of b)
      if (
        taken.has(v) &&
        !stays.has(v.blockId) &&
        a.some((x) => x.blockId === v.blockId)
      )
        flag(owner(v), "moved");
  }
  for (const x of old)
    if (!used.has(x)) {
      const g = owner(x),
        k = key(x.lang);
      g[k] = g[k].filter((id) => id !== x.blockId);
      g.tombstones.push({
        lang: x.lang,
        blockId: x.blockId,
        deletedAt: new Date().toISOString(),
        baselineSnapshotRef: g.syncBaseline?.baselineId,
      });
      flag(g, "deleted");
    }
  for (const x of next)
    if (!taken.has(x)) {
      const g = make(
        x.lang === "en" ? [x.blockId] : [],
        x.lang === "zh" ? [x.blockId] : [],
        next,
      );
      flag(g, "inserted");
      if (doubt.has(x)) g.alignmentStatus = "ambiguous";
      const after = next
        .slice(next.indexOf(x) + 1)
        .find((y) => y.lang === x.lang && taken.has(y));
      s.groups.splice(
        after ? s.groups.indexOf(owner(after)) : s.groups.length,
        0,
        g,
      );
    }
  // Reorder the surviving English groups without displacing deletion markers.
  const positions = new Map(next.map((b, i) => [b.blockId, i]));
  const bySource = (a: string, b: string) =>
    positions.get(a)! - positions.get(b)!;
  const slots: number[] = [];
  s.groups.forEach((g, i) => {
    g.enBlockIds.sort(bySource);
    g.zhBlockIds.sort(bySource);
    if (g.enBlockIds.length) slots.push(i);
  });
  const sorted = slots
    .map((i) => s.groups[i])
    .sort((a, b) => bySource(a.enBlockIds[0], b.enBlockIds[0]));
  slots.forEach((slot, i) => (s.groups[slot] = sorted[i]));
  s.blocks = next;
  refresh(s);
}
export function refresh(s: State) {
  const all = s.groups.flatMap(members);
  check(
    new Set(all).size === s.blocks.length &&
      all.length === s.blocks.length &&
      s.blocks.every((b) => all.includes(b.blockId)),
    "对齐身份冲突",
  );
  s.groups.forEach((g, i) => {
    g.order = i;
    const [a, b] = hashes(g, s.blocks),
      base = g.syncBaseline;
    const en = a !== (base?.enFullHash ?? g.initial[0]),
      zh = b !== (base?.zhFullHash ?? g.initial[1]);
    g.contentStatus =
      en && zh
        ? "both_modified"
        : en
          ? "en_modified"
          : zh
            ? "zh_modified"
            : "unchanged";
  });
  for (const n of s.notes) relocate(s, n);
}
export function relocate(s: State, n: Note) {
  const g =
    groupFor(s, n.blockId) || s.groups.find((g) => g.groupId === n.groupId);
  const live = s.blocks.find((b) => b.blockId === n.blockId);
  if (g) n.groupId = g.groupId;
  if (
    n.anchorState === "needs_reanchor" ||
    (live && live.fileRevisionId === n.baseFileRevisionId)
  )
    return;
  const hits: { b: Block; i: number }[] = [];
  if (
    g &&
    g.alignmentStatus !== "ambiguous" &&
    n.quote &&
    !g.tombstones.some((x) => x.blockId === n.blockId)
  ) {
    for (const b of s.blocks.filter(
      (b) =>
        members(g).includes(b.blockId) &&
        (live ? b.lang === live.lang : g.structureFlags.includes("merged")),
    )) {
      for (
        let i = b.raw.indexOf(n.quote);
        i >= 0;
        i = b.raw.indexOf(n.quote, i + 1)
      )
        hits.push({ b, i });
    }
  }
  const exact = hits.filter(
    ({ b, i }) =>
      b.raw.slice(0, i).endsWith(n.prefix) &&
      b.raw.slice(i + n.quote.length).startsWith(n.suffix),
  );
  const match =
    hits.length === 1 ? hits[0] : exact.length === 1 ? exact[0] : undefined;
  if (match) {
    n.blockId = match.b.blockId;
    n.start = match.i;
    n.end = n.start + n.quote.length;
    n.anchorState = "attached";
  } else n.anchorState = "needs_reanchor";
}

export function authorize(s: State, id: string) {
  const b = s.blocks.find((x) => x.blockId === id);
  const group = groupFor(s, id);
  check(
    b && group && !b.readonly && group.alignmentStatus !== "ambiguous",
    "块已失效、只读或身份有歧义",
  );
  return b;
}

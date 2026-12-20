import { tokenize } from "./texTokens";
import { docx, wordPatch } from "./docx";
import type { State, Block } from "@paper/shared";
import { check, sha, uid } from "./security";
import { adapter, graph } from "./latex";
import { groupFor, track, make, refresh, authorize } from "./alignment";
import { baseline, validStructure } from "./structure";
import type { PendingChangeset, Proposal, RunSnapshot } from "@paper/shared";
import type { Materials } from "./materials";
import { json } from "./transaction";
export { authorize };
export const replaceText = (
  b: Block,
  span: number | undefined,
  text: string,
) =>
  b.format === "docx"
    ? docx.replace(b, span, text)
    : adapter.replace(b, span, text);
export function patch(
  root: string,
  s: State,
  b: Block,
  span: number | undefined,
  text: string,
  hash: string,
  spans?: { span: number; text: string }[],
) {
  if (spans) {
    check(
      b.hash === hash &&
        new Set(spans.map((x) => x.span)).size === spans.length,
      "段落版本冲突或重复 Span",
    );
    for (const change of spans) replaceText(b, change.span, change.text);
    if (b.format === "docx")
      return wordPatch(
        root,
        s,
        spans.map((change) => ({ b, ...change })),
      );
  }

  if (b.format === "docx") {
    check(hash === b.hash && span !== undefined, "Word 版本冲突或无效编辑");
    return wordPatch(root, s, [{ b, span, text }]);
  }
  const g = graph(root, s.versions, {}, undefined, s.mirrorEntries),
    src = g.sources.get(b.file)!;
  check(
    b.hash === hash &&
      g.versions[b.file] === b.fileRevisionId &&
      sha(src.text.slice(b.start, b.end)) === hash,
    "目标版本冲突",
  );
  const edits = new Map(spans?.map((x) => [x.span, x.text]));
  const replacement = spans
    ? b.nodes.map((n, i) => edits.get(i) ?? n.raw).join("")
    : adapter.replace(b, span, text);
  if (spans) {
    const nodes = tokenize(replacement, b.start);
    check(
      nodes.length === b.nodes.length &&
        nodes.every(
          (n, i) =>
            n.kind === b.nodes[i].kind &&
            n.raw === (edits.get(i) ?? b.nodes[i].raw),
        ),
      "受保护节点变化",
    );
  }
  const raw = replacement;
  const bytes = Buffer.from(
    src.text.slice(0, b.start) + raw + src.text.slice(b.end),
  );
  const files = { [b.file]: bytes },
    candidate = graph(root, s.versions, files, undefined, s.mirrorEntries);
  check(
    Object.keys({ ...candidate.versions, ...s.versions }).every(
      (k) => k === b.file || candidate.versions[k] === s.versions[k],
    ),
    "上下文并发变化，请重试",
  );
  check(
    candidate.blocks.length === s.blocks.length &&
      candidate.blocks.every((v, i) => {
        const x = s.blocks[i];
        return (
          v.file === x.file &&
          v.type === x.type &&
          v.raw === (x.blockId === b.blockId ? raw : x.raw)
        );
      }) &&
      candidate.instances.join("\0") === s.instances.join("\0") &&
      candidate.diagnostics.join("\0") === s.diagnostics.join("\0"),
    "单块结构变化，已停止写入",
  );
  track(s, candidate.blocks, b.file);
  s.versions = candidate.versions;
  s.macros = candidate.macros;
  return files;
}

type Files = Record<string, Buffer>;
const digest = (value: unknown) => sha(json(value));
const section = /^(?:chapter|(?:sub){0,2}section)$/;
const conflict = "插入区间或依赖已变化，请人工重新定位";
// Build the expected logical sequence first. A full reparse must match it
// exactly before transferring IDs, including when multiple paragraphs repeat.
export function applyStructure(
  root: string,
  s: State,
  files: Files,
  c: PendingChangeset,
  p: Proposal,
  snap: RunSnapshot,
  materials: Materials,
  sync?: boolean,
  impactHash?: string,
) {
  const a = p.structure;
  check(
    a &&
      a.kind === p.operation &&
      validStructure(s, c, p) &&
      p.validationStatus === "valid",
    conflict,
  );
  check(
    snap.plan &&
      digest(snap.allowedBlockIds) === digest(p.targetBlockIds) &&
      digest(snap.plan) === digest(c.proposals.map((x) => x.structure)) &&
      a.operationId === p.proposalId &&
      p.dependencies.every((k) =>
        c.proposals.some(
          (x) => x.proposalId === k && x.applyStatus === "applied",
        ),
      ),
    "结构提案或依赖异常",
  );
  check(
    p.sourcePatch ===
      (a.kind === "insert_block"
        ? a.en.text + "\n" + a.zh.text
        : authorize(s, p.blockId).raw),
    "补丁内容不符",
  );
  const current = graph(root, s.versions, {}, undefined, s.mirrorEntries);
  check(digest(current.versions) === digest(s.versions), conflict);
  const expected = s.blocks.map(({ blockId, raw, file, type }) => ({
    blockId,
    raw,
    file,
    type,
  }));
  let after = "";
  if (a.kind === "delete_block") {
    const b = authorize(s, p.blockId),
      g = groupFor(s, b.blockId)!;
    check(impactHash === digest(a.impact), "请确认最新影响清单");
    check(
      !a.impact.references.length &&
        !a.impact.pending.length &&
        !a.impact.oppositeModified,
      "请先处理引用、待审提案或对侧修改",
    );
    const text = current.sources.get(b.file)!.text;
    check(
      text.slice(b.start, b.end) === b.raw && b.raw === p.sourcePatch,
      conflict,
    );
    files[b.file] = Buffer.from(text.slice(0, b.start) + text.slice(b.end));
    expected.splice(s.blocks.indexOf(b), 1);
    const side = b.lang === "en" ? g.enBlockIds : g.zhBlockIds;
    side.splice(side.indexOf(b.blockId), 1);
    g.tombstones.push({
      blockId: b.blockId,
      lang: b.lang,
      deletedAt: new Date().toISOString(),
      removed: b,
      baselineSnapshotRef: g.syncBaseline?.baselineId,
    });
    g.structureFlags.push("deleted");
    g.alignmentStatus = "unpaired";
    g.mappingVersion = uid();
  } else {
    if (a.evidenceStatus !== "manual")
      materials.verify(
        s.outline!.evidence.filter(
          (x) => x.confirmed && a.evidence.includes(x.id),
        ),
      );
    for (const lang of ["en", "zh"] as const) {
      const slot = a[lang],
        left = authorize(s, slot.leftBlockId);
      check(
        snap.allowedBlockIds.includes(left.blockId) &&
          left.lang === lang &&
          slot.text.isWellFormed() &&
          !/[\\{}$%&#_^~\x00-\x1f]/.test(slot.text.replaceAll("\\%", "")),
        "不允许结构命令或越权写入",
      );
      const prior = c.proposals
        .flatMap((x) =>
          x.applyStatus === "applied" &&
          x.structure?.kind === "insert_block" &&
          x.structure[lang].insertionSlotId === slot.insertionSlotId
            ? [x.structure]
            : [],
        )
        .sort((x, y) => x.sequence - y.sequence);
      const list = s.blocks.filter((x) => x.lang === lang),
        start = list.indexOf(left) + 1;
      check(
        left.file === slot.targetFileId &&
          (list.slice(0, start).findLast((x) => section.test(x.type))
            ?.blockId ?? null) === slot.parentSectionId &&
          prior.every(
            (v, i) =>
              list[start + i]?.blockId === v[lang].plannedBlockId &&
              list[start + i].raw === v[lang].text,
          ) &&
          (list[start + prior.length]?.blockId ?? null) === slot.rightBlockId,
        conflict,
      );
      const prev = prior.findLast((v) => v.sequence < a.sequence);
      const b = prev ? authorize(s, prev[lang].plannedBlockId) : left;
      const src = current.sources.get(b.file)!.text,
        eol = src.includes("\r\n") ? "\r\n" : "\n";
      check(
        b.file === slot.targetFileId &&
          src.slice(b.start, b.end) === b.raw &&
          !files[b.file],
        conflict,
      );
      const tail = src.slice(b.end);
      const separator =
        !prior.length && !/^\s*\r?\n[ \t]*\r?\n/.test(tail) ? eol + eol : "";
      files[b.file] = Buffer.from(
        src.slice(0, b.end) + eol + eol + slot.text + separator + tail,
      );
      expected.splice(
        expected.findIndex((x) => x.blockId === b.blockId) + 1,
        0,
        {
          file: b.file,
          type: "paragraph",
          raw: slot.text,
          blockId: slot.plannedBlockId,
        },
      );
      const group = groupFor(s, b.blockId)!;
      check(!after || group.groupId === after, conflict);
      after = group.groupId;
    }
  }
  const next = graph(root, s.versions, files, undefined, s.mirrorEntries);
  check(
    Object.keys(next.versions).every(
      (k) => Object.hasOwn(files, k) || next.versions[k] === s.versions[k],
    ),
    "上下文版本变化",
  );
  check(
    !next.diagnostics.length &&
      digest(next.instances) === digest(s.instances) &&
      next.blocks.length === expected.length &&
      next.blocks.every(
        (b, i) =>
          b.file === expected[i].file &&
          b.type === expected[i].type &&
          b.raw === expected[i].raw,
      ),
    "结构或保护节点变化，已停止提交",
  );
  next.blocks.forEach((b, i) => (b.blockId = expected[i].blockId));
  s.blocks = next.blocks;
  s.versions = c.structuralVersions = next.versions;
  if (a.kind === "insert_block") {
    const g = make([a.en.plannedBlockId], [a.zh.plannedBlockId], s.blocks);
    g.structureFlags = ["inserted"];
    s.groups.splice(s.groups.findIndex((x) => x.groupId === after) + 1, 0, g);
    if (sync) baseline(s, g, files);
  }
  refresh(s);
  p.applyStatus = "applied";
  p.appliedRevisionId = s.versions[Object.keys(files)[0]];
}

import { chapterPatch } from "./manuscript";
import type { ManuscriptPlan, Fragment } from "@paper/shared";
export function applyChapter(
  root: string,
  s: State,
  files: Files,
  plan: ManuscriptPlan,
  current: Fragment[],
) {
  const { candidate, files: staged } = chapterPatch(root, s, plan, current);
  Object.assign(files, staged);
  const prior = JSON.stringify(s.versions);
  track(s, candidate.blocks);
  const { blocks, sources, ...rest } = candidate;
  Object.assign(s, rest);
  plan.decision = "accepted";
  // Advance only siblings based on the exact same physical version.
  for (const other of s.research!.plans)
    if (
      other.decision === "pending" &&
      JSON.stringify(other.physical) === prior
    )
      other.physical = { ...s.versions };
}

import {
  members,
  insertInput,
  draftInput,
  deleteInput,
  type State,
  type Structure,
  type Proposal,
  type Block,
  type Lang,
  type PendingChangeset,
  type RunSnapshot,
  type Impact,
  type AlignmentGroup,
} from "@paper/shared";
import { sha, check, uid } from "./security";
import { meta, json } from "./transaction";
import { groupFor, hashes, authorize } from "./alignment";

import type { Materials } from "./materials";
type Files = Record<string, Buffer>;
const digest = (value: unknown) => sha(json(value));
const section = /^(?:chapter|(?:sub){0,2}section)$/;

function anchor(s: State, id: string, lang: Lang) {
  const b = authorize(s, id);
  check(
    b.lang === lang &&
      (section.test(b.type) ||
        (b.type === "paragraph" &&
          !b.card &&
          (b.raw === "\\null" || !b.nodes.some((n) => n.kind === "opaque")))) &&
      s.instances.filter((f) => f === b.file).length === 1,
    "请选择唯一的章节或正文锚点",
  );
  const list = s.blocks.filter((x) => x.lang === lang);
  const index = list.indexOf(b);
  const right = list[index + 1];
  return {
    targetFileId: b.file,
    leftBlockId: id,
    rightBlockId: right?.blockId ?? null,
    parentSectionId:
      list.slice(0, index + 1).findLast((x) => section.test(x.type))?.blockId ??
      null,
    insertionSlotId: uid(),
  };
}
function mapping(s: State, keys: string[]) {
  return digest(
    keys.map((k) => {
      const b = authorize(s, k),
        g = groupFor(s, k)!;
      check(!g.tombstones.length && !g.seed, "存在删除记录或未完成镜像");
      return [
        k,
        b.file,
        b.hash,
        g.groupId,
        g.mappingVersion,
        members(g),
        g.syncBaseline?.baselineId,
      ];
    }),
  );
}
function impact(s: State, b: Block, exclude?: string): Impact {
  const g = groupFor(s, b.blockId)!;
  check(
    b.type === "paragraph" &&
      !b.card &&
      !b.nodes.some((n) => n.kind === "opaque" || n.kind === "comment") &&
      !/\\(?:begin|end|paragraph|footnote)\b/.test(b.raw) &&
      b.nodes.some((n) => n.kind === "text" && n.raw.trim()) &&
      s.instances.filter((f) => f === b.file).length === 1,
    "仅允许删除普通正文",
  );
  const labels = b.nodes.filter((n) => n.kind === "label").map((n) => n.key!);
  const references = s.blocks
    .filter(
      (x) =>
        x !== b &&
        x.lang === b.lang &&
        [...x.raw.matchAll(/\\[A-Za-z]*[rR]ef\*?\s*[\[{]([^\]}]+)[\]}]/g)].some(
          (m) => m[1].split(",").some((k) => labels.includes(k.trim())),
        ),
    )
    .map((x) => x.file + " · " + x.raw.slice(0, 100));
  const pending = s.changesets.flatMap((c) =>
    c.proposals
      .filter(
        (p) =>
          p.proposalId !== exclude &&
          p.decision === "pending" &&
          members(g).some(
            (k) =>
              p.targetBlockIds.includes(k) ||
              p.translation?.lock.groupId === g.groupId,
          ),
      )
      .map((p) => p.proposalId),
  );
  return {
    labels,
    references,
    math: b.nodes.filter((n) => n.kind === "math").length,
    annotations: s.notes
      .filter((n) => n.groupId === g.groupId)
      .map((n) => n.body),
    pending,
    oppositeModified:
      g.contentStatus === "both_modified" ||
      g.contentStatus === (b.lang === "en" ? "zh_modified" : "en_modified"),
  };
}
function prose(text: string, uncertain: boolean) {
  if (
    uncertain &&
    /\p{N}|doi|bibtex|@|https?:|\\cite|et al\.|\[[^\]]+\]/iu.test(text)
  )
    return "";
  return text
    .replace(/[\\{}$&#_^~\x00-\x1f]/g, " ")
    .replaceAll("%", "\\%")
    .trim();
}
function plan(
  s: State,
  input: unknown,
  materials: Materials,
  manual: boolean,
): Structure[] {
  const q = manual ? insertInput.parse(input) : draftInput.parse(input);
  const en = anchor(s, q.en, "en"),
    zh = anchor(s, q.zh, "zh");
  const g = groupFor(s, q.en)!;
  check(
    g === groupFor(s, q.zh) && members(g).length === 2,
    "跨语言插入位置不唯一，请先配对",
  );
  const lock = mapping(s, [
    q.en,
    q.zh,
    ...[en.rightBlockId, zh.rightBlockId].filter((k): k is string => !!k),
  ]);
  if ("paragraphs" in q)
    return q.paragraphs.map((pair, sequence) => ({
      kind: "insert_block",
      operationId: uid(),
      sequence,
      mapping: lock,
      evidence: [],
      evidenceStatus: "manual",
      en: { ...en, plannedBlockId: uid(), text: pair.en },
      zh: { ...zh, plannedBlockId: uid(), text: pair.zh },
    }));
  const o = s.outline,
    n = o?.nodes.find((x) => x.id === q.node);
  check(o && n, "请先保存章节大纲");
  return (n.claims.length ? n.claims : [undefined]).map((key, sequence) => {
    const c = o.claims.find((x) => x.id === key);
    const evidence = c ? c.evidence : n.evidence;
    const confirmed = o.evidence.filter(
      (x) => evidence.includes(x.id) && x.confirmed,
    );
    materials.verify(confirmed);
    const gaps = [...n.gaps, ...(c?.gaps ?? [])];
    const texts = [c?.text ?? n.purpose, c?.en ?? n.en];
    // A generic confirmed fact cannot substantiate a number or citation.
    const literature =
      o.gaps.some((x) => gaps.includes(x.id) && x.kind === "literature") ||
      texts.some((t) =>
        /doi|bibtex|@|https?:|\\cite|et al\.|\[[^\]]+\]|10\.\d+\//iu.test(t),
      );
    const unsupported = texts.some(
      (t) =>
        /\p{N}/u.test(t) &&
        !confirmed.some((e) => e.kind !== "reference" && e.text.includes(t)),
    );
    const missing =
      literature ||
      unsupported ||
      !confirmed.length ||
      !!gaps.length ||
      !c?.en.trim();
    const chinese = prose(c?.text ?? n.purpose, missing);
    const english = prose(c?.en ?? "", missing);
    const zhText =
      (missing
        ? "[TODO: 待补实验证据] " + (literature ? "[TODO: 待补文献] " : "")
        : "") +
      (chinese
        ? c
          ? "本节拟检验以下假设。" + chinese
          : "本节的目标是" + chinese
        : "请核对论断与原始材料。");
    const enText =
      (missing
        ? "[TODO: Verify experimental evidence] " +
          (literature ? "[TODO: Add references] " : "")
        : "") +
      (english
        ? "We examine the following hypothesis. " + english
        : "[TODO: Supply and verify the English claim]");
    return {
      kind: "insert_block",
      operationId: uid(),
      sequence,
      mapping: lock,
      outlineHash: digest(o),
      node: n.id,
      claim: key,
      evidence,
      evidenceStatus: missing ? "gap" : "confirmed",
      en: { ...en, plannedBlockId: uid(), text: enText },
      zh: { ...zh, plannedBlockId: uid(), text: zhText },
    };
  });
}
export function propose(
  s: State,
  files: Files,
  input: unknown,
  route: string,
  materials: Materials,
) {
  check(!s.diagnostics.length, "请先处理项目解析问题");
  const runId = uid();
  const target =
    route === "delete_block"
      ? authorize(s, deleteInput.parse(input).blockId)
      : undefined;
  const analysis = target && impact(s, target);
  const plans: Structure[] =
    target && analysis
      ? [
          {
            kind: "delete_block",
            operationId: uid(),
            sequence: 0,
            mapping: mapping(s, [target.blockId]),
            impact: analysis,
            impactHash: digest(analysis),
          },
        ]
      : plan(s, input, materials, route === "insert_block");
  const proposals: Proposal[] = plans.map((a) => {
    const ids =
      a.kind === "insert_block"
        ? [
            a.en.leftBlockId,
            a.zh.leftBlockId,
            ...[a.en.rightBlockId, a.zh.rightBlockId].filter(
              (k): k is string => !!k,
            ),
          ]
        : [target!.blockId];
    const b = authorize(s, ids[0]);
    return {
      operation: a.kind,
      structure: a,
      blockId: b.blockId,
      span: 0,
      text: "",
      proposalId: a.operationId,
      baseRevisionId: b.fileRevisionId,
      targetBlockIds: ids,
      expectedSourceHash: b.hash,
      sourcePatch:
        a.kind === "insert_block" ? a.en.text + "\n" + a.zh.text : b.raw,
      dependencies: [],
      atomicGroupId: a.operationId,
      decision: "pending",
      validationStatus: "valid",
      applyStatus: "not_applied",
    };
  });
  const allowedBlockIds = proposals[0].targetBlockIds;
  const snap: RunSnapshot = {
    runId,
    role: "writer",
    allowedBlockIds,
    blocks: s.blocks.filter((x) => allowedBlockIds.includes(x.blockId)),
    counterparts: [],
    protectedNodes: s.blocks
      .filter((x) => allowedBlockIds.includes(x.blockId))
      .flatMap((b) =>
        b.nodes.flatMap((v, i) =>
          v.kind === "text" ? [] : [{ id: b.blockId + ":" + i, raw: v.raw }],
        ),
      ),
    annotations: s.notes.filter((n) => allowedBlockIds.includes(n.blockId)),
    versions: s.versions,
    glossary: s.glossary,
    plan: plans,
    outline: s.outline,
  };
  const data = json(snap);
  files[meta + "snapshots/" + runId + ".json"] = data;
  s.runs.push({
    runId,
    role: "writer",
    provider: "structure",
    status: "succeeded",
    notes: [],
    snapshotHash: sha(data),
  });
  s.changesets.push({
    runId,
    role: "writer",
    status: "pending",
    notes: [],
    contextChanged: false,
    structuralVersions: s.versions,
    proposals,
  });
}
export function validStructure(s: State, c: PendingChangeset, p: Proposal) {
  const a = p.structure;
  if (!a || digest(s.versions) !== digest(c.structuralVersions)) return false;
  try {
    return (
      mapping(s, p.targetBlockIds) === a.mapping &&
      (a.kind === "insert_block"
        ? a.evidenceStatus === "manual" ||
          (!!s.outline && digest(s.outline) === a.outlineHash)
        : digest(a.impact) ===
          digest(impact(s, authorize(s, p.blockId), p.proposalId)))
    );
  } catch {
    return false;
  }
}
export function baseline(s: State, g: AlignmentGroup, files: Files) {
  delete g.initialText;
  g.baselineText = members(g).map(
    (id) => s.blocks.find((b) => b.blockId === id)!.raw,
  );
  const [enFullHash, zhFullHash] = hashes(g, s.blocks),
    baselineId = uid();
  g.syncBaseline = {
    baselineId,
    enFullHash,
    zhFullHash,
    syncedAt: new Date().toISOString(),
  };
  g.alignmentStatus = "confirmed";
  g.structureFlags = [];
  delete g.baselineHash;
  const key = meta + "baselines/" + baselineId + ".json";
  files[key] = json({
    g,
    blocks: s.blocks.filter((b) => members(g).includes(b.blockId)),
  });
  g.baselineHash = sha(files[key]);
}

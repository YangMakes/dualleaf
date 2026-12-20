import { reviewSnapshot, decomposition } from "./rebuttal";
import { Providers } from "./providers";
import {
  ids,
  lock,
  other,
  translatable,
  finishTranslations,
  replaceSpans,
} from "./translation";
import * as schema from "@paper/shared";
import type {
  Task,
  RunSnapshot,
  Run,
  Session,
  State,
  PendingChangeset,
  Proposal,
} from "@paper/shared";
import { uid, check, sha } from "./security";
import { Project, note } from "./project";
import { groupFor, relocate } from "./alignment";
import { replaceText } from "./patch";
import { applyStructure, authorize, patch } from "./patch";
import { meta, json } from "./transaction";
export type Stream = (
  type: string,
  message?: string,
  session?: Session,
) => void;
export interface Provider {
  run(
    snap: RunSnapshot,
    task: Task,
    stream: Stream,
    signal: AbortSignal,
    session?: Session,
  ): Promise<unknown>;
}
export function snapshot(s: State, t: Task, runId: string): RunSnapshot {
  const blocks = t.blocks.map((k) => authorize(s, k));
  check(new Set(t.blocks).size === blocks.length, "重复授权");
  const groups = blocks.map((b) => groupFor(s, b.blockId)!);
  const locks: RunSnapshot["locks"] = {},
    previousSources: Record<string, string[]> = {};
  if (t.role === "translator")
    for (const b of blocks) {
      const g = groupFor(s, b.blockId)!;
      check(
        ids(g, b.lang).every((id) => t.blocks.includes(id)) &&
          !ids(g, other(b.lang)).some((id) => t.blocks.includes(id)),
        "必须授权完整单侧组",
      );
      const source = other(b.lang),
        index = source === "en" ? 0 : 1;
      locks[g.groupId] = lock(s, g, source);
      // Previous wording is context only, never proof of a confirmed alignment.
      const prior = g.syncBaseline
        ? ids(g, source).map(
            (id) => g.baselineText?.[schema.members(g).indexOf(id)],
          )
        : g.initialText?.[source];
      const expected = g.syncBaseline
        ? index
          ? g.syncBaseline.zhFullHash
          : g.syncBaseline.enFullHash
        : g.initial[index];
      if (
        prior?.every((v): v is string => typeof v === "string") &&
        sha(prior.map((v) => sha(v)).join("")) === expected
      )
        previousSources[g.groupId] = prior;
    }
  return structuredClone({
    locks,
    previousSources: Object.keys(previousSources).length
      ? previousSources
      : undefined,
    wordEpoch: s.wordEpoch,
    runId,
    role: t.role,
    blocks,
    allowedBlockIds: t.blocks,
    versions: s.versions,
    glossary: s.glossary,
    counterparts: s.blocks.filter(
      (b) =>
        !t.blocks.includes(b.blockId) &&
        groups.some((g) => schema.members(g).includes(b.blockId)),
    ),
    protectedNodes: blocks.flatMap((b) =>
      b.nodes.flatMap((n, i) =>
        n.kind === "text" ? [] : [{ id: b.blockId + ":" + i, raw: n.raw }],
      ),
    ),
    annotations: s.notes.filter(
      (n) =>
        t.blocks.includes(n.blockId) &&
        !n.stale &&
        n.anchorState === "attached" &&
        n.status !== "resolved",
    ),
  });
}
export function changes(snap: RunSnapshot, value: unknown): PendingChangeset {
  check(
    snap.role === "writer" || snap.role === "translator",
    "只读审稿禁止生成补丁",
  );
  const result = schema.output.parse(value),
    seen = new Set<string>();
  const translating = snap.role === "translator";
  const proposals: Proposal[] = result.proposals
    .filter(
      (p, i, all) =>
        !translating || all.findIndex((x) => x.blockId === p.blockId) === i,
    )
    .map((p) => {
      const b = snap.blocks.find((b) => b.blockId === p.blockId);
      check(
        b && snap.allowedBlockIds.includes(b.blockId) && !seen.has(b.blockId),
        "越权或重复提案",
      );
      seen.add(b.blockId);
      check(
        p.operation === "replace_text_span" ||
          (b.nodes.length === 1 && p.span === 0 && b.nodes[0].kind === "text"),
        "禁止替换受保护块",
      );
      const spans = result.proposals.filter((x) => x.blockId === b.blockId);
      const l = Object.values(snap.locks ?? {}).find(
        (x) => b.blockId in x.writeSet,
      );
      if (translating)
        check(
          l && spans.every((x) => x.operation === "replace_text_span"),
          "翻译授权不完整",
        );
      const raw = translating
        ? replaceSpans(b, spans)
        : replaceText(b, p.span, p.text);
      check(translating || raw !== b.raw, "提案没有变化");
      return {
        ...p,
        translation: translating
          ? {
              spans: spans.map(({ span, text }) => ({ span, text })),
              lock: l!,
              risks: [],
              version: "",
            }
          : undefined,
        proposalId: uid(),
        baseRevisionId: b.fileRevisionId,
        targetBlockIds: [b.blockId],
        expectedSourceHash: b.hash,
        sourcePatch: raw,
        dependencies: [],
        atomicGroupId: uid(),
        decision: "pending",
        validationStatus: "valid",
        applyStatus: "not_applied",
      };
    });
  if (translating) finishTranslations(snap, proposals);
  return {
    role: snap.role,
    runId: snap.runId,
    proposals,
    status: "pending",
    contextChanged: false,
    notes: translating
      ? []
      : snap.annotations.filter((n) => n.status === "queued").map((n) => n.id),
  };
}
export function acceptResult(s: State, snap: RunSnapshot, value: unknown) {
  if (snap.role === "reviewer") {
    const result = schema.review.parse(value);
    if (snap.decompose) return decomposition(s, snap, result.comments);
    for (const c of result.comments) {
      const b = snap.blocks.find((x) => x.blockId === c.blockId);
      check(b && snap.allowedBlockIds.includes(b.blockId), "越权审稿");
      const live = s.blocks.find((x) => x.blockId === b.blockId);
      const n = note(s, b, c.body, true);
      n.stale = live?.hash !== b.hash;
      relocate(s, n);
      s.notes.push(n);
    }
  } else {
    const c = changes(snap, value);
    s.changesets.push(c);
    for (const n of s.notes)
      if (c.notes.includes(n.id) && n.status === "in_progress")
        n.status = c.proposals.some((p) => p.blockId === n.blockId)
          ? "awaiting_review"
          : "queued";
  }
}
export function decide(
  project: Project,
  runId: string,
  proposalId: string,
  input: unknown,
) {
  const d = schema.decision.parse(input);
  return project.mutate(
    d,
    (s, files) => {
      const c = s.changesets.find((x) => x.runId === runId),
        p = c?.proposals.find((x) => x.proposalId === proposalId);
      check(
        c && p && p.decision === "pending" && c.role === "writer",
        "无待审提案",
      );
      const snap = project.snapshot(runId);
      check(
        c.role === snap.role && snap.allowedBlockIds.includes(p.blockId),
        "权限不符",
      );
      if (p.structure) {
        check(s.format !== "docx", "Word 不开放结构写入");
        if (d.decision === "accepted")
          applyStructure(
            project.root,
            s,
            files,
            c,
            p,
            snap,
            project.materials,
            d.confirmSync,
            d.impactHash,
          );
        p.decision = d.decision;
        return;
      }
      if (d.decision === "accepted") {
        check(
          s.runs.some((r) => r.runId === runId && r.provider !== "mock"),
          "旧版演示提案已停用",
        );
        check(p.validationStatus === "valid", "版本冲突，请重新派发");
        const b = authorize(s, p.blockId);
        check(
          b.hash === snap.blocks.find((x) => x.blockId === p.blockId)?.hash &&
            replaceText(b, p.span, p.text) === p.sourcePatch,
          "补丁已变化",
        );
        p.applyStatus = "applying";
        Object.assign(
          files,
          patch(project.root, s, b, p.span, p.text, p.expectedSourceHash),
        );
        p.applyStatus = "applied";
        p.appliedRevisionId = s.versions[b.file];
      }
      p.decision = d.decision;
      for (const n of s.notes)
        if (
          c.notes.includes(n.id) &&
          n.blockId === p.blockId &&
          n.status === "awaiting_review"
        )
          n.status = d.decision === "accepted" ? "resolved" : "queued";
    },
    true,
  );
}
export class AgentRunner {
  private active = new Map<string, AbortController>();
  constructor(
    private project: Project,
    private providers?: Provider,
  ) {}
  private background?: string;
  private timer?: ReturnType<typeof setTimeout>;
  private consent = new Set<string>();
  private stopped = false;
  pause() {
    this.stopped = true;
    clearTimeout(this.timer);
  }
  abort() {
    for (const c of this.active.values()) c.abort();
  }
  private schedule() {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(
      () =>
        void this.pump().catch((e) =>
          this.project.event("RunFailed", String(e)),
        ),
      40,
    );
  }
  async job(input: unknown) {
    const d = schema.jobInput.parse(input);
    if (this.providers instanceof Providers)
      this.providers.checkRoute(d.provider, d.binding);
    check(
      !(this.providers instanceof Providers) || d.remoteConsent,
      "需授权远程推理",
    );
    check(d.provider !== "api" || d.binding, "需确认直连配置");
    check(
      !!this.providers && !["mock", "unbound"].includes(d.provider),
      "当前环境无法保证原稿隔离",
    );
    const selection =
      this.providers instanceof Providers
        ? await this.providers.catalog.selection(
            d.provider,
            "translator",
            d.selection,
          )
        : undefined;
    const id = uid();
    const state = await this.project.mutate(d, (s) => {
      const batches = plan(s, d);
      s.jobs!.push({
        id,
        scope: d.scope,
        selection,
        provider: d.provider,
        binding: d.binding,
        source: d.source,
        batches,
        status: "active",
      });
    });
    this.consent.add(id);
    this.schedule();
    return state;
  }
  async control(input: unknown) {
    const d = schema.jobControl.parse(input);
    const state = await this.project.mutate(
      d,
      (s) => {
        const j = s.jobs?.find((j) => j.id === d.job);
        check(
          j && !["cancelled", "done"].includes(j.status),
          "任务不存在或已结束",
        );
        if (d.action === "cancel" || d.action === "pause") {
          j.status = d.action === "cancel" ? "cancelled" : "paused";
          const batch = j.batches.find((b) => b.status === "running");
          if (batch?.runId) this.active.get(batch.runId)?.abort();
        } else {
          check(
            j.provider !== "mock" &&
              (!(this.providers instanceof Providers) || d.remoteConsent),
            "恢复需重新授权",
          );
          check(
            !j.binding || j.binding === d.binding,
            "连接已变化，请新建任务",
          );
          if (d.action === "retry")
            for (const b of j.batches)
              if (b.status === "failed") {
                b.attempts = 0;
                b.status = "queued";
              }
          j.status = "active";
        }
      },
      true,
    );
    if (d.remoteConsent || !(this.providers instanceof Providers))
      this.consent.add(d.job);
    this.schedule();
    return state;
  }
  private async pump() {
    const s = this.project.state;
    if (this.active.size || this.project.tx.pending) return;
    const j = s.jobs
      ?.filter((j) => j.status === "active")
      .sort((a, b) => priority(a.scope) - priority(b.scope))[0];
    if (!j) return;
    const b = j.batches.find((b) => b.status === "queued");
    if (!b) {
      await this.project.internal((s) => {
        const job = s.jobs!.find((x) => x.id === j.id)!;
        if (job.status === "active")
          job.status = job.batches.some((b) => b.status === "failed")
            ? "failed"
            : "done";
      });
      this.schedule();
      return;
    }
    try {
      check(j.provider !== "mock" && this.consent.has(j.id), "需要重新授权");
      const blocks = b.groups.flatMap((k) => {
        const g = s.groups.find((g) => g.groupId === k);
        check(
          g &&
            (j.scope === "group" ||
              j.scope === "pending" ||
              g.translationState === "seeded") &&
            b.locks?.[k] === sha(json(lock(s, g, j.source))),
          "组版本已变化",
        );
        return ids(g, other(j.source));
      });
      await this.start(
        {
          provider: j.provider,
          selection: j.selection,
          binding: j.binding,
          role: "translator",
          blocks,
          expectedRevision: s.revision,
          idempotencyKey: uid(),
          remoteConsent: true,
        },
        b.id,
      );
    } catch (e) {
      await this.project.internal((s) => {
        const batch = s
          .jobs!.find((x) => x.id === j.id)!
          .batches.find((x) => x.id === b.id)!;
        if (batch.status === "queued" && !this.active.size) {
          batch.status = "failed";
          batch.error = String(e);
        }
      });
      this.schedule();
    }
  }
  async start(input: unknown, batchId?: string) {
    const t = schema.task.parse(input),
      runId = uid(),
      project = this.project;
    if (this.providers instanceof Providers) {
      this.providers.checkRoute(t.provider, t.binding);
      t.selection = await this.providers.catalog.selection(
        t.provider,
        t.role,
        t.selection,
      );
      check(!t.decompose, "审稿原文需单独预览披露清单");
    }
    if (this.providers instanceof Providers)
      check(t.remoteConsent, "请确认推理服务");
    check(
      !!this.providers && !["mock", "unbound"].includes(t.provider),
      "当前环境无法保证原稿隔离",
    );
    check(
      t.provider !== "api" ||
        (t.role === "translator" && t.binding && t.remoteConsent && !t.resume),
      "仅支持已授权翻译",
    );
    let snap: RunSnapshot | undefined, session: Session | undefined;
    const state = await project.mutate(t, (s, files) => {
      check(
        !s.runs.some(
          (r) =>
            (batchId || r.runId !== this.background) &&
            !["failed", "succeeded", "cancelled"].includes(r.status),
        ),
        "已有任务在运行",
      );
      if (batchId) {
        const job = s.jobs!.find((j) =>
          j.batches.some((b) => b.id === batchId),
        )!;
        const batch = job.batches.find((b) => b.id === batchId)!;
        check(
          job.status === "active" && batch.status === "queued",
          "任务已暂停",
        );
        Object.assign(batch, {
          runId,
          status: "running",
          attempts: batch.attempts + 1,
          error: undefined,
        });
      }
      if (t.resume) {
        session = s.runs.find(
          (r) => r.session?.thread_id === t.resume,
        )?.session;
        check(
          session &&
            t.provider === session.provider &&
            session.role === t.role &&
            session.projectId === s.projectId,
          "未知会话",
        );
      }
      if (t.skill) t.instruction = project.materials.instruction(t);
      snap = t.decompose ? reviewSnapshot(s, t, runId) : snapshot(s, t, runId);
      const contextDigest = sha(
        json({
          ...snap,
          runId: undefined,
          instruction: t.instruction,
          binding: t.binding,
          selection: t.selection,
          project: s.projectId,
          document: s.documentId,
          provider: t.provider,
        }),
      );
      if (t.resume)
        check(
          s.runs.find((x) => x.session?.thread_id === t.resume)
            ?.contextDigest === contextDigest,
          "会话上下文已变化，请新建任务",
        );
      const notes =
        t.role !== "writer"
          ? []
          : snap.annotations
              .filter((n) => n.status === "queued")
              .map((n) => n.id);
      for (const n of s.notes)
        if (notes.includes(n.id)) n.status = "in_progress";
      files[meta + "snapshots/" + runId + ".json"] = json(snap);
      s.runs.push({
        runId,
        selection: t.selection,
        snapshotHash: sha(json(snap)),
        contextDigest,
        status: "queued",
        role: t.role,
        provider: t.provider,
        notes,
      });
    });
    if (snap && !this.stopped) {
      const controller = new AbortController();
      if (batchId) this.background = runId;
      this.active.set(runId, controller);
      void this.execute(snap, t, controller.signal, session)
        .catch((e) => project.event("RunFailed", String(e), runId))
        .finally(() => {
          this.active.delete(runId);
          if (this.background === runId) this.background = undefined;
          this.schedule();
        });
    }
    return state;
  }
  cancel(id: string, input: unknown) {
    return this.project.mutate(
      schema.write.strict().parse(input),
      (s) => {
        const r = s.runs.find((x) => x.runId === id),
          control = this.active.get(id);
        check(
          control && r && ["queued", "preparing", "running"].includes(r.status),
          "无法取消",
        );
        r.status = "cancelling";
        control.abort();
      },
      true,
    );
  }
  private async execute(
    snap: RunSnapshot,
    t: Task,
    signal: AbortSignal,
    resume?: Session,
  ) {
    const { runId } = snap,
      project = this.project;
    const update = (status: Run["status"], cb?: (s: State, r: Run) => void) =>
      project.internal((s) => {
        const r = s.runs.find((x) => x.runId === runId)!;
        if (status !== "cancelled" && status !== "failed")
          signal.throwIfAborted();
        r.status = status;
        cb?.(s, r);
        if (["failed", "cancelled", "succeeded"].includes(status))
          for (const j of s.jobs ?? []) {
            const batch = j.batches.find((b) => b.runId === runId);
            if (!batch) continue;
            batch.status =
              status === "succeeded"
                ? "done"
                : j.status === "paused" ||
                    (status === "failed" && batch.attempts < 3)
                  ? "queued"
                  : "failed";
            if (batch.status === "failed")
              batch.error = "运行失败，请查看事件日志";
            if (
              j.status === "active" &&
              j.batches.every((b) => ["done", "failed"].includes(b.status))
            )
              j.status = j.batches.some((b) => b.status === "failed")
                ? "failed"
                : "done";
          }
      });
    const emit: Stream = (type, message = "", session) => {
      if (session)
        void project
          .internal((s) => {
            s.runs.find((x) => x.runId === runId)!.session = session;
          })
          .catch((e) => project.event("RunFailed", String(e), runId));
      project.event(type, message, runId);
    };
    try {
      if (runId !== this.background) await update("preparing");
      const provider = this.providers;
      check(provider, "未配置只读 Provider");
      await update("running");
      emit(
        "RunStarted",
        [t.provider, t.role, t.selection?.modelId, t.selection?.reasoningEffort]
          .filter(Boolean)
          .join(" · "),
      );
      if (t.skill)
        check(
          project.materials.instruction(t) === t.instruction,
          "Skill 已变更",
        );
      const result = await provider.run(
        structuredClone(snap),
        t,
        emit,
        signal,
        resume,
      );
      if (runId !== this.background) await update("collecting");
      emit("ResultReceived");
      if (runId !== this.background) await update("validating");
      await update("succeeded", (s) => {
        if (t.skill)
          check(
            project.materials.instruction(t) === t.instruction,
            "Skill 已变更",
          );
        acceptResult(s, snap, result);
      });
      emit("RunCompleted", "完成");
    } catch (e) {
      await update(signal.aborted ? "cancelled" : "failed", (s, r) => {
        for (const n of s.notes)
          if (r.notes.includes(n.id)) n.status = "failed";
      });
      emit("RunFailed", signal.aborted ? "已取消" : String(e));
    }
  }
}

const priority = (scope: string) =>
  ["group", "section", "pending", "all"].indexOf(scope);
export function plan(s: State, d: ReturnType<typeof schema.jobInput.parse>) {
  const batches: schema.SectionBatch[] = [];
  let section = "front",
    count = 0,
    budget = 0;
  const blocks = new Map(s.blocks.map((b) => [b.blockId, b]));
  const rows = s.groups.map((g) => {
    const bs = schema.members(g).map((k) => blocks.get(k)!);
    if (bs.some((b) => /^(chapter|(?:sub){0,2}section)$/.test(b.type)))
      section = g.groupId;
    return { section, g, bs };
  });
  const chosen = rows.find((r) => r.g.groupId === d.group);
  check(chosen || d.scope === "all" || d.scope === "pending", "章节已失效");
  for (const { section, g, bs } of rows) {
    if (
      d.scope === "group"
        ? g !== chosen?.g
        : (d.scope === "section" && chosen?.section !== section) ||
          (d.scope === "pending"
            ? g.contentStatus !== d.source + "_modified"
            : g.translationState !== "seeded") ||
          g.seed?.target === d.source
    )
      continue;
    if (g.alignmentStatus === "ambiguous" || g.tombstones.length) continue;
    if (
      d.scope === "pending" &&
      (!bs.every(translatable) ||
        s.changesets.some((c) =>
          c.proposals.some(
            (p) =>
              p.decision === "pending" &&
              p.translation?.lock.groupId === g.groupId,
          ),
        ))
    )
      continue;
    const size = bs.reduce((v, b) => v + b.raw.length + b.nodes.length * 12, 0);
    const n = ids(g, other(d.source)).length;
    check(n && n <= 100 && size <= 60000, "单组超出翻译预算或未初始化镜像");
    if (
      batches.at(-1)?.section !== section ||
      count + n > 12 ||
      budget + size > 14000
    ) {
      batches.push({
        id: uid(),
        section,
        groups: [],
        locks: {},
        attempts: 0,
        status: "queued",
      });
      count = budget = 0;
    }
    batches.at(-1)!.locks[g.groupId] = sha(json(lock(s, g, d.source)));
    batches.at(-1)!.groups.push(g.groupId);
    budget += size;
    count += n;
  }
  check(batches.length, "没有可翻译的占位或分组");
  return batches;
}

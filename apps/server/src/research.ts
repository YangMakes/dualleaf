import { z } from "zod";
import {
  agentId,
  blueprint,
  chapters,
  draft,
  id,
  operations,
  roles,
  review,
  write,
  type AgentRole,
  type Operation,
  type Research,
  type State,
  type Audit,
  type Fragment,
} from "@paper/shared";
import {
  assertions,
  MaterialsIndexer,
  ContextBroker,
  EvidenceVerifier,
  redact,
} from "./context";
import { instructions, analyze } from "./inference";
import { migrate, AgentCatalog } from "./catalog";
import { chapterPatch, propose, writerPrompt } from "./manuscript";
import { applyChapter } from "./patch";
import { type Project } from "./project";
import { check, sha, uid } from "./security";
import { rounds, reviewSnapshot, decomposition } from "./rebuttal";
import { meta, json } from "./transaction";
import {
  repository,
  repoBlueprint,
  repoRules,
  reconstruct,
  excerpt,
  smart,
} from "./repository";
import { LocalError } from "./local";
const request = z.strictObject({
  task: z.enum(operations),
  reading: z.enum(["direct", "broker"]).optional(),
  ids: z
    .array(z.string().regex(/^[a-f0-9]{16}$/))
    .max(100)
    .optional(),
  chapter: z.enum(chapters).optional(),
  target: id.optional(),
});
const answer = z.strictObject({ answer: z.string().trim().min(1).max(5000) });
const rolesFor: Record<Operation, AgentRole> = {
  blueprint: "analyst",
  chapter: "writer",
  audit: "reviewer",
  decompose_reviews: "reviewer",
  draft_response: "writer",
  verify_response: "reviewer",
};
function research(s: State): Research {
  return (s.research ??= {
    evidence: [],
    confirmed: false,
    runs: [],
    plans: [],
    reviews: [],
  });
}
const version = (s: State) => sha(json([s.versions, s.rebuttal]));
export class ResearchStudio {
  private broker = new ContextBroker();
  private controller?: AbortController;
  constructor(
    readonly p: Project,
    readonly catalog: AgentCatalog,
  ) {}
  cancel() {
    this.controller?.abort();
    this.broker = new ContextBroker();
  }
  index() {
    return [
      ...new MaterialsIndexer(this.p.materials.directory()).list(),
      ...assertions(this.p.state),
    ];
  }
  get projectScope() {
    return sha(
      json([this.p.root, this.p.state.projectId, this.p.state.documentId]),
    );
  }
  summary() {
    if (!this.p.materials.active) return {};
    const dir = this.p.materials.directory();
    const id =
      this.catalog.ui.choices?.analyst?.agent ??
      migrate(this.p.state).analyst.connectionId;
    const row = this.catalog.directory().find((x) => x.name === id);
    return {
      dir,
      local: !!row?.trusted,
      budget: row?.level === "L1" ? row.profile?.budget : undefined,
    };
  }
  private current(s: State) {
    const root = this.p.materials.directory();
    const all =
      s.research?.reading === "repository"
        ? s.research.evidence
            .filter((e) => e.confirmed)
            .map((e) => excerpt(root, e))
        : s.research?.reading === "smart"
          ? new MaterialsIndexer(root).list(true)
          : this.index();
    for (const e of s.research?.evidence ?? []) {
      if (!e.confirmed) continue;
      const f = all.find((f) => f.id === e.id);
      check(
        f &&
          f.hash === e.hash &&
          f.fragmentHash === e.fragmentHash &&
          e.text === f.text,
        "材料过期，请重新分析",
      );
    }
    return all;
  }
  async prepare(input: unknown) {
    const q = request.parse(input),
      s = this.p.state,
      role = rolesFor[q.task],
      preferred = this.catalog.ui.choices?.[role]?.agent,
      ref = preferred
        ? { connectionId: preferred, profileId: preferred }
        : migrate(s)[role];
    check(
      ref.connectionId === ref.profileId && ref.connectionId !== "unbound",
      "请在角色设置中选择已验证的真实连接",
    );
    if (q.task === "blueprint")
      check(
        !s.research?.plans.some((p) => p.decision === "pending"),
        "请先处理现有待审核章节",
      );
    const selection = await this.catalog.selection(ref.connectionId, role);
    const { run, ...route } = await this.catalog.route(
      s.projectId,
      ref.connectionId,
      this.p,
      { selection },
    );
    const mode = this.catalog.settings.policy.mode;
    const material = q.task === "blueprint" || q.task === "chapter";
    const direct =
      material &&
      mode === "trusted" &&
      (q.reading === "direct" || (!q.reading && !q.ids));
    check(
      !q.reading || q.reading !== "direct" || direct,
      "严格模式仅允许精细片段代理",
    );
    if (direct) check(!q.ids, "自主阅读不接受片段 ID，请使用精细片段代理");
    const row = direct
      ? this.catalog.directory().find((x) => x.name === route.connection)
      : undefined;
    const repo = row?.trusted ? this.p.materials.directory() : undefined;
    const stamp = repo ? repository(repo).stamp : undefined;
    const smartPack = direct && !repo && q.task === "blueprint";
    const budget = direct && !repo ? (row?.profile?.budget ?? 96000) : 96000;
    const reading = repo ? "repository" : smartPack ? "smart" : "broker";
    let content = "",
      categories: string[] = [],
      spec: z.ZodType = answer,
      bundle: readonly Fragment[] = [];
    switch (q.task) {
      case "blueprint":
        if (repo) {
          spec = repoBlueprint;
          content = [
            repoRules,
            "Propose a research question, method, outline and candidate claims in Chinese. Cite real relative paths and exact 1-based inclusive start/end lines. Use one candidate per distinct range. For line-oriented result summaries such as summary.jsonl give EACH key measured row its own single-line candidate. Include the source code, configurations, success and failure logs. Do not treat failed runs as evidence for metrics.",
            "{}",
          ].join("\n");
          categories = ["授权目录内自主检索 · 可能外传文件内容"];
          break;
        }
        bundle = smartPack
          ? smart(
              new MaterialsIndexer(this.p.materials.directory()).list(true),
              budget - 2048,
            )
          : this.broker.bundle(this.index(), q.ids ?? []);
        content = analyze(bundle);
        spec = blueprint;
        categories = [...new Set(bundle.map((f) => f.category))];
        break;
      case "chapter":
        check(q.chapter && !this.p.word, "请选择双语 LaTeX 章节");
        this.current(s);
        content = writerPrompt(s, q.chapter);
        if (repo)
          content =
            repoRules +
            " Only confirmed evidence IDs supplied below may support manuscript claims.\n" +
            content.split("\n").slice(1).join("\n");
        spec = draft;
        categories = ["confirmed_assets", "glossary", "accepted_chapters"];
        break;
      case "audit":
        content = instructions(
          "Review bilingual consistency and unsupported claims in Chinese. Do not propose edits.",
          s.blocks.filter((b) => b.type !== "preamble").map((b) => b.raw),
        );
        categories = ["committed_manuscript"];
        break;
      case "decompose_reviews": {
        const item = rounds(s)
          .flatMap((r) => r.reviewers)
          .find((x) => x.id === q.target);
        check(item, "请选择审稿原文");
        spec = review;
        categories = ["review"];
        content = instructions(
          "Split this review into Chinese issues, one comment per issue using only this blockId.",
          { blockId: item.id, text: item.originalQuote },
        );
        break;
      }
      default: {
        const x = rounds(s)
          .flatMap((r) => r.letter.items)
          .find((x) => x.id === q.target);
        check(
          x?.plan &&
            (x.intent === "explain" ||
              (x.appliedRevisionIds.length &&
                !!x.boundHash &&
                s.blocks.some(
                  (b) =>
                    b.blockId === x.blockId &&
                    (b.format === "docx" ? b.expectedNodeHash : b.hash) ===
                      x.boundHash,
                ))),
          "请先确认回应计划与已提交的正文修改",
        );
        const verify = q.task === "verify_response";
        check(!verify || x.reply, "请先保存回复");
        content = instructions(
          (verify
            ? "Audit the response against the confirmed plan in Chinese. List gaps only."
            : "Draft a concise English reply to the reviewer.") +
            " No page numbers, invented facts or unverified claims.",
          {
            issue: x.issue,
            quote: x.originalQuote,
            plan: x.plan,
            intent: x.intent,
            reply: verify ? x.reply : undefined,
            committed: s.blocks.find((b) => b.blockId === x.blockId)?.raw,
            evidence: s.outline?.evidence
              .filter((e) => x.evidence.includes(e.id) && e.confirmed)
              .map((e) => e.text),
          },
        );
        categories = [
          "review",
          "plan",
          "committed_excerpt",
          "confirmed_evidence",
          ...(verify ? ["reply"] : []),
        ];
      }
    }
    // Redact each string separately to preserve the JSON and fragment identifiers.
    const lines = content.split("\n"),
      payload = JSON.parse(lines.pop()!);
    content =
      lines.join("\n") +
      "\n" +
      JSON.stringify(payload, (_, v) =>
        typeof v === "string" ? redact(v) : v,
      );
    if (repo) categories.push("只读源码、配置与结果");
    const scope = {
      mode,
      reading,
      stamp,
      rootId: direct ? sha(this.p.materials.directory()) : undefined,
      ...route,
      project: s.projectId,
      document: s.documentId,
      task: q.task,
      role,
      categories,
    };
    const grant = direct
      ? sha(
          json([
            this.p.root,
            scope,
            q.task === "blueprint"
              ? sha(content)
              : [
                  s.research?.blueprint,
                  s.research?.evidence.filter((x) => x.confirmed),
                  s.glossary,
                ],
          ]),
        )
      : undefined;
    return {
      scope,
      content,
      run,
      spec,
      bundle,
      q,
      revision: s.revision,
      repo,
      budget,
      grant,
    };
  }
  async preview(input: unknown) {
    const { scope, content, grant, budget } = await this.prepare(input);
    return {
      ...this.broker.preview(scope, content, budget),
      directory: grant ? this.p.materials.directory() : undefined,
      canRemember: !!grant,
      remembered: !!grant && this.catalog.settings.policy.has(grant),
    };
  }
  async execute(input: unknown) {
    const d = write
      .extend({
        ticket: id,
        confirm: z.literal(true),
        request,
        remember: z.boolean().optional(),
        reuse: z.boolean().optional(),
      })
      .strict()
      .parse(input);
    check(!this.controller, "已有分析任务");
    const controller = (this.controller = new AbortController());
    try {
      const {
        scope,
        content,
        run,
        spec,
        bundle,
        q,
        revision,
        repo,
        grant,
        budget,
      } = await this.prepare(d.request);
      const manifest = { ...scope, digest: sha(content), policy: "m5.1" };
      this.broker.consume(d.ticket, manifest);
      if (d.reuse)
        check(grant && this.catalog.settings.policy.has(grant), "授权已撤销");
      check(
        d.expectedRevision === revision && revision === this.p.state.revision,
        "版本已变化",
      );
      if (d.remember && grant)
        this.catalog.settings.policy.remember(
          grant,
          this.projectScope,
          this.p.materials.directory(),
        );
      const audit: Audit = {
        manifest,
        runId: uid(),
        created: new Date().toISOString(),
      };
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(repo ? 600000 : 180000),
      ]);
      let result: unknown;
      try {
        result = spec.parse(
          await run(
            scope.role,
            spec,
            content,
            signal,
            (t) => (audit.thread = t),
            repo,
          ),
        );
      } catch (err) {
        this.p.event(
          "ResearchFailed",
          scope.connection + " · " + scope.model + " · " + scope.task,
          audit.runId,
        );
        if (err instanceof LocalError) throw err;
        throw Error(
          signal.aborted
            ? "任务取消或超时"
            : "真实推理失败或返回结构无效，已停止，未切换连接",
        );
      }
      signal.throwIfAborted();
      return await this.p.mutate(d, (s, files) => {
        signal.throwIfAborted();
        check(
          scope.mode === this.catalog.settings.policy.mode,
          "安全模式已变化",
        );
        if (repo)
          check(
            this.p.materials.directory() === repo &&
              scope.stamp === repository(repo).stamp,
            "运行期间实验目录发生变化",
          );
        const r = research(s);
        if (q.task === "blueprint") {
          const direct = repo ? reconstruct(repo, result) : undefined;
          const fresh =
            direct?.bundle ??
            (scope.reading === "smart"
              ? smart(
                  new MaterialsIndexer(this.p.materials.directory()).list(true),
                  budget - 2048,
                )
              : this.broker.bundle(this.index(), q.ids ?? []));
          if (!direct)
            check(
              sha(json(fresh)) === sha(json(bundle)),
              "分析期间材料发生变化",
            );
          const bp = direct?.bp ?? blueprint.parse(result);
          r.reading = direct
            ? "repository"
            : scope.reading === "smart"
              ? "smart"
              : "broker";
          r.blueprint = bp;
          r.confirmed = false;
          r.evidence = new EvidenceVerifier().rebuild(fresh, bp);
        } else if (q.task === "chapter") {
          const current = this.current(s),
            plan = propose(s, q.chapter!, result, current, audit);
          chapterPatch(this.p.root, s, plan, current);
          r.plans.push(plan);
        } else if (q.task === "decompose_reviews") {
          const snapshot = reviewSnapshot(
            s,
            {
              ...d,
              provider: scope.connection,
              role: "reviewer",
              blocks: [q.target!],
              decompose: q.target,
            },
            audit.runId,
          );
          decomposition(s, snapshot, review.parse(result).comments);
        } else {
          r.reviews.push({
            task: q.task,
            answer: answer.parse(result).answer,
            target: q.target,
            version: version(s),
          });
        }
        r.runs.push(audit);
        files[meta + "snapshots/" + audit.runId + ".json"] = json({
          audit,
          content,
          result,
        });
      });
    } finally {
      this.controller = undefined;
    }
  }
  async command(action: string, input: unknown) {
    check(!this.p.readOnly);
    if (action === "research/preview") return this.preview(input);
    if (action === "research/execute") return this.execute(input);
    if (action === "research/cancel") {
      this.cancel();
      return { ok: true };
    }
    if (action === "materials/revoke") {
      this.cancel();
      this.p.materials.revoke();
      this.catalog.settings.policy.forget(this.projectScope);
      return { ok: true };
    }
    return this.p.mutate(input, (s, files) => {
      if (action === "bindings") {
        const { role, connectionId } = write
          .extend({ role: z.enum(roles), connectionId: agentId })
          .strict()
          .parse(input);
        check(
          connectionId === "codex" ||
            (connectionId === "api" && role === "translator") ||
            this.catalog
              .directory()
              .some((x) => x.name === connectionId && x.ready),
          "连接尚未通过验证",
        );
        s.bindings = migrate(s);
        s.bindings[role] = { connectionId, profileId: connectionId };
        return;
      }
      const r = research(s);
      if (action === "research/confirm") {
        const d = write
          .extend({ confirm: z.literal(true), ids: z.array(z.string()).min(1) })
          .strict()
          .parse(input);
        check(
          r.blueprint && d.ids.every((k) => r.evidence.some((e) => e.id === k)),
        );
        r.evidence.forEach((e) => (e.confirmed = d.ids.includes(e.id)));
        this.current(s);
        r.confirmed = true;
        return;
      }
      check(action === "research/decide");
      const d = write
        .extend({
          runId: id,
          decision: z.enum(["accepted", "rejected"]),
          confirm: z.literal(true),
        })
        .strict()
        .parse(input);
      const plan = r.plans.find((x) => x.audit.runId === d.runId);
      check(plan?.decision === "pending");
      if (d.decision === "rejected") plan.decision = "rejected";
      else applyChapter(this.p.root, s, files, plan, this.current(s));
    });
  }
}

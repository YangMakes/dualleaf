import { refreshTerms, updateTerms } from "./terms";
import { migrate } from "./catalog";
import { respond, verifyReplies, rounds } from "./rebuttal";
import {
  namespace,
  selectDocument,
  manuscript,
  sourceFile,
  wordFile,
  type WordDocument,
} from "./files";
import { wordGraph, readWord } from "./docx";
import { verifyPackage } from "./opc";
import { Materials } from "./materials";
import { validStructure, propose, baseline } from "./structure";
import { AssetRegistry } from "./assets";
import {
  current,
  translationStates,
  ids,
  other,
  translatable,
} from "./translation";
import { watch, type FSWatcher } from "chokidar";
import path from "node:path";
import fs from "node:fs";
import { EventEmitter } from "node:events";
import * as schema from "@paper/shared";
import type { State, LogEvent, Note, Block } from "@paper/shared";
import { check, uid, read, sha, safe, posix } from "./security";
import { meta, json, TransactionManager } from "./transaction";
import { graph } from "./latex";
import { track, groupFor, refresh, hashes, make } from "./alignment";
import { authorize, patch } from "./patch";
type Files = Record<string, Buffer>;
function alignmentBytes({ groups, blocks, versions }: State) {
  return json({ groups, blocks, versions });
}
function anchor(
  s: State,
  b: Block,
  quote = b.raw,
  start = b.raw.indexOf(quote),
) {
  check(
    start >= 0 &&
      b.raw.slice(start, start + quote.length) === quote &&
      quote.isWellFormed(),
    "选文不匹配",
  );
  const cuts = new Set(
    [...new Intl.Segmenter().segment(b.raw)].map((x) => x.index),
  );
  cuts.add(b.raw.length);
  check(cuts.has(start) && cuts.has(start + quote.length), "不能切分组合字符");
  return {
    blockId: b.blockId,
    groupId: groupFor(s, b.blockId)?.groupId ?? "",
    quote,
    start,
    end: start + quote.length,
    prefix: b.raw.slice(Math.max(0, start - 18), start),
    suffix: b.raw.slice(start + quote.length, start + quote.length + 18),
    baseFileRevisionId: b.fileRevisionId,
    anchorState: "attached" as const,
  };
}
export function note(
  s: State,
  b: Block,
  body: string,
  ai = false,
  quote?: string,
  start?: number,
): Note {
  return {
    id: uid(),
    body,
    ai,
    status: ai ? "awaiting_review" : "queued",
    ...anchor(s, b, quote, start),
  };
}
export class Project {
  materials: Materials;
  readonly word?: WordDocument;
  assets: AssetRegistry;
  tx: TransactionManager;
  state!: State;
  events: LogEvent[] = [];
  bus = new EventEmitter();
  watcher?: FSWatcher;
  private stateHash: string | null = null;
  private alignmentHash: string | null = null;
  constructor(
    readonly root: string,
    listen = false,
    readonly readOnly = false,
    document?: string,
  ) {
    this.assets = new AssetRegistry(root);
    this.word = selectDocument(root, document);
    this.tx = new TransactionManager(root, readOnly, namespace(this.word));
    this.load();
    this.materials = new Materials(root, this.state.projectId);
    if (listen && !readOnly) this.listen();
  }
  event(type: string, message = "", runId = "") {
    const item = { seq: this.events.length + 1, type, message, runId };
    this.events.push(item);
    this.bus.emit("event", item);
  }
  private load() {
    const data = this.readOnly
      ? undefined
      : read(this.root, this.tx.base + "project.json");
    this.stateHash = data ? sha(data) : null;
    const s: State = data
      ? JSON.parse(data.toString())
      : {
          projectId: uid(),
          revision: 0,
          name: path.basename(this.root),
          blocks: [],
          groups: [],
          notes: [],
          changesets: [],
          runs: [],
          versions: {},
          glossary: {},
          diagnostics: [],
          instances: [],
          bib: {},
          macros: { en: {}, zh: {} },
        };
    schema.id.parse(s.projectId);
    // The committed project and alignment are one transaction. Capture the
    // expected projection before migration, quarantine or rescan mutates it.
    // Reading alignment.json as the new authority would bless external edits.
    this.alignmentHash =
      data && s.schemaVersion === 2 ? sha(alignmentBytes(s)) : null;
    s.bindings = migrate(s);
    const needsIdentity = !s.documentId;
    s.documentId ??= uid();
    schema.id.parse(s.documentId);
    s.format = this.word ? "docx" : "latex";
    if (this.word) {
      check(!s.wordBase || s.wordBase === this.word.base, "Word 身份不一致");
      s.wordBase = this.word.base;
      s.wordName = this.word.name;
      s.name = this.word.name;
      check(
        Object.values(s.entries ?? {}).every((f) =>
          this.word!.files.includes(f),
        ),
        "文档缺失，请人工确认",
      );
    }
    this.state = s;
    if (this.tx.pending) {
      s.recovery = this.tx.pending.entries.map((e) => e.file);
      return;
    }
    if (
      !data &&
      !this.readOnly &&
      read(this.root, this.tx.base + "outline.json")
    ) {
      s.outline = schema.outline.parse(
        JSON.parse(read(this.root, this.tx.base + "outline.json")!.toString()),
      );
    }
    if (s.outline) {
      schema.outline.parse(s.outline);
      check(
        read(this.root, this.tx.base + "outline.json")?.equals(json(s.outline)),
        "大纲已被外部修改，请核对",
      );
    }
    if (s.rebuttal) {
      check(
        read(this.root, this.tx.base + "rebuttal.json")?.equals(
          json(s.rebuttal),
        ),
        "审稿记录被外部修改",
      );
      for (const a of rounds(s).flatMap((r) => r.reviewers))
        check(
          read(
            this.root,
            this.tx.base + "snapshots/" + schema.id.parse(a.id) + ".json",
          )?.equals(json(a)),
          "审稿来源快照缺失或变动",
        );
      verifyReplies(s);
    }
    const migrating = s.schemaVersion !== 2;
    s.jobs ??= [];
    // Quarantine legacy demo work on load, including read-only and paused projects.
    const retired = new Set(
      s.runs.filter((r) => r.provider === "mock").map((r) => r.runId),
    );
    let quarantined = false;
    for (const c of s.changesets)
      if (retired.has(c.runId)) {
        for (const p of c.proposals)
          if (!p.structure && p.decision === "pending") {
            p.decision = "rejected";
            quarantined = true;
            for (const n of s.notes)
              if (
                c.notes.includes(n.id) &&
                n.blockId === p.blockId &&
                n.status === "awaiting_review"
              )
                n.status = "queued";
          }
        if (!c.proposals.some((p) => p.decision === "pending"))
          c.status = c.proposals.some((p) => p.applyStatus === "applied")
            ? "completed"
            : "rejected";
      }
    if (quarantined) translationStates(s);
    for (const j of s.jobs)
      if (j.provider === "mock" && j.status !== "done") j.status = "cancelled";
    s.termVersion ??= 0;
    const changed = this.scan(s, {}, migrating);
    if (migrating)
      for (const g of s.groups) {
        if (!g.syncBaseline) continue;
        const backup = read(
          this.root,
          this.tx.base +
            "baselines/" +
            schema.id.parse(g.syncBaseline.baselineId) +
            ".json",
        );
        check(backup, "原同步基线缺失，请人工核对");
        const { blocks, g: original } = JSON.parse(backup.toString()) as {
          blocks: Block[];
          g: schema.AlignmentGroup;
        };
        check(
          blocks.every((b) => sha(b.raw) === b.hash),
          "基线内容校验失败",
        );
        const [en, zh] = hashes(original, blocks);
        check(
          en === g.syncBaseline.enFullHash && zh === g.syncBaseline.zhFullHash,
          "基线版本异常",
        );
        g.baselineHash = sha(backup);
        g.baselineText = schema
          .members(original)
          .map((id) => blocks.find((b) => b.blockId === id)!.raw);
      }
    s.schemaVersion = 2;
    delete s.guarded;
    refreshTerms(s);
    if (this.readOnly) {
      s.readOnly = true;
      return;
    }
    delete s.readOnly;

    if (!data && this.root.endsWith("sample-paper")) {
      const seed = read(this.root, "sample.json");
      if (seed) {
        const { glossary, notes } = JSON.parse(seed.toString());
        s.glossary = glossary;
        refreshTerms(s);
        for (const [quote, body, ai] of notes) {
          const b = s.blocks.find((x) => x.raw.includes(quote));
          if (b) s.notes.push(note(s, b, body, ai, quote));
        }
      }
    }
    let interrupted = false;
    for (const r of s.runs)
      if (!["succeeded", "failed", "cancelled"].includes(r.status)) {
        r.status = "failed";
        interrupted = true;
        for (const n of s.notes)
          if (r.notes.includes(n.id)) n.status = "failed";
      }
    for (const j of s.jobs) {
      if (j.status === "active") {
        j.status = "paused";
        interrupted = true;
      }
      for (const b of j.batches)
        if (b.status === "running") {
          b.status = s.runs.some(
            (r) => r.runId === b.runId && r.status === "succeeded",
          )
            ? "done"
            : "queued";
          interrupted = true;
        }
    }
    if (!data || changed || interrupted || migrating || needsIdentity)
      this.persist(s, uid(), {});
  }
  private scan(s: State, override: Files = {}, force = false) {
    const registry = new AssetRegistry(this.root);
    const { sources, blocks, ...rest } = this.word
      ? wordGraph(this.root, this.word, s, override, registry)
      : graph(
          this.root,
          s.versions,
          override,
          undefined,
          s.mirrorEntries,
          registry,
        );
    this.assets = registry;
    if (
      !force &&
      JSON.stringify(blocks.flatMap((b) => b.assets ?? [])) ===
        JSON.stringify(s.blocks.flatMap((b) => b.assets ?? [])) &&
      s.entries &&
      JSON.stringify(s.entries) === JSON.stringify(rest.entries) &&
      JSON.stringify(rest.versions) === JSON.stringify(s.versions) &&
      JSON.stringify(rest.diagnostics) === JSON.stringify(s.diagnostics)
    )
      return false;
    if (
      this.word &&
      !Object.keys(override).length &&
      JSON.stringify(rest.versions) !== JSON.stringify(s.versions)
    )
      s.wordEpoch = uid();
    track(s, blocks);
    Object.assign(s, rest);
    this.validate(s);
    return true;
  }
  validate(s: State, files: Files = {}) {
    for (const c of s.changesets) {
      const staged =
        files[meta + "snapshots/" + schema.id.parse(c.runId) + ".json"];
      const snap: schema.RunSnapshot = staged
        ? JSON.parse(staged.toString())
        : this.snapshot(c.runId);
      if (
        !c.structuralVersions &&
        Object.keys({ ...snap.versions, ...s.versions }).some(
          (k) =>
            s.versions[k] !== snap.versions[k] &&
            !c.proposals.some(
              (p) =>
                p.appliedRevisionId === s.versions[k] &&
                snap.blocks.find((b) => b.blockId === p.blockId)?.file === k,
            ),
        )
      )
        c.contextChanged = true;
      for (const p of c.proposals)
        if (p.decision === "pending") {
          if (p.structure) {
            if (!validStructure(s, c, p)) p.validationStatus = "conflicted";
            continue;
          }
          const b = s.blocks.find((x) => x.blockId === p.blockId);
          if (
            (c.role === "translator" &&
              (!p.translation || !current(s, p.translation.lock))) ||
            !b ||
            (s.format === "docx" && snap.wordEpoch !== s.wordEpoch) ||
            b.hash !== p.expectedSourceHash ||
            groupFor(s, p.blockId)?.alignmentStatus === "ambiguous"
          )
            p.validationStatus = "conflicted";
        }
      const pending = c.proposals.filter((p) => p.decision === "pending");
      const applied = c.proposals.some((p) => p.applyStatus === "applied");
      c.status = pending.some((p) => p.validationStatus !== "valid")
        ? "conflicted"
        : pending.length
          ? applied
            ? "partially_applied"
            : "pending"
          : applied
            ? "completed"
            : "rejected";
    }
    translationStates(s);
    refreshTerms(s);
    verifyReplies(s);
  }
  snapshot(runId: string): schema.RunSnapshot {
    const bytes = read(
      this.root,
      this.tx.base + "snapshots/" + schema.id.parse(runId) + ".json",
    );
    const expected = this.state.runs.find(
      (r) => r.runId === runId,
    )?.snapshotHash;
    check(
      bytes && (!expected || sha(bytes) === expected),
      "运行快照缺失或已被外部修改",
    );
    return JSON.parse(bytes.toString());
  }
  private persist(s: State, key: string, files: Files) {
    s.revision++;
    const guards: Record<string, string | null> = {
      [meta + "project.json"]: this.stateHash,
    };
    for (const file of Object.keys(files))
      if (manuscript(file))
        guards[file] = this.state.versions[file]?.split(":")[1] ?? null;
    if (this.stateHash && this.state.schemaVersion === 2) {
      for (const [k, h] of Object.entries(this.state.versions))
        if (
          !h.endsWith(":missing") &&
          Object.keys(files).some(
            (k) => manuscript(k) || k.startsWith(meta + "baselines/"),
          )
        )
          guards[k] = h.split(":")[1];
    }
    if (
      Object.keys(files).some(
        (k) => manuscript(k) || k.startsWith(meta + "baselines/"),
      )
    ) {
      for (const g of this.state.groups)
        if (g.syncBaseline && g.baselineHash)
          guards[
            meta +
              "baselines/" +
              schema.id.parse(g.syncBaseline.baselineId) +
              ".json"
          ] = g.baselineHash;
      for (const c of s.changesets)
        if (
          c.proposals.some(
            (p) =>
              (s.format === "docx" || p.translation || p.structure) &&
              p.decision === "accepted" &&
              this.state.changesets
                .find((x) => x.runId === c.runId)
                ?.proposals.some(
                  (x) =>
                    x.proposalId === p.proposalId && x.decision === "pending",
                ),
          )
        ) {
          const snap = s.runs.find((r) => r.runId === c.runId);
          check(snap?.snapshotHash, "缺少提案快照版本");
          guards[meta + "snapshots/" + schema.id.parse(c.runId) + ".json"] =
            snap.snapshotHash;
        }
    }
    if (s.outline) {
      const key = meta + "outline.json";
      guards[key] = this.state.outline ? sha(json(this.state.outline)) : null;
      files[key] = json(s.outline);
    }
    if (s.rebuttal) {
      const k = meta + "rebuttal.json";
      guards[k] = this.state.rebuttal ? sha(json(this.state.rebuttal)) : null;
      files[k] = json(s.rebuttal);
      for (const a of rounds(this.state).flatMap((r) => r.reviewers))
        guards[meta + "snapshots/" + schema.id.parse(a.id) + ".json"] = sha(
          json(a),
        );
    }
    for (const file of Object.keys(files))
      if (file.startsWith("exports/")) {
        guards[file] = this.state.exports?.[file] ?? null;
        for (const [k, h] of Object.entries(this.state.versions))
          if (!h.endsWith(":missing")) guards[k] = h.split(":")[1];
      }
    const data = json(s),
      alignment = alignmentBytes(s);
    Object.assign(files, {
      [meta + "project.json"]: data,
      [meta + "alignment.json"]: alignment,
      [meta + "annotations.json"]: json(s.notes),
      [meta + "glossary.json"]: json(s.glossary),
    });
    for (const c of s.changesets)
      files[meta + "changesets/" + c.runId + ".json"] = json(c);
    if (this.alignmentHash !== null)
      guards[meta + "alignment.json"] = this.alignmentHash;
    if (this.stateHash && this.state !== s) {
      guards[meta + "glossary.json"] = sha(json(this.state.glossary));
    }
    try {
      const scope = <T>(items: Record<string, T>) =>
        Object.fromEntries(
          Object.entries(items).map(([k, v]) => [
            k.startsWith(meta) ? this.tx.base + k.slice(meta.length) : k,
            v,
          ]),
        );
      this.tx.commit(key, scope(files), scope(guards));
    } catch (error) {
      if (this.tx.pending) {
        this.state.recovery = this.tx.pending.entries.map((e) => e.file);
        this.event("state");
      }
      throw error;
    }
    this.stateHash = sha(data);
    this.alignmentHash = sha(alignment);
    this.state = s;
    this.event("state");
  }
  listen() {
    this.watcher = watch(this.root, {
      ignoreInitial: true,
      followSymlinks: false,
      usePolling: true,
      interval: 180,
      ignored: (p, stat) =>
        p
          .split(path.sep)
          .some(
            (k) =>
              k === ".git" || k === ".paper-workbench" || k === "node_modules",
          ) ||
        (!!stat?.isFile() && !sourceFile(p)),
    });
    this.watcher.on("all", (_event, file) => {
      const key = posix(path.relative(this.root, file));
      if (
        !sourceFile(key) ||
        (this.word
          ? !this.word.files.includes(key) &&
            !Object.values(this.state.entries ?? {}).includes(key)
          : wordFile(key))
      )
        return;
      void this.tx
        .serial(() => {
          if (this.tx.pending) return;
          const data = read(this.root, key);
          if (
            data &&
            this.tx.expected.get(key) === sha(data) &&
            this.state.versions[key]?.endsWith(sha(data))
          )
            return;
          this.rescan();
        })
        .catch((e) => this.event("ScanFailed", String(e)));
    });
  }
  guard(locked: boolean) {
    return this.tx.serial(() => {
      check(
        !this.readOnly && !this.tx.pending,
        "受服务端或文件权限保护，无法切换",
        403,
      );
      check(
        !this.state.jobs?.some((j) => j.status === "active") &&
          !this.state.runs.some(
            (r) => !["succeeded", "cancelled", "failed"].includes(r.status),
          ),
        "请等待运行中的任务完成",
      );
      if (locked) {
        this.state.guarded = true;
        this.state.readOnly = true;
      } else {
        delete this.state.guarded;
        delete this.state.readOnly;
        this.rescan();
      }
      this.event("state");
      return this.state;
    });
  }
  private rescan() {
    if (this.state.guarded) return;
    const s = structuredClone(this.state);
    if (this.scan(s)) {
      this.persist(s, uid(), {});
      this.event("ExternalChange", "检测到外部变更");
    }
  }
  mutate(
    input: unknown,
    fn: (s: State, files: Files) => void,
    dynamic = false,
  ) {
    check(!this.readOnly, "只读验收项目", 403);
    const { idempotencyKey: key, expectedRevision } = schema.write.parse(input);
    return this.tx.serial(async () => {
      check(!this.state.guarded, "请先解开只读护航锁", 403);
      check(!this.tx.pending, "需恢复提交");
      if (this.tx.done(key)) return this.state;
      this.rescan();
      check(
        dynamic
          ? expectedRevision <= this.state.revision
          : expectedRevision === this.state.revision,
        "版本已更新，请重新核对",
      );
      const s = structuredClone(this.state),
        files: Files = {};
      fn(s, files);
      for (const [k, data] of Object.entries(files))
        if (wordFile(k)) await verifyPackage(data);
      // A manual source edit can change graphics references with no change
      // in block count. Publish its registry only after the transaction.
      let registry: AssetRegistry | undefined;
      if (
        s.blocks.some((b) => b.assets) &&
        Object.keys(files).some((k) => manuscript(k))
      ) {
        registry = new AssetRegistry(this.root);
        if (this.word) wordGraph(this.root, this.word, s, files, registry);
        else
          graph(
            this.root,
            s.versions,
            files,
            undefined,
            s.mirrorEntries,
            registry,
          );
      }
      this.validate(s, files);
      this.persist(s, key, files);
      if (registry) this.assets = registry;
      return s;
    });
  }
  internal(fn: (s: State, files: Files) => void) {
    return this.mutate(
      { idempotencyKey: uid(), expectedRevision: this.state.revision },
      fn,
      true,
    );
  }
  private annotationTarget(s: State, id: string) {
    const b = s.blocks.find((x) => x.blockId === id);
    if (b?.format === "docx" && b.readonly) return b;
    return authorize(s, id);
  }
  command(route: string, input: unknown, method = "POST") {
    if (route === "recovery/resolve") {
      const p = schema.resolve.parse(input);
      return this.tx.serial(() => {
        if (this.tx.done(p.idempotencyKey)) return this.state;
        check(p.expectedRevision === this.state.revision, "版本变化");
        this.tx.recover(p.action === "finish");
        this.load();
        this.persist(structuredClone(this.state), p.idempotencyKey, {});
        return this.state;
      });
    }
    return this.mutate(
      input,
      (s, files) => {
        if (route === "rescan") return;
        if (route.startsWith("rebuttal/") || route === "word/anonymous")
          return respond(
            this.root,
            s,
            files,
            route,
            input,
            this.materials,
            (b, body) => note(s, b, body),
          );

        if (this.word)
          check(
            ![
              "insert_block",
              "delete_block",
              "insert_counterpart",
              "outline/draft",
            ].includes(route),
            "Word 暂不开放结构写入",
          );
        if (route === "outline") {
          const { outline } = schema.outlineInput.parse(input);
          this.materials.verify(
            outline.evidence.filter(
              (x) =>
                x.file &&
                !s.outline?.evidence.some(
                  (y) => JSON.stringify(x) === JSON.stringify(y),
                ),
            ),
          );
          s.outline = outline;
          return;
        }
        if (["outline/draft", "insert_block", "delete_block"].includes(route))
          return propose(s, files, input, route, this.materials);

        if (route === "mirror") {
          const { directory } = schema.mirrorInput.parse(input);
          const source = s.entries?.en ? "en" : "zh",
            target = other(source),
            entry = s.entries?.[source],
            dir = directory ?? (source === "en" ? "zh" : "");
          check(
            entry &&
              !s.entries?.[target] &&
              !s.groups.some((g) => g.tombstones.length) &&
              !s.diagnostics.length,
            "镜像已存在或源结构待核对",
          );
          if (this.word) {
            check(
              !directory && !s.wordProtection?.length,
              "受保护文档或无效镜像路径",
            );
            const dest = this.word.base + "." + target + ".docx";
            check(
              !fs
                .readdirSync(this.root)
                .some(
                  (k) =>
                    k.normalize().toLowerCase() ===
                    dest.normalize().toLowerCase(),
                ),
              "镜像已存在",
            );
            files[dest] = readWord(this.root, entry);
            this.scan(s, files);
            const from = s.blocks.filter((b) => b.lang === source),
              to = s.blocks.filter((b) => b.lang === target);
            check(from.length === to.length, "镜像结构不一致");
            from.forEach((b, i) => {
              check(b.hash === to[i].hash, "镜像版本异常");
              seed(s, b, to[i]);
            });
            refresh(s);
            return;
          }
          check(
            /^[\p{L}\p{N}_ -]+$/u.test(dir) &&
              dir.trim() === dir &&
              !fs
                .readdirSync(this.root)
                .some(
                  (x) =>
                    x.normalize().toLowerCase() ===
                    dir.normalize().toLowerCase(),
                ) &&
              !fs.existsSync(safe(this.root, dir)),
            "请指定全新、不重叠的目标目录",
          );
          const base = path.posix.dirname(entry);
          const dest = (file: string) => {
            const rel = path.posix.relative(base, file);
            check(
              !rel.startsWith("..") &&
                !rel.startsWith(".") &&
                !rel.includes("\\"),
              "源目录越界",
            );
            return dir + "/" + rel;
          };
          const seen = new Set<string>();
          for (const [file, src] of graph(this.root).sources)
            if (manuscript(file)) {
              const name = dest(file),
                key = name.normalize().toLowerCase();
              check(!seen.has(key) && !src.readonly, "大小写碰撞或编码未知");
              seen.add(key);
              files[name] = src.bytes;
            }
          s.mirrorEntries = { ...s.entries, [target]: dest(entry) };
          this.scan(s, files);
          check(!s.diagnostics.length, "无法保真初始化镜像");
          for (const b of s.blocks.filter((b) => b.lang === source)) {
            const copy = s.blocks.find(
              (x) =>
                x.lang === target &&
                x.file === dest(b.file) &&
                x.start === b.start &&
                x.hash === b.hash,
            );
            check(copy, "镜像结构变化");
            seed(s, b, copy);
          }
          refresh(s);
          return;
        }
        if (route === "insert_counterpart") {
          const { group } = schema.groupInput.parse(input);
          const g = s.groups.find((x) => x.groupId === group);
          check(
            g &&
              schema.members(g).length === 1 &&
              !g.tombstones.length &&
              g.alignmentStatus !== "ambiguous" &&
              g.structureFlags.includes("inserted"),
            "只可补齐新增单侧组",
          );
          const b = authorize(s, schema.members(g)[0]),
            target = other(b.lang);
          check(
            translatable(b) && b.type === "paragraph" && s.entries?.[target],
            "只可补齐正文",
          );
          const anchor = (i: number) => {
            const h = s.groups[i];
            check(
              h &&
                h.alignmentStatus !== "ambiguous" &&
                !h.tombstones.length &&
                ids(h, target).length === 1 &&
                ids(h, b.lang).length === 1 &&
                authorize(s, ids(h, b.lang)[0]).file === b.file,
              "插入锚点不唯一",
            );
            return authorize(s, ids(h, target)[0]);
          };
          const left = anchor(g.order - 1),
            right = anchor(g.order + 1);
          const src = read(this.root, left.file)!.toString();
          check(
            left.file === right.file &&
              left.end < right.start &&
              /^\s+$/.test(src.slice(left.end, right.start)),
            "需要相邻锚点",
          );
          const eol = src.includes("\r\n") ? "\r\n" : "\n";
          files[left.file] = Buffer.from(
            src.slice(0, right.start) +
              b.raw +
              eol +
              eol +
              src.slice(right.start),
          );
          const old = s.blocks;
          this.scan(s, files);
          const copy = s.blocks.find(
            (x) =>
              x.file === left.file &&
              x.start === right.start &&
              x.raw === b.raw,
          );
          check(
            copy &&
              s.blocks.length === old.length + 1 &&
              old.every((x) =>
                s.blocks.some(
                  (y) => x.blockId === y.blockId && y.hash === x.hash,
                ),
              ),
            "插入身份不确定",
          );
          seed(s, b, copy);
          refresh(s);
          return;
        }
        if (route === "alignment/confirm-translation") {
          const { group } = schema.groupInput.parse(input),
            g = s.groups.find((h) => h.groupId === group);
          check(
            g?.seed &&
              g.translationState === "stale" &&
              !g.tombstones.length &&
              g.alignmentStatus !== "ambiguous" &&
              g.contentStatus === g.seed.target + "_modified",
            "仅可确认人工填写的目标正文",
          );
          g.accepted = hashes(g, s.blocks);
          delete g.seed;
          return;
        }
        if (route === "alignment/confirm-pair") {
          const { group } = schema.groupInput.parse(input),
            g = s.groups.find((x) => x.groupId === group);
          check(
            g &&
              g.enBlockIds.length &&
              g.zhBlockIds.length &&
              !g.tombstones.length,
            "请先重绑",
          );
          g.alignmentStatus = "confirmed";
          g.mappingVersion = uid();
          return;
        }
        if (/^blocks\/[^/]+\/edit$/.test(route)) {
          if (input && typeof input === "object" && "spans" in input) {
            const p = schema.spanEdit.parse(input),
              b = authorize(s, route.split("/")[1]);
            Object.assign(
              files,
              patch(
                this.root,
                s,
                b,
                undefined,
                "",
                p.expectedSourceHash,
                p.spans,
              ),
            );
            return;
          }
          const p = schema.edit.parse(input),
            b = authorize(s, route.split("/")[1]);
          Object.assign(
            files,
            patch(this.root, s, b, p.span, p.text, p.expectedSourceHash),
          );
          return;
        }
        if (route === "annotations") {
          const p = schema.noteInput.parse(input);
          if (method === "POST") {
            check(p.blockId && p.body, "缺少选文或内容");
            s.notes.push(
              note(
                s,
                this.annotationTarget(s, p.blockId),
                p.body,
                false,
                p.quote,
                p.start,
              ),
            );
          } else {
            const n = s.notes.find((x) => x.id === p.id);
            check(n && n.status !== "in_progress", "批注不存在或处理中");
            if (method === "DELETE") s.notes.splice(s.notes.indexOf(n), 1);
            else {
              if (p.body) n.body = p.body;
              if (p.status) n.status = p.status;
              if (p.blockId && p.quote) {
                const b = authorize(s, p.blockId);
                check(
                  p.start !== undefined ||
                    b.raw.indexOf(p.quote) === b.raw.lastIndexOf(p.quote),
                  "选区不唯一",
                );
                Object.assign(n, anchor(s, b, p.quote, p.start), {
                  stale: false,
                });
              }
            }
          }
          return;
        }
        if (route === "glossary/candidates") return updateTerms(s, input);
        if (route === "glossary") {
          const { en, zh } = schema.termInput.parse(input);
          s.termVersion = (s.termVersion ?? 0) + 1;
          check(
            !Object.hasOwn(Object.prototype, en) && en.length < 200,
            "术语无效",
          );
          if (method === "DELETE") delete s.glossary[en];
          else {
            check(zh && zh.length < 200, "缺少译文");
            s.glossary[en] = zh;
          }
          return;
        }
        if (
          route === "alignment/regroup" ||
          route === "alignment/confirm-sync"
        ) {
          const p = schema.regroup.parse(input),
            gs = s.groups.filter((g) => p.groups.includes(g.groupId)),
            g = gs[0];
          check(g && gs.length === p.groups.length, "组已变化");
          if (p.mode === "confirm") {
            check(
              route.endsWith("confirm-sync") &&
                gs.length === 1 &&
                g.enBlockIds.length &&
                g.zhBlockIds.length,
              "请先配对",
            );
            check(!g.seed && !g.tombstones.length, "占位或歧义不能确认同步");
            baseline(s, g, files);
          } else {
            const reorder = (original: string[], requested?: string[]) => {
              if (!requested) return original;
              check(
                requested.length === original.length &&
                  new Set(requested).size === original.length &&
                  requested.every((k) => original.includes(k)),
                "非法重配范围",
              );
              return requested;
            };
            const en = reorder(
                gs.flatMap((h) => h.enBlockIds),
                p.en,
              ),
              zh = reorder(
                gs.flatMap((h) => h.zhBlockIds),
                p.zh,
              );
            const replacement =
              p.mode === "split"
                ? [
                    ...en.map((k) => make([k], [], s.blocks)),
                    ...zh.map((k) => make([], [k], s.blocks)),
                  ]
                : p.mode === "pair"
                  ? Array.from(
                      { length: Math.max(en.length, zh.length) },
                      (_, i) =>
                        make(en.slice(i, i + 1), zh.slice(i, i + 1), s.blocks),
                    )
                  : [make(en, zh, s.blocks)];
            check(replacement.length, "没有可配对的块");
            for (const x of replacement) {
              for (const target of ["en", "zh"] as const) {
                const list = ids(x, target);
                if (
                  list.length &&
                  list.every((k) =>
                    gs.some(
                      (h) =>
                        h.seed?.target === target &&
                        ids(h, target).includes(k) &&
                        hashes(h, s.blocks)[target === "en" ? 0 : 1] ===
                          h.seed.hash,
                    ),
                  )
                )
                  x.seed = { target, hash: x.initial[target === "en" ? 0 : 1] };
              }
            }
            replacement[0].tombstones = gs.flatMap((h) => h.tombstones);
            for (const x of replacement)
              x.structureFlags = [p.mode === "split" ? "split" : "merged"];
            s.groups = s.groups.filter((h) => !gs.includes(h));
            s.groups.splice(g.order, 0, ...replacement);
          }
          refresh(s);
          return;
        }
        check(false, "未知操作", 404);
      },
      route === "rescan",
    );
  }
}

function seed(s: State, b: Block, copy: Block) {
  const g = groupFor(s, b.blockId)!,
    temp = groupFor(s, copy.blockId)!;
  check(
    temp !== g && schema.members(temp).length === 1 && !temp.tombstones.length,
    "镜像身份不唯一",
  );
  ids(g, copy.lang).push(copy.blockId);
  s.groups.splice(s.groups.indexOf(temp), 1);
  g.alignmentStatus = "provisional";
  g.initial = hashes(g, s.blocks);
  if (translatable(b))
    g.seed = { target: copy.lang, hash: g.initial[copy.lang === "en" ? 0 : 1] };
}

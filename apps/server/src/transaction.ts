import fs from "node:fs";
import path from "node:path";
import { uid, safe, read, sha, check } from "./security";
import { meta, manuscript, role, wordFile, unlocked } from "./files";
export { meta };
export const json = (v: unknown) => Buffer.from(JSON.stringify(v));
type Entry = {
  file: string;
  before?: string | null;
  after?: string;
  oldHash: string | null;
  newHash: string;
};
type Journal = {
  status:
    "PREPARED" | "APPLYING" | "COMMITTED" | "RECOVERY_REQUIRED" | "ROLLED_BACK";
  key: string;
  guards?: Record<string, string | null>;
  entries: Entry[];
  metadata?: { hash: string; index: Record<string, [number, number]> };
};
const objectKey = (base: string, file: string, h: string) =>
  base + "objects/" + (file.startsWith(meta) ? "metadata/" : "") + h;
const digest = (b?: Buffer | null) => (b ? sha(b) : null);
export class TransactionManager {
  private queue = Promise.resolve();
  readonly expected = new Map<string, string>();
  pending?: Journal;
  faultAfter?: number;
  constructor(
    readonly root: string,
    readonly readOnly = false,
    readonly base = meta,
  ) {
    if (readOnly) return;
    for (const dir of [
      "journals",
      "objects",
      "objects/metadata",
      "snapshots",
      "baselines",
      "changesets",
      "skills",
    ])
      fs.mkdirSync(safe(root, this.base + dir), { recursive: true });
    this.exclusive(() => {
      for (const name of fs
        .readdirSync(safe(root, this.base + "journals"))
        .filter((k) => k.endsWith(".json"))) {
        const k = this.base + "journals/" + name;
        const j = JSON.parse(read(root, k)!.toString()) as Journal;
        if (["COMMITTED", "ROLLED_BACK"].includes(j.status)) {
          if (
            j.entries?.some((e) => e.after !== undefined) &&
            name === j.key + ".json" &&
            /^[a-f0-9-]{36}$/.test(j.key)
          ) {
            // Retain byte history while compacting completed M1 base64 journals.
            for (const e of j.entries)
              if (!e.file.startsWith(meta)) {
                if (e.before != null)
                  check(
                    this.store(Buffer.from(e.before, "base64"), e.file) ===
                      e.oldHash,
                    "旧备份损坏",
                  );
                if (e.after != null)
                  check(
                    this.store(Buffer.from(e.after, "base64"), e.file) ===
                      e.newHash,
                    "旧备份损坏",
                  );
              }
            this.complete(j);
          }
          continue;
        }
        check(
          !this.pending &&
            /^[a-f0-9-]{36}$/.test(j.key) &&
            name === j.key + ".json",
          "提交日志异常",
        );
        this.pending = j;
        j.status = "RECOVERY_REQUIRED";
        this.save(j);
      }
    });
  }
  // The queue serializes one process. Exclusive creation also protects against a second local server.
  private exclusive<T>(fn: () => T): T {
    check(!this.readOnly, "只读项目");
    const key = meta + "writer.lock",
      file = safe(this.root, key);
    const lock = read(this.root, key);
    if (lock) {
      const pid = Number(lock.toString());
      check(Number.isSafeInteger(pid) && pid > 0, "写入锁异常，请人工核对");
      try {
        process.kill(pid, 0);
        check(false, "另一个服务正在提交");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
      check(read(this.root, key)?.equals(lock), "写入锁发生变化");
      fs.unlinkSync(file);
    }
    fs.writeFileSync(file, String(process.pid), { flag: "wx", mode: 0o600 });
    try {
      return fn();
    } finally {
      fs.unlinkSync(safe(this.root, key));
    }
  }
  serial<T>(fn: () => T): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.then(
      () => {},
      () => {},
    );
    return run;
  }
  private atomic(file: string, data: Buffer | null, expected?: string | null) {
    unlocked(this.root, file);
    const p = safe(this.root, file);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const temp = file + "." + uid() + ".tmp";
    const t = safe(this.root, temp);
    try {
      if (data)
        fs.writeFileSync(t, data, {
          flag: "wx",
          mode: fs.statSync(p, { throwIfNoEntry: false })?.mode ?? 0o600,
          flush: true,
        });
      if (expected !== undefined)
        check(
          digest(read(this.root, file)) === expected,
          "文件已被外部修改 " + file,
        );
      unlocked(this.root, file);
      if (data) {
        if (expected === null && !file.startsWith(meta)) {
          // Exclusive publication of a new mirror file, even if an external
          // writer creates the same name between the guard and publication.
          fs.linkSync(t, safe(this.root, file));
          fs.unlinkSync(t);
        } else fs.renameSync(t, safe(this.root, file));
        if (!file.startsWith(meta)) this.expected.set(file, sha(data));
      } else fs.rmSync(p, { force: true });
      if (process.platform !== "win32") {
        const fd = fs.openSync(path.dirname(p), "r");
        try {
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
      }
    } finally {
      if (fs.existsSync(t)) fs.unlinkSync(t);
    }
  }
  private store(data: Buffer, file: string) {
    const h = sha(data),
      k = objectKey(this.base, file, h),
      prev = read(this.root, k);
    if (!prev) this.atomic(k, data, null);
    else check(prev.equals(data), "内容对象损坏");
    return h;
  }
  private verify(guards: Record<string, string | null>) {
    for (const [k, h] of Object.entries(guards)) {
      unlocked(this.root, k);
      check(digest(read(this.root, k)) === h, "依赖版本冲突 " + k);
    }
  }
  private complete(j: Journal) {
    this.save({
      key: j.key,
      status: j.status,
      entries: j.entries
        .filter((e) => !e.file.startsWith(meta))
        .map(({ file, newHash, oldHash }) => ({ file, newHash, oldHash })),
    });
    if (this.pending === j) this.pending = undefined;
    // The packed recovery image is temporary. Source objects remain addressable.
    if (j.metadata && /^[a-f0-9]{64}$/.test(j.metadata.hash)) {
      try {
        fs.rmSync(
          safe(this.root, objectKey(this.base, meta, j.metadata.hash)),
          {
            force: true,
          },
        );
      } catch {
        /* orphan can safely be retained */
      }
    }
  }
  private save(j: Journal) {
    this.atomic(this.base + "journals/" + j.key + ".json", json(j));
  }
  done(key: string) {
    const b = read(this.root, this.base + "journals/" + key + ".json");
    return b && JSON.parse(b.toString()).status === "COMMITTED";
  }
  commit(
    key: string,
    files: Record<string, Buffer>,
    guards: Record<string, string | null> = {},
  ) {
    return this.exclusive(() => {
      check(!this.pending, "请先恢复未完成提交");
      if (this.done(key)) return;
      for (const k of Object.keys(files)) unlocked(this.root, k);
      const entries: Entry[] = [];
      // Deduplicate metadata within one durable recovery image. Never retain
      // full project/alignment versions in completed journals.
      const index: Record<string, [number, number]> = {},
        chunks: Buffer[] = [];
      let offset = 0;
      const put = (file: string, data: Buffer) => {
        if (!file.startsWith(meta)) return this.store(data, file);
        const h = sha(data);
        if (!index[h]) {
          index[h] = [offset, offset + data.length];
          chunks.push(data);
          offset += data.length;
        }
        return h;
      };
      for (const [file, after] of Object.entries(files)) {
        const before = read(this.root, file);
        if (file in guards)
          check(digest(before) === guards[file], "版本冲突 " + file);
        if (before?.equals(after)) continue;
        check(
          !before ||
            (!file.startsWith(this.base + "snapshots/") &&
              !file.startsWith(this.base + "baselines/")),
          "快照不可覆盖",
        );
        entries.push({
          file,

          oldHash: before ? put(file, before) : null,
          newHash: put(file, after),
        });
      }
      this.verify(guards);
      const j: Journal = { key, status: "PREPARED", entries, guards };
      if (chunks.length)
        j.metadata = { index, hash: this.store(Buffer.concat(chunks), meta) };
      this.save(j);
      this.pending = j;
      try {
        j.status = "APPLYING";
        this.save(j);
        let i = 0;
        for (const e of entries) {
          if (e.file === this.base + "project.json")
            this.verify({
              ...guards,
              ...Object.fromEntries(
                entries.slice(0, i).map((e) => [e.file, e.newHash]),
              ),
            });
          this.atomic(e.file, files[e.file], e.oldHash);
          if (++i === this.faultAfter) throw Error("模拟断电");
        }
        this.verify({
          ...guards,
          ...Object.fromEntries(entries.map((e) => [e.file, e.newHash])),
        });
        j.status = "COMMITTED";
        this.complete(j);
        if (this.base !== meta && entries.some((e) => wordFile(e.file))) {
          // Only this document uses its object pool. Baselines store their own text.
          try {
            const dir = this.base + "objects/";
            const pool = fs
              .readdirSync(safe(this.root, this.base + "objects"))
              .filter((k) => /^[a-f0-9]{64}$/.test(k))
              .map((k) => ({
                k,
                time: fs.statSync(safe(this.root, dir + k)).mtimeMs,
              }))
              .sort((a, b) => b.time - a.time);
            const pinned = new Set(
              entries.flatMap((e) => [e.oldHash, e.newHash]),
            );
            for (const { k } of pool.slice(4))
              if (!pinned.has(k)) fs.unlinkSync(safe(this.root, dir + k));
          } catch {
            /* Retain history if pruning fails. */
          }
        }
      } catch (e) {
        j.status = "RECOVERY_REQUIRED";
        throw e;
      }
    });
  }
  recover(finish: boolean) {
    return this.exclusive(() => {
      const j = this.pending;
      check(j, "无需恢复");
      const dependencies = Object.fromEntries(
        Object.entries(j.guards ?? {}).filter(
          ([k]) => !j.entries.some((e) => e.file === k),
        ),
      );
      if (finish) this.verify(dependencies);
      let packed: Buffer | undefined;
      if (j.metadata) {
        check(/^[a-f0-9]{64}$/.test(j.metadata.hash), "无效元数据对象");
        packed = read(this.root, objectKey(this.base, meta, j.metadata.hash));
        check(packed && sha(packed) === j.metadata.hash, "元数据备份损坏");
      }
      const items = j.entries.map((e) => {
        check(
          manuscript(e.file) ||
            role(e.file) === "ExportArtifact" ||
            (e.oldHash === null &&
              ["references.bib", "FONTS.md"].includes(e.file)) ||
            (e.file.startsWith(this.base) && e.file.endsWith(".json")),
          "异常恢复路径",
        );
        const current = digest(read(this.root, e.file));
        check(
          current === e.oldHash || current === e.newHash,
          "发现外部修改，需人工核对 " + e.file,
        );
        const h = finish ? e.newHash : e.oldHash,
          inline = finish ? e.after : e.before;
        check(h === null || /^[a-f0-9]{64}$/.test(h), "无效备份");
        const data =
          h === null
            ? null
            : inline != null
              ? Buffer.from(inline, "base64")
              : packed && e.file.startsWith(meta)
                ? packed.subarray(...j.metadata!.index[h])
                : (read(this.root, objectKey(this.base, e.file, h)) ?? null);
        check(
          digest(data) === (finish ? e.newHash : e.oldHash),
          "备份校验失败",
        );
        return { e, current, data };
      });
      for (const { e, current, data } of items)
        if (current !== digest(data)) this.atomic(e.file, data, current);
      j.status = finish ? "COMMITTED" : "ROLLED_BACK";
      if (finish)
        this.verify({
          ...dependencies,
          ...Object.fromEntries(j.entries.map((e) => [e.file, e.newHash])),
        });
      this.complete(j);
    });
  }
}

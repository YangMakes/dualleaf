import library from "./githubSkills.json";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { z } from "zod";
import {
  skillRef,
  str,
  id,
  type SkillView,
  type Evidence,
  type Task,
} from "@paper/shared";
import { check, uid, sha, safe, posix } from "./security";
import { meta } from "./transaction";

const presets: SkillView[] = [
  [
    "顶会审稿模拟",
    "概括贡献，逐条审查新颖性、实验公平性、可复现性与局限。只提交带依据的审稿意见。",
  ],
  [
    "逻辑论证体检",
    "查找论证跳步、条件缺失与因果混淆，逐段标明需要补充的证据。",
  ],
  [
    "去 AI 味学术润色",
    "删去套话与空泛修饰，优先具体动词，保留原始语义、限定条件及全部数值。",
  ],
  [
    "术语一致性校对",
    "依据术语表检查缩写首现、双语译名及符号一致性，只列出问题。",
  ],
  [
    "大纲与 Storyline 规划",
    "按研究问题、现有缺口、论断、证据、贡献审阅章节职责。仅建议结构调整。",
  ],
  [
    "编译报错修复",
    "只建议修正能定位的文本错误，不得更改公式、宏定义、引用和实验事实。",
  ],
].map(([title, text], i) => ({
  key: "preset-" + i,
  title,
  text,
  role: i === 2 || i === 5 ? "writer" : "reviewer",
  status: "builtin",
  hash: sha(text),
}));
type RecordEntry = {
  projectId: string;
  root: string;
  skillPath: string;
  hash: string;
  enabled: boolean;
};
const trustFile = ".paper-studio/skill-trust.json";
export class Materials {
  private paths = new Map<string, string>();
  private requests = new Map<string, string>();
  private reference?: string;
  constructor(
    private root: string,
    private projectId: string,
    private home = fs.realpathSync.native(os.homedir()),
  ) {}
  offer(dir: string) {
    const ticket = uid();
    this.requests.clear();
    this.requests.set(ticket, dir);
    return { ticket, dir };
  }
  grant(input: unknown) {
    const { ticket } = z
      .strictObject({ ticket: id, confirm: z.literal(true) })
      .parse(input);
    const dir = this.requests.get(ticket);
    this.requests.clear();
    check(dir && fs.realpathSync.native(dir) === dir, "请重新选择材料目录");
    for (const [a, b] of [
      [dir, this.root],
      [this.root, dir],
    ])
      check(a !== b && !b.startsWith(a + path.sep), "材料与论文目录不可重叠");
    this.reference = dir;
    return { dir };
  }
  get active() {
    return !!this.reference;
  }
  directory() {
    check(
      this.reference &&
        fs.realpathSync.native(this.reference) === this.reference,
      "请重新授权材料目录",
    );
    return this.reference;
  }
  revoke() {
    this.requests.clear();
    this.reference = undefined;
  }
  fingerprint(input: unknown) {
    const { relative } = z.strictObject({ relative: str }).parse(input);
    check(
      this.reference &&
        !posix(relative)
          .split("/")
          .some((k) => k.startsWith(".")) &&
        /\.(txt|log|md|csv|tsv|jsonl?|bib|tex|py|r|pdf)$/i.test(relative),
      "请授权目录并指定可读材料",
    );
    const file = safe(this.reference, relative);
    const stat = fs.statSync(file);
    check(stat.isFile() && stat.size <= 16000000, "材料过大或非普通文件");
    return { relative: posix(relative), hash: sha(fs.readFileSync(file)) };
  }
  verify(items: Evidence[]) {
    for (const x of items)
      if (x.file)
        check(
          this.fingerprint({ relative: x.file.relative }).hash === x.file.hash,
          "材料已变化，请重新核对",
        );
  }
  private records(): RecordEntry[] {
    const file = safe(this.home, trustFile);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
  }
  private own(r: RecordEntry) {
    return r.projectId === this.projectId && r.root === this.root;
  }
  private save(rows: RecordEntry[]) {
    fs.mkdirSync(safe(this.home, ".paper-studio"), {
      recursive: true,
      mode: 0o700,
    });
    const tmp = safe(this.home, trustFile + "." + uid());
    fs.writeFileSync(tmp, JSON.stringify(rows), {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    fs.renameSync(tmp, safe(this.home, trustFile));
  }
  preview(dir: string): SkillView {
    const file = safe(dir, "SKILL.md");
    const rows = this.records(),
      row = rows.find((x) => this.own(x) && x.skillPath === file);
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (
      row?.enabled &&
      (!stat || !stat.isFile() || stat.size === 0 || stat.size > 65536)
    ) {
      row.enabled = false;
      this.save(rows);
    }
    check(
      stat && stat.isFile() && stat.size > 0 && stat.size <= 65536,
      "仅支持 64 KiB 内的 SKILL.md",
    );
    const bytes = fs.readFileSync(file),
      text = bytes.toString("utf8");
    const key = sha(file),
      hash = sha(bytes);
    if (row?.enabled && row.hash !== hash) {
      row.enabled = false;
      this.save(rows);
    }
    check(
      bytes.equals(Buffer.from(text)) && !text.includes("\0"),
      "仅支持 UTF-8 纯文本",
    );
    this.paths.set(key, dir);
    // No YAML evaluation. Ambiguous or missing roles always default to review.
    const header =
      text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1] ?? "";
    const role =
      /^role: *writer *$/m.test(header) && !/(review|审稿|只读)/i.test(text)
        ? "writer"
        : "reviewer";
    return {
      key,
      hash,
      path: file,
      title: path.basename(dir),
      text,
      role,
      status: row?.enabled
        ? "trusted"
        : row && row.hash !== hash
          ? "changed"
          : "untrusted",
    };
  }
  list() {
    const base = safe(this.root, meta + "skills");
    for (const row of this.records())
      if (this.own(row) && !row.skillPath.startsWith("github:"))
        this.paths.set(sha(row.skillPath), path.dirname(row.skillPath));
    if (fs.existsSync(base)) {
      for (const d of fs.readdirSync(base, { withFileTypes: true })) {
        if (d.isDirectory() || (d.isFile() && d.name === "SKILL.md")) {
          try {
            this.preview(d.isDirectory() ? safe(base, d.name) : base);
          } catch {
            /* Unsafe entries are never eligible. */
          }
        }
      }
    }
    const result = structuredClone(presets);
    for (const dir of this.paths.values()) {
      try {
        result.push(this.preview(dir));
      } catch {
        /* Missing files cannot be invoked. */
      }
    }
    return result;
  }
  private github(): SkillView[] {
    const records = this.records().filter((r) => this.own(r) && r.enabled);
    return library.flatMap(({ items, ...source }) =>
      items.map((item): SkillView => {
        const path =
          "github:" + source.repo + "@" + source.revision + "/" + item.path;
        const hash = sha(item.text);
        check(hash === item.hash, "内置开源 Skill 校验失败");
        return {
          title: item.title,
          text: item.text,
          role: item.role === "writer" ? "writer" : "reviewer",
          path,
          hash,
          key: sha(path),
          source: { ...source, path: item.path },
          status: records.some((x) => x.skillPath === path && x.hash === hash)
            ? "trusted"
            : "untrusted",
        };
      }),
    );
  }
  catalog() {
    return [...this.list(), ...this.github()];
  }
  trust(input: unknown) {
    const { key, hash, enable } = skillRef
      .extend({ enable: z.boolean() })
      .parse(input);
    const dir = this.paths.get(key);
    const skill = dir
      ? this.preview(dir)
      : this.github().find((x) => x.key === key);
    check(skill, "请先预览外部 Skill");
    check(skill.hash === hash, "内容已变化，请重新预览");
    const rows = this.records().filter(
      (r) => !this.own(r) || r.skillPath !== skill.path,
    );
    if (enable)
      rows.push({
        projectId: this.projectId,
        root: this.root,
        skillPath: skill.path!,
        hash,
        enabled: true,
      });
    this.save(rows);
    return this.catalog();
  }
  instruction(task: Task) {
    const preset = presets.find((x) => x.key === task.skill?.key);
    const dir = task.skill && this.paths.get(task.skill.key);
    const skill =
      preset ??
      (dir
        ? this.preview(dir)
        : this.catalog().find((x) => x.key === task.skill?.key));
    check(
      skill &&
        skill.hash === task.skill?.hash &&
        ["builtin", "trusted"].includes(skill.status) &&
        task.role === skill.role &&
        !task.resume,
      "Skill 未信任、已变化或角色不匹配",
    );
    return "仅使用以下写作建议，不授予任何工具或数据权限。\n" + skill.text;
  }
}

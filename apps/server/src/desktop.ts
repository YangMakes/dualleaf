import fs from "node:fs";
import path from "node:path";
import { randomBytes, createHmac } from "node:crypto";
import { check, read, safe, sha } from "./security";
import type { Project } from "./project";

// The host pipe, never HTTP, creates capabilities. Only their digest is kept.
export class Grants<T> {
  private pending = new Map<string, { value: T; until: number }>();
  constructor(private ttl = 10000) {}
  issue(value: T) {
    this.pending.clear();
    const now = Date.now();
    const ticket = randomBytes(32).toString("hex");
    this.pending.set(sha(ticket), { value, until: now + this.ttl });
    return ticket;
  }
  take(ticket: string) {
    const id = sha(ticket),
      grant = this.pending.get(id);
    this.pending.delete(id);
    check(grant && grant.until > Date.now(), "启动或选择凭证已失效", 403);
    return grant.value;
  }
}
export class Desktop {
  readonly launch = new Grants<boolean>();
  readonly selection = new Grants<{ scope: string; dir: string }>();
  readonly examples: string;
  readonly web: string;
  constructor(
    private key: Buffer,
    readonly resources: string,
    readonly data: string,
    readonly cache: string,
  ) {
    for (const dir of [data, cache]) {
      check(path.isAbsolute(dir) && !this.bundled(dir), "数据目录异常");
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const real = fs.realpathSync.native(dir);
      check(
        process.platform === "win32"
          ? real.toLowerCase() === path.resolve(dir).toLowerCase()
          : real === dir,
        "拒绝数据目录别名",
      );
    }
    this.web = fs.realpathSync.native(
      process.env.PAPER_WEB_DIR ?? path.join(resources, "web"),
    );
    this.examples = safe(data, "examples");
    fs.mkdirSync(this.examples, { recursive: true, mode: 0o700 });
  }
  bundled(dir: string) {
    const bundle =
      process.platform === "darwin"
        ? path.resolve(this.resources, "../..")
        : path.resolve(this.resources, "..");
    const norm = (p: string) =>
      process.platform === "win32" ? p.toLowerCase() : p;
    const d = norm(path.resolve(dir)),
      b = norm(bundle);
    return (
      d === b ||
      d.startsWith(b + path.sep) ||
      /\.app(?:\/|$)/i.test(dir)
    );
  }
  proof(message: string) {
    return createHmac("sha256", this.key).update(message).digest("hex");
  }
  copy(name: "sample-docx" | "sample-paper") {
    const source = fs.realpathSync.native(
      process.env.PAPER_EXAMPLES_DIR ?? path.join(this.resources, "examples"),
    );
    const dest = safe(this.examples, name);
    if (!fs.existsSync(dest)) {
      const staging = fs.mkdtempSync(path.join(this.data, ".example-"));
      try {
        // Bundle directories may be mounted read-only. Recreate every
        // directory and file with private, writable modes on the data volume.
        const copy = (from: string, to: string) => {
          for (const item of fs.readdirSync(from, { withFileTypes: true })) {
            if (item.name === ".paper-workbench") continue;
            const src = path.join(from, item.name),
              out = path.join(to, item.name);
            if (item.isDirectory()) {
              fs.mkdirSync(out, { mode: 0o700 });
              copy(src, out);
            } else {
              check(item.isFile(), "示例包含链接");
              fs.writeFileSync(out, fs.readFileSync(src), {
                flag: "wx",
                mode: 0o600,
              });
            }
          }
        };
        copy(safe(source, name), staging);
        fs.renameSync(staging, dest);
      } finally {
        fs.rmSync(staging, { recursive: true, force: true });
      }
    }
    return dest;
  }
  register(scope: string, dir: string) {
    check(
      ["project", "materials", "skills"].includes(scope) &&
        path.isAbsolute(dir),
    );
    const selected = fs.realpathSync.native(dir);
    check(
      !this.bundled(selected) &&
        fs.statSync(selected).isDirectory() &&
        selected !== path.parse(selected).root,
    );
    return this.selection.issue({ scope, dir: selected });
  }
  // Only a previously exported and hash-verified artifact may leave the project.
  export(p: Project, dest?: string) {
    const file = p.state.lastExport;
    check(
      file && /^exports\/[\w-]+\.(md|tex|docx)$/.test(file),
      "请先导出文稿",
    );
    const data = read(p.root, file);
    check(data && sha(data) === p.state.exports?.[file], "导出已变化");
    if (dest) {
      check(
        path.isAbsolute(dest) &&
          path.extname(dest) === path.extname(file) &&
          !this.bundled(dest),
      );
      const parent = fs.realpathSync.native(path.dirname(dest));
      check(!this.bundled(parent));
      const output = safe(parent, path.basename(dest));
      fs.writeFileSync(output, data, { flag: "wx", mode: 0o600, flush: true });
    }
    return path.basename(file);
  }
}

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import type { Lang, BuildView, Diagnostic } from "@paper/shared";
import { check, safe, sha, uid } from "./security";
import type { Project } from "./project";
import { execute } from "./process";
import which from "which";

const limit = 24 * 1024 * 1024;
const cache = () =>
  path.join(os.homedir(), "Library/Caches/TectonicProject.Tectonic");
export function dependencies(p: Project, dest?: string) {
  const skip = new Set(
    Object.values(p.state.entries ?? {})
      .filter(Boolean)
      .map((k) => k.replace(/\.tex$/i, ".pdf")),
  );
  const hash = createHash("sha256");
  let total = 0,
    count = 0;
  function walk(dir: string) {
    for (const name of fs
      .readdirSync(dir ? safe(p.root, dir) : p.root)
      .sort()) {
      if (name.startsWith(".") || name === "node_modules") continue;
      const key = dir ? dir + "/" + name : name;
      const src = safe(p.root, key),
        st = fs.lstatSync(src);
      check(++count <= 10000, "项目文件过多");
      if (st.isDirectory()) {
        walk(key);
        continue;
      }
      if (
        skip.has(key) ||
        !/\.(tex|bib|bbl|sty|cls|bst|def|png|jpe?g|eps|pdf|webp|otf|ttf|csv|dat|txt|clo|ldf|tikz|svg)$/i.test(
          name,
        )
      )
        continue;
      check(
        st.isFile() && (total += st.size) <= 300 * 1024 * 1024,
        "项目超出构建预算",
      );
      const bytes = fs.readFileSync(src);
      hash.update(JSON.stringify([key, sha(bytes)]));
      if (dest) {
        const file = safe(dest, key);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, bytes, { flag: "wx" });
      }
    }
  }
  walk("");
  return hash.digest("hex");
}
export function command(
  engine: "tectonic" | "latexmk",
  file: string,
  online = false,
) {
  check(
    !file.startsWith("-") &&
      path.basename(file) === file &&
      /\.tex$/i.test(file),
    "入口不受支持",
  );
  return engine === "tectonic"
    ? [
        "--untrusted",
        ...(online ? [] : ["--only-cached"]),
        "--color",
        "never",
        file,
      ]
    : [
        "-norc",
        "-no-shell-escape",
        "-xelatex",
        "-interaction=nonstopmode",
        "-halt-on-error",
        "-file-line-error",
        file,
      ];
}
function profile(
  dir: string,
  bin: string,
  online: boolean,
  files: string[] = [],
) {
  const q = JSON.stringify;
  return `(version 1)
 (deny default)
 (allow process-exec ${[bin, fs.realpathSync(process.execPath), ...files].map((x) => "(literal " + q(x) + ")").join(" ")})
 ${files.length ? "(allow process-fork)" : ""}
 (allow file-map-executable sysctl-read mach-lookup file-read-metadata)
 (allow file-read* (vnode-type DIRECTORY) (subpath "/System") (subpath "/private/var/db/dyld") (subpath "/Library/Preferences") (subpath "/usr/bin") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/usr/local/texlive") (subpath "/opt/homebrew/Cellar") (subpath "/opt/homebrew/opt") (subpath "/Library/Fonts") (subpath "/private/var/db/timezone") (literal "/dev/null") (literal "/dev/urandom") (subpath ${q(dir)}))
 (allow file-write* (subpath ${q(dir)}) (literal "/dev/null"))
 ${online ? '(allow network*) (allow file-read* (subpath "/private/etc") (subpath "/Library/Keychains") (subpath "/opt/homebrew/etc/ca-certificates"))' : ""}`;
}
export async function sandbox(
  dir: string,
  bin: string,
  online: boolean,
  signal: AbortSignal,
  files: string[] = [],
) {
  check(process.platform === "darwin", "系统缺少已验证的编译沙箱");
  const policy = profile(dir, bin, online, files);
  const env = {
    HOME: dir,
    TMPDIR: dir,
    PATH: "/usr/bin:/bin:/Library/TeX/texbin",
    OPENSSL_CONF: "/dev/null",
    TECTONIC_CACHE_DIR: path.join(dir, "cache"),
    TECTONIC_UNTRUSTED_MODE: "1",
    openin_any: "p",
    openout_any: "p",
    shell_escape: "f",
  };
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "paper-boundary-")),
    file = path.join(outside, "test");
  try {
    fs.writeFileSync(file, "control", { flag: "wx" });
    const test = `const fs=require("node:fs"),p=process.argv[1];fs.writeFileSync("probe","ok");for(const op of [()=>fs.readFileSync(p),()=>fs.writeFileSync(p,"changed")]){try{op();process.exit(1)}catch(e){if(!["EPERM","EACCES"].includes(e.code))process.exit(2)}}console.log("denied")`;
    const r = await execute(
      "/usr/bin/sandbox-exec",
      ["-p", policy, process.execPath, "-e", test, file],
      dir,
      { env, signal },
    );
    check(
      r.code === 0 &&
        r.out.trim() === "denied" &&
        fs.readFileSync(file, "utf8") === "control",
      "编译隔离探针失败",
    );
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }
  return { env, policy };
}
export function diagnostic(line: string): Diagnostic | undefined {
  // Emit only fixed messages and validated locations. TeX can echo arbitrary text.
  let message = "";
  if (/missing character|does not contain.*glyph|缺字/i.test(line))
    message = "缺字 · 当前字体不包含所需字形，请核对中文字体";
  else if (
    /fontspec.*error|font .*not found|font .*cannot be found|unable to load font|xeCJK.*(?:warning|error)|font .*not loadable/i.test(
      line,
    )
  )
    message = "字体不可用 · 请核对 xeCJK 和本机字体";
  else if (
    /not found|not cached|could not find|failed to open|bundle|was not found|not available in cache/i.test(
      line,
    )
  )
    message = "缺少依赖 · 请检查文件或准备编译依赖";
  else if (/undefined control sequence/i.test(line))
    message = "未定义的控制序列";
  else if (/text line contains an invalid character/i.test(line))
    message = "正文包含无效控制字符";
  else if (/missing \$ inserted/i.test(line)) message = "数学环境缺少分隔符";
  else if (!/^warning:/i.test(line) && /^error:|^! |^\S+\.tex:\d+:/i.test(line))
    message = "LaTeX 编译错误";
  if (!message) return;
  const match = line.match(/(?:^|\s)(?:\.\/)?([\w\p{L}./-]+\.tex):(\d+):/u);
  return {
    message,
    ...(match && !match[1].startsWith("/") && !match[1].includes("..")
      ? { file: match[1], line: Number(match[2]) }
      : {}),
  };
}
function inspect(log: string, p: Project, entry: string, root: string) {
  const diagnostics: Diagnostic[] = [],
    missing = new Set<string>();
  for (const line of log.split(/\r?\n/)) {
    const pkg = line.match(
      /(?:^|[\s`'"])([a-zA-Z][\w-]{0,60})\.(sty|cls)\b.*not found/i,
    );
    if (pkg) missing.add(pkg[1] + "." + pkg[2]);
    const d = diagnostic(line);
    if (
      !d ||
      diagnostics.length >= 12 ||
      (!d.line &&
        diagnostics.some((existing) => existing.message === d.message))
    )
      continue;
    if (d.file && d.line) {
      const key = path.posix.join(path.posix.dirname(entry), d.file);
      const blocks = p.state.blocks.filter((b) => b.file === key);
      if (blocks.length) {
        d.file = key;
        const content = fs.readFileSync(safe(root, key), "utf8");
        const lines = content.split("\n");
        const start = lines
          .slice(0, d.line - 1)
          .reduce((n, s) => n + s.length + 1, 0);
        const found = blocks.filter(
          (b) =>
            b.start <= start + (lines[d.line! - 1]?.length ?? 0) &&
            b.end > start &&
            !b.readonly,
        );
        if (
          found.length === 1 &&
          found[0].fileRevisionId.endsWith(sha(content))
        ) {
          const b = found[0];
          d.blockId = b.blockId;
          d.manual =
            b.nodes.some((n) => n.kind === "opaque") ||
            !b.nodes.some((n) => n.kind === "text" && n.raw.trim()) ||
            p.state.groups.some(
              (g) =>
                g.alignmentStatus === "ambiguous" &&
                [...g.enBlockIds, ...g.zhBlockIds].includes(b.blockId),
            );
        }
      } else delete d.file;
    }
    if (!diagnostics.some((x) => JSON.stringify(x) === JSON.stringify(d)))
      diagnostics.push(d);
  }
  return { diagnostics, missing: [...missing].slice(0, 12) };
}
type Result = {
  pdf?: Buffer;
  hash?: string;
  failed?: boolean;
  missing?: string[];
  diagnostics: Diagnostic[];
  source?: string;
  buildId?: string;
};
export class BuildRunner {
  private results: Partial<Record<Lang, Result>> = {};
  private active?: {
    lang: Lang;
    online: boolean;
    controller: AbortController;
    promise: Promise<BuildView>;
  };
  constructor(
    private p: Project,
    private timeout = 90000,
  ) {}
  cancel() {
    this.active?.controller.abort();
  }
  private entry(lang: Lang) {
    const e = this.p.state.entries?.[lang];
    check(e && /\.tex$/i.test(e), "缺少该语言入口");
    return e;
  }
  view(lang: Lang): BuildView {
    const name = this.entry(lang).replace(/\.tex$/i, ".pdf"),
      r = this.results[lang];
    let pdf = r?.pdf;
    if (!pdf) {
      const f = safe(this.p.root, name),
        st = fs.statSync(f, { throwIfNoEntry: false });
      if (st?.isFile() && st.size <= limit) pdf = fs.readFileSync(f);
    }
    const assetId = pdf && this.p.assets.proof(lang, pdf);
    let current = false;
    if (r?.hash)
      try {
        current = r.hash === dependencies(this.p);
      } catch {
        /* unverifiable */
      }
    return {
      name,
      assetId,
      buildId: r?.buildId,
      busy: this.active?.lang,
      diagnostics: r?.diagnostics ?? [],
      missing: r?.missing,
      status: r?.failed
        ? "编译失败"
        : current
          ? "当前版本"
          : pdf
            ? "可能过期"
            : "暂无终稿",
    };
  }
  repair(lang: Lang, index: number, buildId: string) {
    const r = this.results[lang],
      d = r?.diagnostics[index];
    check(
      r?.buildId === buildId &&
        d?.blockId &&
        !d.manual &&
        r.source === dependencies(this.p),
      "定位不唯一或源码已变化，请重新编译",
    );
    return {
      blocks: [d.blockId],
      role: "writer",
      instruction:
        "仅为当前段生成安全文本修复提案。编译诊断 " +
        d.message +
        "，行 " +
        d.line +
        "。无法安全修复时拒绝修改。",
    };
  }
  run(lang: Lang, online = false) {
    check(!this.p.readOnly, "禁止在只读验收项目编译");
    this.entry(lang);
    if (this.active) {
      check(
        this.active.lang === lang && this.active.online === online,
        "已有构建在运行",
      );
      return this.active.promise;
    }
    const controller = new AbortController();
    const promise = this.build(lang, controller.signal, online)
      .finally(() => {
        this.active = undefined;
      })
      .then(() => this.view(lang));
    this.active = { lang, controller, promise, online };
    return promise;
  }
  private async build(lang: Lang, signal: AbortSignal, online: boolean) {
    const last = this.results[lang],
      id = uid(),
      dir = fs.realpathSync.native(
        fs.mkdtempSync(path.join(os.tmpdir(), "paper-" + id + "-")),
      );
    try {
      const engine = which.sync("tectonic", { nothrow: true })
        ? "tectonic"
        : "latexmk";
      const bin = fs.realpathSync(which.sync(engine));
      check(!online || engine === "tectonic", "仅支持 Tectonic 准备依赖");
      const files =
        engine === "latexmk"
          ? ["perl", "xelatex", "bibtex", "xdvipdfmx", "kpsewhich"].map((n) =>
              fs.realpathSync(which.sync(n)),
            )
          : [];
      const root = path.join(dir, "src"),
        entry = online ? "prepare.tex" : this.entry(lang);
      fs.mkdirSync(root);
      const source = online ? "" : dependencies(this.p, root);
      const { env, policy } = await sandbox(dir, bin, online, signal, files);
      const cached = cache();
      if (fs.existsSync(cached))
        fs.cpSync(cached, env.TECTONIC_CACHE_DIR, {
          recursive: true,
          filter: (f) => !fs.lstatSync(f).isSymbolicLink(),
        });
      if (online) {
        const names = last?.missing ?? [];
        const cls =
          names.find((n) => n.endsWith(".cls"))?.slice(0, -4) ?? "article";
        fs.writeFileSync(
          path.join(root, entry),
          "\\documentclass{" +
            cls +
            "}\n" +
            names
              .filter((n) => n.endsWith(".sty"))
              .map((n) => "\\usepackage{" + n.slice(0, -4) + "}")
              .join("\n") +
            "\n\\begin{document}Test\\end{document}",
        );
      }
      const cwd = path.dirname(safe(root, entry)),
        pdf = safe(root, entry.replace(/\.tex$/i, ".pdf"));
      const checkOutput = () => {
        check(
          (fs.statSync(pdf, { throwIfNoEntry: false })?.size ?? 0) <= limit,
        );
        let size = 0;
        for (const key of fs.readdirSync(root, {
          recursive: true,
          encoding: "utf8",
        })) {
          const stat = fs.lstatSync(path.join(root, key));
          check(
            !stat.isSymbolicLink() && (size += stat.size) < 460 * 1024 * 1024,
            "输出过大",
          );
        }
      };
      const r = await execute(
        "/usr/bin/sandbox-exec",
        ["-p", policy, bin, ...command(engine, path.basename(entry), online)],
        cwd,
        { signal, env, timeout: this.timeout, monitor: checkOutput },
      );
      checkOutput();
      signal.throwIfAborted();
      if (online) {
        check(r.code === 0, "依赖准备失败");
        fs.mkdirSync(cached, { recursive: true });
        fs.cpSync(env.TECTONIC_CACHE_DIR, cached, {
          recursive: true,
          force: false,
          filter: (f) => !fs.lstatSync(f).isSymbolicLink(),
        });
        return;
      }
      const info = inspect(r.out + "\n" + r.err, this.p, entry, root);
      if (r.code !== 0) {
        if (!info.diagnostics.length)
          info.diagnostics.push({
            message: "编译失败，请核对本地依赖及入口文件",
          });
        this.results[lang] = {
          ...last,
          ...info,
          source,
          buildId: id,
          failed: true,
        };
        return;
      }
      check(
        fs.statSync(safe(root, entry.replace(/\.tex$/i, ".pdf"))).size <= limit,
      );
      const bytes = fs.readFileSync(pdf);
      this.p.assets.proof(lang, bytes);
      this.results[lang] = {
        ...info,
        pdf: bytes,
        hash: source,
        source,
        buildId: id,
      };
    } catch {
      if (online) throw Error("依赖准备失败或已取消，请检查网络、缓存与宏包");
      this.results[lang] = {
        ...last,
        buildId: id,
        failed: true,
        diagnostics: [
          {
            message: signal.aborted
              ? "已取消编译"
              : "编译失败 · 请检查编译器、权限隔离、链接、时间及输出限制",
          },
        ],
      };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

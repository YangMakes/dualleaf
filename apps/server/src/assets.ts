import fs from "node:fs";
import path from "node:path";
import { imageSize } from "image-size";
import type { Block, Entries, Graphic } from "@paper/shared";
import { check, safe, sha } from "./security";

const mime = new Map(
  Object.entries({
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".svg": "",
    ".webp": "image/webp",
  }),
);
const clean = (s: string) =>
  s
    .replace(/(?<!\\)%[^\r\n]*/g, "")
    .replace(/\\begin\{(verbatim|lstlisting)\}[\s\S]*?\\end\{\1\}/g, "");
export function graphicsPaths(raw: string) {
  const paths = [
    ...clean(raw).matchAll(/\\graphicspath\s*\{((?:\s*\{[^{}]*\}\s*)+)\}/g),
  ];
  return paths.flatMap((m) =>
    [...m[1].matchAll(/\{([^{}]*)\}/g)].map((v) => v[1]),
  );
}
export class AssetRegistry {
  private files = new Map<string, string>();
  constructor(private root: string) {}
  register(b: Block, entries: Entries, paths: string[], shared?: string) {
    const dir = path.posix.dirname(entries[b.lang]!);
    const raw = clean(b.raw);
    b.assets = [
      ...raw.matchAll(
        /\\includegraphics\*?\s*(?:\[([^\]]*)\]\s*)?\{([^{}]*)\}/g,
      ),
    ].map(([, options = "", name]): Graphic => {
      const page = Number(
          options.match(/(?:^|,)\s*page\s*=\s*([^,]+)/)?.[1] ?? 1,
        ),
        item = { name, page };
      if (
        !Number.isSafeInteger(page) ||
        page < 1 ||
        page > 1000 ||
        !name ||
        /^[\\/]|[\\:#$%{}]/.test(name)
      )
        return { name, page: 1 };
      try {
        if (
          [...paths, name].some((k) =>
            k
              .split("/")
              .some((x) => x.startsWith(".") && x !== "." && x !== ".."),
          )
        )
          return item;
        const ext = path.posix.extname(name).toLowerCase();
        if (
          name.split("/").includes("..") &&
          path.posix.join(dir, name).startsWith("../")
        )
          return item;
        if (ext && !mime.has(ext)) return item;
        for (const base of name.split("/").includes("..")
          ? [dir]
          : [dir, ...(shared ? [shared] : []), "."]) {
          const dirs = [
            base,
            ...paths.map((x) => {
              check(!/^[\\/]|[\\:#$%{}]/.test(x), "非法资源目录");
              return path.posix.join(base, x);
            }),
          ];
          if (base === dir) dirs.push(path.posix.dirname(b.file));
          for (const suffix of ext ? [""] : [...mime.keys()]) {
            const matches = [
              ...new Set(dirs.map((x) => path.posix.join(x, name + suffix))),
            ].filter((k) => {
              check(!k.split("/").some((x) => x.startsWith(".")), "私有路径");
              return fs
                .statSync(safe(this.root, k), { throwIfNoEntry: false })
                ?.isFile();
            });
            if (matches.length > 1) return item;
            if (matches.length) {
              const k = matches[0];
              if (!mime.get(ext || suffix)) return item;
              const assetId = sha(k);
              this.files.set(assetId, k);
              return { ...item, assetId };
            }
          }
        }
      } catch {
        /* unresolved, never try a different basename */
      }
      return item;
    });
    if (raw.includes("\\includegraphics") && !b.assets.length)
      b.assets = [{ name: "", page: 1 }];
  }
  private proofs = new Map<string, Buffer>();
  proof(lang: string, bytes: Buffer) {
    check(
      bytes.length <= 24 * 1024 * 1024 &&
        /^%PDF-\d\.\d/.test(bytes.subarray(0, 8).toString()) &&
        bytes.subarray(-2048).includes("%%EOF"),
      "终稿 PDF 格式或大小异常",
    );
    const id = sha("proof:" + lang + ":" + sha(bytes));
    this.proofs.set(id, bytes);
    while (this.proofs.size > 4)
      this.proofs.delete(this.proofs.keys().next().value!);
    return id;
  }
  isProof(id: string) {
    return this.proofs.has(id);
  }
  private embedded = new Map<string, { type: string; bytes: Buffer }>();
  embed(name: string, bytes: Buffer) {
    const type = mime.get(path.extname(name).toLowerCase());
    if (!type?.startsWith("image/")) return;
    try {
      const assetId = sha(bytes);
      this.embedded.set(assetId, this.validate(bytes, type));
      return assetId;
    } catch {
      return;
    }
  }
  get(id: string) {
    const embedded = this.embedded.get(id);
    if (embedded) return embedded;
    const proof = this.proofs.get(id);
    if (proof) return { type: "application/pdf", bytes: proof };

    const file = this.files.get(id);
    check(file, "未登记资源", 404);
    const p = safe(this.root, file),
      type = mime.get(path.extname(file).toLowerCase());
    check(
      type && fs.statSync(p).size <= 24 * 1024 * 1024,
      "资源大小或格式不支持",
      413,
    );
    const bytes = fs.readFileSync(p);
    return this.validate(bytes, type);
  }
  private validate(bytes: Buffer, type: string) {
    check(bytes.length <= 24 * 1024 * 1024, "资源超限", 413);
    if (type === "application/pdf")
      check(
        /^%PDF-\d\.\d/.test(bytes.subarray(0, 8).toString()) &&
          bytes.subarray(-2048).includes("%%EOF"),
        "无效 PDF",
      );
    else {
      check(
        type === "image/png"
          ? bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
          : type === "image/jpeg"
            ? bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))
            : bytes.subarray(0, 4).toString() === "RIFF" &&
              bytes.subarray(8, 12).toString() === "WEBP",
        "文件魔数不符",
      );
      const { width, height, type: kind } = imageSize(bytes);
      check(
        type === "image/" + (kind === "jpg" ? "jpeg" : kind) &&
          width > 0 &&
          height > 0 &&
          width * height <= 16e6 &&
          Math.max(width, height) <= 16384,
        "图片格式或像素预算超限",
      );
    }
    return { bytes, type };
  }
}

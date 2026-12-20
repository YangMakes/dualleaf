import fs from "node:fs";
import { safe, check, sha } from "./security";
export type FileRole =
  | "ManuscriptSource"
  | "ReferenceSource"
  | "ProjectMetadata"
  | "GeneratedArtifact"
  | "ExportArtifact";
export const meta = ".paper-workbench/";
export const wordFile = (k: string) => /\.docx$/i.test(k);
export function role(k: string): FileRole {
  if (k.startsWith(meta)) return "ProjectMetadata";
  if (k.startsWith("exports/")) return "ExportArtifact";
  if (wordFile(k) || /\.tex$/i.test(k)) return "ManuscriptSource";
  if (/\.bib$/i.test(k)) return "ReferenceSource";
  return "GeneratedArtifact";
}
export const manuscript = (k: string) => role(k) === "ManuscriptSource";
export const sourceFile = (k: string) =>
  manuscript(k) || role(k) === "ReferenceSource";
export function unlocked(root: string, file: string) {
  if (!wordFile(file) || !manuscript(file)) return;
  for (const name of [
    "~$" + file,
    "~$" + file.slice(2),
    ".~lock." + file + "#",
  ])
    check(!fs.existsSync(safe(root, name)), "Office 正占用文档，请关闭后重试");
}
export type WordDocument = { name: string; files: string[]; base: string };
export function documents(root: string) {
  const all = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isFile() && !/^[.~]/.test(d.name) && wordFile(d.name))
    .map((d) => d.name)
    .sort();
  const groups = new Map<string, WordDocument>();
  for (const f of all) {
    const base = f.replace(/(?:\.(?:en|zh))?\.docx$/i, "");
    const key = base.normalize().toLowerCase();
    const doc = groups.get(key) ?? { base, name: f, files: [] as string[] };
    check(
      base &&
        doc.base === base &&
        doc.files.length < 2 &&
        (!doc.files.length ||
          /\.(en|zh)\.docx$/i.test(f) ||
          /\.(en|zh)\.docx$/i.test(doc.name)),
      "Word 入口存在重名或配对歧义",
    );
    doc.files.push(f);
    if (!/\.(en|zh)\.docx$/i.test(f)) doc.name = f;
    groups.set(key, doc);
  }
  const latex =
    fs.readdirSync(root).some((f) => manuscript(f) && !wordFile(f)) ||
    [
      "latex/main.tex",
      "en/main.tex",
      "zh/main.tex",
      "latex_zh/main_zh.tex",
    ].some((f) => fs.existsSync(safe(root, f)));
  return [
    ...(latex ? ["LaTeX"] : []),
    ...Array.from(groups.values(), (d) => d.name),
  ];
}
export function selectDocument(root: string, name?: string) {
  const options = documents(root);
  const selected = name ?? options[0];
  if (!selected) return;
  const paired = options.some(
    (n) =>
      wordFile(n) &&
      n.replace(/(?:\.(?:en|zh))?\.docx$/i, "") ===
        selected.replace(/(?:\.(?:en|zh))?\.docx$/i, ""),
  );
  check(
    options.includes(selected) ||
      (paired &&
        wordFile(selected) &&
        fs
          .readdirSync(root, { withFileTypes: true })
          .some((d) => d.name === selected && d.isFile())),
    "请从项目中选择文档",
  );
  if (selected === "LaTeX") return;
  const base = selected.replace(/(?:\.(?:en|zh))?\.docx$/i, "");
  const files = fs
    .readdirSync(root)
    .filter(
      (f) => wordFile(f) && f.replace(/(?:\.(?:en|zh))?\.docx$/i, "") === base,
    );
  return { base, name: selected, files };
}
export const namespace = (doc?: WordDocument) =>
  doc ? meta + "documents/" + sha(doc.base) + "/" : meta;

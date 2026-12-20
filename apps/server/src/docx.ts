import fs from "node:fs";
import type {
  Block,
  State,
  Lang,
  Entries,
  NodeIR,
  DocxSourceAnchor,
  TableIR,
  Graphic,
} from "@paper/shared";
import { check, safe, uid, sha } from "./security";
import { openPackage, pack, all, type Element, maxPackage } from "./opc";
import { AssetRegistry } from "./assets";
import { track } from "./alignment";
import { selectDocument, type WordDocument } from "./files";

type WordBlock = Extract<Block, { format: "docx" }>;
const on = (x: Element) => !["false", "off", "0"].includes(x.attrs.val);
const textOf = (x: Element) =>
  all(x, "t")
    .map((n) => n.text)
    .join("");
const node = (raw: string, start = 0, style?: string): NodeIR => ({
  raw,
  start,
  end: start + raw.length,
  style,
  kind: "text",
  hash: sha(raw),
});
function tableIR(e: Element): TableIR | undefined {
  if (all(e, "tbl").length > 1 || all(e, "vMerge").length) return;
  const rows = e.children
    .filter((n) => n.name === "tr")
    .map((tr, i) => ({
      rule: i === 1 ? [[1, 999]] : [],
      cells: tr.children
        .filter((n) => n.name === "tc")
        .map((tc) => ({
          nodes: [
            node(all(tc, "p").map(textOf).join(" "), 0, i ? "" : "textbf"),
          ],
          span: Number(all(tc, "gridSpan")[0]?.attrs.val ?? 1),
          align: "l",
        })),
    }));
  const widths = rows.map((row) => row.cells.reduce((n, c) => c.span + n, 0));
  if (
    !rows.length ||
    widths[0] > 100 ||
    !widths.every((w) => w === widths[0]) ||
    rows.some((r) =>
      r.cells.some((c) => !Number.isInteger(c.span) || c.span < 1),
    )
  )
    return;
  return { columns: Array(widths[0]).fill("l"), rows };
}
export function readWord(root: string, file: string) {
  const p = safe(root, file);
  check(fs.statSync(p).size <= maxPackage, "Word 文件过大");
  return fs.readFileSync(p);
}
export function xmlText(v: string) {
  return v
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}
export class DocxAdapter {
  parse(
    bytes: Buffer,
    file: string,
    lang: Lang,
    rev: string,
    registry?: AssetRegistry,
  ) {
    const { raw, document, trees, main, parts, relations } = openPackage(bytes);
    const protection = new Set<string>(),
      comments = new Map<string, string>();
    for (const tree of trees.values())
      for (const x of all(tree)) {
        if (x.name === "trackRevisions" && on(x)) protection.add("修订跟踪");
        if (/^(ins|del|moveFrom|moveTo|delText|.*PrChange)$/.test(x.name))
          protection.add("原生修订");
        if (
          ["documentProtection", "writeProtection"].includes(x.name) &&
          !["false", "0", "off"].includes(x.attrs.enforcement)
        )
          protection.add("限制编辑");
        if (x.name === "comment") comments.set(x.attrs.id, textOf(x));
      }
    const body = document.children.find((x) => x.name === "body");
    check(body, "缺少正文");
    const blocks: WordBlock[] = [];
    const bookmarks = new Set<string>(),
      notes = new Set<string>();
    let depth = 0,
      index = 0,
      invalid = false;
    for (const para of body.children) {
      if (para.name === "sectPr") continue;
      const flags = new Set<string>(),
        native = new Set<string>(),
        nodes: NodeIR[] = [],
        runSpans: DocxSourceAnchor["runSpans"] = [],
        assets: Graphic[] = [];
      if (para.name !== "p")
        flags.add(para.name === "tbl" ? "表格" : "复杂结构");
      if (depth) flags.add("引文域");
      if (bookmarks.size) flags.add("书签");
      for (const id of notes) native.add(id);
      let rawText = "",
        style = "";
      function visit(x: Element, parent?: Element, runStyle?: string) {
        const a = x.attrs;
        if (x.name === "pStyle") style = a.val ?? "";
        if (x.name === "r") {
          if (
            parent !== para ||
            x.uri !== document.uri ||
            para.uri !== document.uri
          )
            flags.add("嵌套文本");
          const props = x.children.find((y) => y.name === "rPr");
          const set = (k: string) =>
            props?.children.some((v) => v.name === k && on(v));
          runStyle = set("b")
            ? "textbf"
            : set("i")
              ? "emph"
              : set("u")
                ? "underline"
                : undefined;
        }
        if (x.name === "fldChar") {
          flags.add("引文域");
          if (a.fldCharType === "begin") depth++;
          else if (a.fldCharType === "end") {
            if (--depth < 0) invalid = true;
          } else if (!depth || a.fldCharType !== "separate") invalid = true;
        }
        if (["fldSimple", "instrText"].includes(x.name)) flags.add("引文域");
        if (x.name === "bookmarkStart") {
          flags.add("书签");
          bookmarks.add(a.id);
        }
        if (x.name === "bookmarkEnd") {
          flags.add("书签");
          if (!bookmarks.delete(a.id)) invalid = true;
        }
        if (x.name.startsWith("comment")) {
          native.add(a.id);
          if (x.name === "commentRangeStart") notes.add(a.id);
          if (x.name === "commentRangeEnd") notes.delete(a.id);
        }
        if (/^oMath/.test(x.name)) flags.add("OMML 公式");
        if (x.name === "hyperlink") flags.add("超链接");
        if (
          /^(drawing|pict|object|sdt|smartTag|customXml|AlternateContent|footnoteReference|endnoteReference|sym|permStart|permEnd|tab|br|cr|delText)$/.test(
            x.name,
          )
        )
          flags.add("复杂结构");
        if (x.name === "blip") {
          const rel = relations.get(main)?.get(a.embed);
          if (rel?.type.endsWith("/image"))
            assets.push({
              name: rel.target,
              page: 1,
              assetId: registry?.embed(rel.target, parts.get(rel.target)!),
            });
        }
        if (["t", "delText", "br", "cr", "tab"].includes(x.name)) {
          if (
            x.name !== "t" ||
            x.uri !== document.uri ||
            parent?.name !== "r" ||
            parent.uri !== document.uri ||
            x.children.length ||
            x.open === x.end ||
            raw.slice(x.open, x.close).includes("<")
          )
            flags.add("受保护文本");
          const v =
            x.name === "tab"
              ? "\t"
              : x.name === "br" || x.name === "cr"
                ? "\n"
                : x.text;
          nodes.push(node(v, rawText.length, runStyle));
          rawText += v;
          runSpans.push({
            start: x.open,
            end: x.close,
            openEnd: x.open,
            preserve: a.space === "preserve",
            hash: sha(raw.slice(x.open, x.close)),
          });
        }
        for (const y of x.children) visit(y, x, runStyle);
      }
      visit(para);
      if (native.size) flags.add("原生批注");
      if (assets.length) flags.add("内嵌图片");
      const table = para.name === "tbl" ? tableIR(para) : undefined;
      if (!rawText.trim() && !assets.length && !table && !flags.size) continue;
      const type = table
        ? "table"
        : assets.length
          ? "figure"
          : /^title$/i.test(style)
            ? "title"
            : /^heading1$|^标题1$/i.test(style)
              ? "section"
              : /^heading[2-9]$/i.test(style)
                ? "subsection"
                : "paragraph";
      const expectedNodeHash = sha(raw.slice(para.start, para.end));
      blocks.push({
        blockId: uid(),
        format: "docx",
        file,
        lang,
        fileRevisionId: rev,
        partUri: main,
        storyId: "main",
        paragraphId: para.attrs.paraId,
        paragraphIndex: index++,
        rawXmlRange: [para.start, para.end],
        expectedNodeHash,
        contextFingerprint: sha(
          raw.slice(Math.max(0, para.start - 80), para.start) +
            raw.slice(para.end, para.end + 80),
        ),
        runSpans,
        protectionFlags: [...flags],
        nativeComments: [...native].map((id) => comments.get(id) ?? "原生批注"),
        start: 0,
        end: rawText.length,
        hash: sha(rawText),
        raw: rawText,
        nodes,
        type,
        readonly: !!flags.size,
        table,
        card: table ? "table" : assets.length ? "figure" : undefined,
        assets: assets.length ? assets : undefined,
        captions: assets.length ? [{ nodes }] : undefined,
      });
    }
    if (depth || invalid || bookmarks.size || notes.size)
      protection.add("未闭合保护区间");
    if (protection.size)
      for (const b of blocks) {
        b.readonly = true;
        b.protectionFlags.push(...protection);
      }
    return { blocks, protection: [...protection] };
  }
  replace(b: WordBlock, i: number | undefined, text: string) {
    check(
      i !== undefined &&
        !b.readonly &&
        b.runSpans[i] &&
        text.isWellFormed() &&
        !/[\x00-\x1f\ufffe\uffff]/.test(text),
      "Word 仅支持未保护的文本区间",
    );
    const n = b.nodes[i];
    const next = b.raw.slice(0, n.start) + text + b.raw.slice(n.end);
    for (const [s, end] of [
      [b.raw, n.end],
      [next, n.start + text.length],
    ] as const) {
      const cuts = new Set(
        [...new Intl.Segmenter().segment(s)].map((x) => x.index),
      );
      cuts.add(s.length);
      check(cuts.has(n.start) && cuts.has(end), "不可拆分组合字符");
    }
    return next;
  }
  rebuild(
    bytes: Buffer,
    edits: { b: WordBlock; span: number; text: string }[],
  ) {
    if (!edits.length) return bytes;
    const first = edits[0].b;
    const live = this.parse(
      bytes,
      first.file,
      first.lang,
      first.fileRevisionId,
    ).blocks;
    const { parts, raw, main } = openPackage(bytes);
    const changes: { start: number; end: number; value: string }[] = [];
    for (const { b, span, text } of edits) {
      const actual = live[b.paragraphIndex];
      check(
        actual &&
          !actual.readonly &&
          actual.expectedNodeHash === b.expectedNodeHash &&
          JSON.stringify(actual.runSpans) === JSON.stringify(b.runSpans),
        "Word 保护区间或锚点已变化",
      );
      this.replace(actual, span, text);
      const r = b.runSpans[span];
      check(
        b.partUri === main &&
          sha(raw.slice(...b.rawXmlRange)) === b.expectedNodeHash &&
          sha(raw.slice(r.start, r.end)) === r.hash,
        "XML 版本已变化",
      );
      if (text === b.nodes[span].raw) continue;
      changes.push({ start: r.start, end: r.end, value: xmlText(text) });
      if (!r.preserve && /^ | $/.test(text)) {
        const at = r.openEnd - 1;
        const start = raw.lastIndexOf("<", at),
          tag = raw.slice(start, at);
        const space = [
          ...tag.matchAll(/(\s+([^\s=]+)\s*=\s*)(?:"[^"]*"|'[^']*')/g),
        ].find((m) => m[2] === "xml:space");
        if (space) {
          changes.push({
            start: start + space.index! + space[1].length + 1,
            end: start + space.index! + space[0].length - 1,
            value: "preserve",
          });
        } else
          changes.push({ start: at, end: at, value: ' xml:space="preserve"' });
      }
    }
    if (!changes.length) return bytes;
    let next = raw,
      limit = raw.length;
    for (const { start, end, value } of changes.sort(
      (a, b) => b.start - a.start,
    )) {
      check(end <= limit, "重叠 DOCX 修改");
      next = next.slice(0, start) + value + next.slice(end);
      limit = start;
    }
    parts.set(main, Buffer.from(next));
    const out = pack(parts);
    check(openPackage(out).raw === next, "候选 XML 不一致");
    return out;
  }
}
export const docx = new DocxAdapter();
export function wordGraph(
  root: string,
  doc: WordDocument,
  s: Pick<State, "versions" | "entries">,
  override: Record<string, Buffer> = {},
  registry = new AssetRegistry(root),
) {
  const files = [
    ...new Set([
      ...doc.files,
      ...Object.values(s.entries ?? {}),
      ...Object.keys(override).filter(
        (k) => k.endsWith(".docx") && !k.includes("/"),
      ),
    ]),
  ].sort();
  const entries: Entries = {},
    versions: State["versions"] = {},
    blocks: WordBlock[] = [],
    wordProtection: string[] = [];
  const sources = new Map<string, Buffer>();
  for (const file of files) {
    const data = override[file] ?? readWord(root, file);
    sources.set(file, data);
    const prev = s.versions[file],
      h = sha(data);
    const rev = (versions[file] = prev?.endsWith(":" + h)
      ? prev
      : Number(prev?.split(":")[0] ?? 0) + 1 + ":" + h);
    const parsed = docx.parse(data, file, "en", rev, registry);
    const text = parsed.blocks.map((b) => b.raw).join("");
    const lang: Lang =
      s.entries?.zh === file
        ? "zh"
        : s.entries?.en === file
          ? "en"
          : /\.zh\.docx$/i.test(file)
            ? "zh"
            : /\.en\.docx$/i.test(file)
              ? "en"
              : files.length > 1
                ? files.some((f) => /\.en\.docx$/i.test(f))
                  ? "zh"
                  : "en"
                : (text.match(/\p{Script=Han}/gu)?.length ?? 0) >
                    (text.match(/[A-Za-z]/g)?.length ?? 0) / 4
                  ? "zh"
                  : "en";
    check(!entries[lang], "Word 双语入口冲突");
    entries[lang] = file;
    for (const b of parsed.blocks) {
      b.lang = lang;
      blocks.push(b);
    }
    wordProtection.push(...parsed.protection);
  }
  if (wordProtection.length) for (const b of blocks) b.readonly = true;
  return {
    entries,
    versions,
    blocks,
    sources,
    wordProtection: [...new Set(wordProtection)],
    instances: files,
    diagnostics: [] as string[],
    bib: {},
    macros: { en: {}, zh: {} },
  };
}
export function wordPatch(
  root: string,
  s: State,
  changes: { b: Block; span: number; text: string }[],
) {
  const doc = selectDocument(root, s.wordName);
  check(doc && doc.base === s.wordBase, "文档身份变化");
  const edits = new Map<string, Parameters<DocxAdapter["rebuild"]>[1]>();
  for (const { b, span, text } of changes) {
    check(
      b.format === "docx" && s.entries?.[b.lang] === b.file,
      "文档身份冲突",
    );
    const list = edits.get(b.file) ?? [];
    list.push({ b, span, text });
    edits.set(b.file, list);
  }
  const files: Record<string, Buffer> = {};
  for (const [file, list] of edits) {
    const data = readWord(root, file);
    check(s.versions[file].endsWith(":" + sha(data)), "整包版本变化");
    files[file] = docx.rebuild(data, list);
  }
  const next = wordGraph(root, doc, s, files);
  check(
    next.blocks.length === s.blocks.length &&
      next.blocks.every((b, i) => {
        const prev = s.blocks[i];
        return (
          prev.format === "docx" &&
          prev.file === b.file &&
          prev.type === b.type &&
          prev.readonly === b.readonly &&
          prev.nodes.length === b.nodes.length &&
          prev.nodes.every(
            (n, j) =>
              b.nodes[j].raw ===
                (changes.find((x) => x.b === prev && x.span === j)?.text ??
                  n.raw) && n.style === b.nodes[j].style,
          )
        );
      }),
    "Word 结构变化",
  );
  track(s, next.blocks, Object.keys(files));
  s.versions = next.versions;
  return files;
}

import { AssetRegistry, graphicsPaths } from "./assets";
import { tableIR } from "./table";
import {
  captions,
  closing,
  mathMacros,
  structure,
  tokenize,
} from "./texTokens";
import type { Block, Lang, State } from "@paper/shared";
import { sha, uid, check, read, safe } from "./security";
import path from "node:path";
import fs from "node:fs";
export const source = (bytes: Buffer) => {
  let text = bytes.toString("utf8");
  return {
    bytes,
    text,
    bom: text.startsWith("\ufeff"),
    readonly: !Buffer.from(text).equals(bytes) || text.includes("\0"),
    hash: sha(bytes),
  };
};
type Source = ReturnType<typeof source>;
const separators =
  /\\begin\{(?!document\})([\w*]+)\}[\s\S]*?\\end\{\1\}|\\twocolumn\s*\[\s*\{|\\linespread\{[\d.]+\}(?:\s*\\selectfont)?|\\widowpenalty\s*=\s*\d+|\\bibliographystyle\s*\{[^{}]*\}|\\(?:input|include|bibliography|addbibresource)(?![a-zA-Z])\s*(?:\{[^}\r\n]*\}|[^\r\n]*)|\\((?:sub){0,2}section|chapter|icmltitle|title)\*?(?:\[[^\]\r\n]*\])?\s*\{|\\(?:begin|end)\{document\}|\\(?:%|\\)|%[^\r\n]*|\r?\n[ \t]*(?:\r?\n[ \t]*)+|\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$/g;
const linkPattern =
  /^\\(input|include|bibliography|addbibresource)(?![a-zA-Z])\s*(?:\{([^}]*)\})?/;
const layout =
  /^(?:\\twocolumn\s*\[\s*\{|\\begin\{icmlauthorlist\}[\s\S]*?\\end\{icmlauthorlist\}|\\(?:icmlaffiliation|icmlcorrespondingauthor|icmlkeywords|printAffiliationsAndNotice|linespread|bibliographystyle)(?:\{[^{}]*\})+|\\(?:clearpage|selectfont|onecolumn|appendix|par|medskip|noindent|newpage)(?![a-zA-Z])|\\widowpenalty\s*=\s*\d+|\\vskip\s*[\d.]+[a-z]+|\}\s*\]|%[^\r\n]*|\s)+$/;
type Link = { cmd: string; name: string };
export interface DocumentAdapter {
  parse(
    src: Source,
    file: string,
    rev: string,
    lang?: Lang,
  ): Array<Block | Link>;
  replace(b: Block, span: number | undefined, text: string): string;
}
export class LatexAdapter implements DocumentAdapter {
  parse(
    src: Source,
    file: string,
    rev: string,
    lang: Lang = file.startsWith("zh/") ? "zh" : "en",
  ) {
    const parts: Array<Block | Link> = [];
    const { text } = src;
    function emit(start: number, end: number, kind?: string) {
      const chunk = text.slice(start, end),
        raw = chunk.trim();
      if (!raw) return;
      start += chunk.indexOf(raw);
      const type = kind || (layout.test(raw) ? "layout" : "paragraph");
      const nodes = tokenize(raw, start);
      const isCard =
        structure.test(type) ||
        (/^(center|minipage|small)$/.test(type) &&
          raw.includes("\\captionof{"));
      const label =
        nodes.find((n) => n.kind === "label")?.key ??
        (type !== "preamble" && type !== "verbatim"
          ? raw
              .replace(/(?<!\\)%[^\r\n]*/g, "")
              .match(/\\label\{([^{}]+)\}/)?.[1]
          : undefined);
      parts.push({
        file,
        format: "latex",
        lang,
        start,
        end: start + raw.length,
        raw,
        hash: sha(raw),
        type,
        nodes,
        blockId: uid(),
        fileRevisionId: rev,
        label,
        readonly: src.readonly,
        ...(isCard
          ? {
              card:
                type.match(/^(figure|table|algorithm)/)?.[1] ??
                raw.match(/\\captionof\{(\w+)\}/)?.[1],
              captions: captions(raw, start),
            }
          : {}),
      });
    }
    if (src.readonly) {
      emit(0, text.length, "encoding");
      return parts;
    }
    let i = 0;
    const found = [...text.matchAll(separators)];
    const begin = found.find((m) => m[0] === "\\begin{document}");
    for (const m of found) {
      const s = m[0];
      if (m.index < i || s.startsWith("%") || s === "\\%" || s === "\\\\")
        continue;
      const link = s.match(linkPattern);
      if (
        begin &&
        m.index < begin.index &&
        !/^(icmltitle|title)$/.test(m[2] || "")
      ) {
        if (link) parts.push({ cmd: link[1], name: link[2] || "" });
        continue;
      }
      if (s.startsWith("\\twocolumn")) {
        const end = closing(text, m.index + s.length - 1);
        const suffix = end >= 0 && text.slice(end + 1).match(/^\s*\]/);
        const title = found.find(
          (t) =>
            t.index > m.index &&
            t.index < end &&
            /^(icmltitle|title)$/.test(t[2] || ""),
        );
        if (suffix && title) {
          const last = closing(text, title.index + title[0].length - 1);
          if (last > title.index && last < end) {
            emit(i, m.index);
            emit(m.index, title.index, "layout");
            emit(title.index, last + 1, "title");
            i = end + 1 + suffix[0].length;
            emit(last + 1, i, "layout");
            continue;
          }
        }
        continue;
      }
      if (m[2]) {
        const end = closing(text, m.index + s.length - 1);
        if (end < 0) continue;
        emit(
          i,
          m.index,
          begin && m.index < begin.index ? "preamble" : undefined,
        );
        const label = text.slice(end + 1).match(/^\s*\\label\{[^{}]+\}/)?.[0];
        i = end + 1 + (label?.length || 0);
        emit(m.index, i, m[2] === "icmltitle" ? "title" : m[2]);
        continue;
      }
      emit(i, m.index, m === begin ? "preamble" : undefined);
      i = m.index + s.length;
      if (link) parts.push({ cmd: link[1], name: link[2] || "" });
      else if (s === "\\end{document}") break;
      else if (s.trim() && s !== "\\begin{document}")
        emit(
          m.index,
          i,
          m[1] === "icmlauthorlist" ||
            /^\\(?:bibliographystyle|linespread|widowpenalty)/.test(s)
            ? "layout"
            : m[1] || "display",
        );
    }
    emit(i, text.length);
    return parts;
  }

  replace(b: Block, span: number | undefined, text: string) {
    check(
      !b.readonly && text.isWellFormed() && !text.includes("\0"),
      "只读或非法字符",
    );
    if (span === undefined)
      return text.replace(/\r?\n/g, b.raw.includes("\r\n") ? "\r\n" : "\n");
    const n = b.nodes[span];
    check(
      n?.kind === "text" &&
        !b.nodes.some((x) => x.kind === "opaque") &&
        !/[\\{}$%&#_^~\r\n]/.test(text) &&
        !/^\p{M}/u.test(text),
      "受保护节点，请使用单块源码模式",
    );
    const boundaries = new Set(
      [...new Intl.Segmenter().segment(b.raw)].map((x) => x.index),
    );
    boundaries.add(b.raw.length);
    check(
      boundaries.has(n.start - b.start) && boundaries.has(n.end - b.start),
      "文本边界包含组合字符",
    );
    const raw =
      b.raw.slice(0, n.start - b.start) + text + b.raw.slice(n.end - b.start);
    const nodes = tokenize(raw, b.start);
    check(
      raw.trim() === raw &&
        nodes.length === b.nodes.length &&
        nodes.every(
          (x, i) =>
            x.kind === b.nodes[i].kind &&
            x.raw === (i === span ? text : b.nodes[i].raw),
        ),
      "节点边界发生变化",
    );
    return raw;
  }
}
export const adapter = new LatexAdapter();
export function bibliography(text: string) {
  const bib: State["bib"] = Object.create(null);
  for (const m of text.matchAll(
    /@\w+\s*\{\s*([^,\s]+),([\s\S]*?)(?=\n\s*@|$)/g,
  )) {
    bib[m[1]] = Object.fromEntries(
      [
        ...m[2].matchAll(
          /(\w+)\s*=\s*(?:\{((?:[^{}]|\{[^{}]*\})*)\}|"([^"]*)"|(\d+))/g,
        ),
      ].map((x) => [x[1].toLowerCase(), x[2] ?? x[3] ?? x[4]]),
    );
  }
  return bib;
}
export function graph(
  root: string,
  previous: State["versions"] = {},
  override: Record<string, Buffer> = {},
  entry = "main.tex",
  configured?: State["entries"],
  registry = new AssetRegistry(root),
) {
  const sources = new Map<string, Source>(),
    blocks: Block[] = [],
    diagnostics: string[] = [],
    instances: string[] = [],
    bib: State["bib"] = Object.create(null),
    versions: State["versions"] = { ...previous };
  const parsed = new Map<string, Array<Link | Block>>();
  const macros: State["macros"] = { en: {}, zh: {} };
  const exists = (key: string) =>
    Object.hasOwn(override, key) || fs.existsSync(safe(root, key));
  let mirror: string | undefined;
  if (configured) {
    for (const k of Object.values(configured))
      check(
        k &&
          k.endsWith(".tex") &&
          !k.includes("\\") &&
          !k.split("/").some((x) => x.startsWith(".")),
        "镜像入口异常",
      );
    check(
      configured.en && configured.zh && configured.en !== configured.zh,
      "镜像入口无效",
    );
    entry = configured.en;
  } else if (entry === "main.tex" && !exists(entry)) {
    const layouts = [
      ["latex/main.tex", "latex_zh/main_zh.tex", "latex_zh/main.tex"],
      ["en/main.tex", "zh/main.tex", "zh/main_zh.tex"],
    ].filter(([en]) => exists(en));
    check(layouts.length <= 1, "英文入口不唯一，请选择具体项目");
    if (layouts.length) {
      const [en, ...zh] = layouts[0];
      entry = en;
      const candidates = zh.filter(exists);
      check(candidates.length <= 1, "中文入口不唯一，请核对镜像");
      mirror = candidates[0];
    } else {
      const choices = [
        "zh/main.tex",
        "zh/main_zh.tex",
        "latex_zh/main_zh.tex",
        "latex_zh/main.tex",
      ].filter(exists);
      if (!choices.length)
        choices.push(
          ...fs
            .readdirSync(root, { withFileTypes: true })
            .filter((d) => d.isFile() && d.name.endsWith(".tex"))
            .map((d) => d.name),
        );
      const main =
        choices.length === 1
          ? choices
          : choices.filter((k) =>
              /^\s*\\documentclass/m.test(read(root, k)!.toString()),
            );
      check(main.length === 1, "未找到唯一入口，请指定 main.tex");
      entry = main[0];
    }
  }
  if (!configured && !mirror && exists("zh/" + entry)) mirror = "zh/" + entry;
  const chinese =
    !configured &&
    !mirror &&
    (/^(?:zh\/|latex_zh\/)|_zh\.tex$/i.test(entry) ||
      (() => {
        const text =
          (override[entry] ?? read(root, entry))
            ?.toString()
            .replace(/(?<!\\)%[^\r\n]*/g, "")
            .split("\\begin{document}")
            .at(-1)
            ?.replace(/\\[A-Za-z]+/g, "") ?? "";
        return (
          (text.match(/\p{Script=Han}/gu)?.length ?? 0) >
          Math.max(0, (text.match(/[a-zA-Z]/g)?.length ?? 0) / 4)
        );
      })());
  const entries: NonNullable<State["entries"]> =
    configured ?? (chinese ? { zh: entry } : { en: entry, zh: mirror });
  const paths: Record<Lang, string[]> = { en: [], zh: [] };
  const within = (key: string, lang: Lang) => {
    const own = path.posix.dirname(entries[lang]!),
      other = entries[lang === "zh" ? "en" : "zh"];
    return own === "."
      ? other
        ? !key.startsWith(path.posix.dirname(other) + "/")
        : lang === "en"
          ? !/^(zh|latex_zh)\//i.test(key)
          : !/^(en|latex)\//i.test(key)
      : key.startsWith(own + "/");
  };
  const counters: Record<Lang, Map<string, number>> = {
    en: new Map(),
    zh: new Map(),
  };
  function visit(file: string, lang: Lang, stack: string[] = []) {
    check(stack.length < 64 && instances.length < 2000, "引入过深");
    if (stack.includes(file)) {
      diagnostics.push("循环引入 " + file);
      return;
    }
    const bytes = override[file] ?? read(root, file);
    if (!bytes) {
      diagnostics.push("缺失 " + file);
      return;
    }
    instances.push(file);
    const first = !parsed.has(file);
    if (first) {
      const src = source(bytes);
      sources.set(file, src);
      if (src.readonly) diagnostics.push("编码未知，仅供查看 " + file);
      const old = previous[file]?.split(":");
      versions[file] =
        old?.[1] === src.hash
          ? previous[file]
          : (Number(old?.[0]) || 0) + 1 + ":" + src.hash;
      if (file.endsWith(".bib")) {
        Object.assign(bib, bibliography(src.text));
        parsed.set(file, []);
      } else {
        paths[lang].push(...graphicsPaths(src.text));
        const parts = adapter.parse(src, file, versions[file], lang);
        for (const part of parts)
          if ("type" in part && part.type === "preamble")
            Object.assign(macros[lang], mathMacros(part.raw));
        parsed.set(file, parts);
      }
    }
    for (const part of parsed.get(file)!) {
      if ("blockId" in part) {
        if (first) {
          const counter = part.card ?? part.type;
          if (part.card || /^(equation|align|gather)$/.test(counter)) {
            const key = part.card || "equation";
            part.number = (counters[lang].get(key) ?? 0) + 1;
            counters[lang].set(
              key,
              part.number + Math.max(1, part.captions?.length || 0) - 1,
            );
          }
          blocks.push(part);
        }
        continue;
      }
      const isBib =
        part.cmd === "bibliography" || part.cmd === "addbibresource";
      for (let name of part.name.split(",").map((v) => v.trim())) {
        if (!name || /[\\#$%{}:]/.test(name) || name.startsWith("/")) {
          diagnostics.push("拒绝动态或越界引入 " + name);
          continue;
        }
        const ext = isBib ? ".bib" : ".tex";
        if (!name.endsWith(ext)) name += ext;
        // Resolve against the containing file first; never reinterpret an escaping path from a different base.
        const sibling = path.posix.join(path.posix.dirname(file), name);
        const mainRelative = path.posix.join(
          path.posix.dirname(entries[lang]!),
          name,
        );
        try {
          const options = [sibling];
          if (!name.split("/").includes("..")) {
            if (mainRelative !== sibling) options.push(mainRelative);
            if (isBib) {
              const other = entries[lang === "en" ? "zh" : "en"];
              if (configured && other)
                options.push(path.posix.join(path.posix.dirname(other), name));
              options.push(path.posix.normalize(name));
            }
          }
          const valid = options.filter(
            (k) =>
              !k.startsWith("../") &&
              !k.startsWith(".paper-workbench/") &&
              !k.split("/").some((x) => x.startsWith(".")) &&
              (isBib || within(k, lang)),
          );
          if (!valid.length) {
            diagnostics.push("拒绝动态或越界引入 " + name);
            continue;
          }
          const target = valid.find(exists) ?? valid[0];
          visit(target, lang, [...stack, file]);
        } catch (e) {
          diagnostics.push("无法引入 " + name + " " + String(e));
        }
      }
    }
  }
  for (const lang of ["en", "zh"] as const) {
    const main = entries[lang];
    if (main) {
      visit(main, lang);
      check(sources.has(main), "缺少入口 " + main);
    }
  }
  // A main file may contain only input commands. Inspect the resolved prose
  // before deciding which language owns a monolingual root.
  if (!configured && !mirror && !chinese && path.posix.dirname(entry) === ".") {
    const prose = blocks
      .filter((b) => !b.card && !["preamble", "layout"].includes(b.type))
      .flatMap((b) =>
        b.nodes.filter((n) => n.kind === "text").map((n) => n.raw),
      )
      .join("");
    if (
      (prose.match(/\p{Script=Han}/gu)?.length ?? 0) >
      (prose.match(/[a-zA-Z]/g)?.length ?? 0) / 4
    ) {
      delete entries.en;
      entries.zh = entry;
      macros.zh = macros.en;
      macros.en = {};
      paths.zh = paths.en;
      for (const b of blocks) b.lang = "zh";
    }
  }
  for (const b of blocks) {
    if (
      b.card === "figure" ||
      (!b.card &&
        b.type === "paragraph" &&
        /^(?:\\includegraphics\*?\s*(?:\[[^\]]*\]\s*)?\{[^{}]*\}\s*)+$/.test(
          b.raw,
        ))
    ) {
      b.card = "figure";
      const other = configured?.[b.lang === "en" ? "zh" : "en"];
      registry.register(
        b,
        entries,
        paths[b.lang],
        other ? path.posix.dirname(other) : undefined,
      );
    }
    if (b.card === "table") b.table = tableIR(b.raw);
  }
  for (const k of Object.keys(versions))
    if (!sources.has(k) && !versions[k].endsWith(":missing"))
      versions[k] = parseInt(versions[k]) + 1 + ":missing";
  return {
    sources,
    blocks,
    versions,
    instances,
    diagnostics,
    bib,
    macros,
    entries,
  };
}

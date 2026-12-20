import type { NodeIR } from "@paper/shared";
import { sha } from "./security";

// Match a braced argument without treating escaped delimiters or comments as braces.
export function closing(text: string, start: number) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "\\") {
      i++;
      continue;
    }
    if (text[i] === "%") {
      i = text.indexOf("\n", i);
      if (i < 0) return -1;
      continue;
    }
    if (text[i] === "{") depth++;
    if (text[i] === "}" && --depth === 0) return i;
  }
  return -1;
}
export function mathMacros(preamble: string) {
  const result: Record<string, string> = Object.create(null);
  const re =
    /%[^\r\n]*|\\(?:%|\\)|\\(newcommand|renewcommand|DeclareMathOperator)\*?\s*\{\s*(\\[A-Za-z]+)\s*\}\s*(?:\[0\]\s*)?\{/g;
  for (let m; (m = re.exec(preamble));) {
    if (!m[2]) continue;
    const end = closing(preamble, re.lastIndex - 1);
    if (end < 0) break;
    const value = preamble.slice(re.lastIndex, end);
    re.lastIndex = end + 1;
    if (value.length > 2048 || value.includes("#")) continue;
    result[m[2]] =
      m[1] === "DeclareMathOperator" ? "\\operatorname{" + value + "}" : value;
  }
  return result;
}
export const academic =
  /^(abstract|quote|proposition|theorem|corollary|lemma|proof)\*?$/;
export const structure = /^(figure|table|algorithm)\*?$/;
const glyphs: Record<string, string> = {
  "~": "\u00a0",
  "\\%": "%",
  "\\&": "&",
  "\\_": "_",
  "--": "–",
  "---": "—",
  "\\\\": "\n",
};
export function tokenize(
  raw: string,
  offset: number,
  style?: string,
  depth = 0,
) {
  const nodes: NodeIR[] = [];
  let cursor = 0;
  function add(kind: NodeIR["kind"], s: string, key?: string) {
    if (s)
      nodes.push({
        kind,
        raw: s,
        start: offset + cursor,
        end: offset + cursor + s.length,
        hash: sha(s),
        style,
        key,
      });
    cursor += s.length;
  }
  if (depth > 18) {
    add("opaque", raw);
    return nodes;
  }
  function inner(text: string, format?: string) {
    nodes.push(...tokenize(text, offset + cursor, format, depth + 1));
    cursor += text.length;
  }
  const atom =
    /\\begin\{([\w*]+)\}[\s\S]*?\\end\{\1\}|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$\$[^$]*\$\$|\$(?:\\.|[^$\\])+\$|\\(?:cite(?:p|t|author|year)?|ref|eqref|autoref|label)\*?(?:\[[^\]\r\n]*\]){0,2}\{[^{}\r\n]+\}|\\(underline|textbf|textit|texttt|footnote|url|emph|paragraph|(?:sub){0,2}section|icmltitle|title|chapter)\*?(?:\[[^\]\r\n]*\])?\s*\{|%[^\r\n]*|\\(?:[a-zA-Z]+|.)|---?|[{}$&#_^~]|\r?\n/g;
  for (let m; (m = atom.exec(raw));) {
    add("text", raw.slice(cursor, m.index));
    const s = m[0];
    if (m[1] && academic.test(m[1])) {
      const start = s.indexOf("}") + 1,
        end = s.lastIndexOf("\\end{");
      add("syntax", s.slice(0, start));
      inner(s.slice(start, end));
      add("syntax", s.slice(end));
    } else if (m[2]) {
      const end = closing(raw, atom.lastIndex - 1);
      if (end < 0) {
        add("opaque", raw.slice(cursor));
        break;
      }
      add("syntax", s);
      inner(raw.slice(atom.lastIndex, end), m[2]);
      add("syntax", "}");
      atom.lastIndex = end + 1;
    } else if (/^\\(?:cite\w*|ref|eqref|autoref|label)\*?(?:\[|\{)/.test(s)) {
      add(
        s.startsWith("\\label")
          ? "label"
          : s.startsWith("\\cite")
            ? "cite"
            : "ref",
        s,
        s.slice(s.indexOf("{") + 1, -1),
      );
    } else if (s.startsWith("%")) add("comment", s);
    else if (
      /^(?:\$[\s\S]+|\\[\[(]|\\begin\{(?:equation|align|gather)\*?\})/.test(s)
    )
      add("math", s);
    else if (Object.hasOwn(glyphs, s)) add("glyph", s, glyphs[s]);
    else if (
      s.endsWith("\n") ||
      /^\\(?:ttfamily|noindent|par|medskip|selectfont)$/.test(s)
    )
      add("syntax", s);
    else add("opaque", s);
  }
  add("text", raw.slice(cursor));
  return nodes;
}
export function captions(raw: string, offset: number) {
  const clean = raw.replace(/(?<!\\)%[^\r\n]*/g, (s) => " ".repeat(s.length));
  const re =
    /\\caption(?:of\{(?:figure|table|algorithm)\})?\*?\s*(?:\[[^\]]*\]\s*)?\{/g;
  const result: { nodes: NodeIR[]; label?: string }[] = [];
  for (let m; (m = re.exec(clean));) {
    const start = re.lastIndex,
      end = closing(raw, start - 1);
    if (end < 0) break;
    const next = clean.indexOf("\\caption", end);
    const label = clean
      .slice(start, next === -1 ? undefined : next)
      .match(/\\label\{([^{}]+)\}/)?.[1];
    result.push({
      nodes: tokenize(raw.slice(start, end), offset + start),
      label,
    });
    re.lastIndex = end + 1;
  }
  return result;
}

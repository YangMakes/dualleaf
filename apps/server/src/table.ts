import type { TableIR } from "@paper/shared";
import { tokenize } from "./texTokens";

export function tableIR(raw: string): TableIR | undefined {
  const clean = raw.replace(/(?<!\\)%[^\r\n]*/g, "");
  if (
    /\\multirow|\\(?:input|foreach|loop|newcommand|def)\b/.test(clean) ||
    clean.match(/\\begin\{tabular\*?\}/g)?.length !== 1
  )
    return;
  const body = clean
    .replace(/@\{(?:\\extracolsep\{\\fill\}|\\qquad|\\quad)?\}/g, "")
    .match(
      /\\begin\{(tabular\*?)\}\s*(?:\{\\(?:line|text|column)width\}\s*)?\{((?:[lcr\s]|p\{[^{}]+\})+)\}([\s\S]*?)\\end\{\1\}/,
    );
  if (!body) return;
  const columns = body[2].match(/[lcr]|p\{[^{}]+\}/g);
  if (!columns?.length || columns.length > 80) return;
  const rows: TableIR["rows"] = [];
  for (let row of body[3].split(/\\\\/)) {
    const rule: number[][] = [];
    row = row.trim();
    while (row) {
      const m = row.match(
        /^\\(?:(toprule|midrule|bottomrule)\b|cmidrule(?:\([lr]*\))?\{(\d+)-(\d+)\})\s*/,
      );
      if (!m) break;
      const a = Number(m[2] ?? 1),
        b = Number(m[3] ?? columns.length);
      if (a < 1 || a > b || b > columns.length) return;
      if (m[1] !== "bottomrule") rule.push([a, b]);
      row = row.slice(m[0].length);
    }
    if (!row) continue;
    let col = 0;
    const cells: TableIR["rows"][number]["cells"] = [];
    for (let value of row.split(/(?<!\\)&/)) {
      value = value.trim();
      const multi = value.match(
        /^\\multicolumn\{(\d+)\}\{([clr])\}\{([\s\S]*)\}$/,
      );
      const span = Number(multi?.[1] ?? 1),
        align = multi?.[2] ?? columns[col];
      if (!span || col + span > columns.length) return;
      const nodes = tokenize(multi?.[3] ?? value, 0);
      if (
        nodes.some(
          (n) =>
            n.kind === "opaque" ||
            n.kind === "label" ||
            n.kind === "comment" ||
            (n.kind === "syntax" &&
              !/^(?:\\(?:emph|textbf|textit|underline)\{|\}|\r?\n)$/.test(
                n.raw,
              )),
        )
      )
        return;
      cells.push({ nodes, span, align });
      col += span;
    }
    if (col !== columns.length) return;
    rows.push({ cells, rule });
  }
  if (rows.length) return { columns, rows };
}

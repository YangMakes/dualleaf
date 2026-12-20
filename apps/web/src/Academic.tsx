import { Illustration } from "./Media";
import React from "react";
import katex from "katex";
import type { Block, NodeIR, State } from "@paper/shared";

export const Formula = React.memo(function Formula({
  raw,
  macros,
}: {
  raw: string;
  macros: Record<string, string>;
}) {
  const display = /^(\$\$|\\\[|\\begin)/.test(raw);
  const tex = raw
    .replace(
      /^(\${1,2}|\\[\[(]|\\begin\{equation\*?\})|(\${1,2}|\\[\])]|\\end\{equation\*?\})$/g,
      "",
    )
    .replace(/\\label\{[^{}]*\}/g, "")
    .replace(/\\(begin|end)\{align\*?\}/g, "\\$1{aligned}")
    .replace(/\\(begin|end)\{gather\*?\}/g, "\\$1{gathered}");
  // KaTeX can define macros during a call. Isolate expansions by formula and language.
  return (
    <span
      className={display ? "math display-math" : "math"}
      dangerouslySetInnerHTML={{
        __html: katex.renderToString(tex, {
          displayMode: display,
          throwOnError: false,
          trust: false,
          maxExpand: 500,
          maxSize: 20,
          macros: { ...macros },
        }),
      }}
    />
  );
});

function positionTip(e: React.SyntheticEvent<HTMLElement>) {
  const target = e.currentTarget,
    box = target.getBoundingClientRect();
  target.classList.toggle("above", box.bottom > innerHeight / 2);
  const shift = Math.min(innerWidth - 356 - box.left, 0);
  target.style.setProperty("--tip-shift", shift + "px");
}
export function Citation({
  n,
  s,
  lang,
}: {
  n: NodeIR;
  s: State;
  lang: Block["lang"];
}) {
  if (n.kind === "ref") {
    // Resolve only numbered structures with a single target in this edition.
    const matches = s.blocks.filter(
      (b) =>
        b.lang === lang &&
        (b.label === n.key || b.captions?.some((c) => c.label === n.key)),
    );
    if (
      matches.length === 1 &&
      matches[0].number &&
      !n.raw.startsWith("\\autoref")
    ) {
      const target = matches[0];
      const index = target.captions?.findIndex((c) => c.label === n.key) ?? -1;
      const number = matches[0].number + Math.max(0, index);
      return (
        <span title={n.raw}>
          {n.raw.startsWith("\\eqref") ? "(" + number + ")" : number}
        </span>
      );
    }
    return (
      <span className="xref" title={n.raw}>
        {n.key}
      </span>
    );
  }
  const keys = [
    ...new Set(
      n.key
        ?.split(",")
        .map((k) => k.trim())
        .filter(Boolean),
    ),
  ];
  const entries = keys.map((key) => ({ key, ref: s.bib[key] }));
  const first = entries[0];
  if (!first) return n.raw;
  const author = first.ref?.author
    ?.split(/\s+and\s+/)[0]
    ?.split(",")[0]
    .trim()
    .split(/\s+/)
    .at(-1);
  return (
    <span
      tabIndex={0}
      className="cite"
      data-keys={keys.join(",")}
      onMouseEnter={positionTip}
      onFocus={positionTip}
    >
      {author || first.key} {first.ref?.year}
      {keys.length > 1 && <span className="more"> +{keys.length - 1}</span>}
      <span className="tip" role="tooltip">
        {entries.map(({ key, ref }) => (
          <span className="reference" key={key}>
            <b>{ref?.title?.replace(/[{}]/g, "") || key}</b>
            {ref ? (
              <>
                <span>
                  {ref.author} · {ref.year}
                </span>
                {ref.abstract && <span>{ref.abstract}</span>}
              </>
            ) : (
              <span>文献库中未找到该条目</span>
            )}
          </span>
        ))}
      </span>
    </span>
  );
}

const titles: Record<string, [string, string]> = {
  abstract: ["Abstract", "摘要"],
  quote: ["Quote", "引文"],
  theorem: ["Theorem", "定理"],
  proposition: ["Proposition", "命题"],
  lemma: ["Lemma", "引理"],
  proof: ["Proof", "证明"],
  corollary: ["Corollary", "推论"],
  figure: ["Figure", "图"],
  table: ["Table", "表"],
  algorithm: ["Algorithm", "算法"],
  equation: ["Eq.", "式"],
  align: ["Eq.", "式"],
  gather: ["Eq.", "式"],
};
export function Tag({
  b,
  index = 0,
  label,
}: {
  b: Block;
  index?: number;
  label?: string;
}) {
  const kind = b.card || b.type.replace(/\*$/, "");
  const title = titles[kind]?.[b.lang === "en" ? 0 : 1];
  if (!title || (!b.number && ["equation", "align", "gather"].includes(kind)))
    return null;
  return (
    <div className="academic-tag">
      <span>
        {title}
        {b.number ? " " + (b.number + index) : ""}
      </span>
      {label && <code>{label}</code>}
    </div>
  );
}
export function Card({
  project,
  b,
  render,
}: {
  b: Block;
  project: string;
  render: (node: NodeIR, i: number) => React.ReactNode;
}) {
  const captions = b.captions?.length
    ? b.captions
    : [{ label: b.label, nodes: [] }];
  return (
    <div className="structure">
      {b.assets?.map((item, i) => (
        <Illustration
          key={i + ":" + item.assetId}
          project={project}
          item={item}
        />
      ))}
      {b.table && (
        <div className="table-scroll">
          <table>
            <tbody>
              {b.table.rows.map((row, i) => {
                let col = 1;
                return (
                  <tr key={i}>
                    {row.cells.map((cell, j) => {
                      const start = col;
                      col += cell.span;
                      return (
                        <td
                          key={j}
                          className={
                            cell.align.startsWith("p") ? "wrap" : undefined
                          }
                          colSpan={cell.span}
                          style={{
                            textAlign:
                              cell.align === "c"
                                ? "center"
                                : cell.align === "r"
                                  ? "right"
                                  : "left",
                            borderTop: row.rule.some(
                              ([a, b]) => a <= start && b >= col - 1,
                            )
                              ? "1px solid"
                              : undefined,
                          }}
                        >
                          {cell.nodes.map(render)}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {captions.map(({ nodes, label }, i) => (
        <div className="caption" key={i}>
          <Tag
            b={b}
            index={i}
            label={label ?? (i === 0 ? b.label : undefined)}
          />
          {nodes.map(render)}
        </div>
      ))}
      <details>
        <summary>
          {b.format === "docx" ? "查看 Word 文本" : "查看 LaTeX 源码"}
        </summary>
        <pre>{b.raw}</pre>
      </details>
    </div>
  );
}

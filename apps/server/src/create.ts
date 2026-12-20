import fs from "node:fs";
import { createInput, type Creation } from "@paper/shared";
import { check, safe, uid } from "./security";
import { json, meta, TransactionManager } from "./transaction";

export function createPaper(parent: string, input: Creation) {
  const { name, template } = createInput.parse(input);
  const dir = safe(parent, name);
  check(
    !fs
      .readdirSync(parent)
      .some(
        (x) =>
          x !== name &&
          x.normalize().toLowerCase() === name.normalize().toLowerCase(),
      ),
    "目录名称冲突",
  );
  if (!fs.existsSync(dir)) fs.mkdirSync(dir);
  check(
    fs.statSync(dir).isDirectory() && !fs.readdirSync(dir).length,
    "目标目录非空",
  );
  const options = {
    general: "10pt",
    icml: "10pt,twocolumn,letterpaper",
    ieee: "10pt,twocolumn,a4paper",
    blank: "10pt",
  }[template];
  const main = (zh: boolean) =>
    Buffer.from(
      [
        "\\documentclass[" + options + "]{article}",
        ...(zh
          ? [
              "\\usepackage{xeCJK}",
              String.raw`\IfFontExistsTF{Songti SC}{\setCJKmainfont{Songti SC}}{\IfFontExistsTF{SimSun}{\setCJKmainfont{SimSun}}{\setCJKmainfont{FandolSong-Regular.otf}}}`,
            ]
          : []),
        String.raw`\makeatletter
\renewcommand{\section}{\@startsection{section}{1}{0pt}{-2ex}{1ex}{\normalfont\normalsize\bfseries}}
\makeatother`,
        ...(template === "ieee"
          ? ["\\renewcommand{\\thesection}{\\Roman{section}}"]
          : []),
        "\\begin{document}",
        ...(template === "blank"
          ? ["\\null"]
          : (zh
              ? ["引言", "方法", "实验", "结论"]
              : ["Introduction", "Methods", "Experiments", "Conclusion"]
            ).map((t) => "\\section{" + t + "}")),
        "\\end{document}",
        "",
      ].join("\n"),
    );
  const files = {
    [meta + "outline.json"]: json({
      questions: [],
      claims: [],
      evidence: [],
      contributions: [],
      gaps: [],
      nodes: [],
    }),
    "main.tex": main(false),
    "zh/main.tex": main(true),
    "references.bib": Buffer.alloc(0),
    "FONTS.md": Buffer.from(
      "使用 XeLaTeX 或 Tectonic。中文稿依赖 xeCJK，依次检测 macOS 的 Songti SC、Windows 的 SimSun，均不可用时使用 TeX Live 的 FandolSong-Regular.otf。ICML 和 IEEE 风格仅供起草，投稿请核对会议模板。\n",
    ),
  };
  new TransactionManager(dir).commit(
    uid(),
    files,
    Object.fromEntries(Object.keys(files).map((k) => [k, null])),
  );
  return dir;
}

import fs from "node:fs";
import path from "node:path";
// Self-contained, font-free PDF for the retention model, with no Info dictionary.
function figure() {
  const dots = [];
  const y = (i) => 16 + 92 * Math.pow(0.84, i);
  const points = Array.from({ length: 19 }, (_, i) => [24 + 20 * i, y(i)]);
  for (const [x, v] of points) {
    dots.push(`${x - 2} ${v - 2} 4 4 re f`);
  }
  const stream =
    [
      "0.965 0.96 0.94 rg 0 0 408 126 re f",
      "0.82 0.82 0.79 RG 0.5 w",
      ...[16, 39, 62, 85, 108].map((v) => "24 " + v + " m 384 " + v + " l S"),
      "0.18 0.39 0.38 RG 2 w",
      ...points.map(([x, v], i) => x + " " + v + (i ? " l" : " m")),
      "S",
      "0.69 0.43 0.18 rg",
      ...dots,
    ].join("\n") + "\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 408 126] /Resources <<>> /Contents 4 0 R >>",
    "<< /Length " + stream.length + " >>\nstream\n" + stream + "endstream",
  ];
  let pdf = "%PDF-1.4\n",
    offsets = "";
  for (const [i, v] of objects.entries()) {
    offsets += String(pdf.length).padStart(10, "0") + " 00000 n \n";
    pdf += i + 1 + " 0 obj\n" + v + "\nendobj\n";
  }
  return (
    pdf +
    "xref\n0 5\n0000000000 65535 f \n" +
    offsets +
    "trailer\n<< /Root 1 0 R /Size 5 >>\nstartxref\n" +
    pdf.length +
    "\n%%EOF\n"
  );
}
export function examples(dest) {
  for (const [name, files] of Object.entries({
    "sample-paper": [
      "main.tex",
      "refs.bib",
      "sample.json",
      "sections/intro.tex",
      "sections/method.tex",
      "zh/main.tex",
      "zh/sections/intro.tex",
      "zh/sections/method.tex",
    ],
    "sample-docx": ["manuscript.docx", "manuscript.zh.docx"],
  })) {
    for (const file of files) {
      const from = path.join("examples", name, file),
        to = path.join(dest, name, file);
      if (!fs.lstatSync(from).isFile()) throw Error(from);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    }
  }
  for (const zh of [false, true]) {
    const dir = path.join(dest, "sample-paper", zh ? "zh" : "");
    fs.writeFileSync(path.join(dir, "retention.pdf"), figure());
    const main = path.join(dir, "main.tex");
    fs.writeFileSync(
      main,
      fs.readFileSync(main, "utf8").replace("{amsmath}", "{amsmath,graphicx}"),
    );
    fs.appendFileSync(
      path.join(dir, "sections/intro.tex"),
      "\n\\begin{figure}\n\\includegraphics[width=\\linewidth]{retention.pdf}\n\\caption{" +
        (zh
          ? "无新增访问时的记忆衰减示意。"
          : "Illustrative decay in the absence of new visits.") +
        "}\\label{fig:retention}\n\\end{figure}\n",
    );
  }
}

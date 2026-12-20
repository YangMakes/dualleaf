import { crc32, deflateSync } from "node:zlib";
import JSZip from "jszip";
import { xmlText } from "./docx";
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
function network() {
  const u = (n: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  };
  const chunk = (k: string, b: Buffer) => {
    const data = Buffer.concat([Buffer.from(k), b]);
    return Buffer.concat([u(b.length), data, u(crc32(data))]);
  };
  const width = 800,
    height = 160,
    stride = width * 3 + 1,
    pixels = Buffer.alloc(stride * height, 250);
  for (let y = 0; y < height; y++) pixels[y * stride] = 0;
  const dot = (x: number, y: number, d: number, color: number[]) => {
    for (let i = -d; i <= d; i++)
      for (let j = -d; j <= d; j++)
        if (i * i + j * j <= d * d)
          pixels.set(
            color,
            (Math.round(y) + j) * stride + 1 + (Math.round(x) + i) * 3,
          );
  };
  const points = Array.from({ length: 27 }, (_, i) => [
    62 + Math.floor(i / 9) * 272 + (i % 3) * 70,
    33 + Math.floor((i % 9) / 3) * 47 + 9 * Math.sin(i * 3.5),
  ]);
  for (let i = 0; i < points.length; i++) {
    const [x, y] = points[i];
    for (const [a, b] of points.slice(i + 1))
      if (Math.hypot(x - a, y - b) < 125)
        for (let k = 0; k <= 150; k++)
          dot(
            x + ((a - x) * k) / 150,
            y + ((b - y) * k) / 150,
            1,
            [181, 188, 184],
          );
  }
  points.forEach(([x, y], i) =>
    dot(
      x,
      y,
      i % 9 === 4 ? 12 : 7,
      i % 9 === 4 ? [181, 120, 56] : i > 17 ? [56, 104, 97] : [73, 91, 119],
    ),
  );
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk(
      "IHDR",
      Buffer.concat([u(width), u(height), Buffer.from([8, 2, 0, 0, 0])]),
    ),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
export async function sampleDocx(zh = false) {
  const zip = new JSZip();
  const file = (name: string, data: string | Buffer) =>
    zip.file(name, data, { createFolders: false, date: new Date(2025, 0, 1) });
  const tr = (en: string, cn: string) => (zh ? cn : en);
  const run = (v: string, style = "") =>
    "<w:r>" +
    (style ? "<w:rPr><w:" + style + "/></w:rPr>" : "") +
    '<w:t xml:space="preserve">' +
    xmlText(v) +
    "</w:t></w:r>";
  let i = 0;
  const para = (v: string, style = "") =>
    '<w:p w14:paraId="' +
    (++i).toString(16).padStart(8, "0") +
    '">' +
    (style ? '<w:pPr><w:pStyle w:val="' + style + '"/></w:pPr>' : "") +
    v +
    "</w:p>";
  const field = (k: string) =>
    '<w:r><w:fldChar w:fldCharType="' + k + '"/></w:r>';
  const rows = [
    ["Setting", "Graph", "Objective"],
    ["Baseline", "Fixed", "Prediction"],
    ["Proposed", "Adaptive", "Calibration"],
  ];
  const cn = [
    ["设置", "图结构", "目标"],
    ["基线", "固定", "预测"],
    ["拟议方法", "自适应", "校准"],
  ];
  const table =
    '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>' +
    '<w:gridCol w:w="2900"/>'.repeat(3) +
    "</w:tblGrid>" +
    (zh ? cn : rows)
      .map(
        (row, j) =>
          "<w:tr>" +
          row
            .map(
              (v) =>
                '<w:tc><w:tcPr><w:tcW w:w="2900" w:type="dxa"/></w:tcPr>' +
                para(run(v, j ? "" : "b")) +
                "</w:tc>",
            )
            .join("") +
          "</w:tr>",
      )
      .join("") +
    "</w:tbl>";
  const image = `<w:r><w:drawing><wp:inline><wp:extent cx="4800000" cy="960000"/><wp:docPr id="1" name="Graph"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="graph.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="4800000" cy="960000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
  const body = [
    para(
      run(tr("Learning from Noisy Neighborhoods", "从含噪邻域中学习")),
      "Title",
    ),
    para(run(tr("1   Introduction", "1   引言")), "Heading1"),
    para(
      run(tr("When labels are noisy, ", "当标签存在噪声时，")) +
        run(tr("local agreement", "局部一致性"), "b") +
        run(
          tr(
            " may help distinguish a rare observation from a labeling error. We ask how this signal changes with ",
            "或许有助于区分罕见观测与标注错误。我们考察这一信号如何随",
          ),
        ) +
        run(tr("neighborhood size.", "邻域规模而变化。"), "i"),
    ),
    para(
      run(
        tr(
          "We compare fixed and adaptive graphs under a shared sampling protocol.",
          "我们在相同的采样方案下比较固定图与自适应图。",
        ),
      ),
    ),
    para(
      '<w:bookmarkStart w:id="7" w:name="PriorWork"/>' +
        run(
          tr("The citation below is a field example. ", "此处为引文域示例。"),
        ) +
        '<w:bookmarkEnd w:id="7"/>' +
        field("begin") +
        "<w:r><w:instrText> ADDIN ZOTERO_ITEM CSL_CITATION {} </w:instrText></w:r>" +
        field("separate") +
        run("[1]") +
        field("end"),
    ),
    para(run(tr("2   Study design", "2   研究设计")), "Heading1"),
    para(image),
    table,
    para(
      '<w:commentRangeStart w:id="0"/>' +
        run(
          tr(
            "The evaluation protocol will be specified before data collection.",
            "评估方案将在收集数据之前确定。",
          ),
        ) +
        '<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r>',
    ),
    para(
      run(
        tr(
          "We define a neighborhood as the set of adjacent nodes.",
          "我们将邻域定义为相邻节点的集合。",
        ),
      ),
    ),
  ].join("");
  file(
    "word/document.xml",
    `<w:document xmlns:w="${w}" xmlns:r="${r}" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:body></w:document>`,
  );
  file("word/media/graph.png", network());
  file(
    "word/styles.xml",
    `<w:styles xmlns:w="${w}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>${["Title", "Heading1"].map((name, i) => `<w:style w:type="paragraph" w:styleId="${name}"><w:name w:val="${i ? "heading 1" : name}"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="${i ? 28 : 38}"/></w:rPr></w:style>`).join("")}</w:styles>`,
  );
  file(
    "word/comments.xml",
    `<w:comments xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:w="${w}"><w:comment w:id="0" w:author="">${para(run(tr("Specify the split before training.", "请说明训练前的数据划分。")))}</w:comment></w:comments>`,
  );
  file("word/settings.xml", `<w:settings xmlns:w="${w}"/>`);
  file(
    "docProps/core.xml",
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator/><cp:lastModifiedBy/></cp:coreProperties>',
  );
  const rels = (pairs: string[][]) =>
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    pairs
      .map(
        ([type, target], i) =>
          `<Relationship Id="rId${i + 1}" Type="${type.includes("/") ? type : r + "/" + type}" Target="${target}"/>`,
      )
      .join("") +
    "</Relationships>";
  file(
    "_rels/.rels",
    rels([
      ["officeDocument", "word/document.xml"],
      [
        "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
        "docProps/core.xml",
      ],
    ]),
  );
  file(
    "word/_rels/document.xml.rels",
    rels([
      ["styles", "styles.xml"],
      ["image", "media/graph.png"],
      ["comments", "comments.xml"],
      ["settings", "settings.xml"],
    ]),
  );
  file(
    "[Content_Types].xml",
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>${["document", "styles", "comments", "settings"].map((k) => `<Override PartName="/word/${k}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${k === "document" ? "document.main" : k}+xml"/>`).join("")}</Types>`,
  );
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}

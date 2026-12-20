import { FixtureProvider } from "./fixture-provider";
import { it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { randomBytes } from "node:crypto";
import { Project } from "../apps/server/src/project";
import { AgentRunner, decide } from "../apps/server/src/runner";
import { rounds } from "../apps/server/src/rebuttal";
import { reviewTranslations } from "../apps/server/src/translation";
import { docx } from "../apps/server/src/docx";
import {
  openPackage,
  unzip,
  pack,
  verifyPackage,
} from "../apps/server/src/opc";
import { uid, sha, safe, read } from "../apps/server/src/security";
import { documents, role } from "../apps/server/src/files";
import type { Block } from "@paper/shared";
const roots: string[] = [];
const name = "manuscript.docx",
  original = fs.readFileSync("examples/sample-docx/" + name),
  zh = fs.readFileSync("examples/sample-docx/manuscript.zh.docx");
function root(bytes = original) {
  const dir = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "word-test-")),
  );
  roots.push(dir);
  fs.writeFileSync(safe(dir, name), bytes);
  return dir;
}
afterEach(() => {
  for (const r of roots.splice(0))
    fs.rmSync(r, { recursive: true, force: true });
});
const req = (p: Project) => ({
  expectedRevision: p.state.revision,
  idempotencyKey: uid(),
});
const cmd = (p: Project, k: string, body: object = {}) =>
  p.command(k, { ...req(p), ...body });
const edit = (p: Project, b: Block, text: string, span = 0) =>
  cmd(p, "blocks/" + b.blockId + "/edit", {
    expectedSourceHash: b.hash,
    span,
    text,
  });
const bytes = (p: Project) => read(p.root, name)!;
function modify(
  fn: (v: string) => string,
  key = "word/document.xml",
  data = original,
) {
  const parts = unzip(data);
  parts.set(key, Buffer.from(fn(parts.get(key)!.toString())));
  return pack(parts);
}
const parse = (b: Buffer) => docx.parse(b, name, "en", "1").blocks;
it("T67 F0 zero edits preserve all package bytes and roles", async () => {
  const p = new Project(root());
  await cmd(p, "rescan");
  expect(sha(bytes(p))).toBe(sha(original));
  expect(
    [
      name,
      "main.tex",
      "refs.bib",
      "main.pdf",
      "exports/a.tex",
      ".paper-workbench/x.json",
    ].map(role),
  ).toEqual([
    "ManuscriptSource",
    "ManuscriptSource",
    "ReferenceSource",
    "GeneratedArtifact",
    "ExportArtifact",
    "ProjectMetadata",
  ]);
});
it("T68 F2 only one w:t inner range differs", async () => {
  const p = new Project(root()),
    b = p.state.blocks[2];
  if (b.format !== "docx") throw Error();
  const t = b.runSpans[1],
    raw = openPackage(original).raw;
  await edit(p, b, "A & B <C>", 1);
  expect(openPackage(bytes(p)).raw).toBe(
    raw.slice(0, t.start) + "A &amp; B &lt;C&gt;" + raw.slice(t.end),
  );
});
it("T69 F1 unrelated parts identical including relationships and binary media", async () => {
  const p = new Project(root());
  await edit(p, p.state.blocks[3], "Changed");
  for (const [k, v] of unzip(original))
    if (k !== "word/document.xml")
      expect(unzip(bytes(p)).get(k)?.equals(v)).toBe(true);
});
it("T70 xml:space and UTF-16 entities, emoji, combining boundaries", async () => {
  const p = new Project(
    root(modify((v) => v.replaceAll(' xml:space="preserve"', ""))),
  );
  await edit(p, p.state.blocks[2], " 研究 🧑‍🔬 é & < > ", 1);
  expect(openPackage(bytes(p)).raw).toContain(
    'xml:space="preserve"> 研究 🧑‍🔬 é &amp; &lt; &gt; ',
  );
  await expect(edit(p, p.state.blocks[2], "\u0301x", 1)).rejects.toThrow();
  const q = new Project(
    root(
      modify((v) =>
        v.replaceAll('xml:space="preserve"', "xml:space = 'default'"),
      ),
    ),
  );
  await edit(q, q.state.blocks[2], " 保留 ", 1);
  expect(openPackage(bytes(q)).raw).toContain("xml:space = 'preserve'> 保留 ");
});
it("T71 multiple styled runs retain order and formatting", async () => {
  const p = new Project(root());
  await edit(p, p.state.blocks[2], "revised", 1);
  const b = new Project(p.root).state.blocks[2];
  expect(b.nodes.map((n) => n.style)).toEqual([
    undefined,
    "textbf",
    undefined,
    "emph",
  ]);
  expect(b.nodes[1].raw).toBe("revised");
});
it("T72 nested Zotero / TOC fields span paragraphs and runs", () => {
  const field = (v: string) =>
    '<w:r><w:fldChar w:fldCharType="' + v + '"/></w:r>';
  const b = parse(
    modify((v) =>
      v
        .replace(
          "<w:body>",
          "<w:body><w:p>" +
            field("begin") +
            field("separate") +
            field("begin") +
            "</w:p>",
        )
        .replace("When labels", "When labels")
        .replace(
          "<w:bookmarkStart",
          field("end") + field("end") + "<w:bookmarkStart",
        ),
    ),
  );
  expect(b.find((x) => x.type === "title")?.readonly).toBe(true);
  expect(b.find((x) => x.raw.startsWith("When"))?.readonly).toBe(true);
  expect(b.at(-1)?.readonly).toBe(false);
});
it("T73 math, links, bookmarks, table and comments protected", () => {
  const b = parse(
    modify((v) =>
      v.replace(
        "<w:body>",
        '<w:body><w:p><m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>x</m:t></m:r></m:oMath></w:p><w:p><w:hyperlink><w:r><w:t>Link</w:t></w:r></w:hyperlink></w:p>',
      ),
    ),
  );
  expect(b.flatMap((x) => x.protectionFlags)).toEqual(
    expect.arrayContaining(["OMML 公式", "超链接", "书签", "表格", "原生批注"]),
  );
  expect(b.find((x) => x.table)?.table?.rows).toHaveLength(3);
  expect(b.flatMap((x) => x.nativeComments ?? [])).toContain(
    "Specify the split before training.",
  );
});
it("T74 revisions or restrictions allow private annotation only", async () => {
  for (const setting of ["trackRevisions", "documentProtection"]) {
    const p = new Project(
      root(
        modify(
          (v) => v.replace("/>", "><w:" + setting + "/></w:settings>"),
          "word/settings.xml",
        ),
      ),
    );
    expect(p.state.blocks.every((b) => b.readonly)).toBe(true);
    await expect(edit(p, p.state.blocks[0], "No")).rejects.toThrow();
    await cmd(p, "annotations", {
      blockId: p.state.blocks[0].blockId,
      body: "Review only",
    });
    expect(p.state.notes.length).toBe(1);
  }
  expect(
    parse(modify((v) => v.replace("<w:body>", "<w:body><w:ins/>"))).every(
      (b) => b.readonly,
    ),
  ).toBe(true);
});
it("T75 encrypted, signatures, macros and ActiveX rejected", () => {
  for (const k of [
    "_xmlsignatures/sig1.xml",
    "word/vbaProject.bin",
    "word/activeX/control.xml",
  ]) {
    const parts = unzip(original);
    parts.set(k, Buffer.from("<x/>"));
    expect(() => parse(pack(parts))).toThrow();
  }
  const encrypted = Buffer.from(original);
  encrypted[6] |= 1;
  expect(() => parse(encrypted)).toThrow();
});
it("T76 raw ZIP traversal, duplicate entries, count and false inflated size", () => {
  for (const bad of ["../x", "/abc", "a:bc", "C:/x"]) {
    const p = unzip(original);
    p.set(bad, Buffer.from("x"));
    expect(() => pack(p)).toThrow();
  }
  const p = unzip(original);
  p.set("WORD/DOCUMENT.XML", Buffer.from("x"));
  expect(() => pack(p)).toThrow();
  const dup = Buffer.from(original);
  dup.writeUInt16LE(5000, dup.length - 12);
  expect(() => unzip(dup)).toThrow();
  const forged = Buffer.from(original);
  forged.writeUInt32LE(1, 22);
  forged.writeUInt32LE(1, forged.indexOf(Buffer.from("504b0102", "hex")) + 24);
  expect(() => unzip(forged)).toThrow();
  // A tiny central-directory size cannot defeat the real inflater cap.
  const local = Buffer.alloc(35),
    central = Buffer.alloc(51),
    end = Buffer.alloc(22);
  const zip = deflateRawSync(Buffer.alloc(13 * 1024 * 1024));
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(zip.length, 18);
  local.writeUInt32LE(1, 22);
  local.writeUInt16LE(5, 26);
  local.write("a.xml", 30);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(zip.length, 20);
  central.writeUInt32LE(1, 24);
  central.writeUInt16LE(5, 28);
  central.write("a.xml", 46);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(local.length + zip.length, 16);
  expect(() => unzip(Buffer.concat([local, zip, central, end]))).toThrow(
    /larger|limit|size/i,
  );
});
it("T77 DTD, external template and remote images rejected", () => {
  expect(() =>
    parse(
      modify(
        (v) => '<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]>' + v,
      ),
    ),
  ).toThrow();
  for (const key of ["_rels/.rels", "word/_rels/document.xml.rels"])
    expect(() =>
      parse(
        modify(
          (v) =>
            v.replace(
              'Target="',
              'TargetMode="External" Target="https://example.invalid/',
            ),
          key,
        ),
      ),
    ).toThrow();
});
it("T78 Office lock and external non-text part race halt editing", async () => {
  const p = new Project(root()),
    b = p.state.blocks[2];
  const lock = safe(p.root, "~$" + name);
  fs.writeFileSync(lock, "");
  await expect(edit(p, b, "No")).rejects.toThrow("占用");
  fs.unlinkSync(lock);
  const next = modify((v) => v + " ", "word/styles.xml");
  fs.writeFileSync(safe(p.root, name), next);
  await expect(edit(p, b, "No")).rejects.toThrow();
  expect(bytes(p).equals(next)).toBe(true);
});
it("T79 interruption after DOCX replacement can finish or roll back", async () => {
  for (const action of ["finish", "rollback"]) {
    const p = new Project(root());
    p.tx.faultAfter = 1;
    await expect(edit(p, p.state.blocks[3], "Edited")).rejects.toThrow("断电");
    const q = new Project(p.root);
    await cmd(q, "recovery/resolve", { action });
    expect(bytes(q).equals(original)).toBe(action === "rollback");
    expect(new Project(p.root).state.blocks[3].raw === "Edited").toBe(
      action === "finish",
    );
  }
});
async function run(p: Project, task: object) {
  const runner = new AgentRunner(p, new FixtureProvider());
  const state = await runner.start({ ...req(p), provider: "fixture", ...task });
  const id = state.runs.at(-1)!.runId;
  await expect
    .poll(() => p.state.runs.find((x) => x.runId === id)?.status, {
      timeout: 6000,
    })
    .toBe("succeeded");
}
it("T80 EN and ZH cold start, translation review and both package guards", async () => {
  for (const data of [original, zh]) {
    const p = new Project(root(data)),
      lang = data === zh ? "zh" : "en",
      target = lang === "zh" ? "en" : "zh";
    expect(p.state.entries?.[lang]).toBe(name);
    await cmd(p, "mirror");
    await expect(cmd(p, "mirror")).rejects.toThrow();
    const b = p.state.blocks.find(
      (b) => b.lang === target && b.nodes.length === 4,
    )!;
    await run(p, { role: "translator", blocks: [b.blockId] });
    const q = p.state.changesets[0].proposals[0],
      t = q.translation!;
    const accept = () =>
      reviewTranslations(p, {
        ...req(p),
        single: true,
        items: [{ id: q.proposalId, version: t.version }],
        section: t.lock.section,
        decision: "accepted",
      });
    if (data === zh) {
      fs.writeFileSync(
        safe(p.root, name),
        modify((v) => v + " ", "word/styles.xml", data),
      );
      await expect(accept()).rejects.toThrow();
    } else {
      await accept();
      expect(p.state.blocks.find((x) => x.blockId === b.blockId)?.raw).toBe(
        q.sourcePatch,
      );
      expect(bytes(p).equals(original)).toBe(true);
    }
  }
  const dir = root(zh),
    source = "manuscript.zh.docx";
  fs.renameSync(safe(dir, name), safe(dir, source));
  const p = new Project(dir, false, false, source);
  await cmd(p, "mirror");
  const g = p.state.groups.find(
    (g) =>
      g.translationState === "seeded" &&
      g.enBlockIds.includes(
        p.state.blocks.find((x) => x.lang === "en" && x.nodes.length === 4)!
          .blockId,
      ),
  )!;
  await new AgentRunner(p, new FixtureProvider()).job({
    ...req(p),
    source: "zh",
    provider: "fixture",
    scope: "section",
    group: g.groupId,
  });
  await expect
    .poll(() => p.state.jobs?.[0].status, { timeout: 6000 })
    .toBe("done");
  const q = p.state.changesets
      .flatMap((c) => c.proposals)
      .find((x) => x.blockId === g.enBlockIds[0])!,
    t = q.translation!;
  await reviewTranslations(p, {
    ...req(p),
    single: true,
    items: [{ id: q.proposalId, version: t.version }],
    section: t.lock.section,
    decision: "accepted",
  });
  expect(
    new Project(dir, false, false, source).state.blocks.find(
      (x) => x.blockId === q.blockId,
    )?.raw,
  ).toBe(q.sourcePatch);
  expect(read(dir, source)?.equals(zh)).toBe(true);
}, 20000);
it("T81 two documents in one directory use separate persisted identities", async () => {
  const dir = root();
  fs.writeFileSync(safe(dir, "supplement.docx"), original);
  expect(documents(dir)).toEqual([name, "supplement.docx"]);
  const p = new Project(dir, false, false, name),
    q = new Project(dir, false, false, "supplement.docx");
  await cmd(p, "annotations", {
    blockId: p.state.blocks[2].blockId,
    body: "private",
  });
  await imported(p);
  expect(q.state.documentId).not.toBe(p.state.documentId);
  expect(new Project(dir, false, false, name).state.documentId).toBe(
    p.state.documentId,
  );
  expect(q.state.groups[0].groupId).not.toBe(p.state.groups[0].groupId);
  expect(q.state.notes).toEqual([]);
  expect(q.state.rebuttal).toBeUndefined();
});
it("T82 independent JSZip open of compatibility fixture (Word checked separately)", async () => {
  const p = new Project(root());
  await edit(p, p.state.blocks[2], "Test & <🎯>", 1);
  await verifyPackage(bytes(p));
});
it("T83 bounded binary history without losing a live baseline", async () => {
  const parts = unzip(original);
  parts.set(
    "word/media/graph.png",
    Buffer.concat([
      parts.get("word/media/graph.png")!,
      randomBytes(1024 * 1024),
    ]),
  );
  const dir = root(pack(parts));
  fs.writeFileSync(safe(dir, "manuscript.zh.docx"), zh);
  const p = new Project(dir);
  const g = p.state.groups[3];
  await cmd(p, "alignment/confirm-sync", {
    groups: [g.groupId],
    mode: "confirm",
  });
  for (let i = 0; i < 6; i++)
    await edit(
      p,
      p.state.blocks.find((b) => b.blockId === g.enBlockIds[0])!,
      "Revision " + i,
    );
  expect(
    fs
      .readdirSync(safe(p.root, p.tx.base + "objects"))
      .filter((k) => k.length === 64).length,
  ).toBeLessThanOrEqual(5);
  expect(new Project(p.root).state.groups[3].syncBaseline).toBeTruthy();
}, 30000);
it("T84 author retained during editing and removed from export", async () => {
  const p = new Project(
    root(
      modify(
        (v) =>
          v
            .replace('w:author=""', 'w:author="Private"')
            .replace("Specify the split", 'Example author="literal"'),
        "word/comments.xml",
        modify(
          (v) => v.replace("<dc:creator/>", "<dc:creator>Private</dc:creator>"),
          "docProps/core.xml",
        ),
      ),
    ),
  );
  await edit(p, p.state.blocks[2], "Changed", 1);
  expect(unzip(bytes(p)).get("docProps/core.xml")!.toString()).toContain(
    "Private",
  );
  await cmd(p, "word/anonymous", { lang: "en" });
  expect(
    unzip(read(p.root, p.state.lastExport!)!)
      .get("docProps/core.xml")!
      .toString(),
  ).not.toContain("Private");
  const comments = unzip(read(p.root, p.state.lastExport!)!)
    .get("word/comments.xml")!
    .toString();
  expect(comments).not.toContain("Private");
  expect(comments).toContain('Example author="literal"');
});
async function imported(
  p: Project,
  reviewer = "A",
  round = "1",
  originalQuote = "First? Second?",
) {
  await cmd(p, "rebuttal/import", {
    reviewer,
    round,
    submission: "Paper",
    source: "Review file",
    originalQuote,
  });
  return rounds(p.state).at(-1)!;
}
const item = (p: Project) => rounds(p.state)[0].letter.items[0];
it("T85 immutable review sources preserved across rounds and reviewers", async () => {
  const p = new Project(root());
  await imported(p);
  await imported(p, "B");
  await imported(p, "AC", "2");
  const [a, b] = rounds(new Project(p.root).state);
  expect(a.reviewers.map((x) => x.name)).toEqual(["A", "B"]);
  expect(b.reviewers[0].originalQuote).toBe("First? Second?");
  await expect(
    cmd(p, "rebuttal/import", { originalQuote: "replace" }),
  ).rejects.toThrow();
  fs.writeFileSync(
    safe(p.root, p.tx.base + "snapshots/" + b.reviewers[0].id + ".json"),
    "changed",
  );
  expect(() => new Project(p.root)).toThrow("审稿来源");
});
it("T86 readonly split, merge and explanation only", async () => {
  const p = new Project(root()),
    r = await imported(p),
    k = r.reviewers[0].id;
  await run(p, { role: "reviewer", blocks: [k], decompose: k });
  const items = rounds(p.state)[0].letter.items;
  expect(items.length).toBe(2);
  expect(p.state.changesets).toEqual([]);
  await cmd(p, "rebuttal/arrange", {
    round: r.id,
    items: items.map((x) => x.id),
    issues: ["combined"],
  });
  expect(item(p).originalQuote).toBe("First? Second?");
  await cmd(p, "rebuttal/plan", {
    item: item(p).id,
    plan: "Explain",
    intent: "explain",
    confirm: true,
  });
  await expect(
    cmd(p, "rebuttal/dispatch", { item: item(p).id }),
  ).rejects.toThrow();
});
it("T87 unapproved plan cannot enqueue Writer annotations", async () => {
  const p = new Project(root());
  await imported(p);
  await expect(
    cmd(p, "rebuttal/dispatch", { item: item(p).id }),
  ).rejects.toThrow();
  expect(p.state.notes).toEqual([]);
});
const exportResponse = (
  p: Project,
  final = true,
  format = "md",
  overwriteHash?: string,
) =>
  cmd(p, "rebuttal/export", {
    round: rounds(p.state)[0].id,
    final,
    format,
    overwriteHash,
  });
it("T88 quote and response injection escaped in Markdown and LaTeX", async () => {
  const p = new Project(root());
  await imported(
    p,
    "A",
    "1",
    "<script>alert(1)</script>\n[x](javascript:a) \\input{evil} ^^41 %",
  );
  for (const format of ["md", "tex"]) {
    await exportResponse(p, false, format);
    const v = read(p.root, p.state.lastExport!)!.toString();
    expect(v).not.toMatch(/<script>|\\input|javascript:|\^\^41/);
    expect(v).toContain("TODO");
  }
});
async function linked(accept: boolean) {
  const p = new Project(root());
  await imported(p);
  const id = item(p).id,
    blockId = p.state.blocks[3].blockId,
    eid = uid();
  await cmd(p, "outline", {
    outline: {
      questions: [],
      claims: [],
      gaps: [],
      nodes: [],
      contributions: [],
      evidence: [
        { id: eid, text: "Protocol checked", confirmed: true, kind: "fact" },
      ],
    },
  });
  await cmd(p, "rebuttal/plan", {
    item: id,
    intent: "edit",
    blockId,
    plan: "clarify",
    confirm: true,
  });
  await cmd(p, "rebuttal/dispatch", { item: id });
  await run(p, { role: "writer", blocks: [blockId], queue: true });
  const c = p.state.changesets[0];
  await decide(p, c.runId, c.proposals[0].proposalId, {
    ...req(p),
    decision: accept ? "accepted" : "rejected",
  });
  await cmd(p, "rebuttal/reply", {
    item: id,
    reply: "We revised the protocol.",
    confirm: true,
    evidence: [eid],
  });
  return p;
}
it("T89 rejected changes cannot support claims of revision", async () => {
  const p = await linked(false);
  expect(item(p).status).toBe("待核验");
  await expect(exportResponse(p)).rejects.toThrow();
});
it("T90 applied revision and evidence binding invalidated by later edits", async () => {
  const p = await linked(true);
  expect(item(p).appliedRevisionIds.length).toBe(1);
  await exportResponse(p);
  await edit(p, p.state.blocks[3], "A later change");
  expect(item(p).status).toBe("待核验");
  await expect(exportResponse(p, true, "tex")).rejects.toThrow();
});
it("T91 fabricated pages or experimental claims cannot be verified", async () => {
  const p = await linked(true);
  for (const reply of ["See page 5", "已补充实验，提升 10%"]) {
    await cmd(p, "rebuttal/reply", {
      item: item(p).id,
      reply,
      evidence: item(p).evidence,
      confirm: true,
    });
    expect(item(p).status).toBe("待核验");
    await expect(exportResponse(p)).rejects.toThrow();
  }
});
it("T92 repeated export requires exact overwrite hash and refuses external changes", async () => {
  const p = new Project(root());
  await imported(p);
  await exportResponse(p, false);
  const file = p.state.lastExport!,
    hash = sha(read(p.root, file)!);
  await expect(exportResponse(p, false)).rejects.toThrow();
  await exportResponse(p, false, "md", hash);
  fs.writeFileSync(safe(p.root, file), "external");
  await expect(exportResponse(p, false, "md", hash)).rejects.toThrow();
  expect(read(p.root, file)!.toString()).toBe("external");
});

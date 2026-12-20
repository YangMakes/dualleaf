import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { Project } from "../apps/server/src/project";
import { BuildRunner } from "../apps/server/src/build";
import { sha } from "../apps/server/src/security";
const real = fs.realpathSync.native(process.env.PAPER_ROOT!);
function hashes() {
  return fs
    .readdirSync(real, { recursive: true, encoding: "utf8" })
    .sort()
    .flatMap((k) => {
      const file = path.join(real, k);
      return fs.lstatSync(file).isFile()
        ? [k + " " + sha(fs.readFileSync(file))]
        : [];
    });
}
const before = hashes();
const dir = fs.realpathSync.native(
  fs.mkdtempSync(path.join(os.tmpdir(), "paper-copy-")),
);
try {
  fs.cpSync(real, dir, {
    recursive: true,
    filter: (x) =>
      !x.includes(".paper-workbench") && !fs.lstatSync(x).isSymbolicLink(),
  });
  const project = new Project(dir),
    runner = new BuildRunner(project);
  for (const lang of ["en", "zh"] as const) {
    const view = await runner.run(lang);
    assert.equal(view.status, "当前版本");
    assert(view.assetId);
    console.log(
      lang,
      view.status,
      project.assets.get(view.assetId).bytes.length,
      "PDF bytes",
      view.diagnostics.map((d) => d.message),
    );
  }
  const target = path.join(dir, "latex/main.tex");
  fs.writeFileSync(
    target,
    "\\documentclass{article}\n\\begin{document}\nText here.\n\\end{document}",
  );
  const result = await runner.run("en");
  console.log("minimal", result.status);
  assert.equal(result.status, "当前版本");
  fs.writeFileSync(
    target,
    "\\documentclass{article}\n\\begin{document}\nText \\brokenCommand.\n\\end{document}",
  );
  const failure = await runner.run("en");
  console.log(
    "broken",
    failure.status,
    failure.diagnostics[0].line,
    failure.diagnostics[0].message,
  );
  assert.equal(failure.status, "编译失败");
  assert.equal(failure.assetId, result.assetId);
  console.log("previous successful PDF retained");
  assert.equal(failure.diagnostics[0].line, 3);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
  assert.deepEqual(hashes(), before);
  console.log("unchanged", before.length);
}

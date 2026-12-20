import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPaper } from "../apps/server/src/create";
import { Project } from "../apps/server/src/project";
import { BuildRunner } from "../apps/server/src/build";
const parent = fs.realpathSync.native(
  fs.mkdtempSync(path.join(os.tmpdir(), "templates-")),
);
try {
  for (const template of ["general", "icml", "ieee", "blank"] as const) {
    const p = new Project(
      createPaper(parent, { parent, name: template, template }),
    );
    const runner = new BuildRunner(p);
    for (const lang of ["en", "zh"] as const) {
      const v = await runner.run(lang);
      console.log(template, lang, v.status, v.diagnostics, v.missing);
      if (v.status !== "当前版本") process.exitCode = 1;
    }
  }
} finally {
  fs.rmSync(parent, { recursive: true, force: true });
}

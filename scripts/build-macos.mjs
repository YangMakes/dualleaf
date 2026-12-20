import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { build } from "esbuild";
import { examples } from "./desktop-sample.mjs";
import { builtinModules } from "node:module";
if (process.platform !== "darwin" || process.arch !== "arm64")
  throw Error("需要 Apple Silicon macOS");
const run = (file, ...args) =>
  execFileSync("/usr/bin/" + file, args, { stdio: "inherit" });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "paper-package-"));
const output = path.resolve("dist/mac");
const app = path.join(tmp, "install/DualLeaf.app");
const contents = app + "/Contents",
  res = contents + "/Resources";
const src = "apps/desktop-macos/";
const dmg = "DualLeaf-arm64.dmg";
try {
  fs.mkdirSync(contents + "/MacOS", { recursive: true });
  fs.cpSync("apps/web/dist", res + "/web", { recursive: true });
  fs.copyFileSync(src + "Info.plist", contents + "/Info.plist");
  examples(res + "/examples");
  const result = await build({
    entryPoints: ["apps/server/src/desktop-main.ts"],
    outfile: res + "/server/main.mjs",
    platform: "node",
    target: "node24",
    format: "esm",
    minify: true,
    bundle: true,
    metafile: true,
    alias: { "@paper/shared": path.resolve("packages/shared/src/index.ts") },
    define: {
      "process.env.WS_NO_BUFFER_UTIL": "true",
      "process.env.WS_NO_UTF_8_VALIDATE": "true",
    },
    banner: {
      js: 'import {createRequire as __requireFrom} from "node:module";const require=__requireFrom(import.meta.url);',
    },
    plugins: [
      {
        name: "production",
        setup(ctx) {
          ctx.onResolve({ filter: /^vite$/ }, () => ({
            path: "disabled",
            namespace: "disabled",
          }));
          ctx.onLoad({ filter: /.*/, namespace: "disabled" }, () => ({
            contents: 'export function build(){throw Error("production")}',
          }));
        },
      },
    ],
  });
  for (const name in result.metafile.inputs)
    if (
      /node_modules\/(vite|vitest|typescript|playwright[^/]*|esbuild)\//.test(
        name,
      )
    )
      throw Error(name);
  for (const output of Object.values(result.metafile.outputs))
    for (const i of output.imports)
      if (
        !builtinModules.includes(i.path.replace(/^node:/, "")) &&
        !i.path.startsWith("node:")
      )
        throw Error("未打包 " + i.path);
  fs.mkdirSync(tmp + "/icon.iconset");
  run("swift", "scripts/icon.swift", tmp + "/icon.iconset");
  run(
    "iconutil",
    "-c",
    "icns",
    tmp + "/icon.iconset",
    "-o",
    res + "/DualLeaf.icns",
  );
  run(
    "swiftc",
    "-Osize",
    "-target",
    "arm64-apple-macosx14.0",
    ...["main.swift", "Runtime.swift", "Bridge.swift"].map((k) => src + k),
    "-o",
    contents + "/MacOS/DualLeaf",
  );
  run("codesign", "--force", "--sign", "-", "--timestamp=none", app);
  run("codesign", "--verify", "--deep", "--strict", app);
  const files = fs.readdirSync(app, { recursive: true, encoding: "utf8" });
  let bytes = 0;
  for (const k of files) {
    const stat = fs.lstatSync(path.join(app, k));
    if (
      stat.isSymbolicLink() ||
      /(^|\/)(\.paper-workbench|node_modules|\.DS_Store)(\/|$)/.test(k)
    )
      throw Error(k);
    if (stat.isFile()) bytes += stat.size;
  }
  if (bytes > 15000000) throw Error("app exceeds 15 MB");
  fs.symlinkSync("/Applications", tmp + "/install/Applications");
  run(
    "hdiutil",
    "create",
    "-fs",
    "HFS+",
    "-volname",
    "DualLeaf",
    "-format",
    "UDZO",
    "-imagekey",
    "zlib-level=9",
    "-srcfolder",
    tmp + "/install",
    tmp + "/" + dmg,
  );
  run("hdiutil", "verify", tmp + "/" + dmg);
  fs.mkdirSync(output, { recursive: true });
  for (const from of [app, tmp + "/" + dmg]) {
    const to = path.join(output, path.basename(from));
    fs.rmSync(to, { recursive: true, force: true });
    fs.renameSync(from, to);
  }
  console.log(
    "DualLeaf.app",
    bytes,
    "bytes;",
    dmg,
    fs.statSync(output + "/" + dmg).size,
    "bytes",
  );
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

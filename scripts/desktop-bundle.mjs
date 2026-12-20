import path from "node:path";
import { build } from "esbuild";
import { builtinModules } from "node:module";

export async function bundleServer(res) {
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
}

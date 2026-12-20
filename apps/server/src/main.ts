import { setupKey } from "./key";
import { serve } from "./http";
if (process.argv.includes("--desktop"))
  throw Error("桌面模式必须使用独立打包入口");
const server = await serve(
  Number(process.env.PORT || 4173),
  process.env.PAPER_ROOT,
  process.argv.includes("--dev"),
);
console.log("DualLeaf · http://127.0.0.1:" + server.port);

if (process.argv.includes("--key") || process.argv.includes("--clear-key"))
  await setupKey(server.settings, process.argv.includes("--clear-key"));

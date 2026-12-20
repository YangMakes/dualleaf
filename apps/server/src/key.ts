import { AgentCatalog } from "./catalog";
import { Settings } from "./direct";
import { check } from "./security";
export async function setupKey(settings: Settings, clear = false) {
  const id = process.argv
    .find((x) => x.startsWith("--connection="))
    ?.split("=")[1];
  const catalog = new AgentCatalog(settings);
  const row = id ? catalog.get(id) : undefined;
  const item =
    row?.spec.family === "api"
      ? {
          config: row.spec.config,
          credentialRef: catalog.connection(row).credentialRef!,
        }
      : id
        ? undefined
        : settings.read();
  check(item, "请先在角色设置中确认连接");
  console.log(item.config.endpoint, item.config.model);
  if (clear) return settings.vault.clear(item.credentialRef);
  check(process.stdin.isTTY, "请在交互终端录入");
  process.stdout.write("输入 API Key（隐藏），回车确认，Ctrl+C 取消 ");
  const key = await new Promise<string>((resolve, reject) => {
    let value = "";
    process.stdin.setRawMode(true);
    function receive(chunk: Buffer) {
      for (const ch of chunk.toString()) {
        if (ch === "\r" || ch === "\n" || ch === "\u0003") {
          process.stdin.off("data", receive);
          process.stdin.setRawMode(false);
          process.stdin.pause();
          if (ch === "\u0003") reject(Error("已取消"));
          else resolve(value);
          return;
        }
        value = ch === "\u007f" ? value.slice(0, -1) : value + ch;
      }
    }
    process.stdin.on("data", receive);
  });
  console.log("\n" + (await settings.vault.put(item.credentialRef, key)));
}

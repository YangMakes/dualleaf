import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { check } from "./security";
export function discover(name: string) {
  if (!/^[a-zA-Z0-9][\w-]{0,60}$/.test(name)) return;
  if (process.platform === "win32") {
    const home = os.homedir(),
      base = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    const dirs = [
      path.join(home, ".local", "bin"),
      path.join(base, "Programs", name),
      path.join(process.env.ProgramFiles ?? "C:/Program Files", name),
      path.join(home, "scoop", "apps", name, "current"),
    ];
    for (const dir of dirs)
      try {
        const real = fs.realpathSync.native(path.join(dir, name + ".exe"));
        if (
          path.dirname(real).toLowerCase() ===
            fs.realpathSync.native(dir).toLowerCase() &&
          fs.statSync(real).isFile()
        )
          return real;
      } catch {}
    return;
  }
  const roots = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.join(os.homedir(), ".local/bin"),
  ];
  for (const dir of roots) {
    const p = path.join(dir, name);
    try {
      const real = fs.realpathSync.native(p);
      const st = fs.statSync(real);
      if (
        ![
          ...roots,
          "/opt/homebrew/Cellar",
          "/opt/homebrew/Caskroom",
          "/opt/homebrew/lib/node_modules",
          "/usr/local/lib/node_modules",
        ].some((d) => real.startsWith(d + "/")) ||
        !st.isFile() ||
        !(st.mode & 0o111) ||
        st.mode & 2
      )
        continue;
      return real;
    } catch {}
  }
}
export function trusted(binary: string) {
  const bin = discover(binary);
  check(
    bin &&
      !/(?:^|[-_])(ba|z|fi|c|k|da)?sh$|python|ruby|perl|node|deno|bun|npm|yarn|curl|wget|powershell|osascript|^env$|^git$/i.test(
        binary,
      ),
    "仅允许可信目录中的独立 Agent",
  );
  const header = Buffer.alloc(4),
    fd = fs.openSync(bin, "r");
  try {
    fs.readSync(fd, header);
  } finally {
    fs.closeSync(fd);
  }
  check(
    process.platform === "win32"
      ? header.toString("ascii", 0, 2) === "MZ"
      : ["cffaedfe", "cafebabe", "cafebabf"].includes(header.toString("hex")),
    "禁止脚本和动态启动器",
  );
  return bin;
}

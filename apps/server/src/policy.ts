import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { safe, uid } from "./security";
export const mode = z.enum(["strict", "trusted"]);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const record = z.strictObject({
  key: digest,
  scope: digest,
  dir: z.string(),
  inode: z.string(),
});
const prefs = z.strictObject({ mode, grants: z.array(record).max(256) });
function inode(dir: string) {
  const st = fs.statSync(dir, { bigint: true });
  if (
    !st.isDirectory() ||
    !path.isAbsolute(dir) ||
    fs.realpathSync.native(dir) !== dir
  )
    throw Error("目录已变更");
  return [st.dev, st.ino, st.birthtimeNs].join(":");
}
export class LocalPolicy {
  constructor(
    private home: string,
    private initial: z.infer<typeof mode>,
  ) {}
  private get file() {
    return safe(this.home, ".paper-studio/security.json");
  }
  private read(): z.infer<typeof prefs> {
    if (!fs.existsSync(this.file)) return { mode: this.initial, grants: [] };
    return prefs.parse(JSON.parse(fs.readFileSync(this.file, "utf8")));
  }
  get mode() {
    return this.read().mode;
  }
  private find(predicate: (r: z.infer<typeof record>) => boolean) {
    const p = this.read();
    if (p.mode !== "trusted") return;
    const grant = p.grants.findLast(predicate);
    try {
      if (grant && grant.inode === inode(grant.dir)) return grant.dir;
    } catch {
      /* Require fresh local consent for missing or replaced directories. */
    }
  }
  has(key: string) {
    return !!this.find((g) => g.key === key);
  }
  directory(scope: string) {
    return this.find((g) => g.scope === scope);
  }
  remember(key: string, scope: string, dir: string) {
    const p = this.read();
    if (p.mode === "trusted")
      this.save({
        ...p,
        grants: [
          ...p.grants
            .filter(
              (g) => g.key !== key && (g.scope !== scope || g.dir === dir),
            )
            .slice(-255),
          { key, scope, dir, inode: inode(dir) },
        ],
      });
  }
  forget(scope: string) {
    const p = this.read();
    if (p.grants.some((g) => g.scope === scope))
      this.save({ ...p, grants: p.grants.filter((g) => g.scope !== scope) });
  }
  reset(next = this.mode) {
    this.save({ mode: mode.parse(next), grants: [] });
  }
  private save(value: z.infer<typeof prefs>) {
    const file = this.file,
      tmp = file + "." + uid();
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmp, JSON.stringify(prefs.parse(value)), {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    fs.renameSync(tmp, file);
  }
}

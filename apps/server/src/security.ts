import path from "node:path";
import fs from "node:fs";
import { randomBytes, createHash, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
export const uid = () => randomUUID() as string;
export const sha = (s: string | Buffer) =>
  createHash("sha256").update(s).digest("hex");
export function check(
  value: unknown,
  message = "校验失败",
  status = 409,
): asserts value {
  if (!value) throw Object.assign(new Error(message), { status });
}
export const posix = (s: string) => s.replaceAll("\\", "/");
export function safe(root: string, relative: string) {
  const pieces = posix(relative).split("/");
  check(
    !path.win32.isAbsolute(relative) &&
      pieces.every(
        (x) =>
          x &&
          x !== "." &&
          x !== ".." &&
          !/[:\x00-\x1f]|[. ]$/.test(x) &&
          !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(x),
      ),
    "路径越界",
    403,
  );
  let p = root;
  check(fs.realpathSync.native(root) === root, "项目路径变更", 403);
  for (const part of pieces) {
    p = path.join(p, part);
    const stat = fs.lstatSync(p, { throwIfNoEntry: false });
    if (stat)
      check(
        !stat.isSymbolicLink() &&
          fs.realpathSync.native(p) === p &&
          (stat.isDirectory() || (stat.isFile() && stat.nlink === 1)),
        "拒绝链接或路径别名",
        403,
      );
  }
  return p;
}
export const read = (root: string, key: string) => {
  const file = safe(root, key);
  return fs.existsSync(file) ? fs.readFileSync(file) : undefined;
};
export class Auth {
  private token = randomBytes(32).toString("hex");
  private tickets = new Map<string, number>();
  constructor(public port: number) {}
  guard(req: IncomingMessage, strict = false) {
    const host = "127.0.0.1:" + this.port;
    const h = req.headers;
    check(
      h.host === host &&
        ((!strict && !h.origin) || h.origin === "http://" + host) &&
        (!h["sec-fetch-site"] ||
          ["same-origin", "none"].includes(h["sec-fetch-site"])),
      "来源不可信",
      403,
    );
  }
  rotate() {
    this.token = randomBytes(32).toString("hex");
    this.tickets.clear();
  }
  bootstrap(req: IncomingMessage) {
    this.guard(req, true);
    check(req.headers["x-paper-client"] === "studio", "缺少客户端标记", 403);
    return this.token;
  }
  authorize(req: IncomingMessage) {
    this.guard(req, req.method !== "GET");
    check(req.headers.authorization === "Bearer " + this.token, "未授权", 401);
  }
  issue() {
    for (const [k, t] of this.tickets)
      if (t <= Date.now()) this.tickets.delete(k);
    const key = randomBytes(32).toString("hex");
    this.tickets.set(key, Date.now() + 15000);
    return key;
  }
  consume(req: IncomingMessage, key: string) {
    this.guard(req, true);
    const expiry = this.tickets.get(key);
    this.tickets.delete(key);
    check(expiry && expiry > Date.now(), "无效票据", 401);
  }
}

import { it, expect, beforeAll, afterAll, describe } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHmac, randomBytes } from "node:crypto";
import {
  spawn,
  execFileSync,
  type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { Grants } from "../apps/server/src/desktop";
import { sha, uid } from "../apps/server/src/security";
import { serve } from "../apps/server/src/http";
import { Project } from "../apps/server/src/project";

const mac = process.platform === "darwin" && process.arch === "arm64";
const binary = "Contents/MacOS/DualLeaf",
  resources = "Contents/Resources";
const root = path.resolve("dist/mac/DualLeaf.app");
const cleanPath = "/usr/bin:/bin:/usr/sbin:/sbin";
function files(dir: string) {
  return fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .sort()
    .filter((k) => fs.statSync(path.join(dir, k)).isFile());
}
function manifest(dir: string) {
  return files(dir).map((k) => [k, sha(fs.readFileSync(path.join(dir, k)))]);
}
const run = (file: string, ...args: string[]) =>
  execFileSync(file, args, {
    encoding: "utf8",
    timeout: 90000,
    stdio: ["ignore", "pipe", "pipe"],
  });
function absent(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
}

describe.skipIf(!mac)("macOS arm64 · packaged desktop", () => {
  let tmp: string,
    app: string,
    data: string,
    origin: string,
    fixture: string,
    pre: string[][],
    native: string;
  let child: ChildProcessWithoutNullStreams,
    seq = 0,
    diagnostics = "";
  const key = randomBytes(32);
  const pending = new Map<string, (x: unknown) => void>();
  function rpc<T>(op: string, args: object = {}) {
    const id = String(++seq);
    return new Promise<T>((resolve) => {
      pending.set(id, (v) => resolve(v as T));
      child.stdin.write(JSON.stringify({ id, op, ...args }) + "\n");
    });
  }
  const post = (route: string, body: object = {}, token = "", grant = "") =>
    fetch(origin + "/api/" + route, {
      method: "POST",
      headers: {
        Origin: origin,
        "X-Paper-Client": "studio",
        "X-Paper-Grant": grant,
        authorization: "Bearer " + token,
      },
      body: JSON.stringify(body),
    });
  async function login() {
    const grant = await rpc<string>("mint");
    const r = await post("session", {}, "", grant);
    expect(r.status).toBe(200);
    return { grant, token: (await r.json()).token as string };
  }
  const environment = () => ({
    PATH: cleanPath,
    HOME: os.homedir(),
    USER: os.userInfo().username,
    TEST_DATA: tmp + "/fixture",
  });
  beforeAll(async () => {
    if (!fs.existsSync(root)) run("pnpm", "build:mac");
    tmp = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), "paper-native-")),
    );
    app = tmp + "/DualLeaf.app";
    data = tmp + "/data";
    run("/usr/bin/ditto", root, app);
    run("/bin/chmod", "-R", "a-w", app);
    pre = manifest(app);
    const script = path.join(app, resources, "server/main.mjs");
    child = spawn(process.execPath, [script, "--desktop"], {
      cwd: "/",
      env: {
        ...environment(),
        PAPER_DATA_DIR: data,
        PAPER_CACHE_DIR: tmp + "/cache",
      },
    });
    child.stderr.on("data", (b) => (diagnostics += b));
    createInterface({ input: child.stdout }).on("line", (line) => {
      const { id, value } = JSON.parse(line);
      pending.get(id)?.(value);
      pending.delete(id);
    });
    const { port, proof } = await rpc<{ port: number; proof: string }>(
      "start",
      { key: key.toString("hex") },
    );
    expect(proof).toBe(
      createHmac("sha256", key)
        .update("ready:" + port)
        .digest("hex"),
    );
    origin = "http://127.0.0.1:" + port;
    // Exercise the signed app's identical production resources with native-only
    // lifecycle assertions compiled into a separate temporary test executable.
    const dir = tmp + "/Inspection.app";
    fixture = dir + "/" + binary;
    run("/usr/bin/ditto", root, dir);
    run(
      "/usr/bin/plutil",
      "-replace",
      "CFBundleIdentifier",
      "-string",
      "local.paperstudio.test" + Date.now(),
      dir + "/Contents/Info.plist",
    );
    run(
      "/usr/bin/swiftc",
      "-D",
      "ACCEPTANCE",
      ...["main", "Bridge", "Runtime"].map(
        (k) => "apps/desktop-macos/" + k + ".swift",
      ),
      "tests/Desktop.swift",
      "-o",
      fixture,
    );
    run("/usr/bin/codesign", "-fs", "-", dir);
    fs.mkdirSync(tmp + "/fixture");
    fs.writeFileSync(
      tmp + "/fixture/node",
      "#!/bin/sh\ntouch " + tmp + "/executed\n",
      { mode: 0o755 },
    );
    native = execFileSync(fixture, [], {
      env: environment(),
      cwd: "/",
      timeout: 35000,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (process.env.M4_EVIDENCE === "1") {
      fs.copyFileSync(
        tmp + "/fixture/window.png",
        "docs/evidence/m4-macos-app.png",
      );
      fs.writeFileSync(
        "docs/evidence/m4-webview.txt",
        native
          .split("\n")
          .filter((x) => x.startsWith("T"))
          .join("\n") + "\n",
      );
    }
  }, 150000);
  afterAll(async () => {
    if (child && child.exitCode === null && !child.signalCode) {
      const exit = once(child, "exit");
      child.stdin.end();
      await exit;
    }
    if (tmp) {
      if (fs.existsSync(app)) run("/bin/chmod", "-R", "u+w", app);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }, 12000);
  it("T93 local caller with matching Host and Origin cannot bootstrap", async () => {
    expect((await post("session")).status).toBe(403);
    expect((await post("session", {}, "", uid())).status).toBe(403);
    expect((await fetch(origin)).status).toBe(403);
    const nonce = uid(),
      r = await fetch(origin, { headers: { "X-Paper-Navigation": nonce } });
    expect(r.headers.get("X-Paper-Proof")).toBe(
      createHmac("sha256", key)
        .update("page:" + nonce)
        .digest("hex"),
    );
  });
  it("T94 credentials expire, rotate and are single use", async () => {
    const tickets = new Grants<boolean>(0);
    expect(() => tickets.take(tickets.issue(true))).toThrow();
    const { token, grant } = await login();
    expect((await post("session", {}, "", grant)).status).toBe(403);
    expect((await post("ws-ticket", {}, token)).ok).toBe(true);
    await login();
    expect((await post("ws-ticket", {}, token)).status).toBe(401);
  });
  it("T95 native world, origin, frame and directory capabilities", async () => {
    expect(native).toContain("T95 rejected");
    const { token } = await login();
    expect((await post("fs/pick", { path: tmp }, token)).ok).toBe(false);
    const grant = await rpc<string>("choose", { scope: "project", path: data });
    expect((await post("fs/pick", { grant }, token)).ok).toBe(true);
    expect((await post("fs/pick", { grant }, token)).ok).toBe(false);
    expect(await rpc("choose", { scope: "project", path: app })).toBeNull();
  });
  it("T96 WK navigation and popup policy", () =>
    expect(native).toContain("T96 navigation refused"));
  it("T97 backend death revokes native bridge before port reuse", () =>
    expect(native).toContain("T97 termination revoked"));
  it("T98 startup key absent from argv, output, URL and files", async () => {
    const secret = key.toString("hex");
    const logs =
      run("/bin/ps", "-p", String(child.pid), "-o", "command=") +
      diagnostics +
      origin;
    const leaked =
      logs.includes(secret) ||
      native.includes(secret) ||
      files(data).some((k) =>
        fs.readFileSync(path.join(data, k)).includes(secret),
      );
    expect(leaked).toBe(false);
  });
  it("T99 native discovery on Finder PATH", () =>
    expect(native).toContain("T99 verified"));
  it("T100 refuses untrusted executable before probing it", () => {
    expect(native).toContain("T100 rejected");
    expect(fs.existsSync(tmp + "/executed")).toBe(false);
  });
  it("T101 SIGKILL of Swift host closes pipe and exits Node", async () => {
    const host = spawn(fixture, [], {
      cwd: "/",
      env: { ...environment(), TEST_HOLD: "yes" },
    });
    let pid = 0;
    createInterface({ input: host.stdout }).on("line", (line) => {
      if (line.startsWith("backend ")) pid = Number(line.slice(8));
    });
    try {
      await expect.poll(() => pid, { timeout: 8000 }).toBeGreaterThan(0);
    } finally {
      host.kill("SIGKILL");
    }
    await expect.poll(() => absent(pid), { timeout: 8500 }).toBe(true);
  }, 20000);
  it("T102 close waits for transaction queue and interrupted journal is recoverable", async () => {
    const dir = tmp + "/interrupted";
    fs.mkdirSync(dir);
    const file = dir + "/manuscript.docx";
    fs.copyFileSync(
      path.join(app, resources, "examples/sample-docx/manuscript.docx"),
      file,
    );
    const old = sha(fs.readFileSync(file));
    const service = await serve(0, dir);
    const url = "http://127.0.0.1:" + service.port;
    const headers = { Origin: url, "X-Paper-Client": "studio" };
    const session = await fetch(url + "/api/session", {
      method: "POST",
      headers,
    });
    const { token } = await session.json();
    const result = await fetch(url + "/api/projects/open", {
      method: "POST",
      headers: { ...headers, Authorization: "Bearer " + token },
      body: JSON.stringify({ path: dir }),
    });
    const { projectId } = await result.json();
    const p = service.projects.get(projectId)!.p;
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const pending = p.tx.serial(() => gate);
    const annotation = p.command("annotations", {
      blockId: p.state.blocks[3].blockId,
      body: "queued before close",
      expectedRevision: p.state.revision,
      idempotencyKey: uid(),
    });
    let closed = false;
    const closing = service.close().then(() => {
      closed = true;
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(closed).toBe(false);
    release();
    await Promise.all([pending, annotation, closing]);
    expect(new Project(dir).state.notes[0].body).toBe("queued before close");
    p.tx.faultAfter = 1;
    const b = p.state.blocks[3];
    await expect(
      p.command("blocks/" + b.blockId + "/edit", {
        expectedRevision: p.state.revision,
        idempotencyKey: uid(),
        span: 0,
        expectedSourceHash: b.hash,
        text: "Interrupted",
      }),
    ).rejects.toThrow("断电");
    const restarted = new Project(dir);
    expect(restarted.tx.pending).toBeTruthy();
    restarted.tx.recover(false);
    expect(sha(fs.readFileSync(file))).toBe(old);
  });
  it("T103 native refresh shortcut preserves backend and single instance policy", () => {
    expect(native).toContain("T103 reload kept");
    expect(
      run(
        "/usr/bin/plutil",
        "-extract",
        "LSMultipleInstancesProhibited",
        "raw",
        app + "/Contents/Info.plist",
      ).trim(),
    ).toBe("true");
  });
  it("T104 complete bundle outside repo with no node_modules", async () => {
    expect(
      pre.some(([name]) => /node_modules|\.paper-workbench/.test(name)),
    ).toBe(false);
    expect(files(path.join(app, resources, "server"))).toEqual(["main.mjs"]);
    const { token } = await login();
    const r = await post("projects/open-word", {}, token);
    const state = await r.json();
    expect(state.format).toBe("docx");
    const out = await post(
      "projects/" + state.projectId + "/word/anonymous",
      { lang: "en", expectedRevision: state.revision, idempotencyKey: uid() },
      token,
    );
    expect(out.ok).toBe(true);
    const dest = tmp + "/export.docx";
    expect(
      await rpc("export", { project: state.projectId, path: dest }),
    ).toMatch(/docx$/);
    expect(
      await rpc("export", { project: state.projectId, path: dest }),
    ).toBeNull();
  });
  it("T105 read-only app unchanged, writable sample seeded once", async () => {
    const { token } = await login();
    expect((await post("projects/open-sample", {}, token)).ok).toBe(true);
    const file = data + "/examples/sample-paper/main.tex";
    expect(fs.statSync(file).mode & 0o200).toBeTruthy();
    fs.appendFileSync(file, "\n% user edit");
    await post("projects/open-sample", {}, token);
    expect(fs.readFileSync(file, "utf8")).toContain("% user edit");
    expect(manifest(app)).toEqual(pre);
    run("/usr/bin/codesign", "--verify", "--deep", "--strict", app);
  });
  it("T106 actual WKWebView renders both examples, math, PDF and live socket", () => {
    expect(native).toContain("T106 real WK");
    expect(native).toContain("T106 DOCX");
    expect(fs.statSync(tmp + "/fixture/window.png").size).toBeGreaterThan(
      30000,
    );
  });
  it("T107 ARM64 size budget", () => {
    expect(run("/usr/bin/file", path.join(app, binary))).toContain("arm64");
    expect(
      pre.reduce((n, [k]) => n + fs.statSync(path.join(app, k)).size, 0),
    ).toBeLessThanOrEqual(15000000);
    expect(
      fs.statSync("dist/mac/DualLeaf-arm64.dmg").size,
    ).toBeLessThanOrEqual(10000000);
  });
});

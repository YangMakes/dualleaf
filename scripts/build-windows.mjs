import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { bundleServer } from "./desktop-bundle.mjs";
import { examples } from "./desktop-sample.mjs";

if (process.platform !== "win32")
  throw Error(
    "Windows 打包需要在 Windows 环境下执行（支持 GitHub Actions windows-latest）",
  );

const WEBVIEW2_VER = "1.0.3856.49";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dualleaf-win-"));
const outDir = path.resolve("dist/win");
const appDir = path.join(outDir, "DualLeaf");
const resDir = path.join(appDir, "resources");
const srcDir = path.resolve("apps/desktop-windows");

async function downloadWebView2(targetDir) {
  const nupkg = path.join(targetDir, "webview2.zip");
  const url = `https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/${WEBVIEW2_VER}/microsoft.web.webview2.${WEBVIEW2_VER}.nupkg`;
  console.log("Fetching WebView2 SDK", WEBVIEW2_VER, "...");
  const resp = await fetch(url);
  if (!resp.ok)
    throw Error(`Failed to download WebView2 NuGet: HTTP ${resp.status}`);
  fs.writeFileSync(nupkg, Buffer.from(await resp.arrayBuffer()));
  const hash = crypto
    .createHash("sha256")
    .update(fs.readFileSync(nupkg))
    .digest("hex");
  if (
    hash !== "bc0f76eb911b569838dc4aa8f8d325269b966bedb592863d26211aef3a099f1a"
  )
    throw Error("Unexpected WebView2 SDK");
  execFileSync("tar.exe", ["-xf", nupkg, "-C", targetDir]);
  fs.copyFileSync(
    path.join(targetDir, "LICENSE.txt"),
    path.join(appDir, "WebView2-LICENSE.txt"),
  );
  const inc = path.join(targetDir, "build/native/include");
  const lib = path.join(targetDir, "build/native/x64/WebView2LoaderStatic.lib");
  if (!fs.existsSync(path.join(inc, "WebView2.h")) || !fs.existsSync(lib))
    throw Error("WebView2 SDK header or static loader missing");
  return { inc, lib };
}

async function smokeTestBackend(serverScript) {
  const data = fs.realpathSync.native(
    fs.mkdtempSync(path.join(tmp, "smoke-data-")),
  );
  const cache = path.join(data, "cache");
  fs.mkdirSync(cache, { recursive: true });
  const key = crypto.randomBytes(32);
  const proof = (msg) =>
    crypto.createHmac("sha256", key).update(msg).digest("hex");

  const child = spawn(process.execPath, [serverScript, "--desktop"], {
    cwd: data,
    env: {
      ...process.env,
      PAPER_DATA_DIR: data,
      PAPER_CACHE_DIR: cache,
      PAPER_WEB_DIR: path.join(resDir, "web"),
      PAPER_EXAMPLES_DIR: path.join(resDir, "examples"),
    },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const rl = createInterface({ input: child.stdout });
  let seq = 0;
  const call = (body) =>
    new Promise((resolve, reject) => {
      const id = String(++seq);
      const timer = setTimeout(() => reject(Error("IPC timeout")), 10000);
      rl.once("line", (line) => {
        clearTimeout(timer);
        resolve(JSON.parse(line));
      });
      child.stdin.write(JSON.stringify({ id, ...body }) + "\n");
    });

  try {
    const started = await call({ op: "start", key: key.toString("hex") });
    if (
      !started?.value?.port ||
      started.value.proof !== proof("ready:" + started.value.port)
    )
      throw Error("Desktop handshake proof failed");
    const origin = `http://127.0.0.1:${started.value.port}`;

    // Verify unauthorized root returns 403
    const bad = await fetch(origin + "/");
    if (bad.status !== 403)
      throw Error(`Expected 403 without nav header, got ${bad.status}`);

    // Verify X-Paper-Navigation -> X-Paper-Proof + data-paper-desktop
    const navId = crypto.randomUUID();
    const okPage = await fetch(origin + "/", {
      headers: { "X-Paper-Navigation": navId },
    });
    if (okPage.status !== 200)
      throw Error(`Expected 200 for main page, got ${okPage.status}`);
    if (okPage.headers.get("x-paper-proof") !== proof("page:" + navId))
      throw Error("X-Paper-Proof mismatch");
    const html = await okPage.text();
    if (!html.includes("data-paper-desktop"))
      throw Error("Missing data-paper-desktop marker");

    // Verify session mint + authenticated models API
    const minted = await call({ op: "mint" });
    const sess = await fetch(origin + "/api/session", {
      method: "POST",
      headers: {
        Origin: origin,
        "X-Paper-Client": "studio",
        "X-Paper-Grant": minted.value,
      },
      body: "{}",
    });
    if (sess.status !== 200) throw Error(`Session failed: ${sess.status}`);
    const { token } = await sess.json();
    const models = await fetch(origin + "/api/models", {
      headers: {
        Origin: origin,
        "X-Paper-Client": "studio",
        Authorization: "Bearer " + token,
      },
    });
    if (models.status !== 200)
      throw Error(`Models API failed: ${models.status}`);

    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.stdin.end('{"op":"shutdown"}\n');
    if ((await exited) !== 0) throw Error("Desktop shutdown failed");
    console.log(
      "Windows desktop backend smoke test PASSED (port",
      started.value.port + ")",
    );
  } finally {
    rl.close();
    if (child.exitCode === null) child.kill();
  }
}

try {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(resDir, "server"), { recursive: true });
  fs.cpSync("apps/web/dist", path.join(resDir, "web"), { recursive: true });
  examples(path.join(resDir, "examples"));

  // Bundle production server identical to macOS build
  await bundleServer(resDir);
  fs.copyFileSync("LICENSE", path.join(appDir, "LICENSE.txt"));
  // Compile Windows native WebView2 host (DualLeaf.exe)
  const wv2Dir = path.join(tmp, "wv2");
  fs.mkdirSync(wv2Dir, { recursive: true });
  const { inc, lib } = await downloadWebView2(wv2Dir);

  const resObj = path.join(tmp, "DualLeaf.res");
  execFileSync(
    "rc.exe",
    ["/nologo", "/fo", resObj, path.join(srcDir, "DualLeaf.rc")],
    {
      cwd: srcDir,
      stdio: "inherit",
    },
  );

  const exePath = path.join(appDir, "DualLeaf.exe");
  execFileSync(
    "cl.exe",
    [
      "/nologo",
      "/O2",
      "/MT",
      "/EHsc",
      "/std:c++17",
      "/utf-8",
      "/DUNICODE",
      "/D_UNICODE",
      `/I${inc}`,
      `/Fo${tmp}\\`,
      path.join(srcDir, "main.cpp"),
      resObj,
      lib,
      "/link",
      "/SUBSYSTEM:WINDOWS",
      "/MANIFEST:NO",
      "version.lib",
      "shlwapi.lib",
      "oleaut32.lib",
      "uuid.lib",
      "gdi32.lib",
      `/OUT:${exePath}`,
    ],
    { cwd: srcDir, stdio: "inherit" },
  );

  // Verify PE64 header & unpacked size budget
  const pe = fs.readFileSync(exePath);
  if (pe[0] !== 0x4d || pe[1] !== 0x5a)
    throw Error("DualLeaf.exe is not a valid PE binary");
  const files = fs.readdirSync(appDir, { recursive: true, encoding: "utf8" });
  let totalBytes = 0;
  for (const k of files) {
    const full = path.join(appDir, k);
    const st = fs.lstatSync(full);
    if (/(^|[\\/])(\.paper-workbench|node_modules|\.DS_Store)([\\/]|$)/.test(k))
      throw Error("Forbidden file in Windows bundle: " + k);
    if (st.isFile()) totalBytes += st.size;
  }
  console.log(
    "DualLeaf.exe:",
    pe.length,
    "bytes; total unpacked:",
    totalBytes,
    "bytes",
  );
  if (totalBytes > 15_000_000) throw Error("Windows app exceeds 15 MB budget");

  // Run real Windows backend IPC smoke test
  await smokeTestBackend(path.join(resDir, "server/main.mjs"));

  // Build portable zip
  const zipPath = path.join(outDir, "DualLeaf-x64-portable.zip");
  execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      `Compress-Archive -Path '${appDir}' -DestinationPath '${zipPath}' -CompressionLevel Optimal -Force`,
    ],
    { stdio: "inherit" },
  );

  // The portable archive uses an existing runtime. Setup includes the stock Node runtime.
  const runtime = "node-v24.24.0-win-x64";
  const zip = path.join(tmp, "node.zip");
  execFileSync("curl.exe", [
    "--fail",
    "--location",
    "--retry",
    "3",
    "--output",
    zip,
    "https://nodejs.org/dist/v24.24.0/" + runtime + ".zip",
  ]);
  const sha = crypto
    .createHash("sha256")
    .update(fs.readFileSync(zip))
    .digest("hex");
  if (
    sha !== "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc"
  )
    throw Error("Unexpected Node distribution");
  execFileSync("tar.exe", [
    "-xf",
    zip,
    "-C",
    tmp,
    runtime + "/node.exe",
    runtime + "/LICENSE",
  ]);
  fs.copyFileSync(
    path.join(tmp, runtime, "node.exe"),
    path.join(appDir, "node.exe"),
  );
  fs.copyFileSync(
    path.join(tmp, runtime, "LICENSE"),
    path.join(appDir, "Node-LICENSE.txt"),
  );

  // Build Inno Setup single-file installer (.exe)
  const isccCandidates = [
    process.env.ISCC_PATH,
    "C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe",
    "C:\\Program Files\\Inno Setup 6\\ISCC.exe",
  ].filter(Boolean);
  const iscc = isccCandidates.find((p) => fs.existsSync(p)) || "iscc";
  execFileSync(iscc, [path.join(srcDir, "installer.iss")], {
    stdio: "inherit",
  });

  const setupPath = path.join(outDir, "DualLeaf-x64-setup.exe");
  if (!fs.existsSync(setupPath))
    throw Error("Inno Setup did not produce DualLeaf-x64-setup.exe");
  console.log(
    "Built Windows artifacts:",
    "DualLeaf-x64-setup.exe =",
    fs.statSync(setupPath).size,
    "bytes;",
    "DualLeaf-x64-portable.zip =",
    fs.statSync(zipPath).size,
    "bytes",
  );
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

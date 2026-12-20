import { spawn } from "node:child_process";
import path from "node:path";
import { check } from "./security";

// Only the OS dialog supplies a path. No browser input is interpolated into either command.
const macDialog = `
ObjC.import("AppKit");
function run() {
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  const panel = $.NSOpenPanel.openPanel;
  panel.canChooseFiles = false;
  panel.canChooseDirectories = true;
  panel.allowsMultipleSelection = false;
  panel.canCreateDirectories = false;
  panel.message = "选择论文文件夹，允许写作台访问该目录及其子目录";
  panel.prompt = "选择文件夹";
  app.activateIgnoringOtherApps(true);
  if (panel.runModal === $.NSModalResponseOK) return ObjC.unwrap(panel.URL.path);
  return "";
}`;

const windowsDialog = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
$dialog = New-Object System.Windows.Forms.FolderBrowserDialog
$dialog.Description = '选择论文文件夹，允许写作台访问该目录及其子目录'
$dialog.ShowNewFolderButton = $false
try {
  if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) {
    [Console]::Write($dialog.SelectedPath)
  }
} finally { $dialog.Dispose() }
`;

export async function pickFolder(
  signal: AbortSignal,
  scope = "project",
): Promise<string | null> {
  const mac = process.platform === "darwin";
  check(
    mac || process.platform === "win32",
    "当前系统不支持原生目录选择，请浏览已授权目录",
    501,
  );
  const bin = mac
    ? "/usr/bin/osascript"
    : path.win32.join(
        process.env.SystemRoot || "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      );
  const message =
    scope === "skills"
      ? "选择含 SKILL.md 的文件夹，仅预览该文本"
      : scope === "materials"
        ? "选择只读参考材料目录，确认后仅校验指定文件"
        : "选择论文文件夹，允许写作台访问该目录及其子目录";
  const dialog = (v: string) =>
    v.replace("选择论文文件夹，允许写作台访问该目录及其子目录", message);
  const args = mac
    ? ["-l", "JavaScript", "-e", dialog(macDialog)]
    : [
        "-NoProfile",
        "-NonInteractive",
        "-STA",
        "-Command",
        dialog(windowsDialog),
      ];
  const selection = await new Promise<string>((resolve, reject) => {
    const child = spawn(bin, args, {
      signal,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      output += chunk;
    });
    const failed = () =>
      reject(new Error("系统文件夹选择器不可用，请浏览已授权目录"));
    child.once("error", failed);
    child.once("close", (code) =>
      code === 0 ? resolve(output.replace(/\r?\n$/, "")) : failed(),
    );
  });
  return selection || null;
}

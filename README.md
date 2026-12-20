<div align="center">
  <img src="docs/assets/dualleaf-icon.png" alt="DualLeaf Logo" width="116" height="116" />
  <h1>DualLeaf · 双叶双语论文写作台</h1>
  <p><strong>用最直觉的中文阅读与批注，在本地 AI Agent 协助下实时精修英文论文。</strong></p>
  <p><em>Read and annotate in Chinese with full intuition. Refine your English LaTeX &amp; Word manuscript side-by-side with local AI agents.</em></p>

  <p>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-283B5C.svg" alt="License: MIT" /></a>
    <img src="https://img.shields.io/badge/macOS-Apple%20Silicon%20(7.3%20MB)-172338.svg" alt="macOS Apple Silicon" />
    <img src="https://img.shields.io/badge/Format-LaTeX%20%26%20Word%20(.docx)-C47420.svg" alt="LaTeX & Word" />
    <img src="https://img.shields.io/badge/Agents-Codex%20%7C%20Claude%20%7C%20AGY%20%7C%20OpenCode%20%7C%20API-3C8D63.svg" alt="Multi-Agent" />
  </p>

  <p>
    <a href="#快速开始">快速开始</a> ·
    <a href="#核心特性">核心特性</a> ·
    <a href="#接入-ai-agent-与模型">AI Agent 接入</a> ·
    <a href="#原稿安全与保真原则">原稿安全</a> ·
    <a href="https://github.com/YangMakes/dualleaf/releases">下载 Windows / macOS 桌面版</a>
  </p>
</div>

---

## 为什么做 DualLeaf？

在 AI 时代写英文顶会 / 期刊论文，最大的效率瓶颈往往不是“写不出”，而是**审读英文长文的认知负荷太高**：
- 通读英文草稿时，逻辑断层、论证漏洞和表述啰嗦往往要反复看好几遍才察觉；
- 换成中文阅读，**一眼就能看出哪里说不通、哪里需要补实验或改结构**；
- 但在传统工具里，中英文对照要么靠来回切窗口复制粘贴，要么改了中文却没法安全、无损地同步回英文 LaTeX / Word 原稿。

**DualLeaf（双叶）** 正是为此而生：
1. **50/50 实时双语对照**：左英文、右中文按段落与结构自动对齐，悬停/点击一侧时对侧同步高亮；支持在纯中文视角下直接阅读、轻改与批注。
2. **直连你本机的多 AI Agent**：无缝接入 **Codex、Claude Code、AGY (Antigravity)、OpenCode、Gemini CLI、ZCode** 以及 **13 类国内外模型 API / Ollama**，在对话栏即可一键切换 **`对话 | 终端`**、**平台**、**具体模型**与**思考强度**。
3. **所见即所得，绝不瞎改原稿**：所有 AI 润色、翻译、改稿与审稿回复均以**行内 Diff 提案**呈现，经过版本校验与人工确认后才原子化落盘；零编辑字节 100% 保持一致，公式、引文、标签与 Word 样式完整受保护。
4. **原生轻量桌面体验**：macOS 桌面端基于原生 Swift (`AppKit + WKWebView`) 构建，无需捆绑 Electron / Chromium，`.app` 本体仅 **~7.3 MB**，`.dmg` 安装包仅 **~5.2 MB**。

---

## 界面一览

<p align="center">
  <img src="docs/screenshots/bilingual-workspace.png" alt="DualLeaf 三栏双语对照与 AI 对话工作区" width="100%" />
</p>
<p align="center"><em>暖白纸质编辑风 · 50/50 中英实时对照、句级同步高亮与右侧三栏 AI 对话工作区（可分屏 / 悬浮 / 收起）</em></p>

<details>
<summary>查看更多界面截图（深色护眼模式 + 嵌入式 Agent 终端 / 欢迎页）</summary>
<br />
<p align="center">
  <img src="docs/screenshots/dark-terminal.png" alt="深色模式与嵌入式 Agent 终端" width="100%" />
</p>
<p align="center"><em>护眼深色主题 · 右侧面板一键切换至嵌入式 Agent 终端（支持实时流式回显、原稿快照保护与会话恢复）</em></p>
<br />
<p align="center">
  <img src="docs/screenshots/welcome.png" alt="DualLeaf 欢迎页" width="100%" />
</p>
<p align="center"><em>欢迎页 · 支持一键打开内置 LaTeX / Word 双语示例、新建双语论文或授权本机论文目录</em></p>
</details>

---

## 核心特性

- **LaTeX & Word (`.docx`) 双引擎无损解析**
  - 支持多文件 `\input` / `\include` 论文工程、同级双语目录自动配对（`main.tex` + `zh/main.tex`、`latex/` + `latex_zh/` 等）、KaTeX 实时公式渲染、`booktabs` 三线表与矢量 PDF 插图预览。
  - 纯 TypeScript `DocxAdapter` 保留 Word 样式与文档结构，保护引文域与修订痕迹，支持导出匿名副本。
- **三栏写作 + 顶栏 50/50 PDF 对照**
  - 顶栏一键切换 **`纯净对照 | LaTeX 源码 | PDF 对照`**，在中文/英文画布旁直接并排查阅编译后的 PDF 并按章节联动跳转。
  - 双击或点击段落即可整段直接编辑（公式与引文内联保护），保存后可在对侧生成同步 Diff，支持可选「改后自动生成对侧同步提案」。
- **内置学术写作闭环**
  - **自动术语表**：打开已有双语论文自动扫描提取双语术语候选，支持锁定高亮与 AI 深度术语提取。
  - **大纲与证据矩阵**：管理论断（Claim）、实验证据与待补缺口，防止 AI 编造实验数据。
  - **从实验到论文**：读取本机实验代码与日志，先生成结构化蓝图与事实清单，再分节生成双语 LaTeX 草稿并支持离线编译验证。
  - **审稿回复（Rebuttal）模式**：按轮次与审稿人拆解意见，关联正文修订记录与证据，导出 Markdown / LaTeX Response Letter。
  - **开源学术写作 Skill 中心**：内置 12 份精选开源写作 Skill（经全文审阅与 SHA-256 校验信任后在对话中输入 `/` 即用）。

---

## 接入 AI Agent 与模型

DualLeaf 借鉴了现代桌面 Agent 工作台的交互方式，**隐藏繁琐的底层协议（ACP / Structured CLI）配置**：

- **四角色独立路由**：`主笔 (Writer)`、`审稿人 (Reviewer)`、`翻译同步官 (Translator)`、`代码分析 (Analyst)` 各自记住独立的平台、模型、思考强度与界面偏好。
- **对话内四联切换**：在输入框底部直接选择 **`角色`** → **`Agent / 平台`** → **`具体模型（支持实时搜索与自定义 ID）`** → **`思考强度 (Low / Medium / High / XHigh / Max)`**。
- **双模式工作流**：右侧面板顶部一键切换 **`对话`**（结构化 Diff 提案、引用段落、`/` 快捷命令）与 **`终端`**（实时流式执行本机 Agent、支持原稿快照与 `resume` 恢复命令）。
- **支持的本机 CLI 与模型服务**：
  - **本机 Agent CLI**：Codex、Claude Code、AGY (Antigravity)、OpenCode、Gemini CLI、ZCode，以及自定义受控 CLI / ACP 入口。
  - **13 类云端 / 本地 API 预设**：DeepSeek、Kimi、GLM、Qwen、Doubao、MiniMax、OpenAI、Anthropic、Google Gemini、SiliconFlow、OpenRouter、Ollama、LM Studio 及自定义 OpenAI 兼容端点。
  - **动态模型发现**：自动同步本机已装 Agent 的可用模型与思考档位（本机装有 Orca 时自动复用其只读探测结果，无 Orca 时也可独立探测各 CLI 与本地 Ollama）。

---

## 快速开始

### 方式一：下载 macOS 桌面端（Apple Silicon）

1. 前往 [Releases](https://github.com/YangMakes/dualleaf/releases) 下载 `DualLeaf-arm64.dmg`（仅 ~5.2 MB），拖入「应用程序」即可使用。
2. 环境要求：macOS 14+（Apple Silicon）及本机 ARM64 Node.js 24 或 26。
   > 注：当前 Release 为本机 ad-hoc 签名开发版，未经 Apple 公证。首次打开若遇系统提示，可在「系统设置 → 隐私与安全性」中选择仍要打开，或从源码本地构建。

### 方式二：下载 Windows 桌面端（x64）

- 推荐下载 [DualLeaf-x64-setup.exe](https://github.com/YangMakes/dualleaf/releases/download/v0.1.0/DualLeaf-x64-setup.exe)。双击安装到当前用户目录，从开始菜单打开 DualLeaf。安装版自带 Node.js 24，无需配置 PATH。
- 已有 Node.js 24 或 26 的用户可下载 [便携 ZIP](https://github.com/YangMakes/dualleaf/releases/download/v0.1.0/DualLeaf-x64-portable.zip)，完整解压后运行其中的 `DualLeaf.exe`。请保留同级 `resources` 文件夹。
- 两个版本都需要 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)。程序未做 Authenticode 签名，Windows 可能提示未知发布者。请核对 GitHub Release 的 SHA-256。
- 示例副本保存在 `%LOCALAPPDATA%\DualLeaf\examples`。本机 Agent 需要另行安装、登录。Windows 版尚未开放内置 LaTeX 沙箱编译，可用本机 TeX 工具独立编译。

### 方式三：从源码运行（Web / macOS / Windows）

需要 **Node.js 22.14+**（macOS 桌面打包推荐 Node.js 24/26）与 **pnpm 10+**。

```bash
git clone https://github.com/YangMakes/dualleaf.git
cd dualleaf
pnpm install --frozen-lockfile

# 启动浏览器开发版（默认监听 http://127.0.0.1:4173）
pnpm dev
```

生产构建与运行：

```bash
pnpm build
pnpm start
```

在 Apple Silicon Mac 上本地打包原生桌面版（需 Xcode Command Line Tools）：

```bash
pnpm build:mac
open "dist/mac/DualLeaf.app"
```

Windows 打包需在 Visual Studio 2022 的 x64 Native Tools 命令提示符中运行 `pnpm build:win`，并安装 Windows SDK、Inno Setup 6 和 Node.js 24。产物位于 `dist/win/`。构建时下载固定版本的 WebView2 SDK 与 Node.js，校验 SHA-256 后打包。

如需在浏览器版中默认授权指定论文目录：

```bash
# macOS / Linux
PAPER_ROOT="$HOME/Documents/Papers" pnpm start

# Windows PowerShell
$env:PAPER_ROOT = 'D:\Papers'
pnpm start
```

---

## 原稿安全与保真原则

DualLeaf 将科研稿件安全视为最高优先级：

1. **只读隔离与唯一写入入口**：AI Agent 永不直接修改你的论文原稿；一切正式写盘统一经过版本校验、`PatchEngine` 与 `TransactionManager`（串行写入锁 + 提交日志 + 崩溃恢复）。
2. **双模式权限控制**：默认提供**信任本机模式**（开箱直连本机 Agent 与实验目录），同时保留**严格沙箱模式**（L1/L2/L3 隔离限制、最小材料代理与逐次披露确认），可随时切换。
3. **凭据不入库**：API Key 优先存入 macOS Keychain / 系统凭据或会话内存，严禁写入论文目录、快照、日志或前端代码。
4. **私有工作台目录隔离**：批注、对齐基线与快照存于论文目录下的 `.paper-workbench/`，与原稿清晰解耦。

---

## 项目结构

```text
dualleaf/
├── apps/
│   ├── web/            # React + Vite + KaTeX + PDF.js 前端编辑工作台
│   ├── server/         # Node.js 本地服务（LaTeX/DOCX 引擎、对齐、事务、多 Agent 调度）
│   ├── desktop-windows/ # Windows x64 原生宿主与安装脚本
│   └── desktop-macos/  # 原生 Swift (AppKit + WKWebView) 轻量 macOS 宿主
├── packages/
│   └── shared/         # 前后端共享类型、协议定义与 Zod 校验
├── examples/           # 内置公开示例（双语 LaTeX、双语 Word、合成实验仓库）
├── docs/               # 架构设计规范与品牌资产
├── scripts/            # 桌面端打包、安装验证与图标渲染脚本
└── tests/              # 单元测试、安全探针与 Playwright E2E 回归
```

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。欢迎提交 Issue、PR 或分享你的学术写作 Skill 与工作流！

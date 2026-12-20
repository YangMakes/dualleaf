# AI 双语论文写作台 — M3（Word `.docx` & Rebuttal）与 M4（轻量 macOS 桌面应用）设计规范（v3.1 终审定稿）

> 本文档承接 [DESIGN_SPEC.md](DESIGN_SPEC.md) 与 [M2_DESIGN_SPEC.md](M2_DESIGN_SPEC.md)，经主审 Astra 深度评审收敛定稿。
> **轻量化长期工程原则**：应用本体轻量（Apple Silicon 轻量版 `.app` 目标 **≤ 15 MB**、`.dmg` 争取 ≤ 10 MB，不随包分发 Chromium/Electron）、运行环境透明、缓存有界、历史可管理、原稿与关键基线永不因空间优化受损。

---

## 1. M3：纯 TypeScript `DocxAdapter` 与 Rebuttal 审稿回复模式

### 1.1 M3.0：格式中立的文档模型与 `TransactionManager` 抽象
- 将 `Project` / `TransactionManager` / `Watcher` 中残留的 `.tex` 扩展名硬编码替换为服务端登记的**文件角色**：`ManuscriptSource` / `ReferenceSource` / `ProjectMetadata` / `GeneratedArtifact` / `ExportArtifact`（严禁前端自报角色）。
- 引入稳定 **`documentId`**，将单篇论文与项目目录解耦，支持同一目录下存在多篇 Word 文档（如 `manuscript.docx`、`supplement.docx`、`cover-letter.docx`），各自独立维护对齐组、批注、同步基线、翻译任务与 Rebuttal 关联。

### 1.2 `DocxAdapter` 四级保真契约（F0–F3）与安全解析
1. **OPC 不可信容器安全预检**：不直接全量解压到磁盘；校验 ZIP 路径穿越、绝对路径、重名条目、条目数量与实际解压字节上限（防压缩炸弹）；XML 解析禁用 XXE 与 DTD；默认禁止外部关系（远端图片/模板联网）；检测加密、数字签名、宏与 ActiveX 明确降级只读或拒绝；通过 OPC 关系与 Content Types 定位主文档部件。
2. **四级保真契约**：
   - **F0 零编辑保真**：未发生任何编辑时，原 `.docx` 完整 SHA-256 100% 一致，**严禁重打包**；
   - **F1 未修改部件保真**：局部编辑后，所有未授权部件（样式、图片、脚注、关系、`docProps` 等）的解压原始字节完全一致；
   - **F2 XML 局部保真**：采用四层架构（`DOCX Package → Raw XML → OOXML CST/Semantic IR → View IR`），写入以原始 XML `w:t` 区间替换为主（AST 负责识别定位与验证，避免整份重新序列化破坏属性顺序/命名空间/实体/空白），授权文本区间外原始字节完全一致；正确处理 XML 转义、`xml:space="preserve"`、组合字符、中文与 Emoji；
   - **F3 文档结构保真**：保留样式、关系、书签、OMML 公式（`m:oMath`）、超链接、原生批注与修订语义。
3. **文档级保护区间扫描器与降级策略**：
   - 在 story 级完整跟踪跨 Run、跨段落、嵌套的 `w:fldChar`（Begin/Separate/End，涵盖 Zotero/EndNote 引文域、目录与交叉引用），受保护区域一律只读；
   - 检测 `word/settings.xml` 的 `w:trackRevisions` 活动修订跟踪开关及 `w:ins`/`w:del`：启用修订跟踪或限制编辑时，M3 首期默认整份文档只读（允许阅读、双语对照与工作台私有批注，不自动接受/关闭原生修订）；
   - `DocxSourceAnchor` 记录 `fileRevisionId`、`partUri`、`storyId`、`paragraphId (w14:paraId)`、`paragraphIndex`、`runSpans`、`rawXmlRange`、`expectedNodeHash`、`contextFingerprint`、`protectionFlags`；
   - 整包版本竞争防护：每次提交前校验整包 `.docx` SHA-256 与 Office 占用状态，内存/受控临时文件重建候选包后二次打开自检完整性，再由 `TransactionManager` 原子替换与日志提交；
   - **原稿保真 vs 匿名交付**：保真编辑绝不擅改原有作者属性、不写入 AI/工具署名；新建/匿名导出副本清除默认工具署名并提供匿名化检查清单。

### 1.3 Rebuttal 审稿意见拆解与正文联动模式
- 数据层级：`RebuttalCase → SubmissionVersion → Round (1..N) → Reviewer / Area Chair → ReviewItem → Response Letter`。
- 每条 `ReviewItem` 不可变保存 `originalQuote` 与来源，AI 只读拆解为结构化问题（支持 1 拆多、多合 1、仅解释不改稿），**必须经人类确认计划（Plan-Gated）**后，才把需改稿条目转为批注派发给 Writer Agent 走 `PendingChangeset`。
- **学术事实与版本绑定红线**：Response Letter 中凡声明「已修改 / 已补充实验」的条目必须绑定实际已采纳的 `appliedRevisionIds` 与证据引用；若对应提案被驳回或已采纳段落后续再次变动，自动标为 `待核验`，禁止导出为“已验证终稿”；Markdown / LaTeX 导出对原始审稿意见严格转义防注入，未解决项醒目标注待补。

---

## 2. M4：极轻量 macOS 原生桌面应用（Swift `AppKit + WKWebView`）与跨端边界

### 2.1 包体布局与体积约束
- **体积目标**：Apple Silicon 轻量版 `Paper Studio.app` **≤ 15 MB**（压缩 `.dmg` ≤ 10 MB），不内置 Chromium/Electron；依赖本机已验证的 Node.js（支持 Node 26/24 LTS），TeX 与 AI CLI 按需调用本机环境；独立披露外部运行时依赖与用户缓存占用。
- **独立生产打包**：为桌面端建立独立 `esbuild` 服务端全量生产打包入口（彻底剥离 Vite/Vitest/Playwright 与仓库 `node_modules`），`.app/Contents/Resources/` 下仅放置 `web/`、`server/main.mjs`、干净只读的 `examples/sample-paper/`（严禁打包 `.paper-workbench/`）与 `templates/`；**`.app` 包内零写入**，示例副本首次打开时复制至用户 `~/Library/Application Support/Paper Studio/`，缩略图缓存放 `~/Library/Caches/Paper Studio/`。

### 2.2 桌面可信启动认证与 `HostBridge` 安全边界
1. **桌面模式关闭无凭证 Web Bootstrap**：Swift 宿主生成高熵随机一次性启动密令，通过专用父子进程通信管道（严禁进入命令行、URL、日志或持久文件）传给绑定 `127.0.0.1:0` 的 Node 子进程；Node 就绪后回报实际监听端口并完成握手。
2. **原生 `HostBridge` 严格鉴权**：
   - 使用非持久化 `WKWebsiteDataStore.nonPersistent()`（不以 Cookie 承认证书）；
   - `WKScriptMessageHandler` 每条消息强制校验：当前 WebView 实例、`WKFrameInfo.isMainFrame === true`、精确安全来源（`http://127.0.0.1:<port>`）、消息白名单；
   - 仅暴露有限原生能力：一次性会话凭证领取、`NSOpenPanel` 选目录/`NSSavePanel` 选导出路径（选中后由 Swift 经可信宿主通道向 Node 登记再返前端授权标识，前端无法伪造任意路径）、显示已授权文件位置、用户确认后用系统浏览器打开外部 HTTPS 链接；**严禁暴露读任意文件、执行 Shell/CLI、读 Keychain 或写任意路径接口**；
   - 禁止 WebView 导航至外部网站、禁止弹窗/外部协议/`file://` URL。
3. **Finder 启动 `RuntimeResolver` 与双向进程监督**：
   - 发现本机 Node 时**严禁 source `.zshrc`/`.bashrc`**；按「已保存并验证路径 → 宿主可信 PATH → 标准路径（`/opt/homebrew/bin`、`/usr/local/bin`、常见版本管理器真实二进制而非受项目影响 shim）→ 原生选择器手工指定」探测，排除项目目录/临时目录等不可信可写位置，启动子进程时清理 `NODE_OPTIONS`/`NODE_PATH`；
   - **双向失活监督**：Swift 退出前触发优雅关闭（停新任务 → 等活跃事务 → 取消 Agent/Build 进程树 → 关 WS/HTTP → 退出）；若 Swift 异常崩溃，Node 监听宿主管道断开主动退出；若 Node 崩溃，Swift 立即冻结旧页面与原生桥并提示恢复（防端口复用攻击）；
   - 明确区分本机开发版（本机可启动与体积实测）与正式发行版（Developer ID + Hardened Runtime + 公证 + Gatekeeper 验收）；Windows 端保留对称 WebView2 + `HostBridge` 跨端接口。

---

## 3. M3 / M4 发布阻断测试索引（T67–T108）
- **M3 DOCX（T67–T84）**：F0 零编辑 SHA-256、F1 未改部件字节一致、F2 XML 区间保真、中文/Emoji/实体/空格、跨 Run 样式、跨段落域（Zotero/EndNote/TOC）、OMML/书签/批注、修订跟踪降级、加密/宏拦截、ZIP 炸弹/穿越、XXE/外部关系、外部保存竞争、崩溃日志恢复、中英单语冷启动、同目录多篇 Word、真实 Word 兼容核验、大型 DOCX 存储预算、属性与匿名导出。
- **M3 Rebuttal（T85–T92）**：多轮多审稿人不可变导入、1 拆多/多合 1 追溯、未确认计划拦截、恶意 Markdown/LaTeX 转义、提案驳回取消“已修改”声明、后续变动标待核验、禁编造实验/页码、安全导出防未确认覆盖。
- **M4 桌面端（T93–T108）**：本机冒充进程拦截、启动凭证单次/过期、非主 Frame/跨源桥调用拦截、外部导航拦截、Node 崩溃与端口复用冻结、密令零泄露、Finder 无终端 PATH 发现 Node、不可信 Node 拒绝、崩溃无孤儿进程、事务中退出恢复、单实例与刷新不重起服务、脱离仓库 `node_modules` 独立运行、只读 `.app` 包零写入、真实 WKWebView 全链路验证、Apple Silicon ≤ 15 MB 体积实测、签名状态透明披露。

# AI 双语论文写作台 — 产品方案、架构规范与视觉审美蓝图（v2.0 终审定稿）

> **定位**：以本地 AI Agent（Codex / OpenCode / AGY 等）为主笔与审稿助理、以研究者为总编的跨平台双语论文写作台（目标最终覆盖 Windows 与 macOS 双端）。
> **核心理念**：通过「一半英文、一半中文」的纯净块级对照画布、批注队列驱动改写、AI 主动审稿与双语 Diff 验收，让审阅、思考与修改在母语直觉下高速闭环，同时在**严格字节保真与原稿安全隔离**的前提下维护 `.tex` 与 `.docx` 投稿原稿。

---

## 1. 总体架构与职责分层

```text
           React 50/50 双语编辑画布 (Editorial Paper Studio)
                            │
                HTTP (Session Token) / WebSocket (Single-Use Ticket)
                            │
                     Application API (127.0.0.1)
                            │
     ┌──────────────────────┼──────────────────────┐
     │                      │                      │
DocumentAdapter      AlignmentEngine         AgentRunner
(保真三层 IR /       (三身份 + 两阶段对齐    (structured_readonly +
 ProjectGraph)        + AlignmentGroup)       RunSnapshot + CLI 流帧)
     │                      │                      │
     └──────────────────────┼──────────────────────┘
                            │
                       PatchEngine
              (授权校验 / 保护节点校验 / 动态重定位)
                            │
                    Pending Changeset
                            │
                       人类逐块审核
                            │
                    TransactionManager  ◄── 人工安全轻改经版本校验直接进入
               (唯一正式写入口 + 提交日志)
                            │
                ┌───────────┴───────────┐
                │                       │
          中英文原稿文件          .paper-workbench/ 私有状态与快照
```

### 1.1 模块硬边界
- **`DocumentAdapter`**：只负责解析、定位、生成候选补丁与格式校验，**严禁直接修改磁盘文件**。
- **`AlignmentEngine`**：负责同语言跨版本身份追踪、双语 `AlignmentGroup` 映射、三维同步状态与删除标记（tombstone）。
- **`AgentRunner`**：负责探测本机 CLI Agent 能力、建立轻量不可变 `RunSnapshot`、增量 UTF-8 流式分帧与进程树管理；**M1 严禁直接修改真实原稿**。
- **`PatchEngine`**：校验授权块清单、保护节点完整性、完整源码 SHA-256，并在当前最新版本中通过稳定 `blockId` 动态重定位，防行号漂移与并发覆盖。
- **`TransactionManager`**：项目级唯一正式落盘入口，串行写入队列 + 同目录临时文件原子替换 + 多文件与元数据提交日志（`PREPARED → APPLYING → COMMITTED / RECOVERY_REQUIRED`）+ 持久化幂等记录。
- **`HostBridge`（前端）**：仅封装目录选择/系统桥接能力；所有路径校验与项目授权始终由服务端执行，保证 Phase 2 无痛封装 Electron / Tauri 发版 **Windows + macOS** 双端桌面端。

---

## 2. 中英双文件同权与块级对齐引擎

### 2.1 无侵入磁盘布局与打开生命周期
打开已有论文目录时遵循严格的两步生命周期：
1. **只读探测阶段**：校验路径授权边界 → 只读扫描入口文件与语言结构 → 展示项目摘要。**探测阶段绝不创建 `.paper-workbench/` 或 `zh/`**。
2. **确认打开阶段**：用户确认后签发 `projectId`，校验 `.paper-workbench/` 真实路径（防预置符号链接逃逸）并初始化必要私有状态；若为单语旧稿，中文镜像 `zh/`（或同级 `.zh.docx`）由用户显式触发初始化，绝不静默生成。

```text
my-paper/
├── main.tex                       # 原英文主稿（位置与内容完全无侵入）
├── sections/
│   ├── intro.tex
│   └── method.tex
├── refs.bib                       # 共享参考文献库
├── figures/                       # 共享图表目录
├── zh/                            # 中文完整对应镜像（可独立打开编辑；英文扫描器显式排除此目录）
│   ├── main.tex
│   └── sections/
│       ├── intro.tex
│       └── method.tex
└── .paper-workbench/              # 工作台私有状态目录（可加入 .gitignore）
    ├── project.json               # 项目配置、入口文件、Agent 角色绑定
    ├── alignment.json             # 持久 blockId / groupId / 三维状态 / tombstone
    ├── annotations.json           # 人类批注 + AI 审稿批注（含选区上下文与重定位状态）
    ├── glossary.json              # 论文专属中英术语表
    ├── baselines/                 # 可寻址的双语同步基线内容版本（支撑三方合并）
    ├── snapshots/                 # Agent 运行前建立的轻量不可变 RunSnapshot
    ├── changesets/                # Pending Changeset 与提案决策/落盘状态
    ├── journals/                  # TransactionManager 提交日志与持久化幂等记录
    └── skills/                    # 项目级 SKILL.md（需显式信任后启用）
```

### 2.2 三身份分离与 `AlignmentGroup`（N:M 支持）
严格区分三种身份，行号与哈希均不承担永久身份：
- **`blockId`**：单语逻辑块的跨版本持久身份。
- **`groupId`**：双语对齐组（`AlignmentGroup`）的跨版本持久身份；正常对齐关系下，**每个逻辑块只能属于一个有效对齐组**（重复 `\input` 引入的展示实例另行记录）。
- **`fileRevisionId`**：每次实际文件内容变更推进的物理版本标识（完整 SHA-256 + 递增修订号）。

底层采用 `AlignmentGroup` 替代僵硬的 1:1 `AlignedBlockPair`，支持 `1:1 / 1:N / N:1 / 1:0 / 0:1 / N:M`，前端画布依然以单行两列 CSS Grid 渲染每个组，保持顶部严格齐平：

```ts
export type AlignmentStatus = 'confirmed' | 'provisional' | 'ambiguous' | 'unpaired';
export type ContentSyncStatus = 'unchanged' | 'en_modified' | 'zh_modified' | 'both_modified';
export type StructureChangeFlag = 'inserted' | 'deleted' | 'split' | 'merged' | 'moved';

export interface AlignmentGroup {
  groupId: string;
  order: number;
  enBlockIds: string[];                  // 有序英文逻辑块 ID 列表
  zhBlockIds: string[];                  // 有序中文逻辑块 ID 列表
  alignmentStatus: AlignmentStatus;
  contentStatus: ContentSyncStatus;
  structureFlags: StructureChangeFlag[]; // 支持同时表达移动+拆分+改写
  tombstones?: Array<{
    lang: 'en' | 'zh';
    blockId: string;
    deletedAt: string;
    baselineSnapshotRef?: string;
  }>;
  syncBaseline?: {
    baselineId: string;                  // 指向 .paper-workbench/baselines/<id>.json
    enFullHash: string;
    zhFullHash: string;
    syncedAt: string;
  };
}
```

> **基线铁律**：**只有双语关系被用户确认同步完成时，才允许推进 `syncBaseline`**。重新解析、打开项目、单侧人工保存、单侧 AI 采纳，一律禁止自动推进对侧同步基线。

### 2.3 两阶段对齐算法
1. **第一阶段：同语言跨版本身份追踪（旧版 EN → 新版 EN；旧版 ZH → 新版 ZH）**
   - ① 强结构锚点匹配（唯一 `\label`、环境类型、章节层级、文件来源）；
   - ② 唯一内容精确匹配（**重复段落即使哈希完全相同，也不得盲目按哈希互认身份**，交由序列位置与上下文消歧）；
   - ③ 锚点间序列对齐（Myers / LCS，识别稳定插入与删除）；
   - ④ 局部模糊匹配（综合文本相似度、相邻锚点、引用集合、公式集合与块类型）；
   - ⑤ 相邻块拆分/合并检测 + 独立移动检测；
   - ⑥ 低置信度歧义保留为 `ambiguous`，暂停相关自动写入，交由前端人工确认/重绑。
2. **第二阶段：双语映射维护**
   - 优先继承既有 `AlignmentGroup` 映射；
   - M1 自动识别简单 `1:N` / `N:1` 并提供手工「合并组 / 拆开 / 重新配对 / 确认同步」API 与界面操作；
   - 删除一侧块时保留 `tombstone`，提示对侧待处理，严禁将对侧误判为 `unpaired` 而反向把已删段落重新生成回来。

---

## 3. 三层保真 IR 与 `LatexAdapter`（及未来 `DocxAdapter`）

### 3.1 三层 IR 架构与无损验收不变量
1. **原始源码层（Source）**：原始字节、UTF-8 编码探测（无法确认 UTF-8 编码的文件 M1 降级为只读）、BOM 原始字节保留、CRLF/LF 换行符保留。所有源码偏移采用**未经换行归一化的原始解码文本 UTF-16 左闭右开区间 `[start, end)`**，禁止切分代理对与破坏组合字符。完整源码 SHA-256 用于提交校验，短哈希仅用于展示。
2. **保真语法层（CST / Token）**：解析正文文本、简单强调命令（`\textbf`/`\emph`/`\textit`）、行内与独立公式（`$...$`/`$$...$$`/`\(...\)`/`\[...\]`/`equation`/`align`/`gather`）、引用与交叉引用（`\cite[...]{...}`/`\ref`/`\eqref`/`\autoref`）、`\label`、注释 `%...`、环境（`figure`/`table`/`itemize`/`enumerate`/`verbatim`）及未识别宏。
3. **展示与编辑层（View IR）**：由**可编辑文本 Span（每个 Span 携带精确 `[start, end)` 与预期源码哈希）**与**受保护原子节点（ProtectedNode）**组成。

> **两条字节级无损硬不变量**：
> 1. **零编辑时，原始文件字节 100% 一致**；
> 2. **局部编辑时，授权修改 Span 区间之外的原始文件字节 100% 一致**（行末 `% comment`、`\cite[p.~3]{key}` 可选参数、`\label`、缩进、CRLF 与 BOM 均不受损）。

### 3.2 M1 可编辑能力矩阵
| 内容类型 | 纯净画布展示 | 原地安全编辑 |
| --- | --- | --- |
| 普通正文 / 标题文本 | 衬线排版渲染 | 支持（按受控文本 Span 局部替换） |
| 简单强调命令内部文本（`\textbf`/`\emph`） | 粗体/斜体渲染 | 支持（保留外层命令边界，仅替换内部文本 Span） |
| 行内与独立数学公式 | KaTeX 实时渲染 | 受保护原子节点（禁止普通文本编辑破坏，需改公式走源码模式） |
| 引用 / 交叉引用（`\cite`/`\ref`） | 可悬停文献胶囊 | 受保护原子节点（显示 `.bib` 标题/作者/年份/摘要） |
| `\label` 与 `%` 注释 | 隐藏或弱化旁注 | 严禁普通文本编辑覆盖 |
| 复杂表格 / TikZ / 未识别宏 / 导言区 | 结构摘要或降级预览 | 明确提示并切换单块源码编辑路径 |

### 3.3 多文件 `ProjectGraph`
- 支持 `\input` / `\include` 嵌套解析，自动检测并阻断循环引入；
- 忽略注释中的伪引入命令与 `verbatim` / `lstlisting` 环境内的文本；
- 显式排除 `zh/` 镜像目录避免英文扫描器二次扫描；
- 区分物理文件与展示实例（同一文件被重复引入时有多个展示实例，但只对应一份物理源码）；
- 指向项目授权目录外部的 `\input` 或 `.bib` 及动态宏路径给出明确诊断信息，不假装完整解析。

### 3.4 未来 `DocxAdapter` 边界（Milestone 3）
`SourceAnchor` 按格式做成可辨识联合类型（`{ format: 'latex', ... } | { format: 'docx', ... }`），DOCX 未来拥有独立的部件/段落/run 路径锚点与 OOXML 补丁，不强行复用 LaTeX 行列偏移；共享层统一逻辑块、展示 IR、可编辑能力、对齐组、批注、版本与变更提案。

---

## 4. 批注、只读审稿、Agent 执行隔离与事务提交

### 4.1 统一批注模型与重定位安全
- 批注主锚点绑定到单语逻辑块 `blockId`，同时记录所属 `groupId`、原始选文 `quote`、前后文上下文（`prefix` / `suffix`）、`baseFileRevisionId` 与选区偏移。
- 发生块拆分时，尝试按选文+前后文精确重定位；**无法唯一定位时，标记为 `anchorState: 'needs_reanchor'` 并保留批注，严禁静默迁移到近似段落**。
- **批注状态机**：`queued → in_progress → awaiting_review → resolved`（可进入 `failed` 或由人工从 `awaiting_review` 驳回重新排队）。**AI 完成改写只将批注推进到 `awaiting_review`，只有人类采纳对应变更或显式标记解决才进入 `resolved`**。

### 4.2 M1 Agent 执行隔离：`structured_readonly` + 轻量不可变 `RunSnapshot`
M1 **彻底废除「先改原稿再回滚」路径**，唯一采用 **`structured_readonly`（只读上下文读取 + 结构化块/Span 级修改提案）**，同时在 `AgentRunner` 接口层预留 M2 的 `isolated_sandbox` 扩展位：
1. **运行前建立不可变 `RunSnapshot`（`.paper-workbench/snapshots/<runId>.json`）**：保存本次任务授权修改的 `allowedBlockIds`、目标块完整原始源码与完整哈希、双语对应块版本、受保护节点清单与占位 ID、相关批注快照、以及上下文文件版本清单。
2. **受控提示与结构化输出**：将 `RunSnapshot` 中的目标块与受保护节点占位符通过 `stdin` 传给 Agent（规避 Windows 命令行长度与转义问题）；Codex 使用 `--sandbox read-only --skip-git-repo-check --json --output-schema <schema>`，**禁用未经授权的项目级 MCP 与外部写工具、绝不自动信任新论文项目、严格禁止 `--ephemeral`**；若无法确认只读隔离能力则拒绝运行，绝不静默降级至可写模式。
3. **Span 级提案优先 + `PatchEngine` 权威校验**：
   - Agent 仅返回建议文本（`replace_text_span` 或无保护节点的 `replace_block_text`，含保护节点占位标识），**无权指定基线哈希、物理偏移或删除/篡改保护节点**；
   - `PatchEngine` 强制拒绝：① 未在 `allowedBlockIds` 授权清单内的 `blockId`；② 删除/篡改保护节点（公式、引用、`\label`、注释）的提案；③ 重复或互相冲突的提案；④ 目标块在运行期间已被外部修改的版本冲突（上下文文件变化则标记 `contextChanged: true` 提示核对）。
4. **AI 主动审稿三层只读防线**：
   - 审稿结果使用独立模型 `ReviewResult`（`PendingChangeset.role` 仅允许 `'writer' | 'translator'`，严禁包含 `'reviewer'`），绝不进入源码提交流程；
   - 审稿返回批注绑定被审稿件版本，若审稿期间原段落被改则标记可能过期。

### 4.3 三套核心状态机与可恢复 `TransactionManager`
1. **AgentRun 状态机**：`queued → preparing → running → collecting → validating → succeeded | failed | cancelling → cancelled`（仅代表获得合法结构化结果，不代表修改原稿）。
2. **Changeset 与 Proposal 三维分离**：
   - Changeset 状态：`pending → partially_applied → completed | stale | conflicted | rejected`；
   - Proposal 严格分离 `decision`（`pending | accepted | rejected`）、`validationStatus`（`valid | stale | conflicted | invalid`）与 `applyStatus`（`not_applied | applying | applied | failed`），包含 `baseRevisionId`、`operation`、`targetBlockIds`、`expectedSourceHash`、`sourcePatch`、`dependencies`、`atomicGroupId`、`appliedRevisionId`。
3. **动态重定位与同文件乱序部分采纳**：
   - 每次采纳前，在项目级串行写入锁内重读磁盘真实内容 → 重新解析当前版本 → 通过 `blockId` 定位当前实际偏移区间 → 校验当前块完整源码 SHA-256 等于提案 `expectedSourceHash` → 内存构造候选文件并重新解析校验保护节点 → 仅通过验证才提交 → 更新所有其余未采纳提案的有效性（**绝不把并发发生的外部修改错误吸收进旧基线**）。
4. **多文件与元数据联合提交日志（Journal）**：
   - 一次采纳可能同时变更 EN 原稿、ZH 原稿、`alignment.json`、`annotations.json`、`changesets/<runId>.json` 与版本索引；
   - 写入前先落盘 `PREPARED` 日志（含各文件前后哈希与备份），依次同目录临时文件原子替换并推进 `APPLYING → COMMITTED`；若中途崩溃，服务重启时自动检测未完成日志进入 `RECOVERY_REQUIRED`（若检测到磁盘文件已被外部再次修改，进入人工恢复确认，绝不强制回滚覆盖）；
   - 所有写请求携带 `expectedRevision` 与持久化 `idempotencyKey`，防双击/重连重复落盘。
5. **`chokidar` 哈希去重监听**：
   - 严禁使用 `isWriting` 布尔锁或延时屏蔽；每次内部写入记录预期完整 SHA-256，收到 `chokidar` 事件后重读内容比对预期哈希——一致则去重，不一致则识别为真实外部编辑，触发增量重解析与待审提案失效重算。

### 4.4 本地 CLI Agent Provider 能力契约
- 每个 Provider 实现统一契约：`detect`（安装路径与版本）、`capabilities`、`healthCheck`（区分未安装 / 版本不兼容 / 未认证 / 可用 / 运行中 / 失败）、`run`、`stream`（增量 `StringDecoder('utf8')` + JSONL 分帧 + 统一内部事件 `RunStarted / SessionBound / TextDelta / ToolStarted / ToolCompleted / UsageReported / ResultReceived / RunFailed / RunCompleted`）、`cancel`（macOS 进程组 / Windows 进程树优雅终止与强杀）、`resume`（强校验 provider/version/projectId/role/permissionMode/sandbox 一致，禁止隐式恢复上次会话）。
- CLI 协议基线（经本机实测与官方文档核对）：
  - **Codex**：`codex exec --cd <dir> --sandbox read-only --skip-git-repo-check --json --output-schema <file>`（输入走 stdin，解析 `thread.started` 的 `thread_id`，严禁 `--ephemeral`）。
  - **OpenCode（M2）**：`opencode run --format json`（区分新会话与 `--session`）。
  - **AGY（M2）**：`agy --print --output-format stream-json --mode plan`（按目标版本核验 `--conversation` 恢复参数）。
- **Windows 兼容**：统一可执行入口解析器（解析 `.cmd` 对应的 Node 入口或原生二进制，禁止全局 `shell: true`）；大量论文文本走 stdin / 受控临时文件。

---

## 5. 本地 Web 安全边界与核心 API 契约

### 5.1 安全红线
1. **仅监听回环地址 `127.0.0.1`**，禁止默认绑定 `0.0.0.0`。
2. **HTTP 会话认证 + 单次 WebSocket Ticket**：
   - 服务端启动生成高熵随机会话 Token，校验精确白名单 `Host` 与 `Origin`（Vite 开发服务器同样禁止 `allowedHosts: true`，通过同源代理转发 API，不向公开构建产物硬编码长期凭证）；
   - WebSocket 通过已认证 HTTP 接口 `POST /api/ws-ticket` 换取短期单次有效 ticket，建连校验 ticket + Host + Origin 后立即作废，断线重连重新申请。
3. **目录浏览与项目读取权限分离**：
   - 目录浏览接口仅返回受限授权根目录下的子目录名称与基本元信息，不返回文件内容、不递归扫描用户主目录；
   - 打开项目确认后发放 `projectId`，后续一切文件读写仅接受 `projectId` + 相对路径，每次读写前经 `realpath` 与规范化前缀校验阻断 `..`、符号链接、Windows junction、大小写与前缀碰撞逃逸；
   - 禁止前端指定任意 CLI 路径、任意命令行参数或任意绝对写入路径；项目内外部 `SKILL.md` 默认未信任，需用户显式确认启用。

### 5.2 核心 API 能力矩阵
- **Bootstrap / Auth**：`GET /api/health`、`POST /api/ws-ticket`、`GET /api/providers`
- **Project & HostBridge**：`GET /api/fs/roots`、`GET /api/fs/list`、`POST /api/projects/probe`（只读探测）、`POST /api/projects/open`、`POST /api/projects/open-sample`、`GET /api/projects/:id/state`、`POST /api/projects/:id/rescan`
- **Document & Safe Edit**：`GET /api/projects/:id/document`、`POST /api/projects/:id/blocks/:blockId/edit`（携带 `expectedRevision` + `expectedSourceHash` + `idempotencyKey`）
- **Alignment**：`POST /api/projects/:id/alignment/confirm-sync`、`POST /api/projects/:id/alignment/regroup`（合并/拆分/重绑组）
- **Annotation**：`GET/POST/PATCH/DELETE /api/projects/:id/annotations`（支持排队/取消排队/重新定位）
- **AgentRun & Changeset**：`POST /api/projects/:id/runs`（支持 `mock` 确定性测试 Provider 与真实 `codex`）、`POST /api/projects/:id/runs/:runId/cancel`、`GET /api/projects/:id/runs/:runId/events`（断线补发）、`GET /api/projects/:id/changesets`、`POST /api/projects/:id/changesets/:runId/proposals/:proposalId/decide`（携带 `expectedRevision` + `idempotencyKey`）
- **Glossary & Recovery**：`GET/POST/DELETE /api/projects/:id/glossary`、`GET /api/projects/:id/recovery`、`POST /api/projects/:id/recovery/resolve`

---

## 6. 视觉审美与交互设计系统（Editorial Paper Studio）

### 6.1 视觉定调
现代学术纸质编辑感——极度克制、低饱和、高可读排版，严禁霓虹渐变、发光边框、厚重阴影卡片或廉价后台模板感。

### 6.2 色彩 Tokens（CSS Variables）
- **暖白纸面主题（默认 Light）**：纸面 `#FAF9F6`、Chrome `#F3F1EC`、浮层 `#FFFFFF`、正文墨色 `#1F2328`、次要字 `#575C65`、弱化元信息 `#848992`、细边 `#E5E0D5`、虚线 `#EFECE4`、悬停 `#F5F2EA`。
- **护眼深色主题（Dark）**：纸面 `#17181B`、Chrome `#1D1F24`、浮层 `#23262C`、正文墨色 `#E6E4DF`、次要字 `#A7ACB6`、弱化字 `#767C87`、边框 `#2D3038`。
- **低饱和语义色**：
  - 人类批注（Amber）：`#FEF3C7` / 边 `#D97706` / 字 `#92400E`（Dark 半透琥珀）；
  - AI 审稿（Indigo）：`#E8EDFF` / 边 `#4F46E5` / 字 `#3730A3`（Dark 半透靛蓝）；
  - 待同步（Warm Gold）：`#FEFCE8` / 边 `#CA8A04`；
  - Diff 增删：增 `#DCFCE7` (`#166534`) / 删 `#FEE2E2` (`#991B1B`)。

### 6.3 排版与布局
- 英文正文：`Newsreader`, `Source Serif 4`, `Georgia`, serif（`16px` / `1.72`）；
- 中文正文：`Noto Serif SC`, `Source Han Serif SC`, `Songti SC`, serif（`15.5px` / `1.82` / `0.015em`）；
- UI 控件：`Inter`, `-apple-system`, `PingFang SC`, `Microsoft YaHei`, sans-serif（`12–13px`）；
- 源码/日志：`JetBrains Mono`, `SF Mono`, monospace（`12px`）。
- **首次打开页**：克制居中单栏——路径输入框 + 「浏览本地目录」「打开项目」按钮 + 最近论文列表 + 底部「打开示例双语论文」入口。
- **主工作台**：
  - 极简顶栏（48px）：项目名 + `LaTeX` 徽章 + 章节切换 | `纯净对照 / LaTeX 源码` + `EN ⇄ ZH` 左右互换 | 同步概览 + 术语表 + 主题切换 + `派发批注队列 (N)`；
  - 核心 50/50 对齐画布：以 `AlignmentGroup` 为行单位渲染 2 列 CSS Grid（支持 `1:2` / `2:1` 组内自然堆叠且组顶对齐），内置 KaTeX 公式渲染、`\cite` 文献胶囊悬停卡片、术语下划线、受控原地轻度编辑（受保护节点锁死不破坏）、人类批注与 AI 审稿批注卡片、块级双语 Diff 词级增删高亮与 `✓ 采纳落盘` / `✕ 驳回` 按钮；
  - 底部紧凑 Agent & Skill 栏 + 可展开实时事件日志抽屉（含 `session_id` 与 `codex resume` 复制提示）。

---

## 7. Milestone 1 渐进实施里程碑（M1.0 – M1.7）与 24 项发布阻断测试

### 7.1 分步实施计划
- **M1.0**：pnpm monorepo、严格 TypeScript、`packages/shared` 完整 Schema、路径安全与本地认证框架、含困难语料的 `examples/sample-paper/`（多文件 `\input`、含 `\textbf`+`\cite[p.~3]{...}`+`% comment`+`\label` 段落、两段重复模板文本、`1:2` 对齐组、预置术语/人类批注/AI 审稿批注）。
- **M1.1**：`LatexAdapter` 三层保真 IR + `ProjectGraph` + `.bib` 解析，通过零编辑字节一致与局部编辑越界零修改验证。
- **M1.2**：`AlignmentEngine` 三身份追踪、两阶段对齐、`AlignmentGroup`（含 1:N/N:1）、三维状态机、tombstone 与基线不变量。
- **M1.3**：Editorial Paper Studio 50/50 画布、暖白/深色双主题、EN ⇄ ZH 互换、KaTeX 公式、文献胶囊、首次打开页与项目探测流程。
- **M1.4**：按能力矩阵实现受控原地轻度编辑、批注创建/重定位、`chokidar` 哈希去重监听与 `TransactionManager` 唯一落盘入口。
- **M1.5**：`RunSnapshot`、`PatchEngine`、Pending Changeset 与多文件/元数据提交日志，先用确定性 `MockProvider` 跑通全部 6 种乱序部分采纳、外部冲突与崩溃恢复测试。
- **M1.6**：真实 `CodexProvider`（`--sandbox read-only --skip-git-repo-check --json --output-schema`，禁 `--ephemeral`，增量 UTF-8 分帧、进程树取消与会话记录）+ 实时日志抽屉与 WebSocket 断线补发。
- **M1.7**：故障注入、安全测试、全套 24 项阻断测试与真机前后端端到端验收。

### 7.2 24 项发布阻断验收测试（Vitest 自动化 + 端到端实测）
| 编号 | 场景 | 必须满足的结果 |
| --- | --- | --- |
| T01 | 在第一段前插入新段落 | 后续双语映射与批注 `blockId` 身份不变 |
| T02 | 删除一个已有英文段落 | 产生 tombstone，中文侧保留删除待处理状态，不反向再生 |
| T03 | 一段拆成三段 | 后续段落不发生连锁错位 |
| T04 | 相邻段落合并 | 原有批注可追溯 |
| T05 | 两段文本完全相同 | 不错误继承另一段身份 |
| T06 | 关闭并重新打开项目 | `blockId`、`groupId`、批注与基线保持稳定 |
| T07 | 同文件 3 提案先采纳 A → 再 C → 最后 B | 三处均经动态重定位写入正确位置 |
| T08 | 3 个独立提案的全部 6 种采纳顺序 | 6 种排列最终源码字节完全一致 |
| T09 | Agent 运行期间外部编辑同一段 | 采纳时检测哈希不符并标冲突，绝不覆盖用户内容 |
| T10 | Agent 运行期间外部编辑其他段 | 保留外部修改，安全重定位并应用提案 |
| T11 | 多文件提交进行一半时模拟崩溃 | 重启后检测未完成日志进入恢复流程 |
| T12 | AI 审稿模式尝试产出修改 | `ReviewResult` 与三层防线拦截，原稿保持零改动 |
| T13 | 局部编辑含公式、引文参数和行末注释的段落 | 授权 Span 外原始字节 100% 一致（含 CRLF/BOM 保留） |
| T14 | CLI 输出中文 UTF-8 跨分片缓冲区 | 增量解码与 JSONL 分帧正确无乱码 |
| T15 | 含中文与空格的路径（含 Windows 风格路径规范化单测） | 打开、解析、相对路径归一化与参数数组调用均正常 |
| T16 | WebSocket 断线后重连 | 换取新 ticket、按事件序号补发、幂等键防重复提交 |
| T17 | Agent 返回未授权的合法 `blockId` | `PatchEngine` 拒绝生成可采纳补丁 |
| T18 | 结构化提案删除引用或篡改保护公式占位 | `PatchEngine` 拒绝提案 |
| T19 | Agent 运行期间上下文文件发生变化 | 检测到版本变化并标记提示 |
| T20 | 只读任务检测到未经授权的外部写工具配置 | 禁用或拒绝启动，绝不静默降级至可写模式 |
| T21 | 原稿已写入但元数据落盘前模拟崩溃 | 重启后依据提交日志恢复一致状态 |
| T22 | 跨来源网站访问本地 HTTP / WS 服务 | 拒绝访问（403 / 401） |
| T23 | 项目内符号链接指向授权目录外部 | `realpath` 校验拒绝越界访问 |
| T24 | 块拆分后划词批注无法唯一定位 | 保留批注并标 `needs_reanchor`，不自动乱挂 |

---

## 8. 后续里程碑概览（M2 – M4）
- **Milestone 2**：`OpenCode` / `AGY` Provider、多角色路由与可选快速翻译 API；完整双向同步（单块/批量/三方冲突合并）；AI 主动审稿工作流；内置 6 套学术预设 + 外部 `SKILL.md` 信任与导入；本地 `tectonic`/`latexmk` 编译 PDF 预览与可选 `isolated_sandbox` 编译报错自修复。
- **Milestone 3**：纯 TypeScript `DocxAdapter` 保真读写；大纲与 Storyline 贡献矩阵模式；Rebuttal 审稿意见拆解与 Response Letter 联动模式。
- **Milestone 4**：基于 `HostBridge` 封装 Electron / Tauri 跨平台桌面端（macOS `.dmg` + Windows `.exe`）。

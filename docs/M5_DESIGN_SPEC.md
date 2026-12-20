# AI 双语论文写作台 — M5 架构设计规范：开放式 AgentCatalog、ACP 协议与 Code-to-Paper 从零写论文（v4.0 终审定稿）

> 本文档承接 [DESIGN_SPEC.md](DESIGN_SPEC.md)、[M2_DESIGN_SPEC.md](M2_DESIGN_SPEC.md) 与 [M3_M4_DESIGN_SPEC.md](M3_M4_DESIGN_SPEC.md)，经主审 Astra 终审 **Accept**。
> **核心架构原则**：用户可以自由更换任何国内外模型与 Agent，同时完整保留自己的研究材料、可信证据、论文原稿、批注、版本历史及写作工作流。

---

## 1. 开放式协议驱动 `AgentCatalog` 与四角色路由（M5.0 / M5.2 / M5.3）

### 1.1 解除 Provider 硬编码与五对象分离
彻底移除共享类型、服务端与前端中的固定厂商联合枚举，拆分为五个独立对象：
- `AgentDefinition`（内置或受控自定义 Agent 静态定义）
- `ProviderConnection`（本机安装路径、API 地址、凭据引用）
- `ModelProfile`（实际模型、上下文预算、输出能力、推理位置可信态 `local_verified | remote_declared | gateway_restricted | unknown`）
- `VerifiedCapabilities`（经实测探针验证的实际能力与安全等级 `L1 | L2 | L3`，绑定真实路径/二进制摘要/版本/启动参数/沙箱策略版本，**注册表记录绝无权自报 L2**）
- `RoleBinding`（项目内四角色当前绑定的连接与模型，项目内 `.paper-workbench/` 仅保存引用，安装级凭据与验证记录留在用户级配置与系统凭据服务）

### 1.2 三大接入协议族
1. **ACP 标准协议族（`Agent Client Protocol`, JSON-RPC 2.0 over stdio）**：
   - 实现完整 `AcpClient` 状态机（`spawn → initialize → capability negotiation → auth check → session/new → session/prompt → session/update* → prompt response → structured output validation → completed`），增量 UTF-8 按行分帧、严格区分客户端/Agent 双向请求 ID、`agent_message_chunk` 与工具/推理事件分离、未知请求拒绝、取消丢弃迟到结果；
   - 默认声明 `fs.readTextFile: false`（按需仅工作台代理片段）、`fs.writeTextFile: false`、`terminal: false`、空 MCP 列表；收到 `session/request_permission` 时按规范选择安全拒绝选项的 `optionId` 返回 `selected`（若无拒绝选项立即终止本轮任务）；
   - **独立 `SandboxExecutor`（不直接复用 `build.ts` 的 TeX Seatbelt Profile）**：按策略禁止写入原稿与实验代码、禁止读取未授权目录与工作台私有状态、禁止连接外部未沙箱 daemon、禁止加载全局插件/MCP；首批正式适配并实测 `opencode acp`、`agy acp --stdio --process-per-session`，支持自定义 ACP Agent 注册（受控白名单：原生选择器/服务端可信探测、禁止任意 Shell/安装脚本/解析脚本、禁止从论文目录或 `SKILL.md` 自动注册、必须经实测 T40 扩展矩阵定级）。
2. **结构化 CLI 适配族**：
   - 预置本机探测目录：`Codex CLI`（正式支持）、`Claude Code`、`Gemini CLI`、`Qwen Code（通义）`、`Kimi CLI`、`ZCode（智谱）`、`OpenCode CLI`、`AGY CLI`；
   - 明确区分四状态：`已发现安装 → 协议兼容 → 权限验证通过 → 可执行指定任务`，未通过验证者保留目录与状态显示，禁止处理正式论文与实验材料。
3. **L1 零工具 Direct API 预设库（13 类国内外模型服务 + 自定义）**：
   - 静态内置预设（启动不自动联网、不内置密钥）：**DeepSeek、通义千问 (DashScope)、Kimi (Moonshot)、智谱 GLM、火山方舟 (豆包)、MiniMax、硅基流动 (SiliconFlow)、OpenAI、Anthropic、Gemini、OpenRouter、本机 Ollama、LM Studio** + 用户自定义 API；
   - 原生多协议适配器：`openai_chat`、`openai_responses`、`anthropic_messages`（不强迫 Anthropic 走测试兼容层）、`gemini_generate_content`、`ollama_native`，共享 Keychain/DPAPI 凭据隔离、双模式 SSRF 防护、聚合网关下游限制（如 OpenRouter `provider.only`/`allow_fallbacks`）与本机端口云端模型透明标注（R50）。

### 1.3 四角色自由混搭与隔离流转
- **Analyst（代码分析）**：产出候选 `CodebaseBlueprint` / `Evidence`，**不可生成正文补丁**；
- **Writer（主笔起草）**：产出结构化 `Draft IR` / `Pending Changeset`；
- **Reviewer（交叉审稿）**：独立交叉审稿、事实核查与 Rebuttal 拆解，产出 `ReviewResult`，**不默认继承 Writer 私人会话与未授权源码**；
- **Translator（双语同步）**：产出目标侧 `TranslationProposal`。
- 角色间仅交换经人类确认的研究资产与已提交正文版本，授权绑定「项目 + 任务 + 角色 + 连接 + 模型 + 目的地 + ContextBundle 摘要 + 数据类别 + 策略版本」，**任何范围扩大须重新授权，真实 AI 失败严禁静默回退 Mock 或切换服务**。

---

## 2. Code-to-Paper：受控代码库分析 → 真实 AI 从零起草双语 LaTeX（M5.1 / M5.4 / M5.5 / M5.6）

### 2.1 「工作台代理检索，AI 分析」与最小披露
模型默认**不直接获得完整实验目录的任意读取权限**，改为五模块代理管线：
- `MaterialsGrant`（只读目录授权、防与可写论文目录重叠、撤销）；
- `MaterialsIndexer`（安全清单索引：允许源码/README/配置/脱敏汇总指标，**不粗暴按 `*key*`/`*token*` 误杀 `tokenizer.py`/`keypoint.py`**，强制排除 `.env`/私钥/凭据/大权重 `.pt/.ckpt/.safetensors`/原始隐私数据集，Notebook 仅取选定代码与文本单元不含附件输出）；
- `ContextBroker`（按用户勾选范围提取不可变 `ContextBundle`、内容级凭据/隐私/私有路径脱敏、Token 预算控制；AI 如需补充代码可返回结构化 `MaterialRequest` 经工作台与授权核验后补充）；
- `DisclosureManifest`（绑定不可变内容包、目标服务方与数据类别，任何文件变动或服务变更使旧授权失效）；
- `EvidenceVerifier`（**模型只返回候选片段 ID、解释与建议论断；真实文件路径、行号、原始摘录、文件哈希与片段哈希全部由工作台基于不可变快照重建**）。

### 2.2 证据分类与论断级校验（升级第 11 条红线）
- 证据严格区分类型：`implementation` / `configuration` / `execution` / `measurement` / `aggregate` / `literature` / `human_assertion`，绝不把代码默认值写成“所有实验均采用该值”；
- 引入 `ClaimSupport`（主体 + 数据集 + 划分 + 指标 + 数值 + 单位 + 聚合方式 + Evidence ID），校验数值与数据集/模型/指标/单位的对应关系，区分百分比与百分点、均值与最佳值；
- 草稿风险分级：`supported` / `needs_review` / `gap` / `contradicted` / `stale`；无证据实验结果绝不得伪装已验证事实落盘。

### 2.3 结构化 `Draft IR`、受控 LaTeX Serializer 与 `ManuscriptPlan`
- AI 不直接输出任意原始 LaTeX 源码，而是输出共享公式/表格数据/引用/交叉引用/证据骨架的双语 `DraftBlock`（支持 `section` / `subsection` / `paragraph` / `equation` / `table` / `figure` / `citation` / `cross-reference`），经 `EvidenceVerifier` 核查与受控 LaTeX Serializer 生成源码，再由 `LatexAdapter` 回解析验证，拒绝任意未授权宏、导言区命令或外部路径；
- 引入 `ManuscriptPlan`：支持空白模板合法起始插入区间与已有章节模板防重，推荐生成顺序 `Method → Experiments → Results → Related Work → Introduction → Conclusion → Abstract/Title → 全文一致性只读审查`；
- 升级多章节版本验证为三层（插入区间锚点版本 + 实际依赖材料/术语/大纲/前序章节版本 + 目标文件物理版本），支持多章节乱序采纳与依赖过期传播；
- **Rebuttal 同步接通真实 AI**（`decompose_reviews` / `draft_response` / `verify_response`，审稿意见纳入独立 `DisclosureManifest`）。

---

## 3. M5 施工阶段（M5.0–M5.7）与新增阻断测试（T109–T164）
- **M5.0–M5.3**：`AgentCatalog` 五对象解耦 + 四角色路由 + 迁移 → `MaterialsIndexer` / `ContextBroker` / `DisclosureManifest` / `EvidenceVerifier` → `AcpClient` + 独立 `SandboxExecutor` + T40 扩展矩阵 → 13 类国内外 API 预设 + 5 种原生协议适配 + Agent 设置中心 UI。
- **M5.4–M5.7**：真实 AI `CodebaseBlueprint` 与证据人工确认 → `Draft IR` + 受控 LaTeX Serializer + `ManuscriptPlan` 整篇双语章节起草与审核 → 真实 AI Rebuttal → **T109–T164（56 项新增阻断测试）**、受控实验样本真 AI 端到端全链路验收（T142）、以及重新打包实测最新轻量 **`Paper Studio.app` & `.dmg`**（T144 / T164）。

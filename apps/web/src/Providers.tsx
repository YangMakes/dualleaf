import {
  roleName,
  unified,
  current,
  local,
  preferences,
  selectedModel,
  status,
} from "./agents";
export { roleName } from "./agents";
import { Dot, Modes, type SwitchProps } from "./AgentSwitch";
import { ModelPicker } from "./ModelPicker";
import { useAgents, type ModelAccess } from "./useAgents";
import { useState } from "react";
import {
  roles,
  services,
  protocols,
  type AgentRole,
  type Connection,
  type Directory,
  type ProviderInfo,
  type Protocol,
} from "@paper/shared";
import { api } from "./api";
import { X, Plus, ShieldCheck, ArrowUpRight } from "lucide-react";
export type Routes = Record<AgentRole, string>;
const labels = {
  analyst: "代码分析",
  writer: "主笔",
  reviewer: "审稿人",
  translator: "翻译同步官",
};
export function permission(name: string, d?: Directory, role?: AgentRole) {
  const item = d?.items.find((i) => i.name === name);
  if (!item?.ready) throw Error("服务尚未通过验证，请查看角色设置");
  const choice = role && d?.ui?.choices?.[role];
  const selection =
    choice && choice.agent === name ? choice.selection : undefined;
  if (
    !confirm(
      "本次任务将提交所选论文文本、对应块、版本信息、术语和批注，修复任务包含脱敏诊断，使用 Skill 时包含其全文。\n" +
        item.target +
        " · " +
        (selection?.modelId ?? item.profile?.model ?? item.version) +
        (selection?.reasoningEffort ? " · " + selection.reasoningEffort : "") +
        "\n是否授权本次推理？",
    )
  )
    throw Error("已取消授权");
  return {
    remoteConsent: true,
    binding: item.binding ?? (name === "api" ? d?.binding : undefined),
  };
}
export function WelcomeRouting({ close }: { close: () => void }) {
  const a = useAgents();
  return (
    <Routing
      {...a.switchProps}
      routes={a.routes}
      choose={a.choose}
      inherited={a.inherited}
      saveStatus={a.saveStatus}
      error={a.error}
      refresh={a.report}
      close={close}
    />
  );
}
const custom = {
  id: "custom",
  name: "自定义 API",
  endpoint: "",
  protocol: "openai_chat" as const,
};
export function Routing({
  agent,
  pickAgent,
  changeUI,
  d,
  routes,
  choose,
  models,
  loading,
  refreshModels,
  saveStatus,
  error,
  inherited,
  refresh,
  close,
}: SwitchProps &
  ModelAccess & {
    d?: Directory;
    routes: Routes;
    choose: (
      r: AgentRole,
      k: string,
      model?: import("@paper/shared").ModelChoice,
    ) => void;
    inherited: boolean;
    saveStatus: string;
    error: string;
    refresh: (d: Directory) => void;
    close: () => void;
  }) {
  const [tab, select] = useState("我的 Agent"),
    [windowSize, windowTokens] = useState(""),
    [busy, setBusy] = useState(""),
    [preset, pick] = useState(""),
    [protocol, setProtocol] = useState<Protocol>("openai_chat"),
    [only, restrict] = useState(""),
    [bin, setBin] = useState(""),
    [family, setFamily] = useState("cli"),
    [args, params] = useState("--json"),
    [notice, show] = useState("");
  const [config, set] = useState<Connection>({
    mode: "cloud_https",
    endpoint: "",
    model: "",
    maxTokens: 4096,
    maxBytes: 512000,
    timeoutMs: 90000,
    pricePerMillion: 0,
    maxCost: 0,
  });
  const reload = async () => refresh(await api<Directory>("providers"));
  async function register(input: object) {
    if (
      !confirm(
        "确认登记此连接？信任本机模式下，登记的本机程序可直接执行。\n" +
          (bin && tab === "添加 Agent"
            ? bin
            : config.endpoint + " · " + config.model),
      )
    )
      return;
    const { id } = await api<{ id: string }>("providers/register", {
      ...input,
      confirm: true,
    });
    show(
      "已登记 " +
        id +
        "。API 凭据可在终端使用 pnpm start --key --connection=" +
        id +
        " 录入。",
    );
    pick("");
    select("我的 Agent");
    await reload();
  }
  async function probe(row: ProviderInfo) {
    if (
      !confirm(
        "使用固定的公开 JSON 样本进行一次测试。API 连接会向所选服务发起可能计费的请求。\n" +
          row.target,
      )
    )
      return;
    setBusy(row.name);
    try {
      await api("providers/probe", { id: row.name, confirm: true });
      await reload();
    } finally {
      setBusy("");
    }
  }
  const groups = unified(d),
    all = groups.map((g) => g.row);
  const ui = preferences(d);
  const options = groups.filter(
    (g) => new Set(g.items.map((i) => i.protocol)).size > 1,
  );
  const trusted = d?.mode === "trusted";
  async function change(mode: "strict" | "trusted") {
    setBusy("mode");
    try {
      refresh(
        await api<Directory>("providers/security", { mode, confirm: true }),
      );
      show(
        mode === d?.mode
          ? "已清除本机记住的授权"
          : "模式已保存，先前的自动授权已清除。",
      );
    } finally {
      setBusy("");
    }
  }
  const modes = (
    <div className="mode-switch">
      <ShieldCheck size={17} />
      <button
        className={trusted ? "selected" : ""}
        disabled={!!busy || trusted}
        onClick={() => change("trusted")}
      >
        信任本机模式
      </button>
      <button
        className={!trusted ? "selected" : ""}
        disabled={!!busy || !trusted}
        onClick={() => change("strict")}
      >
        严格沙箱模式
      </button>
      <span>
        {trusted
          ? "沿用本机 Agent 登录与配置 · 可能远程推理 · 原稿改动逐项审核"
          : "仅限验证连接 · 精细片段代理 · 逐次授权"}
      </span>
    </div>
  );

  const servicesPanel = (
    <>
      <h3>
        模型服务 <small>13 个静态预设 · 按需连接</small>
      </h3>
      <div className="model-list">
        {[...services, custom].map((x) => (
          <button
            key={x.id}
            onClick={() => {
              pick(x.id);
              set({
                ...config,
                endpoint: x.endpoint ?? "",
                mode: x.endpoint?.startsWith("http:")
                  ? "local_endpoint"
                  : "cloud_https",
              });
              setProtocol(x.protocol as Protocol);
              restrict("");
              select("模型服务");
            }}
          >
            {x.name}
            <ArrowUpRight size={14} />
          </button>
        ))}
      </div>
    </>
  );
  const row = (x: ProviderInfo) => (
    <div key={x.name} className="agent-line cap">
      <button
        disabled={!x.ready}
        aria-pressed={agent === x.name}
        onClick={() => pickAgent(x.name)}
      >
        <strong>{roleName(x)}</strong>
        {!local(x) && x.profile && <small>{x.profile.model}</small>}
      </button>
      <div className="space" />
      <Dot item={x} />
      {!x.trusted &&
        (x.name.startsWith("agent-") || (x.protocol === "acp" && x.path)) && (
          <button disabled={!!busy} onClick={() => probe(x)}>
            {busy === x.name ? "验证中…" : "验证"}
          </button>
        )}
    </div>
  );
  return (
    <section className="studio-panel routing">
      <div className="studio-head">
        <div>
          <small>AGENT CATALOG</small>
          <h2>角色与模型</h2>
        </div>
        <div className="space" />
        {["我的 Agent", "添加 Agent", "模型服务", "安全与数据"].map((x) => (
          <button
            key={x}
            className={tab === x ? "selected" : ""}
            onClick={() => {
              select(x);
              pick("");
            }}
          >
            {x}
          </button>
        ))}
        <button
          disabled={saveStatus === "保存中…"}
          aria-label="关闭角色设置"
          onClick={close}
        >
          <X />
        </button>
      </div>
      <div className="studio-body">
        {(tab === "我的 Agent" || tab === "安全与数据") && modes}
        {notice && <p className="notice">{notice}</p>}
        {tab === "我的 Agent" && (
          <>
            <div className="preset-hint">
              提前设置各角色的 Agent、模型和思考强度，所有项目共用。
              <span role="status">{error || saveStatus}</span>
            </div>
            <div className="four-roles">
              {roles.map((r, i) => {
                const x = current(d, routes[r]),
                  id = x?.name ?? "",
                  selection = selectedModel(d, models, r, id);
                const render = (item: ProviderInfo) => (
                  <option
                    key={item.name}
                    value={item.name}
                    disabled={!item.ready}
                  >
                    {roleName(item)}
                    {!local(item) && item.profile
                      ? " · " + item.profile.model
                      : ""}
                    {status(item) !== "可用" ? " · " + status(item) : ""}
                  </option>
                );
                const apis = all.filter(
                  (item) =>
                    !local(item) && (item.name !== "api" || r === "translator"),
                );
                return (
                  <div key={r} data-role={r}>
                    <small>
                      0{i + 1}　{r.toUpperCase()}
                    </small>
                    <h2>
                      <label htmlFor={"preset-" + r}>{labels[r]}</label>
                    </h2>
                    <select
                      id={"preset-" + r}
                      aria-label={labels[r]}
                      value={id}
                      disabled={!d}
                      onChange={(e) => choose(r, e.target.value)}
                    >
                      {!x && (
                        <option disabled value="">
                          {!d
                            ? "检测中…"
                            : routes[r] === "unbound"
                              ? "选择 Agent"
                              : "请重新选择"}
                        </option>
                      )}
                      <optgroup label="本机 Agent">
                        {all.filter(local).map(render)}
                      </optgroup>
                      {!!apis.length && (
                        <optgroup label="模型 API">{apis.map(render)}</optgroup>
                      )}
                    </select>
                    <ModelPicker
                      key={id}
                      prefix={labels[r]}
                      models={models[id] ?? []}
                      selection={selection}
                      choose={(v) => choose(r, id, v)}
                      refresh={() => refreshModels()}
                      loading={loading}
                      disabled={!x?.ready || loading}
                    />
                    <small className="role-source">
                      {!x
                        ? "选择服务后可设置模型"
                        : r === "translator" && inherited
                          ? "默认沿用主笔，可单独选择"
                          : x.name === "codex"
                            ? "OpenAI · 远程推理"
                            : local(x)
                              ? "本机调用 · 可能远程推理"
                              : x.localEndpoint
                                ? "本地模型接口"
                                : "远程 API"}
                    </small>
                  </div>
                );
              })}
            </div>
            <div className="catalog-grid unified">
              <div>
                <h3>
                  本机 Agent <button onClick={reload}>重新检测</button>
                </h3>
                {!d && "正在检测本机安装…"}
                {all.filter(local).map(row)}
                <button
                  className="new-agent"
                  onClick={() => select("添加 Agent")}
                >
                  <Plus />
                  添加自定义 Agent / API
                </button>
              </div>
              <div>
                <h3>
                  当前使用　{roleName(current(d, agent))}
                  <Modes d={d} changeUI={changeUI} />
                </h3>
                <p>可用表示已具备启动条件。登录、订阅和额度以实际调用为准。</p>
                <details className="agent-group">
                  <summary>模型 API</summary>
                  {all.filter((i) => !local(i) && i.name !== "api").map(row)}
                  {servicesPanel}
                </details>
                <details className="agent-group">
                  <summary>高级设置</summary>
                  <p>
                    默认优先使用本机原生入口。只在投递前检测兼容性，不重复发送。
                  </p>
                  {options.map((g) => (
                    <label key={g.key}>
                      {roleName(g.row)}
                      <select
                        value={ui.transport[g.key] ?? "auto"}
                        onChange={(e) =>
                          changeUI({
                            ...ui,
                            transport: {
                              ...ui.transport,
                              [g.key]: e.target.value as "cli" | "acp" | "auto",
                            },
                          })
                        }
                      >
                        <option value="auto">自动推荐 (Auto)</option>
                        {(["cli", "acp"] as const).map((key) => (
                          <option key={key} value={key}>
                            {key.toUpperCase()}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                  {groups
                    .flatMap((g) => g.items)
                    .filter((i) => i.protocol === "acp" && i.path && !i.trusted)
                    .map((i) => (
                      <button key={i.name} onClick={() => probe(i)}>
                        验证 {roleName(i)} · ACP
                      </button>
                    ))}
                </details>
                <button onClick={() => select("安全与数据")}>
                  <ShieldCheck />
                  查看权限与数据去向
                </button>
              </div>
            </div>
          </>
        )}
        {tab === "模型服务" && (
          <div className="configure">
            {!preset ? (
              servicesPanel
            ) : (
              <>
                <h2>
                  {services.find((x) => x.id === preset)?.name ?? custom.name}
                </h2>
                <details>
                  <summary>高级设置</summary>
                  <label>
                    协议
                    <select
                      disabled={preset !== "custom"}
                      value={protocol}
                      onChange={(e) => setProtocol(e.target.value as Protocol)}
                    >
                      {protocols.map((x) => (
                        <option key={x}>{x}</option>
                      ))}
                    </select>
                  </label>
                </details>
                <label>
                  推理入口
                  <select
                    disabled={preset !== "custom"}
                    value={config.mode}
                    onChange={(e) =>
                      set({
                        ...config,
                        mode: e.target.value as Connection["mode"],
                      })
                    }
                  >
                    <option value="local_endpoint">
                      回环端口 · 下游未核验
                    </option>
                    <option value="cloud_https">远程 HTTPS</option>
                  </select>
                </label>
                {(
                  [
                    "endpoint",
                    "model",
                    "pricePerMillion",
                    "maxCost",
                    "timeoutMs",
                    "maxTokens",
                    "maxBytes",
                  ] as const
                ).map((k, i) => (
                  <label key={k}>
                    {
                      [
                        "完整服务地址",
                        "实际模型",
                        "每百万 Token 最高单价 (USD)",
                        "单次预算 (USD)",
                        "超时 (ms)",
                        "输出 Token 上限",
                        "响应字节上限",
                      ][i]
                    }
                    <input
                      disabled={i === 0 && preset !== "custom"}
                      type={i < 2 ? "text" : "number"}
                      value={config[k]}
                      onChange={(e) =>
                        set({
                          ...config,
                          [k]: i < 2 ? e.target.value : Number(e.target.value),
                        })
                      }
                    />
                  </label>
                ))}
                <label>
                  上下文窗口（Token，可留空自动估算）
                  <input
                    type="number"
                    min={4096}
                    max={2000000}
                    value={windowSize}
                    placeholder="按模型名称估算"
                    onChange={(e) => windowTokens(e.target.value)}
                  />
                </label>
                {config.endpoint.includes("openrouter.") && (
                  <label>
                    指定下游，英文逗号分隔，禁回退
                    <input
                      value={only}
                      onChange={(e) => restrict(e.target.value)}
                    />
                  </label>
                )}
                <button
                  className="primary"
                  onClick={() =>
                    register({
                      family: "api",
                      contextTokens: windowSize
                        ? Number(windowSize)
                        : undefined,
                      preset,
                      protocol,
                      config,
                      only: only
                        .split(",")
                        .map((v) => v.trim())
                        .filter(Boolean),
                    })
                  }
                >
                  登记连接
                </button>
              </>
            )}
          </div>
        )}
        {tab === "添加 Agent" && (
          <div className="configure">
            <h2>登记本机 Agent</h2>
            <p>
              从本机可信安装目录解析独立二进制文件，绑定完整摘要。仅接受固定参数，不支持任意
              Shell 命令。本机信任将沿用程序自身配置。
            </p>
            <label>
              可执行文件名
              <input
                value={bin}
                onChange={(e) => setBin(e.target.value)}
                placeholder="opencode"
              />
            </label>
            <details>
              <summary>高级设置</summary>{" "}
              <label>
                协议
                <select
                  value={family}
                  onChange={(e) => {
                    setFamily(e.target.value);
                    params(e.target.value === "acp" ? "acp" : "--json");
                  }}
                >
                  <option value="acp">ACP · stdio</option>
                  <option value="cli">结构化 CLI · stdin → JSON</option>
                </select>
              </label>
              <label>
                声明式参数
                <select value={args} onChange={(e) => params(e.target.value)}>
                  {(family === "acp"
                    ? [
                        "acp",
                        "acp --stdio --process-per-session",
                        "--stdio",
                        "",
                      ]
                    : ["--json", "--json --no-tools --read-only", ""]
                  ).map((a) => (
                    <option key={a} value={a}>
                      {a || "无参数"}
                    </option>
                  ))}
                </select>
              </label>
            </details>{" "}
            <button
              className="primary"
              onClick={() =>
                register({
                  family: "binary",
                  protocol: family,
                  binary: bin,
                  args: args ? args.split(" ") : [],
                })
              }
            >
              验证路径并登记
            </button>
            <button onClick={() => select("模型服务")}>添加 API 服务</button>
          </div>
        )}
        {tab === "安全与数据" && (
          <div className="configure">
            <h2>数据去向与授权</h2>
            {trusted && (
              <>
                <p>
                  全项目自主阅读允许本机程序访问整个授权目录，不经过逐片段脱敏。默认模型与下游服务可由
                  Agent
                  本机配置决定。仅对可信项目使用，敏感材料请切换严格沙箱。切换模式会取消运行中的模型任务并清除记住的授权。
                </p>
                <button onClick={() => change("trusted")}>
                  清除全部已记住的授权
                </button>
              </>
            )}
            <p>
              角色只共享已确认资产。材料读取、片段选择、外传授权相互独立。回环端口仍可能转发到云端。验证失败后停止，不自动切换。
            </p>
            {all
              .filter((x) => x.path || x.ready || x.profile)
              .map((x) => (
                <details key={x.name}>
                  <summary>
                    {roleName(x)} · {x.ready ? "可用" : "未就绪"}
                  </summary>
                  <p>
                    {roleName(x)}　{x.target}
                  </p>
                  <p>
                    {x.path}　{x.binding}
                  </p>
                  <p>
                    协议{" "}
                    {x.trusted
                      ? "本机直连"
                      : x.verified?.protocol || x.ready
                        ? "通过"
                        : "未验证"}
                    　权限{" "}
                    {x.trusted
                      ? "本机信任，未隔离认证"
                      : x.verified?.isolated || x.ready
                        ? "通过"
                        : "未通过"}
                    　执行 {x.ready ? "开放" : "锁定"}
                  </p>
                </details>
              ))}
          </div>
        )}
      </div>
    </section>
  );
}

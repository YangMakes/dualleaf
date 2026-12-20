import { ModelPicker } from "./ModelPicker";
import type { ModelAccess } from "./useAgents";
import type { ModelChoice } from "@paper/shared";
import { Modes, AgentSwitch, type SwitchProps } from "./AgentSwitch";
import {
  preferences,
  roleName,
  current,
  family,
  selectedModel,
  preferred,
  local,
} from "./agents";
import { Terminal } from "./Terminal";
import { useState, useEffect, useRef } from "react";
import {
  roles,
  nativeAgent,
  pastedDirectory,
  type AgentRole,
  type ChatRef,
  type Directory,
  type State,
  type SkillView,
} from "@paper/shared";
import {
  ArrowUp,
  FolderOpen,
  PanelRight,
  PanelsTopLeft,
  Plus,
  Quote,
  X,
  MessagesSquare,
  SquarePen,
} from "lucide-react";
import { api, HostBridge } from "./api";
import { type Routes } from "./Providers";
import { PatchDiff } from "./Editing";
export type Dock = "split" | "float" | "closed";
const labels = {
  writer: "主笔",
  reviewer: "审稿人",
  translator: "翻译同步官",
  analyst: "代码分析",
};
export function Chat({
  agent: active,
  models,
  loading,
  refreshModels,
  changeUI,
  s,
  d,
  routes,
  mode,
  dock,
  width,
  resize,
  refs,
  attach,
  write,
  show,
  sync,
  deep,
  selected,
}: SwitchProps &
  ModelAccess & {
    s: State;
    d?: Directory;
    routes: Routes;
    mode: Dock;
    dock: (m: Dock) => void;
    width: number;
    resize: (w: number) => void;
    refs: ChatRef[];
    attach: (r: ChatRef[]) => void;
    write: (path: string, body: object, method?: string) => Promise<State>;
    show: (panel: string) => void;
    sync: () => void;
    deep: number;
    selected: string[];
  }) {
  const role = d?.ui?.activeRole ?? "writer";
  const [permission, prompt] = useState<{
    target: string;
    send: (remember: boolean) => void;
  }>();
  const [remember, rememberIt] = useState(false);
  const [folder, setFolder] = useState<string>();
  const [message, type] = useState(""),
    [busy, wait] = useState(false),
    [error, fail] = useState(""),
    [skills, list] = useState<SkillView[]>([]),
    [skill, use] = useState<SkillView>(),
    [conversation, renew] = useState(
      () => s.chat?.at(-1)?.conversation ?? (crypto.randomUUID() as string),
    );
  const input = useRef<HTMLTextAreaElement>(null),
    feed = useRef<HTMLDivElement>(null),
    base = "projects/" + s.projectId + "/";
  const ui = preferences(d),
    terminal = ui.view === "terminal",
    chosen = current(d, active),
    selection = selectedModel(d, models, role, active),
    turns = s.chat?.filter((t) => t.conversation === conversation) ?? [];
  useEffect(() => {
    setFolder(undefined);
    prompt(undefined);
    rememberIt(false);
  }, [
    active,
    role,
    selection?.modelId,
    selection?.reasoningEffort,
    ui.view,
    d?.mode,
    conversation,
    chosen?.binding,
  ]);
  const direct =
    d?.mode === "trusted" && nativeAgent(active) && !refs.length && !skill;
  const detected = direct ? pastedDirectory(message) : undefined;
  function changeModel(next: ModelChoice) {
    fail("");
    changeUI({
      ...ui,
      activeRole: role,
      choices: {
        ...ui.choices,
        [role]: { agent: active, surface: ui.view, selection: next },
      },
    });
  }
  function as(r: AgentRole) {
    if (r === role) return;
    const last = ui.choices?.[r];
    changeUI({
      ...ui,
      activeRole: r,
      view: last?.surface ?? "chat",
      choices: {
        ...ui.choices,
        ...(active
          ? { [role]: { agent: active, selection, surface: ui.view } }
          : {}),
      },
    });
  }
  useEffect(() => {
    if (mode !== "closed" && !s.readOnly)
      void api<SkillView[]>(base + "skills").then((v) =>
        list(v.filter((x) => ["builtin", "trusted"].includes(x.status))),
      );
  }, [mode, s.readOnly, message === "/"]);
  useEffect(() => {
    const el = feed.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns.length, busy, mode]);
  useEffect(() => {
    if (mode !== "closed" && refs.length) input.current?.focus();
  }, [refs, mode]);
  const other = useRef(deep);
  useEffect(() => {
    if (deep !== other.current) {
      other.current = deep;
      void extract();
    }
  }, [deep]);
  const blockRefs = (ids: string[]) =>
    ids.flatMap((blockId) => {
      const b = s.blocks.find((x) => x.blockId === blockId);
      return b ? [{ blockId, hash: b.hash }] : [];
    });
  function defaults() {
    return blockRefs(
      selected.length
        ? selected
        : s.blocks
            .filter(
              (b) =>
                b.lang === (s.entries?.en ? "en" : "zh") &&
                b.type === "paragraph" &&
                !b.readonly &&
                !b.nodes.some((n) => n.kind === "opaque"),
            )
            .slice(0, 3)
            .map((b) => b.blockId),
    );
  }
  async function send(
    text: string,
    r = role,
    context = refs,
    terms = false,
    selectedSkill: SkillView | null | undefined = skill,
  ) {
    if (!text.trim() || busy || s.readOnly || permission) return;
    const name = r === role ? active : (preferred(d, r, routes[r])?.name ?? ""),
      row = d?.items.find((i) => i.name === name);
    if (!row?.ready || name === "api") {
      fail(
        terms
          ? "请选择可执行的真实模型以提取术语。"
          : "请先在「角色设置」中连接可用的 Agent 或模型 API。",
      );
      return;
    }
    if (
      r !== role &&
      (active !== name || ui.choices?.[r]?.surface === "terminal")
    ) {
      type(text);
      attach(context);
      fail("已切换角色与服务，核对目标后按 Enter 发送。");
      return;
    }
    const selection = selectedModel(d, models, r, name);
    if (loading || !Object.keys(models).length) {
      fail("正在读取模型，请稍候。");
      return;
    }
    const scope = {
      role: r,
      provider: name,
      binding: row.binding,
      selection,
      terms,
      skill: selectedSkill
        ? { key: selectedSkill.key, hash: selectedSkill.hash }
        : undefined,
    };
    const strict = d?.mode === "strict";
    const remote = !local(row) && !row.localEndpoint;
    if (strict || remote) {
      wait(true);
      try {
        if (
          strict ||
          !(await api<{ allowed: boolean }>(base + "chat/grant", scope)).allowed
        ) {
          prompt({
            target:
              roleName(row) +
              " · " +
              (selection?.modelId ?? row.profile?.model ?? "默认模型") +
              " · " +
              row.target,
            send: (remember) => {
              prompt(undefined);
              void deliver(remember);
            },
          });
          return;
        }
      } catch {
        fail("授权检查失败，未发送");
        return;
      } finally {
        wait(false);
      }
    }
    return deliver(false);
    async function deliver(remember: boolean) {
      wait(true);
      fail("");
      try {
        const directTurn =
          !strict &&
          nativeAgent(name) &&
          !context.length &&
          !selectedSkill &&
          !terms;
        const directory = directTurn ? folder : undefined;
        const result = await write("chat", {
          directory,
          conversation,
          ...scope,
          remember,
          auto: (ui.transport[family(row!)] ?? "auto") === "auto",
          message: text,
          refs: context,
          remoteConsent: true,
        });
        if (directTurn && result.chat?.at(-1)?.usedPastedDirectory)
          setFolder(pastedDirectory(text));
        type("");
        attach([]);
        use(undefined);
      } catch (e) {
        fail((e as Error).message);
      } finally {
        wait(false);
      }
    }
  }
  async function extract() {
    return send(
      "从已对齐的双语正文中提取专业术语，增量补充候选词表。",
      role,
      [],
      true,
      null,
    );
  }
  if (mode === "closed") return null;
  const sessions = [
    ...new Map(s.chat?.map((t) => [t.conversation, t.request])).entries(),
  ].reverse();
  function switchTo(id: string) {
    renew(id);
    attach([]);
    type("");
    use(undefined);
    fail("");
  }
  const commands: [string, () => void][] = [
    [
      refs.length || selected.length ? "润色选中段" : "润色前三段",
      () => {
        as("writer");
        void send(
          "润色引用段落的学术表达，保留论断和事实。",
          "writer",
          refs.length ? refs : defaults(),
          false,
          null,
        );
      },
    ],
    [
      "只读审稿",
      () => {
        as("reviewer");
        void send(
          "审查论证和证据，给出批注，不改正文。",
          "reviewer",
          refs.length ? refs : defaults(),
          false,
          null,
        );
      },
    ],
    ["AI 深度提取术语", extract],
    ["同步待更新块", sync],
    ...(!s.wordName
      ? [["从实验到论文", () => show("研究")] as [string, () => void]]
      : []),
    ["审稿回复", () => show("审稿回复")],
  ];
  const slashCommands: [string, () => void][] = [
    ...commands,
    ["提取术语表", extract],
    ["生成审稿回复", () => show("审稿回复")],
  ];
  const slash = message.startsWith("/") && !/^\/[^\s/]+\//.test(message),
    query = message.slice(1).toLowerCase();
  return (
    <section
      className={"chat " + mode}
      style={{ width }}
      aria-label="AI 对话工作区"
    >
      <div
        role="separator"
        aria-label="调整对话栏宽度"
        aria-orientation="vertical"
        className="resize"
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId))
            resize(
              Math.min(
                innerWidth * 0.5,
                Math.max(
                  310,
                  innerWidth - e.clientX - (mode === "float" ? 16 : 0),
                ),
              ),
            );
        }}
      />
      <div className="chat-title">
        <MessagesSquare />
        <strong>{terminal ? "Agent 终端" : "AI 对话"}</strong>
        <Modes
          d={d}
          disabled={busy}
          changeUI={(next) =>
            changeUI({
              ...next,
              choices: {
                ...ui.choices,
                [role]: { agent: active, surface: next.view, selection },
              },
            })
          }
        />
        <div className="space" />
        {!terminal && !!sessions.length && (
          <select
            disabled={busy}
            className="history"
            aria-label="对话历史"
            value={conversation}
            onChange={(e) => switchTo(e.target.value)}
          >
            {!turns.length && <option value={conversation}>新对话</option>}
            {sessions.map(([id, title]) => (
              <option key={id} value={id}>
                {title.slice(0, 28)}
              </option>
            ))}
          </select>
        )}
        {!terminal && (
          <button
            disabled={busy}
            title="新对话"
            onClick={() => switchTo(crypto.randomUUID())}
          >
            <SquarePen />
          </button>
        )}
        <button
          title={mode === "split" ? "悬浮面板" : "三栏分屏"}
          onClick={() => dock(mode === "split" ? "float" : "split")}
        >
          {mode === "split" ? <PanelsTopLeft /> : <PanelRight />}
        </button>
        <button title="收起对话" onClick={() => dock("closed")}>
          <X />
        </button>
      </div>
      {terminal ? (
        <Terminal
          key={[
            s.projectId,
            active,
            role,
            chosen?.binding,
            selection?.modelId,
            selection?.reasoningEffort,
          ].join("/")}
          row={chosen}
          selection={selection}
          loading={loading}
          role={role}
          s={s}
          d={d}
          refs={refs}
          attach={attach}
          back={() => changeUI({ ...ui, view: "chat" })}
          write={write}
        />
      ) : (
        <>
          <div ref={feed} className="turns">
            {!turns.length && (
              <div className="chat-intro">
                <small>MANUSCRIPT ASSISTANT</small>
                <h2>围绕这篇论文讨论</h2>
                <p>
                  {direct
                    ? "直接提问，或粘贴路径让 Agent 读文件。点输入框下方的文件夹可切换工作目录。需要改稿时，引用段落再发送。"
                    : "选中一句话或引用整段，请主笔润色，或让审稿人检查论证。修改会先显示为待审提案。"}
                </p>
                <div>
                  <Quote />
                  引用段落　<span>→</span>　讨论　<span>→</span>　审核修订
                </div>
              </div>
            )}
            {turns.map((t) => (
              <div key={t.id} className="turn">
                <div className="ask">{t.request}</div>
                <small>
                  {labels[t.role]} ·{" "}
                  {t.provider === "mock"
                    ? "历史演示 · 已停用"
                    : roleName(d?.items.find((i) => i.name === t.provider)) +
                      " · " +
                      t.model}
                  {t.reasoningEffort && " · " + t.reasoningEffort}
                  {t.reportedModel &&
                    t.reportedModel !== t.model &&
                    " · 回显 " + t.reportedModel}
                  {t.native && " · 原生会话"}
                  {t.refs.length ? " · " + t.refs.length + " 条引用" : ""}
                </small>
                {t.reasoningSummary && (
                  <details className="thought-summary">
                    <summary>思考过程</summary>
                    <p>{t.reasoningSummary}</p>
                  </details>
                )}
                <p>{t.answer}</p>
                {!!t.refs.length && (
                  <button
                    className="reattach"
                    disabled={
                      busy ||
                      t.refs.some(
                        (r) =>
                          !s.blocks.some(
                            (b) => b.blockId === r.blockId && b.hash === r.hash,
                          ),
                      )
                    }
                    onClick={() => attach(t.refs)}
                  >
                    <Quote />
                    再次引用
                  </button>
                )}
                {s.changesets
                  .find((c) => c.runId === t.id)
                  ?.proposals.map((p) => {
                    const g = s.groups.find((g) =>
                        [...g.zhBlockIds, ...g.enBlockIds].includes(p.blockId),
                      ),
                      b = s.blocks.find((b) => b.blockId === p.blockId);
                    const decide = (decision: string) =>
                      write(
                        "changesets/" +
                          t.id +
                          "/proposals/" +
                          p.proposalId +
                          "/decide",
                        { decision },
                      );
                    return (
                      <details
                        className="chat-patch candidate"
                        open={p.decision === "pending"}
                        key={p.proposalId}
                      >
                        <summary>
                          {b?.lang === "en" ? "英文" : "中文"}修订 ·{" "}
                          {p.decision === "pending"
                            ? "待审核"
                            : p.decision === "accepted"
                              ? "已采纳"
                              : "已驳回"}
                        </summary>
                        <PatchDiff s={s} p={p} />
                        {g &&
                          (b?.lang === "zh" ? g.enBlockIds : g.zhBlockIds).map(
                            (k) => (
                              <p key={k}>
                                {s.blocks.find((x) => x.blockId === k)?.raw}
                              </p>
                            ),
                          )}
                        {p.decision === "pending" && (
                          <>
                            <button
                              disabled={
                                p.validationStatus !== "valid" || s.readOnly
                              }
                              onClick={() => decide("accepted")}
                            >
                              ✓ 采纳落盘
                            </button>
                            <button
                              disabled={s.readOnly}
                              onClick={() => decide("rejected")}
                            >
                              ✕ 驳回
                            </button>
                          </>
                        )}
                      </details>
                    );
                  })}
                {s.notes
                  .filter((n) => t.notes.includes(n.id))
                  .map((n) => (
                    <div className="review-card" key={n.id}>
                      {n.body}
                      <button
                        disabled={
                          s.readOnly ||
                          n.stale ||
                          n.status !== "awaiting_review"
                        }
                        onClick={() =>
                          write(
                            "annotations",
                            { id: n.id, status: "queued" },
                            "PATCH",
                          )
                        }
                      >
                        {n.status === "queued" ? "已入队" : "加入队列"}
                      </button>
                    </div>
                  ))}
              </div>
            ))}
            {busy && (
              <p>
                正在处理…{" "}
                <button onClick={() => api(base + "chat/cancel", {})}>
                  取消
                </button>
              </p>
            )}
          </div>
          <div className="composer">
            {!s.readOnly && chosen && (
              <small className="chat-disclosure" title={chosen.target}>
                {direct ? (
                  <>
                    {roleName(chosen)} 原生会话 · 可读取工作目录，可能远程推理
                  </>
                ) : (
                  <>
                    发送即授权 {roleName(chosen)} 使用输入、引用、排队批注
                    {skill ? "、Skill" : ""}和最近 8 轮上下文 · 可能远程推理
                  </>
                )}
              </small>
            )}
            {permission && (
              <div className="chat-consent">
                <strong>确认本轮披露</strong>
                <p>{permission.target}</p>
                将发送本轮指令、引用、批注、所选技能及同范围近期对话。术语提取还包含双语正文样本。
                {d?.mode === "trusted" && (
                  <label>
                    <input
                      type="checkbox"
                      checked={remember}
                      onChange={(e) => rememberIt(e.target.checked)}
                    />
                    本项目记住授权
                  </label>
                )}
                <button onClick={() => prompt(undefined)}>取消</button>
                <button
                  className="primary"
                  onClick={() => permission.send(remember)}
                >
                  授权并发送
                </button>
              </div>
            )}
            {error && <p role="alert">{error}</p>}
            {slash ? (
              <div className="commands">
                {slashCommands
                  .filter(([label]) => label.includes(query))
                  .map(([label, fn]) => (
                    <button
                      key={label}
                      onClick={() => {
                        type("");
                        use(undefined);
                        fn();
                      }}
                    >
                      {" "}
                      / {label}
                    </button>
                  ))}
                {skills
                  .filter((x) => x.title.toLowerCase().includes(query))
                  .map((x) => (
                    <button
                      key={x.key}
                      onClick={() => {
                        use(x);
                        as(x.role);
                        type("");
                        input.current?.focus();
                      }}
                    >
                      {" "}
                      / {x.title}　
                      <small>
                        {x.status === "builtin" ? "预设" : "已信任"}
                      </small>
                    </button>
                  ))}
              </div>
            ) : (
              <div className="quick">
                {commands.map(([label, fn]) => (
                  <button
                    disabled={s.readOnly || busy}
                    key={label}
                    onClick={() => {
                      use(undefined);
                      fn();
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
            <div className="compose-box">
              {direct && (detected || folder) && (
                <button
                  className="ref-pill"
                  title={detected || folder}
                  disabled={!!detected || busy}
                  onClick={() => setFolder(undefined)}
                >
                  <FolderOpen />{" "}
                  {(detected || folder)?.split(/[\\/]/).filter(Boolean).at(-1)}
                  {!detected && <X />}
                </button>
              )}
              {skill && (
                <button onClick={() => use(undefined)}>
                  {skill.title}
                  <X />
                </button>
              )}
              {refs.map((r) => (
                <button
                  key={r.blockId}
                  className="ref-pill"
                  onClick={() => attach(refs.filter((a) => a !== r))}
                >
                  <Quote />
                  {(
                    r.quote ??
                    s.blocks
                      .find((b) => b.blockId === r.blockId)
                      ?.nodes.filter((n) => n.kind === "text")
                      .map((n) => n.raw)
                      .join("")
                      .trim() ??
                    "已失效"
                  ).slice(0, 22) || "引用块"}
                  <X />
                </button>
              ))}
              <textarea
                readOnly={busy || !!permission}
                ref={input}
                aria-label="对话指令"
                placeholder="输入问题，或键入 / 选择指令"
                value={message}
                rows={3}
                onChange={(e) => type(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") type("");
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing &&
                    !slash
                  ) {
                    e.preventDefault();
                    void send(message);
                  }
                }}
              />
              <div className="chat-title">
                {direct && (
                  <button
                    title="选择 Agent 工作目录"
                    disabled={busy || s.readOnly}
                    onClick={async () => {
                      try {
                        const v = await HostBridge.chatDirectory(base);
                        if (v.path) {
                          setFolder(v.path);
                          fail("");
                          input.current?.focus();
                        }
                      } catch (e) {
                        fail((e as Error).message);
                      }
                    }}
                  >
                    <FolderOpen />
                  </button>
                )}
                <button
                  title="添加指令"
                  onClick={() => {
                    type(slash ? "" : "/");
                    input.current?.focus();
                  }}
                >
                  <Plus />
                </button>
                <small>
                  {s.readOnly
                    ? "只读保护 · 暂停派发"
                    : "Enter 发送 · Shift Enter 换行"}
                </small>
                <div className="space" />
              </div>
            </div>
          </div>
        </>
      )}
      <div className="model-strip">
        <AgentSwitch
          d={d}
          agent={active}
          pickAgent={(id) => {
            const selection = selectedModel(d, models, role, id);
            changeUI({
              ...ui,
              activeRole: role,
              choices: {
                ...ui.choices,
                [role]: { agent: id, surface: ui.view, selection },
              },
            });
            fail("");
          }}
          changeUI={changeUI}
          busy={busy}
          manage={() => show("角色")}
        >
          <select
            aria-label="对话角色"
            disabled={busy}
            value={role}
            onChange={(e) => {
              as(e.target.value as AgentRole);
              use(undefined);
              fail("");
            }}
          >
            {roles.map((r) => (
              <option key={r} value={r}>
                {labels[r]}
              </option>
            ))}
          </select>
        </AgentSwitch>
        <ModelPicker
          key={active + role}
          models={models[active] ?? []}
          selection={selection}
          choose={changeModel}
          refresh={() => refreshModels()}
          loading={loading}
          disabled={busy}
        />
        {!terminal && (
          <button
            className="primary"
            title="发送"
            disabled={
              !message.trim() ||
              slash ||
              busy ||
              !!permission ||
              loading ||
              s.readOnly
            }
            onClick={() => send(message)}
          >
            <ArrowUp />
          </button>
        )}
      </div>
    </section>
  );
}

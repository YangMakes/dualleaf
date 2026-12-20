import { useEffect, useRef, useState } from "react";
import {
  Copy,
  Square,
  ArrowUp,
  Camera,
  Terminal as Icon,
  X,
} from "lucide-react";
import type {
  State,
  Directory,
  ProviderInfo,
  AgentRole,
  ChatRef,
  TerminalFrame,
} from "@paper/shared";
import { effortLabels } from "@paper/shared";
import { streamTerminal } from "./api";
import { local, roleName } from "./agents";
export function Terminal({
  s,
  d,
  row,
  selection,
  loading,
  role,
  refs,
  attach,
  back,
  write,
}: {
  s: State;
  d?: Directory;
  row?: ProviderInfo;
  selection?: import("@paper/shared").ModelChoice;
  loading: boolean;
  role: AgentRole;
  refs: ChatRef[];
  attach: (r: ChatRef[]) => void;
  back: () => void;
  write: (path: string, body: object) => Promise<State>;
}) {
  const [frames, set] = useState<TerminalFrame[]>([]),
    [busy, wait] = useState(false),
    [text, type] = useState(""),
    [resume, command] = useState(""),
    [paper, include] = useState(true);
  const ctrl = useRef<AbortController | null>(null),
    feed = useRef<HTMLDivElement>(null),
    history = useRef<string[]>([]),
    index = useRef(0);
  useEffect(() => () => ctrl.current?.abort(), []);
  useEffect(() => {
    if (feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }, [frames]);
  const blocked = loading
    ? "加载模型…"
    : s.readOnly
      ? "只读保护 · 暂停派发"
      : d?.mode !== "trusted"
        ? "严格沙箱模式 · 仅开放已验证对话"
        : !row?.trusted
          ? "请选择可用的本机 Agent"
          : "";
  function add(f: TerminalFrame) {
    if (f.type === "resume") command(f.text);
    else
      set((prev) => [
        ...prev.slice(-399),
        { ...f, text: f.text.slice(0, 32000) },
      ]);
  }
  async function run() {
    if (!text.trim() || busy || blocked || !row) return;
    const control = (ctrl.current = new AbortController());
    history.current = [...history.current.slice(-79), text];
    index.current = history.current.length;
    add({ type: "status", text: "› " + text });
    command("");
    wait(true);
    type("");
    try {
      await streamTerminal(
        "projects/" + s.projectId + "/",
        {
          provider: row.name,
          selection,
          auto:
            !d?.ui?.transport[row.name] || d.ui.transport[row.name] === "auto",
          binding: row.binding,
          role,
          message: text,
          expectedRevision: s.revision,
          refs,
          paper,
          remoteConsent: true,
        },
        control.signal,
        add,
      );
    } catch (e) {
      add({
        type: "error",
        text: control.signal.aborted
          ? "已请求停止 · 正在核对原稿"
          : (e as Error).message,
      });
    } finally {
      wait(false);
      ctrl.current = null;
    }
  }
  async function snapshot() {
    const id = crypto.randomUUID();
    const v = await write("terminal/snapshot", { idempotencyKey: id });
    add({
      type: "status",
      text:
        "已创建快照 · 版本 " +
        v.revision +
        " · snapshots/terminal-" +
        id +
        ".json",
    });
  }
  if (!row)
    return (
      <div className="api-only">
        <p>请选择可用的本机 Agent。</p>
        <button onClick={back}>切回对话</button>
      </div>
    );
  if (!local(row))
    return (
      <div className="chat-intro api-only">
        <Icon />
        <h2>终端连接本机 Agent</h2>
        <p>
          云端 API 仅支持对话模式。 切换到本机 Agent（如 Codex / AGY /
          OpenCode）可使用终端模式。
        </p>
        <button className="primary" onClick={back}>
          切回对话
        </button>
      </div>
    );
  return (
    <div className="console">
      <div className="console-head">
        <Icon />
        <span>
          {[
            roleName(row),
            selection?.modelId ?? "默认模型",
            selection?.reasoningEffort
              ? "思考 · " + effortLabels[selection.reasoningEffort]
              : "标准",
          ].join(" · ")}
        </span>
        <div className="space" />
        <button disabled={busy || s.readOnly} onClick={snapshot}>
          <Camera />
          创建快照
        </button>
      </div>
      <div className="console-feed" ref={feed} role="log">
        <small>{blocked || "信任本机模式 · 原稿变动检测"}</small>
        <p>当前论文 / {s.name}</p>
        {!frames.length && (
          <p className="console-tip">
            直接输入给 Agent 的指令。每次运行独立启动，输出实时显示。↑ ↓
            浏览历史。
          </p>
        )}
        {frames.map((f, i) => (
          <span className={"channel-" + f.type} key={i}>
            {f.text}
          </span>
        ))}
        {busy && <small>运行中…</small>}
      </div>
      {resume && (
        <button
          className="resume"
          title="复制恢复命令"
          onClick={async () => {
            await navigator.clipboard.writeText(resume);
            add({ type: "status", text: "已复制恢复命令" });
          }}
        >
          <Copy />
          {resume}
        </button>
      )}
      <div className="terminal-commands">
        {["概括论文", "检查论证", "梳理术语"].map((q) => (
          <button key={q} onClick={() => type(q)}>
            {q}
          </button>
        ))}
        <button onClick={() => set([])}>清屏</button>
      </div>
      {refs.length > 0 && (
        <button onClick={() => attach([])}>
          {refs.length} 条引用
          <X />
        </button>
      )}
      <label>
        <input
          type="checkbox"
          checked={paper}
          onChange={(e) => include(e.target.checked)}
          disabled={busy}
        />
        附带双语正文 · 发送即授权{paper ? "正文、" : ""}输入与引用，可能远程推理
      </label>
      <div className="shell-line">
        <b>›</b>
        <textarea
          rows={2}
          aria-label="终端输入"
          value={text}
          onChange={(e) => type(e.target.value)}
          placeholder="输入 Agent 指令"
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void run();
            }
            if (
              ["ArrowUp", "ArrowDown"].includes(e.key) &&
              !text.includes("\n")
            ) {
              e.preventDefault();
              index.current = Math.max(
                0,
                Math.min(
                  history.current.length,
                  index.current + (e.key === "ArrowUp" ? -1 : 1),
                ),
              );
              type(history.current[index.current] ?? "");
            }
          }}
        />
        {busy ? (
          <button title="停止进程" onClick={() => ctrl.current?.abort()}>
            <Square />
            停止
          </button>
        ) : (
          <button
            title="运行"
            disabled={!!blocked || !text.trim()}
            onClick={run}
          >
            <ArrowUp />
          </button>
        )}
      </div>
    </div>
  );
}

import { useState, useRef, useEffect } from "react";
import {
  ChevronDown,
  Check,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  MessageSquare,
} from "lucide-react";
import type { AgentUI, Directory, ProviderInfo } from "@paper/shared";
import { preferences, local, roleName, unified, status } from "./agents";
export type SwitchProps = {
  d?: Directory;
  agent: string;
  pickAgent: (id: string) => void;
  changeUI: (next: AgentUI) => void;
};
export function Modes({
  d,
  changeUI,
  disabled,
}: {
  d?: Directory;
  changeUI: SwitchProps["changeUI"];
  disabled?: boolean;
}) {
  const ui = preferences(d);
  return (
    <div className="agent-modes" aria-label="使用方式">
      {(["chat", "terminal"] as const).map((v) => (
        <button
          disabled={disabled}
          key={v}
          aria-pressed={ui.view === v}
          onClick={() => changeUI({ ...ui, view: v })}
        >
          {v === "chat" ? (
            <>
              <MessageSquare />
              对话
            </>
          ) : (
            <>
              <Terminal />
              终端
            </>
          )}
        </button>
      ))}
    </div>
  );
}
export function Dot({ item }: { item: ProviderInfo }) {
  return (
    <small
      className={
        "agent-state " +
        (status(item) === "可用" ? "ready" : item.path ? "check" : "absent")
      }
    >
      <i />
      {status(item)}
    </small>
  );
}
export function AgentSwitch({
  d,
  agent,
  pickAgent,
  changeUI,
  manage,
  busy,
  children,
}: SwitchProps & {
  manage: () => void;
  busy: boolean;
  children: React.ReactNode;
}) {
  const [open, toggle] = useState(false),
    root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) toggle(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") toggle(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  const all = unified(d).map((g) => g.row),
    apis = all.filter((i) => !local(i) && i.name !== "api");
  function row(i: ProviderInfo) {
    return (
      <button
        key={i.name}
        className="agent-option"
        aria-pressed={agent === i.name}
        disabled={!i.ready}
        onClick={() => {
          pickAgent(i.name);
          toggle(false);
        }}
      >
        <span>
          {roleName(i)}
          {!local(i) && i.profile ? " · " + i.profile.model : ""}
        </span>
        <div className="space" />
        {agent === i.name && <Check />}
        <Dot item={i} />
      </button>
    );
  }
  return (
    <div className="chat-route" ref={root}>
      {children}
      <button
        className="agent-trigger"
        aria-label="切换 Agent"
        disabled={busy}
        aria-expanded={open}
        onClick={() => toggle(!open)}
      >
        <Sparkles />
        <b>{roleName(all.find((i) => i.name === agent))}</b>
        <ChevronDown />
      </button>

      {open && (
        <div className="agent-pop" aria-label="选择 Agent">
          <div className="pop-head">
            本机 Agent <small>自动检测</small>
          </div>
          {all.filter(local).map(row)}
          <details open={apis.some((i) => i.name === agent)}>
            <summary>模型 API　{apis.length}</summary>
            {apis.map(row)}
            <button onClick={manage}>＋ 添加模型 API</button>
          </details>

          <button
            className="manage-all"
            onClick={() => {
              toggle(false);
              manage();
            }}
          >
            <SlidersHorizontal />
            管理全部 Agent 与 API…
          </button>
        </div>
      )}
    </div>
  );
}

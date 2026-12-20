import { useEffect, useState, useRef } from "react";
import { ChevronDown, Check, RefreshCw, Search, Brain } from "lucide-react";
import {
  modelId,
  type ModelChoice,
  type AgentModelOption,
} from "@paper/shared";

export function ModelPicker({
  prefix = "",
  models,
  selection,
  choose,
  refresh,
  loading,
  disabled,
}: {
  prefix?: string;
  models: AgentModelOption[];
  selection?: ModelChoice;
  choose: (v: ModelChoice) => void;
  refresh: () => void;
  loading: boolean;
  disabled: boolean;
}) {
  const [open, pop] = useState(""),
    [q, search] = useState(""),
    [custom, type] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const current = models.find((m) => m.id === selection?.modelId);
  const efforts = current?.efforts ?? [];
  const effort = efforts.find((e) => e.value === selection?.reasoningEffort);
  useEffect(() => {
    const close = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) pop("");
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, []);
  const label =
    current?.label ?? selection?.modelId ?? (loading ? "读取中…" : "默认模型");
  const list = models.filter((m) =>
    (m.id + " " + m.label).toLowerCase().includes(q.toLowerCase().trim()),
  );
  function select(
    id: string,
    value = models.find((m) => m.id === id)?.defaultEffort,
  ) {
    choose({
      modelId: id,
      reasoningEffort: value as ModelChoice["reasoningEffort"],
    });
    pop("");
    type("");
  }
  return (
    <div
      className="model-options"
      ref={root}
      onKeyDown={(e) => {
        if (e.key === "Escape") pop("");
      }}
    >
      <button
        aria-label={prefix + "切换具体模型"}
        title={selection?.modelId ?? label}
        disabled={disabled || (!models.length && !selection)}
        onClick={() => {
          search("");
          pop(open === "model" ? "" : "model");
        }}
      >
        <b>{label}</b>
        {!!models.length && <ChevronDown />}
      </button>
      <button
        aria-label={prefix + "切换思考模式"}
        title={effort ? "思考 · " + effort.label : "当前模型使用标准模式"}
        disabled={disabled || !efforts.length}
        onClick={() => pop(open === "effort" ? "" : "effort")}
      >
        <Brain />
        {effort?.label ?? "标准"}
        {!!efforts.length && <ChevronDown />}
      </button>
      {open === "model" && (
        <div className="agent-pop model-pop">
          <div className="pop-head">
            选择模型
            <button title="刷新列表" disabled={loading} onClick={refresh}>
              <RefreshCw />
              {loading ? "刷新中" : "刷新列表"}
            </button>
          </div>
          <label>
            <Search />
            <input
              autoFocus
              placeholder="搜索模型"
              value={q}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          <div className="model-results">
            {list.map((m) => (
              <button
                key={m.id}
                title={m.id}
                aria-pressed={selection?.modelId === m.id}
                onClick={() => select(m.id)}
              >
                <span>{m.label}</span>
                {m.isDefault && <small>默认</small>}
                {selection?.modelId === m.id && <Check />}
              </button>
            ))}
            {!list.length && <p>未匹配到模型，可输入自定义 ID。</p>}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (modelId.safeParse(custom.trim()).success)
                select(custom.trim());
            }}
          >
            <input
              placeholder="自定义模型 ID…"
              value={custom}
              onChange={(e) => type(e.target.value)}
            />
            <button disabled={!modelId.safeParse(custom.trim()).success}>
              使用
            </button>
          </form>
        </div>
      )}
      {open === "effort" && current && (
        <div className="agent-pop effort-pop">
          <div className="pop-head">思考强度</div>
          {efforts.map((e) => (
            <button
              key={e.value}
              aria-pressed={selection?.reasoningEffort === e.value}
              onClick={() => select(current.id, e.value)}
            >
              <span>{e.label}</span>
              <small>{e.value}</small>
              {selection?.reasoningEffort === e.value && <Check />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

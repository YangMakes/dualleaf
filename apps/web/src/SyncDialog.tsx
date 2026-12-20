import { useEffect, useRef, useState } from "react";
import type { Directory, ModelCatalog, Lang, ModelChoice } from "@paper/shared";
import { ArrowLeftRight } from "lucide-react";
import { api } from "./api";
import { roleName, selectedModel, unified, status } from "./agents";

export type SyncRequest = {
  revision: number;
  auto?: boolean;
  scope: string;
  source?: Lang;
  group?: string;
};
export function SyncGuide() {
  return (
    <div className="sync-guide">
      <b>第一次同步双语稿</b>
      <ol>
        <li>双击文字编辑，保存只改当前语言。</li>
        <li>点对侧的「同步」，选好 AI 生成提案。</li>
        <li>核对增删内容，采纳后才会写入对侧。</li>
      </ol>
    </div>
  );
}
export function SyncDialog({
  request,
  directory,
  initial,
  inherited,
  authorize,
  close,
  manage,
}: {
  request: SyncRequest;
  directory?: Directory;
  initial: string;
  inherited: boolean;
  authorize: (
    name: string,
    auth: {
      binding: string | undefined;
      remoteConsent: true;
      selection?: ModelChoice;
    },
  ) => Promise<void>;
  close: () => void;
  manage: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [models, load] = useState<ModelCatalog>(),
    [chosen, pick] = useState<string>(),
    [custom, choose] = useState<ModelChoice>(),
    [error, fail] = useState(""),
    [busy, wait] = useState(false);
  useEffect(() => {
    dialog.current?.showModal();
    void api<ModelCatalog>("models")
      .then(load)
      .catch(() => fail("读取模型失败，请关闭后重试。"));
  }, []);
  const name = chosen ?? initial;
  const list = unified(directory)
    .map((x) => x.row)
    .filter((i) => i.ready && status(i) === "可用");
  const row = list.find((x) => x.name === name);
  const selection =
    custom ?? selectedModel(directory, models ?? {}, "translator", name);
  const choices = models?.[name] ?? [],
    model = choices.find((x) => x.id === selection?.modelId);
  const { source, scope, auto } = request;
  const target = source === "zh" ? "英文" : "中文";
  const range =
    scope === "group"
      ? "仅当前一组"
      : scope === "pending"
        ? "待同步的组"
        : scope === "section"
          ? "本节未译内容"
          : "全文未译内容";
  const label = auto ? "开启自动同步" : "生成" + target + "提案";
  return (
    <dialog
      ref={dialog}
      className="sync-dialog"
      aria-labelledby="sync-heading"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="sync-caption">
        <ArrowLeftRight size={16} /> 翻译同步官　·　
        {auto ? "仅本次打开生效" : range}
      </div>
      <h2 id="sync-heading">
        {auto
          ? "每次编辑后生成翻译提案"
          : (source === "zh" ? "中文" : "英文") + " → " + target}
      </h2>
      <p>
        {auto
          ? "每次保存后，自动发送刚编辑的双语组、可用的修改前文本、术语和相关批注。"
          : "发送所选范围的双语原文、可用的修改前文本、术语和相关批注。"}
        生成后在对侧核对差异，采纳前不会改稿。
      </p>
      <div className="sync-fields">
        <label>
          翻译服务{inherited && !chosen && row ? " · 默认推荐" : ""}
          <select
            aria-label="翻译服务"
            value={row ? name : ""}
            disabled={busy}
            onChange={(e) => {
              pick(e.target.value);
              choose(undefined);
              fail("");
            }}
          >
            {!row && (
              <option value="" disabled>
                请选择可用服务
              </option>
            )}
            {list.map((x) => (
              <option key={x.name} value={x.name}>
                {roleName(x)}
              </option>
            ))}
          </select>
        </label>
        <label>
          模型
          <select
            aria-label="翻译模型"
            value={selection?.modelId ?? ""}
            disabled={busy || !row || !choices.length}
            onChange={(e) => {
              const m = choices.find((x) => x.id === e.target.value)!;
              choose({
                modelId: m.id,
                reasoningEffort:
                  m.defaultEffort as ModelChoice["reasoningEffort"],
              });
            }}
          >
            {!model && (
              <option value={selection?.modelId ?? ""}>
                {!models
                  ? "读取中…"
                  : (selection?.modelId ??
                    row?.profile?.model ??
                    (row?.name === "api" ? row.version : "服务默认模型"))}
              </option>
            )}
            {choices.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="sync-destination">
        {row
          ? row.target
              .replace(" · unknown", " · 推理位置未核实")
              .replace(" · remote_declared", " · 远程服务")
              .replace(" · local_verified", " · 本机服务")
              .replace(" · gateway_restricted", " · 受限网关") +
            (row.localEndpoint || /远程/.test(row.target)
              ? ""
              : " · 可能使用远程推理")
          : "还没有可用的翻译服务。请在角色设置里登录本机 Agent 或连接模型 API。"}
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="sync-actions">
        <button disabled={busy} onClick={manage}>
          角色设置
        </button>
        <button disabled={busy} onClick={close}>
          取消
        </button>
        <button
          disabled={!row || !models || busy}
          className="primary"
          onClick={async () => {
            wait(true);
            try {
              await authorize(name, {
                remoteConsent: true,
                binding:
                  row?.binding ??
                  (name === "api" ? directory?.binding : undefined),
                selection,
              });
            } catch (e) {
              fail(String(e));
              wait(false);
            }
          }}
        >
          {busy ? "正在提交…" : label}
        </button>
      </div>
    </dialog>
  );
}

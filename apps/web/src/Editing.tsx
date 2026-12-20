import { useState, useRef, useLayoutEffect } from "react";
import type { Block, State, Proposal, TermCandidate } from "@paper/shared";
import { names } from "./agents";
import { Formula } from "./Academic";
import { diffWords } from "diff";
import { Check, X, Pencil, BookOpen, ScanText } from "lucide-react";
type Write = (path: string, body: object, method?: string) => Promise<State>;
export function SaveIssue({
  error,
  draft,
}: {
  error: string;
  draft: () => string;
}) {
  const [notice, report] = useState("");
  const conflict = /版本冲突|版本已更新|版本变化/.test(error);
  const label = error.endsWith("/alignment.json")
    ? "双语对齐记录"
    : error.endsWith("/project.json")
      ? "项目记录"
      : "原稿或项目记录";
  return (
    <div role="alert" className="save-issue">
      <strong>未保存 · 输入仍保留在编辑框</strong>
      <div>
        {conflict
          ? label + "的版本不一致。请先复制当前内容，再重新打开项目核对。"
          : error}
      </div>
      <button
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(draft());
            report("已复制");
          } catch {
            report("请选中文字，手动复制");
          }
        }}
      >
        复制当前内容
      </button>
      <span role="status">{notice}</span>
    </div>
  );
}
export function SpanEditor({
  block,
  focus,
  save,
  cancel,
}: {
  block: Block;
  focus: number;
  save: (body: object) => Promise<void>;
  cancel: () => void;
}) {
  const [busy, wait] = useState(false),
    [dirty, mark] = useState(false);
  const [error, fail] = useState("");
  const wrapper = useRef<HTMLDivElement>(null);
  const inputs = () => [
    ...wrapper.current!.querySelectorAll<HTMLElement>("[data-edit]"),
  ];
  function move(el: HTMLElement, end = false) {
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(!end);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
  useLayoutEffect(() => {
    const elements = inputs();
    for (const el of elements)
      el.textContent = block.nodes[Number(el.dataset.edit)].raw;
    const el =
      elements.find((el) => Number(el.dataset.edit) === focus) ?? elements[0];
    if (el) move(el, true);
  }, []);
  function changes() {
    return inputs().flatMap((el) => {
      const span = Number(el.dataset.edit),
        text = el.textContent ?? "";
      return block.nodes[span].raw === text ? [] : [{ span, text }];
    });
  }
  async function submit() {
    const spans = changes();
    if (!spans.length || busy) return;
    wait(true);
    fail("");
    try {
      await save({ spans });
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <div
      className="edit mixed"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") {
          e.preventDefault();
          if (e.metaKey || e.ctrlKey) void submit();
        }
        if (e.key === "Escape" && !busy) cancel();
      }}
    >
      <small>
        编辑{block.lang === "zh" ? "中文" : "英文"} · 公式与引文已保护
      </small>
      <div
        ref={wrapper}
        className="fragments"
        onInput={() => {
          fail("");
          mark(changes().length > 0);
        }}
        onDrop={(e) => e.preventDefault()}
      >
        {block.nodes.map((n, i) => {
          if (n.kind === "text" && n.raw.trim())
            return (
              <span
                role="textbox"
                key={i}
                data-edit={i}
                aria-label={"文字片段 " + (i + 1)}
                contentEditable={busy ? false : "plaintext-only"}
                spellCheck={false}
                className={n.style}
                onPaste={(e) => {
                  e.preventDefault();
                  document.execCommand(
                    "insertText",
                    false,
                    e.clipboardData
                      .getData("text/plain")
                      .replace(/[\r\n]+/g, " "),
                  );
                }}
                onKeyDown={(e) => {
                  if (
                    e.nativeEvent.isComposing ||
                    e.shiftKey ||
                    e.altKey ||
                    e.ctrlKey ||
                    e.metaKey
                  )
                    return;
                  const sel = window.getSelection();
                  if (!sel?.isCollapsed || !sel.rangeCount) return;
                  const el = e.currentTarget,
                    range = sel.getRangeAt(0).cloneRange();
                  range.setStart(el, 0);
                  const k = range.toString().length;
                  const left = e.key === "ArrowLeft" && k === 0,
                    right =
                      e.key === "ArrowRight" && k === el.textContent?.length;
                  if (!left && !right) return;
                  const all = inputs(),
                    adjacent = all[all.indexOf(el) + (left ? -1 : 1)];
                  if (adjacent) {
                    e.preventDefault();
                    move(adjacent, left);
                  }
                }}
              />
            );
          if (n.kind === "math")
            return (
              <span className="protected-fragment" title={n.raw} key={i}>
                <Formula raw={n.raw} macros={{}} />
              </span>
            );
          if (n.kind === "cite" || n.kind === "ref")
            return (
              <span className="protected-fragment" title={n.raw} key={i}>
                [{n.key}]
              </span>
            );
          if (n.kind === "glyph") return n.key;
          if (n.kind === "text" || n.raw.includes("\n")) return " ";
          return null;
        })}
      </div>
      {error && (
        <SaveIssue error={error} draft={() => wrapper.current!.innerText} />
      )}
      <button className="primary" disabled={busy || !dirty} onClick={submit}>
        保存
      </button>
      <button onClick={cancel} disabled={busy}>
        取消
      </button>
      <small>⌘ Enter</small>
    </div>
  );
}
export function InlineTranslations({
  s,
  block,
  write,
}: {
  s: State;
  block: Block;
  write: Write;
}) {
  const all = s.changesets.flatMap((c) =>
    c.proposals.filter((p) => p.translation && p.decision === "pending"),
  );
  return (
    <>
      {all
        .filter(
          (p) =>
            p.blockId === block.blockId &&
            all.find((q) => q.atomicGroupId === p.atomicGroupId) === p,
        )
        .map((p) => {
          const group = all.filter((q) => q.atomicGroupId === p.atomicGroupId);
          const run = s.runs.find(
            (r) =>
              r.runId ===
              s.changesets.find((c) => c.proposals.includes(p))?.runId,
          );
          const decide = (decision: string) =>
            write("translations/review", {
              section: p.translation!.lock.section,
              items: group.map((q) => ({
                id: q.proposalId,
                version: q.translation!.version,
              })),
              single: true,
              confirmSync: decision === "accepted" ? true : undefined,
              decision,
            });
          return (
            <div className="candidate inline-translation" key={p.proposalId}>
              <small>
                {run && (names[run.provider] ?? "翻译服务")}{" "}
                {run?.selection?.modelId} · {group.length} 块待审核
              </small>
              {group.map((q) => (
                <div key={q.proposalId}>
                  <PatchDiff s={s} p={q} />
                  {!!q.translation!.risks.length && (
                    <p className="risk">{q.translation!.risks.join(" · ")}</p>
                  )}
                </div>
              ))}
              <button
                className="primary"
                disabled={
                  s.readOnly ||
                  group.some((q) => q.validationStatus !== "valid")
                }
                onClick={() => decide("accepted")}
              >
                ✓ 采纳并确认同步
              </button>
              <button disabled={s.readOnly} onClick={() => decide("rejected")}>
                驳回
              </button>
            </div>
          );
        })}
    </>
  );
}
export function PatchDiff({ p, s }: { p: Proposal; s: State }) {
  const b = s.blocks.find((x) => x.blockId === p.blockId);
  return (
    <div className="patch-text">
      {diffWords(b?.raw ?? "", p.sourcePatch, {
        intlSegmenter: new Intl.Segmenter(b?.lang, { granularity: "word" }),
      }).map((v, i) =>
        v.added ? (
          <ins key={i}>{v.value}</ins>
        ) : v.removed ? (
          <del key={i}>{v.value}</del>
        ) : (
          v.value
        ),
      )}
    </div>
  );
}
export function Glossary({
  s,
  write,
  deep,
  jump,
}: {
  s: State;
  write: Write;
  deep: () => void;
  jump: (id: string) => void;
}) {
  const candidates = s.termCandidates ?? [],
    [query, filter] = useState(""),
    [edit, change] = useState<TermCandidate>();
  const update = (action: string, t?: TermCandidate, pair?: object) =>
    write("glossary/candidates", { action, en: t?.en, pair });
  const match = (en: string, zh: string) =>
    (en + " " + zh).toLowerCase().includes(query.trim().toLowerCase());
  return (
    <div className="terms-pane">
      <p>
        {candidates.length} 条待确认　{Object.keys(s.glossary).length} 条已锁定
      </p>
      <div className="term-tools">
        <button disabled={s.readOnly} onClick={() => update("scan")}>
          <ScanText />
          自动扫描
        </button>
        <button disabled={s.readOnly} onClick={deep}>
          AI 深度提取术语
        </button>
      </div>
      <input
        type="search"
        placeholder="搜索中英文术语"
        value={query}
        onChange={(e) => filter(e.target.value)}
      />
      <button
        className="primary"
        disabled={s.readOnly || !candidates.length}
        onClick={() => update("all")}
      >
        全部确认锁定
      </button>
      <button
        disabled={s.readOnly}
        onClick={() => {
          const en = prompt("英文术语"),
            zh = en && prompt("中文译法");
          if (zh) void write("glossary", { en, zh });
        }}
      >
        ＋ 添加术语
      </button>
      {s.readOnly && <p>只读预览 · 候选未写入论文</p>}
      {candidates
        .filter((t) => match(t.en, t.zh))
        .map((t) => (
          <div key={t.en} className="term-entry">
            <small>
              {t.origin === "AI" ? "AI 提取" : "自动提取"} · 待确认　{t.origin}
            </small>
            {edit?.en === t.en ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const v = new FormData(e.currentTarget);
                  void update("lock", t, {
                    en: v.get("en"),
                    zh: v.get("zh"),
                  }).then(() => change(undefined));
                }}
              >
                <input required name="en" defaultValue={t.en} />
                <input required name="zh" defaultValue={t.zh} />
                <button>保存锁定</button>
              </form>
            ) : (
              <>
                <strong>{t.en}</strong>
                <div>{t.zh}</div>
                <div className="term-actions">
                  {t.group && (
                    <button title="定位出处" onClick={() => jump(t.group!)}>
                      <BookOpen />
                    </button>
                  )}
                  {!s.readOnly && (
                    <>
                      <button
                        title="确认锁定"
                        onClick={() => update("lock", t)}
                      >
                        <Check />
                      </button>
                      <button title="编辑术语" onClick={() => change(t)}>
                        <Pencil />
                      </button>
                      <button
                        title="删除候选"
                        onClick={() => update("dismiss", t)}
                      >
                        <X />
                      </button>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        ))}
      {Object.entries(s.glossary)
        .filter(([en, zh]) => match(en, zh))
        .map(([en, zh]) => (
          <div key={en} className="term-entry">
            <small>已锁定</small>
            <strong>{en}</strong>
            {zh}
            {!s.readOnly && (
              <>
                <button
                  onClick={() => {
                    const next = prompt(en, zh);
                    if (next) void write("glossary", { en, zh: next });
                  }}
                >
                  编辑
                </button>
                <button onClick={() => write("glossary", { en }, "DELETE")}>
                  移除
                </button>
              </>
            )}
          </div>
        ))}
    </div>
  );
}

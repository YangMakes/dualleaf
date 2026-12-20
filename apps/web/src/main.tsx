import { preferences, selectedModel } from "./agents";
import { SyncDialog, SyncGuide, type SyncRequest } from "./SyncDialog";
import { Chat, type Dock } from "./Chat";
import { SpanEditor, InlineTranslations, Glossary, SaveIssue } from "./Editing";
import { sentences, trackReading } from "./reading";
import type { ChatRef, Lang } from "@paper/shared";
import {
  MessagesSquare,
  Lock,
  LockOpen,
  Quote,
  Pencil,
  Library,
  Workflow,
  Files,
  MessageSquareText,
  SlidersHorizontal,
} from "lucide-react";
import { ResearchPanel } from "./Research";
import { useAgents } from "./useAgents";
import { desktop, native } from "./native";
import { Rebuttal, WordExport } from "./Rebuttal";
import { Wizard } from "./Creation";
import { Story, Skills } from "./Writing";
import { Proof } from "./Proof";
import { roleName, Routing, WelcomeRouting, permission } from "./Providers";
import type { Task } from "@paper/shared";
import { Outline, Review, Mirror, matches } from "./Translation";
import React, { useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import {
  BookOpen,
  FolderOpen,
  Moon,
  Sun,
  ChevronDown,
  MessageSquarePlus,
  ArrowLeftRight,
  ArrowUpRight,
  Terminal,
  Check,
  X,
} from "lucide-react";
import { pending, members } from "@paper/shared/view";
import {
  type State,
  type Run,
  type Block,
  type LogEvent,
  type NodeIR,
  type AlignmentGroup,
} from "@paper/shared";
import { Formula, Citation, Card, Tag } from "./Academic";
import { diffWords } from "diff";
import "@fontsource-variable/newsreader";
import "katex/dist/katex.min.css";
import "./style.css";
import { api, HostBridge, connect } from "./api";
type Write = (path: string, body?: object, method?: string) => Promise<State>;
const runLabels: Record<Run["status"], string> = {
  queued: "排队中",
  preparing: "准备中",
  running: "运行中",
  collecting: "收集中",
  validating: "校验中",
  succeeded: "已完成",
  cancelling: "取消中",
  cancelled: "已取消",
  failed: "失败",
};
const recent = () => JSON.parse(localStorage.recent || "[]") as string[];
const label = (f: string) => f.split(/[\\/]/).at(-1);
function Welcome({
  open,
  initial,
}: {
  open: (s: State) => void;
  initial?: string;
}) {
  useEffect(() => {
    if (initial) void probe(initial);
  }, [initial]);
  const [configure, configureAgents] = useState(false);
  const [creating, create] = useState(false);
  const [path, set] = useState(""),
    [picking, setPicking] = useState(false),
    [trail, setTrail] = useState<string[]>([]),
    [dirs, list] = useState<string[]>(),
    [info, show] = useState<Awaited<ReturnType<typeof HostBridge.probe>>>();
  async function browse(next: string[] = []) {
    const p = next.at(-1);
    list(p ? await HostBridge.list(p) : await HostBridge.roots());
    setTrail(next);
    set(p || "");
    show(undefined);
  }
  async function pick() {
    setPicking(true);
    try {
      const { path: selected } = await HostBridge.pick();
      if (selected) {
        set(selected);
        list(undefined);
        show(undefined);
      }
    } catch (error) {
      list(await HostBridge.roots());
      setTrail([]);
      throw error;
    } finally {
      setPicking(false);
    }
  }
  async function probe(p: string, document?: string) {
    set(p);
    show(await HostBridge.probe(p, document));
    list(undefined);
  }
  if (creating)
    return <Wizard initial={path} open={open} back={() => create(false)} />;
  return (
    <main className="welcome">
      <div className="brand">
        <svg className="brand-icon" viewBox="0 0 1024 1024" aria-hidden="true">
          <defs>
            <linearGradient id="dlBg" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#283B5C" />
              <stop offset="100%" stopColor="#172338" />
            </linearGradient>
            <linearGradient id="dlAmber" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#E8A44E" />
              <stop offset="100%" stopColor="#C47420" />
            </linearGradient>
          </defs>
          <rect x="32" y="32" width="960" height="960" rx="220" fill="url(#dlBg)" />
          <rect x="180" y="196" width="400" height="528" rx="48" fill="#E6E0D4" />
          <text x="242" y="340" fontFamily="Georgia, serif" fontWeight="700" fontSize="132" fill="#20304B">En</text>
          <rect x="444" y="296" width="400" height="528" rx="48" fill="#FFFDF9" />
          <text x="512" y="452" fontFamily="'Songti SC', serif" fontWeight="700" fontSize="132" fill="#1D2026">中</text>
          <rect x="512" y="592" width="240" height="40" rx="20" fill="url(#dlAmber)" />
          <circle cx="446" cy="596" r="64" fill="url(#dlAmber)" stroke="#FFFDF9" strokeWidth="14" />
          <path d="M420 596 L472 596 M442 574 L418 596 L442 618" fill="none" stroke="#FFFFFF" strokeWidth="18" strokeLinecap="round" strokeLinejoin="round" />
        </svg>{" "}
        DUALLEAF
        <div className="space" />
        <button onClick={() => configureAgents(true)}>
          <SlidersHorizontal />
          角色与模型
        </button>
      </div>
      {configure && <WelcomeRouting close={() => configureAgents(false)} />}
      <h1>双语论文写作台</h1>
      <p>选择包含 Word 或 LaTeX 主稿的本地论文目录，预览后确认打开。</p>
      <SyncGuide />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void probe(path);
        }}
      >
        <input
          disabled={picking}
          aria-label="项目路径"
          placeholder="输入论文文件夹路径"
          value={path}
          onChange={(e) => {
            set(e.target.value);
            show(undefined);
            list(undefined);
          }}
        />
        <button type="button" disabled={picking} onClick={pick}>
          <FolderOpen />
          {picking ? "等待选择…" : "浏览本地目录"}
        </button>
        <button className="primary" disabled={picking || !path.trim()}>
          打开项目
        </button>
      </form>
      <button className="directory-toggle" onClick={() => create(true)}>
        ＋ 新建论文
      </button>
      <button
        className="directory-toggle"
        disabled={picking}
        aria-expanded={!!dirs}
        onClick={() => (dirs ? list(undefined) : browse())}
      >
        {dirs ? "收起目录" : "浏览已授权目录"}
      </button>
      {dirs && (
        <div className="box directories">
          {trail.length > 0 && (
            <button onClick={() => browse(trail.slice(0, -1))}>
              ↑ 返回上一级
            </button>
          )}
          {dirs.map((d) => (
            <button key={d} title={d} onClick={() => browse([...trail, d])}>
              <FolderOpen />
              {trail.length ? label(d) : d}
            </button>
          ))}
          {!dirs.length && (
            <p>当前没有子目录，可点击「打开项目」预览当前文件夹。</p>
          )}
        </div>
      )}
      {info && (
        <div className="box">
          {info.documents.length > 1 && (
            <select
              aria-label="选择稿件"
              value={info.document}
              onChange={(e) => probe(info.path, e.target.value)}
            >
              {info.documents.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          )}
          <b>{label(info.path)}</b>　{info.files} 个文件 · {info.blocks} 个块 ·{" "}
          {info.entries.zh && info.entries.en
            ? "双语"
            : info.entries.zh
              ? "中文单语"
              : "英文单语"}
          <p>
            <small>
              {[info.entries.en, info.entries.zh].filter(Boolean).join(" ⇄ ")}
            </small>
          </p>
          <p>{info.diagnostics.join(" · ")}</p>
          <button
            className="primary"
            onClick={async () => {
              const s = await HostBridge.open(info.path, info.document);
              localStorage.recent = JSON.stringify(
                [...new Set([info.path, ...recent()])].slice(0, 5),
              );
              open(s);
            }}
          >
            确认打开
          </button>
        </div>
      )}
      <h4>最近论文</h4>
      {recent().map((p) => (
        <button key={p} className="recent" onClick={() => probe(p)}>
          {label(p)}
          <small>{p}</small>
        </button>
      ))}
      {!recent().length && <p>还没有打开过论文</p>}
      <button
        className="sample"
        onClick={async () => open(await HostBridge.sample())}
      >
        打开示例双语论文 <ArrowUpRight />
      </button>
      <button
        className="sample"
        onClick={async () => open(await HostBridge.word())}
      >
        打开 Word 双语示例 <ArrowUpRight />
      </button>
    </main>
  );
}
// One compiled matcher per immutable project snapshot, shared by both columns.
const matchers = new WeakMap<
  State["glossary"],
  { term: Map<string, string>; pattern?: RegExp }
>();
function termMatcher(glossary: State["glossary"]) {
  const cached = matchers.get(glossary);
  if (cached) return cached;
  const term = new Map<string, string>();
  for (const [en, zh] of Object.entries(glossary))
    if (en && zh) {
      term.set(en.toLowerCase(), zh);
      term.set(zh.toLowerCase(), en);
    }
  const keys = [...term.keys()]
    .sort((a, b) => b.length - a.length)
    .map((k) => k.replace(/[.*+?^\x24{}()|[\]\\]/g, "\\$&"));
  const entry = {
    term,
    pattern: keys.length
      ? new RegExp("(" + keys.join("|") + ")", "ig")
      : undefined,
  };
  matchers.set(glossary, entry);
  return entry;
}
function Rich({ n, s, lang }: { n: NodeIR; s: State; lang: Block["lang"] }) {
  if (n.kind === "math")
    return <Formula raw={n.raw} macros={s.macros?.[lang] ?? {}} />;
  if (n.kind === "glyph")
    return n.key === "\n" ? (
      n.style === "title" || n.style === "icmltitle" ? (
        " "
      ) : (
        <br />
      )
    ) : (
      n.key
    );
  if (n.kind === "cite" || n.kind === "ref")
    return <Citation n={n} s={s} lang={lang} />;
  if (n.kind === "opaque") return <code>{n.raw}</code>;
  if (n.kind !== "text") return n.raw.includes("\n") ? " " : null;
  const { term, pattern } = termMatcher(s.glossary);
  const pieces = pattern ? n.raw.split(pattern) : [n.raw];
  return (
    <span
      className={
        n.style === "paragraph"
          ? "lead"
          : n.style &&
              ["textbf", "emph", "textit", "texttt", "underline"].includes(
                n.style,
              )
            ? n.style
            : ""
      }
    >
      {pieces.map((p, i) =>
        i % 2 ? (
          <span className="term" key={i} title={term.get(p.toLowerCase())}>
            {p}
          </span>
        ) : (
          p
        ),
      )}
    </span>
  );
}
function BlockView({
  cite,
  after,
  b,
  s,
  source,
  write,
}: {
  cite: (ref: ChatRef) => void;
  after: (v: State, b: Block) => void;
  b: Block;
  s: State;
  source: boolean;
  write: Write;
}) {
  const [editing, set] = useState<{
    original: Block;
    error?: string;
    span?: number;
    text: string;
    hash: string;
    revision: number;
  }>();
  const opaque = b.nodes.some((n) => n.kind === "opaque"),
    src = source || opaque;
  const [quote, select] = useState<{ quote: string; start: number }>();
  const start = (text: string, span?: number) => {
    select(undefined);
    if (!s.readOnly && !b.readonly)
      set({ original: b, text, span, hash: b.hash, revision: s.revision });
  };
  function selection() {
    const sel = window.getSelection();
    if (!sel?.rangeCount || sel.isCollapsed) {
      select(undefined);
      return;
    }
    const range = sel.getRangeAt(0),
      parent =
        range.startContainer.parentElement?.closest<HTMLElement>(
          "[data-start]",
        );
    if (!parent || !parent.closest(".block")?.contains(range.endContainer))
      return;
    const pre = range.cloneRange();
    pre.selectNodeContents(parent);
    pre.setEnd(range.startContainer, range.startOffset);
    const start = Number(parent.dataset.start) + pre.toString().length,
      quote = range.toString();
    if (quote.trim() && b.raw.startsWith(quote, start))
      select({ quote, start });
    else select(undefined);
  }
  const first = b.nodes.findIndex((n) => n.kind === "text" && n.raw.trim());
  const canEdit =
    !s.readOnly &&
    !b.readonly &&
    !b.card &&
    !src &&
    first >= 0 &&
    !["layout", "preamble"].includes(b.type);
  async function save(fields: object) {
    if (!editing) return;
    const v = await write("blocks/" + b.blockId + "/edit", {
      ...fields,
      expectedRevision: editing.revision,
      expectedSourceHash: editing.hash,
    });
    set(undefined);
    after(v, b);
  }
  async function annotate() {
    const body = prompt(quote ? "批注「" + quote.quote + "」" : "添加整段批注");
    if (body) {
      await write("annotations", { blockId: b.blockId, body, ...quote });
      window.getSelection()?.removeAllRanges();
      select(undefined);
    }
  }
  return (
    <div className="block" data-kind={b.type} id={b.blockId}>
      {!editing && b.type !== "preamble" && (
        <div className="block-tools">
          {canEdit && (
            <button onClick={() => start(b.raw, first)}>
              <Pencil />
              编辑
            </button>
          )}
          <button
            title="引用到对话"
            onClick={() =>
              cite({ blockId: b.blockId, hash: b.hash, quote: quote?.quote })
            }
          >
            <Quote />
          </button>
          {!s.readOnly && (
            <button title="添加批注" onClick={annotate}>
              <MessageSquarePlus />
            </button>
          )}
        </div>
      )}
      {b.format === "docx" && b.readonly && (
        <small className="protected-word">
          {b.protectionFlags.join(" · ")}　只读
        </small>
      )}
      {b.format === "docx" &&
        b.nativeComments?.map((x, i) => (
          <aside key={i} className="native-note">
            Word 批注　{x}
          </aside>
        ))}
      {!s.readOnly && editing && editing.span !== undefined ? (
        <SpanEditor
          block={editing.original}
          focus={editing.span}
          save={save}
          cancel={() => set(undefined)}
        />
      ) : !s.readOnly && editing ? (
        <div className="edit">
          <textarea
            autoFocus
            rows={Math.min(14, 2 + Math.floor(editing.text.length / 45))}
            value={editing.text}
            onChange={(e) =>
              set({ ...editing, text: e.target.value, error: undefined })
            }
          />
          {editing.error && (
            <SaveIssue error={editing.error} draft={() => editing.text} />
          )}
          <button
            className="primary"
            onClick={() =>
              save({ text: editing.text, mode: "source" }).catch((e: Error) =>
                set((current) =>
                  current && current.original === editing.original
                    ? { ...current, error: e.message }
                    : current,
                ),
              )
            }
          >
            保存
          </button>
          <button onClick={() => set(undefined)}>取消</button>
        </div>
      ) : b.card && !source ? (
        <Card
          project={s.projectId}
          b={b}
          render={(n, i) => <Rich n={n} key={i} s={s} lang={b.lang} />}
        />
      ) : src ? (
        <details open={source}>
          <summary>
            {b.type === "preamble" ? "导言区" : b.type} ·{" "}
            {b.format === "docx"
              ? "Word 段落文本"
              : b.readonly
                ? "未知编码，只读"
                : "受保护结构，查看源码"}
          </summary>
          <pre data-start={0} onMouseUp={selection}>
            {b.raw}
          </pre>
          {!s.readOnly && !b.readonly && b.format !== "docx" && (
            <button onClick={() => start(b.raw)}>编辑本块源码</button>
          )}
        </details>
      ) : (
        <div className={b.type} onMouseUp={selection}>
          <Tag b={b} label={b.label} />
          {sentences(b.nodes, b.lang).map(
            ({ node: n, sentence, span: i }, k) => (
              <span
                data-sentence={
                  n.kind === "text" && n.raw.trim()
                    ? b.blockId + "-" + sentence
                    : undefined
                }
                key={k}
                data-start={n.kind === "text" ? n.start - b.start : undefined}
                title={
                  n.kind === "text" ? "双击编辑文字，划词添加批注" : undefined
                }
                onDoubleClick={() => n.kind === "text" && start(n.raw, i)}
              >
                <Rich n={n} s={s} lang={b.lang} />
              </span>
            ),
          )}
        </div>
      )}
      {quote && (
        <div>
          {!s.readOnly && <button onClick={annotate}>＋ 划词批注</button>}
          <button
            onClick={() => {
              cite({ blockId: b.blockId, hash: b.hash, quote: quote.quote });
              select(undefined);
              getSelection()?.removeAllRanges();
            }}
          >
            引用到对话
          </button>
          <button onClick={() => select(undefined)}>取消</button>
        </div>
      )}
      {s.notes
        .filter(
          (n) =>
            n.blockId === b.blockId &&
            n.status !== "resolved" &&
            n.anchorState === "attached",
        )
        .map((n) => (
          <aside key={n.id} className={n.ai ? "ai" : ""}>
            <div className="note-head">
              <strong>{n.ai ? "AI 审稿" : "我的批注"}</strong>
              {n.quote !== b.raw && <q title={n.quote}>{n.quote}</q>}
              <small>
                {n.stale
                  ? "可能过期"
                  : (
                      {
                        paused: "未排队",
                        queued: "排队中",
                        failed: "失败",
                        in_progress: "处理中",
                        awaiting_review: "待审核",
                      } as Record<string, string>
                    )[n.status]}
              </small>
              <div className="note-actions">
                {n.status !== "in_progress" && !n.stale && (
                  <button
                    onClick={() =>
                      write(
                        "annotations",
                        {
                          id: n.id,
                          status: n.status === "queued" ? "paused" : "queued",
                        },
                        "PATCH",
                      )
                    }
                  >
                    {n.status === "queued" ? "取消排队" : "加入队列"}
                  </button>
                )}
                <button
                  disabled={n.status === "in_progress"}
                  title="标记解决"
                  onClick={() =>
                    write(
                      "annotations",
                      { id: n.id, status: "resolved" },
                      "PATCH",
                    )
                  }
                >
                  <Check />
                </button>
                <button
                  title="删除"
                  onClick={() => write("annotations", { id: n.id }, "DELETE")}
                >
                  <X />
                </button>
              </div>
            </div>
            <p className="note-body">{n.body}</p>
          </aside>
        ))}
      <InlineTranslations block={b} s={s} write={write} />
      {s.changesets.map((c) =>
        c.proposals
          .filter(
            (p) =>
              !p.structure &&
              !p.translation &&
              p.blockId === b.blockId &&
              p.decision === "pending",
          )
          .map((p) => {
            const decide = (decision: string) =>
              write(
                "changesets/" +
                  c.runId +
                  "/proposals/" +
                  p.proposalId +
                  "/decide",
                { decision },
              );
            return (
              <div key={p.proposalId} className="diff">
                <small>
                  修订建议 {c.contextChanged ? "· 上下文已变化，请核对" : ""}{" "}
                  {p.validationStatus !== "valid" ? "· 版本冲突" : ""}
                </small>
                <div>
                  {b.nodes.map((n, j) =>
                    j !== p.span &&
                    p.validationStatus === "valid" &&
                    !source ? (
                      <Rich key={j} n={n} s={s} lang={b.lang} />
                    ) : j !== p.span ? (
                      source || p.validationStatus !== "valid" ? (
                        n.raw
                      ) : null
                    ) : (
                      diffWords(n.raw, p.text, {
                        intlSegmenter: new Intl.Segmenter(b.lang, {
                          granularity: "word",
                        }),
                      }).map((d, i) =>
                        d.added ? (
                          <ins key={i}>{d.value}</ins>
                        ) : d.removed ? (
                          <del key={i}>{d.value}</del>
                        ) : (
                          d.value
                        ),
                      )
                    ),
                  )}
                </div>
                <button
                  disabled={p.validationStatus !== "valid"}
                  onClick={() => decide("accepted")}
                >
                  ✓ 采纳落盘
                </button>
                <button onClick={() => decide("rejected")}>✕ 驳回</button>
              </div>
            );
          }),
      )}
    </div>
  );
}

function Studio({
  s,
  open,
  theme,
}: {
  s: State;
  open: (s?: State) => void;
  theme: React.ReactNode;
}) {
  const [dock, setDock] = useState<Dock>("closed"),
    [width, resize] = useState(370),
    [refs, attach] = useState<ChatRef[]>([]),
    [deep, extract] = useState(0);
  const [pdf, proof] = useState(false),
    [language, languageTo] = useState<Lang>(s.entries?.zh ? "zh" : "en"),
    [destination, locate] = useState("");
  const [auto, enable] = useState<{
    provider: string;
    auth: ReturnType<typeof permission> & {
      selection?: import("@paper/shared").ModelChoice;
    };
    mode?: string;
    model?: string;
  }>();
  const [request, requestSync] = useState<SyncRequest>();
  const article = React.useRef<HTMLElement>(null);
  useEffect(() => trackReading(article.current!), []);
  const [outline, showOutline] = useState(true),
    [filter, chooseFilter] = useState("全部");
  function jump(id: string) {
    chooseFilter("全部");
    if (pdf) locate(id);
    requestAnimationFrame(() =>
      document
        .getElementById(id)
        ?.scrollIntoView({ block: "center", behavior: "smooth" }),
    );
  }
  function collapse() {
    const row = Array.from(document.querySelectorAll("article .row")).find(
      (el) => el.getBoundingClientRect().bottom > 65,
    );
    const top = row?.getBoundingClientRect().top;
    showOutline(!outline);
    if (row && top !== undefined)
      requestAnimationFrame(() =>
        scrollBy(0, row.getBoundingClientRect().top - top),
      );
  }
  function translate(scope: string, source: "en" | "zh", group?: string) {
    requestSync({ scope, source, group, revision: s.revision });
  }
  const [reverse, swap] = useState(false),
    [source, mode] = useState(false),
    [panel, set] = useState(""),
    [logs, log] = useState<LogEvent[]>([]),
    [alert, alarm] = useState(""),
    [selected, pick] = useState<string[]>([]);
  const base = "projects/" + s.projectId + "/";
  const write: Write = async (path, body = {}, method) => {
    const v = await api<State>(
      base + path,
      {
        expectedRevision: s.revision,
        idempotencyKey: crypto.randomUUID(),
        ...body,
      },
      method,
    );
    open(v);
    return v;
  };
  useEffect(() => {
    let closed = false,
      ws: WebSocket,
      seq = 0;
    async function listen() {
      try {
        const { ticket } = await api<{ ticket: string }>("ws-ticket", {});
        if (closed) return;
        ws = new WebSocket(
          "ws://" +
            location.host +
            "/live?ticket=" +
            ticket +
            "&project=" +
            s.projectId +
            "&after=" +
            seq,
        );
        ws.onopen = () => {
          document.documentElement.dataset.live = "connected";
        };
        ws.onmessage = async (e) => {
          const event: LogEvent = JSON.parse(e.data);
          if (event.seq <= seq) return;
          seq = event.seq;
          if (event.type === "AgentStatus") void reload();
          if (event.type === "IntegrityAlert")
            alarm(event.message || "原稿完整性告警");
          if (event.type === "RunFailed" || event.type === "ScanFailed")
            set("日志");
          if (event.type !== "state") log((a) => [...a, event].slice(-300));
          else {
            const v = await api<State>(base + "state");
            if (!closed) open(v);
          }
        };
        ws.onclose = () => {
          if (!closed) setTimeout(listen, 1000);
        };
      } catch {
        if (!closed) setTimeout(listen, 2000);
      }
    }
    void listen();
    return () => {
      closed = true;
      ws?.close();
    };
  }, [base]);
  const {
    directory,
    report,
    reload,
    ui,
    routes,
    choose,
    inherited,
    switchProps,
    saveStatus,
    error: agentError,
  } = useAgents(s.bindings);
  const { changeUI, pickAgent } = switchProps;
  const byId = new Map(s.blocks.map((b) => [b.blockId, b]));
  const visibleGroups = s.groups.filter(
    (g) =>
      source ||
      !members(g).length ||
      !members(g).every((k) => byId.get(k)?.type === "layout"),
  );
  const count = visibleGroups.filter(pending).length,
    queue = s.notes.filter(
      (n) => n.status === "queued" && n.anchorState === "attached" && !n.stale,
    );
  const toggle = (p: string) => set(panel === p ? "" : p);
  const targets = s.groups
    .filter((g) => selected.includes(g.groupId))
    .flatMap(members);
  function run(
    queueOnly = false,
    role: Task["role"] = "writer",
    resume?: string,
    skill?: Task["skill"],
  ) {
    const provider = routes[role];
    const blocks = queueOnly
      ? [...new Set(queue.map((n) => n.blockId))]
      : targets.length
        ? targets
        : s.blocks
            .filter(
              (b) =>
                b.lang === (s.entries?.en ? "en" : "zh") &&
                b.type === "paragraph" &&
                !b.readonly,
            )
            .slice(0, 3)
            .map((b) => b.blockId);
    set("日志");
    return write("runs", {
      ...permission(provider, directory, role),
      blocks,
      role,
      provider,
      queue: queueOnly,
      skill,
      resume,
    });
  }
  const translating = new Set(
    s.jobs
      ?.filter((j) => j.status === "active")
      .flatMap((j) =>
        j.batches
          .filter((b) => b.status === "queued" || b.status === "running")
          .flatMap((b) => b.groups),
      ),
  );
  const translator = routes.translator;
  const activeAuto =
    auto &&
    auto.provider === translator &&
    auto.mode === directory?.mode &&
    auto.model ===
      JSON.stringify(selectedModel(directory, {}, "translator", translator)) &&
    auto.auth.binding ===
      (directory?.items.find((x) => x.name === translator)?.binding ??
        (translator === "api" ? directory?.binding : undefined));
  const autoSwitch = (
    <label className="auto-sync">
      <input
        type="checkbox"
        checked={!!activeAuto}
        disabled={s.readOnly}
        onChange={(e) => {
          if (!e.target.checked) {
            enable(undefined);
            return;
          }
          requestSync({ auto: true, scope: "group", revision: s.revision });
        }}
      />
      改后自动同步{" "}
      <small>
        {roleName(directory?.items.find((x) => x.name === translator))}
      </small>
    </label>
  );
  async function syncGroup(
    v: State,
    source: Lang,
    group: string,
    manual = false,
  ) {
    if (manual) return translate("group", source, group);
    const auth = auto!.auth;
    await write("jobs", {
      provider: translator,
      scope: "group",
      source,
      group,
      ...auth,
      expectedRevision: v.revision,
    });
  }
  function after(v: State, b: Block) {
    const g = v.groups.find((x) => members(x).includes(b.blockId));
    if (
      g &&
      activeAuto &&
      g.contentStatus === b.lang + "_modified" &&
      g.enBlockIds.length &&
      g.zhBlockIds.length
    )
      void syncGroup(v, b.lang, g.groupId);
  }
  function cite(ref: ChatRef) {
    set("");
    if (dock === "closed") setDock("split");
    attach([...refs.filter((x) => x.blockId !== ref.blockId), ref].slice(-12));
  }
  const sidebar =
    panel === "术语表"
      ? 370
      : panel === "翻译审核"
        ? 354
        : panel === "同步"
          ? 340
          : dock === "split" && (!panel || panel === "日志")
            ? width
            : 0;
  const tool = (label: string, icon: React.ReactNode, action: string) => (
    <button onClick={() => toggle(action)}>
      {icon}
      {label}
    </button>
  );
  const groupAction = async (g: AlignmentGroup, action: string) => {
    await write(
      "alignment/" + (action === "confirm" ? "confirm-sync" : "regroup"),
      {
        groups:
          action === "merge" || action === "pair" ? selected : [g.groupId],
        mode: action,
      },
    );
    pick([]);
  };
  const last = s.runs.at(-1);
  return (
    <div
      className={
        "studio" + (pdf ? " pdf-mode" : "") + (reverse ? " reversed" : "")
      }
      style={
        {
          "--side": sidebar + "px",
          "--outline": outline ? "210px" : "0px",
        } as React.CSSProperties
      }
    >
      <header>
        <button title="返回" onClick={() => open()}>
          <BookOpen />
        </button>
        <b>{s.name}</b>
        <small>
          {s.format === "docx"
            ? "DOCX" + (s.wordProtection?.length || s.readOnly ? " · 只读" : "")
            : s.readOnly
              ? "只读"
              : "LaTeX"}
        </small>
        <button onMouseDown={(e) => e.preventDefault()} onClick={collapse}>
          {outline ? "收起大纲" : "章节大纲"}
        </button>
        <button
          disabled={!!s.readOnly && !s.guarded}
          title={
            s.guarded
              ? "解锁编辑"
              : s.readOnly
                ? "服务端或目录权限只读"
                : "只读护航锁"
          }
          onClick={async () => {
            enable(undefined);
            open(await api<State>(base + "guard", { locked: !s.guarded }));
          }}
        >
          {s.readOnly ? <Lock /> : <LockOpen />}
          {s.guarded ? "解锁编辑" : s.readOnly ? "护航" : "可编辑"}
        </button>
        <div className="space" />
        <div className="tabs">
          {[
            "纯净对照",
            s.format === "docx" ? "段落文本" : "LaTeX 源码",
            ...(s.format === "docx" ? [] : ["PDF 对照"]),
          ].map((v, i) => (
            <button
              className={(pdf ? 2 : source ? 1 : 0) === i ? "active" : ""}
              key={v}
              onClick={() => {
                mode(i === 1);
                proof(i === 2);
                set("");
              }}
            >
              {v}
            </button>
          ))}
        </div>
        <button onClick={() => swap(!reverse)}>
          {pdf
            ? reverse
              ? "PDF"
              : language.toUpperCase()
            : reverse
              ? "ZH"
              : "EN"}{" "}
          <ArrowLeftRight />{" "}
          {pdf
            ? reverse
              ? language.toUpperCase()
              : "PDF"
            : reverse
              ? "EN"
              : "ZH"}
        </button>
        <div className="space" />
        <button onClick={() => toggle("同步")}>
          {count ? "待同步 " + count : "同步概览"}
          {s.diagnostics.length ? " · !" : ""}
        </button>
        <button aria-label="术语表" onClick={() => toggle("术语表")}>
          术语表
          {!!s.termCandidates?.length && (
            <small>{s.termCandidates.length}</small>
          )}
        </button>
        {theme}
        {!!queue.length && !s.readOnly && (
          <button onClick={() => run(true)} title="派发批注队列">
            <MessageSquarePlus />
            {queue.length}
          </button>
        )}
        <button
          className="primary"
          onClick={() => {
            set("");
            setDock(dock === "closed" || panel ? "split" : "closed");
          }}
        >
          <MessagesSquare />
          AI 对话
        </button>
      </header>
      {s.recovery && (
        <div className="warning">
          提交中断 · {s.recovery.join(" ")}
          {["finish", "rollback"].map((action) => (
            <button
              key={action}
              onClick={() =>
                confirm("确认执行恢复操作？系统会先核对所有文件版本。") &&
                write("recovery/resolve", { action })
              }
            >
              {action === "finish" ? "完成提交" : "恢复备份"}
            </button>
          ))}
        </div>
      )}
      {pdf && (
        <Proof
          destination={destination}
          follow={(id) => {
            locate("");
            chooseFilter("全部");
            requestAnimationFrame(() =>
              document.getElementById(id)?.scrollIntoView({ block: "center" }),
            );
          }}
          s={s}
          close={() => proof(false)}
          jump={jump}
          repair={(data) => {
            const provider = routes.writer;
            void write("build/repair", {
              ...data,
              provider,
              ...permission(provider, directory, "writer"),
            }).then(() => set("日志"));
          }}
        />
      )}
      {request && (
        <SyncDialog
          request={request}
          directory={directory}
          initial={translator}
          inherited={inherited}
          close={() => requestSync(undefined)}
          manage={() => {
            requestSync(undefined);
            set("角色");
          }}
          authorize={async (provider, auth) => {
            const { auto, source, scope, group, revision } = request;
            if (!auto)
              await write("jobs", {
                provider,
                source,
                scope,
                group,
                ...auth,
                expectedRevision: revision,
              });
            if (
              !inherited ||
              provider !== translator ||
              JSON.stringify(auth.selection) !==
                JSON.stringify(
                  selectedModel(directory, {}, "translator", provider),
                )
            )
              changeUI({
                ...ui,
                choices: {
                  ...ui.choices,
                  translator: {
                    agent: provider,
                    selection: auth.selection,
                    surface: ui.choices?.translator?.surface ?? "chat",
                  },
                },
              });
            if (auto)
              enable({
                provider,
                mode: directory?.mode,
                model: JSON.stringify(auth.selection),
                auth,
              });
            else if (scope !== "group") set("翻译审核");
            requestSync(undefined);
          }}
        />
      )}
      {agentError && panel !== "角色" && (
        <div className="error">{agentError}</div>
      )}
      {alert && (
        <div role="alert" className="error integrity">
          {alert}
          <button onClick={() => alarm("")}>我已核对</button>
        </div>
      )}
      {panel === "研究" && (
        <ResearchPanel
          directory={directory}
          trusted={directory?.mode === "trusted"}
          s={s}
          write={write}
          close={() => set("")}
          routing={() => set("角色")}
        />
      )}
      {panel === "角色" && (
        <Routing
          {...switchProps}
          pickAgent={(id) => {
            pickAgent(id);
            set("");
            setDock("split");
          }}
          routes={routes}
          choose={choose}
          inherited={inherited}
          saveStatus={saveStatus}
          error={agentError}
          refresh={report}
          close={() => set("")}
        />
      )}
      {panel === "审稿回复" && (
        <Rebuttal
          s={s}
          routes={routes}
          directory={directory}
          jump={jump}
          close={() => set("")}
          write={write}
        />
      )}
      {panel === "大纲与证据" && (
        <Story s={s} write={write} base={base} close={() => set("")} />
      )}
      {panel === "Skill 中心" && (
        <Skills
          base={base}
          close={() => set("")}
          routes={routes}
          run={(x) =>
            run(false, x.role, undefined, { key: x.key, hash: x.hash })
          }
        />
      )}
      {panel &&
        ![
          "日志",
          "终稿",
          "角色",
          "研究",
          "审稿回复",
          "大纲与证据",
          "Skill 中心",
        ].includes(panel) && (
          <section
            className={
              panel === "翻译审核"
                ? "reviews"
                : panel === "术语表"
                  ? "glossary"
                  : ""
            }
          >
            <button className="close" onClick={() => set("")}>
              <X />
            </button>
            <h3>{panel}</h3>
            {panel !== "术语表" && (
              <>
                <SyncGuide />
                {autoSwitch}
              </>
            )}
            {panel === "翻译审核" &&
              !s.readOnly &&
              (["zh", "en"] as const).map(
                (l) =>
                  s.groups.some((g) => g.contentStatus === l + "_modified") && (
                    <button key={l} onClick={() => translate("pending", l)}>
                      {l === "en" ? "同步待更新中文" : "同步待更新英文"}
                    </button>
                  ),
              )}
            {panel === "同步" && !s.readOnly && (
              <button onClick={() => set("翻译审核")}>翻译审核</button>
            )}
            {panel === "翻译审核" ? (
              <Review
                authorize={(name) => permission(name, directory, "translator")}
                s={s}
                write={write}
                start={translate}
                jump={jump}
              />
            ) : panel === "术语表" ? (
              <Glossary
                s={s}
                write={write}
                jump={jump}
                deep={() => {
                  set("");
                  setDock("split");
                  changeUI({ ...preferences(directory), view: "chat" });
                  extract((v) => v + 1);
                }}
              />
            ) : (
              <>
                <p>已选择 {selected.length} 组 · 点击行号选组</p>
                {selected.length > 1 && (
                  <>
                    <button onClick={() => groupAction(s.groups[0], "merge")}>
                      合并组
                    </button>
                    <button onClick={() => groupAction(s.groups[0], "pair")}>
                      重新配对
                    </button>
                  </>
                )}
                <Mirror s={s} write={write} />
                {s.changesets.flatMap((c) =>
                  c.proposals
                    .filter(
                      (p) =>
                        !p.structure &&
                        !p.translation &&
                        p.decision === "pending" &&
                        !s.blocks.some((b) => b.blockId === p.blockId),
                    )
                    .map((p) => (
                      <p key={p.proposalId}>
                        失效提案 · {p.sourcePatch.slice(0, 70)}{" "}
                        <button
                          onClick={() =>
                            write(
                              "changesets/" +
                                c.runId +
                                "/proposals/" +
                                p.proposalId +
                                "/decide",
                              { decision: "rejected" },
                            )
                          }
                        >
                          驳回
                        </button>
                      </p>
                    )),
                )}
                {s.diagnostics.map((x, i) => (
                  <p key={i}>{x}</p>
                ))}
                {s.notes
                  .filter(
                    (n) =>
                      n.anchorState === "needs_reanchor" &&
                      n.status !== "resolved",
                  )
                  .map((n) => (
                    <p key={n.id}>
                      需重新定位 · {n.body}
                      <select
                        value=""
                        onChange={(e) => {
                          const quote = prompt("输入新的唯一选文", n.quote);
                          if (quote)
                            void write(
                              "annotations",
                              { id: n.id, blockId: e.target.value, quote },
                              "PATCH",
                            );
                        }}
                      >
                        <option value="">选择重绑段落</option>
                        {s.blocks.map((b) => (
                          <option value={b.blockId} key={b.blockId}>
                            {b.lang} · {b.raw.slice(0, 24)}
                          </option>
                        ))}
                      </select>
                    </p>
                  ))}
                {visibleGroups.map((g, i) => (
                  <div className="item" key={g.groupId}>
                    <b>
                      § {i + 1}　{g.enBlockIds.length} : {g.zhBlockIds.length}
                    </b>{" "}
                    {
                      {
                        confirmed: "已确认",
                        provisional: "初步配对",
                        ambiguous: "需重绑",
                        unpaired: "未配对",
                      }[g.alignmentStatus]
                    }{" "}
                    ·{" "}
                    {
                      {
                        unchanged: "内容未变",
                        en_modified: "英文已改",
                        zh_modified: "中文已改",
                        both_modified: "双侧已改",
                      }[g.contentStatus]
                    }{" "}
                    {g.structureFlags
                      .map(
                        (f) =>
                          ({
                            inserted: "新增",
                            deleted: "删除",
                            moved: "移动",
                            split: "拆分",
                            merged: "合并",
                          })[f],
                      )
                      .join(" ")}
                    <br />
                    <button
                      disabled={!g.enBlockIds.length || !g.zhBlockIds.length}
                      onClick={() =>
                        write("alignment/confirm-pair", { group: g.groupId })
                      }
                    >
                      确认配对
                    </button>
                    <button
                      disabled={
                        !!g.seed || !g.enBlockIds.length || !g.zhBlockIds.length
                      }
                      onClick={() => groupAction(g, "confirm")}
                    >
                      确认同步
                    </button>
                    <button
                      disabled={members(g).length < 2}
                      onClick={() => groupAction(g, "split")}
                    >
                      拆开
                    </button>
                  </div>
                ))}
              </>
            )}
          </section>
        )}
      {outline && (
        <Outline s={s} filter={filter} choose={chooseFilter} jump={jump} />
      )}
      {outline && (
        <div className="studio-tools">
          {!s.readOnly && (
            <>
              {tool("大纲与证据", <Library />, "大纲与证据")}
              {!s.wordName && tool("从实验到论文", <Workflow />, "研究")}
              {tool("审稿回复", <MessageSquareText />, "审稿回复")}
              {tool("Skill 中心", <Files />, "Skill 中心")}
              {tool("翻译审核", <ArrowLeftRight />, "翻译审核")}
              {s.wordName && <WordExport s={s} write={write} />}
            </>
          )}
          {tool("角色设置", <SlidersHorizontal />, "角色")}
        </div>
      )}
      <Chat
        {...switchProps}
        s={s}
        routes={routes}
        mode={panel && panel !== "日志" ? "closed" : dock}
        dock={setDock}
        width={width}
        resize={resize}
        refs={refs}
        attach={attach}
        write={write}
        show={set}
        selected={targets}
        deep={deep}
        sync={() => {
          const zh = s.groups.some((g) => g.contentStatus === "zh_modified"),
            en = s.groups.some((g) => g.contentStatus === "en_modified");
          if (zh && en) {
            set("翻译审核");
            return;
          }
          if (!zh && !en) {
            set("同步");
            return;
          }
          translate("pending", zh ? "zh" : "en");
        }}
      />
      <main>
        <article ref={article}>
          {pdf && (
            <div className="canvas-language">
              {(["zh", "en"] as const).map((l) => (
                <button
                  key={l}
                  aria-pressed={l === language}
                  disabled={!s.entries?.[l]}
                  onClick={() => languageTo(l)}
                >
                  {l === "zh" ? "中文画布" : "英文画布"}
                </button>
              ))}
              <div className="space" />
              <small>{s.readOnly ? "只读" : "双击编辑 · 划词批注"}</small>
            </div>
          )}
          <Mirror s={s} write={write} />
          {filter !== "全部" && (
            <button onClick={() => chooseFilter("全部")}>
              {filter} · 清除筛选 ×
            </button>
          )}
          {!pdf && (
            <div className="row legend">
              {(reverse
                ? ["中文译稿", "English manuscript"]
                : ["English manuscript", "中文译稿"]
              ).map((x, i) => (
                <div key={i}>{x}</div>
              ))}
            </div>
          )}
          {visibleGroups.map((g, i) => (
            <div
              id={g.groupId}
              hidden={
                !matches(s, g, filter) ||
                (pdf &&
                  !(language === "zh" ? g.zhBlockIds : g.enBlockIds).length)
              }
              key={g.groupId}
              className={
                "row " +
                (pending(g) ? "changed " : "") +
                (selected.includes(g.groupId) ? "chosen" : "")
              }
            >
              <button
                className="num"
                title="选中对齐组"
                onClick={() =>
                  pick(
                    selected.includes(g.groupId)
                      ? selected.filter((k) => k !== g.groupId)
                      : [...selected, g.groupId],
                  )
                }
              >
                {String(i + 1).padStart(2, "0")}
              </button>
              {(reverse
                ? [g.zhBlockIds, g.enBlockIds]
                : [g.enBlockIds, g.zhBlockIds]
              ).map(
                (list, j) =>
                  (!pdf || language === (!!j === reverse ? "en" : "zh")) && (
                    <div
                      className={!!j === reverse ? "en" : "zh"}
                      key={!!j === reverse ? "en" : "zh"}
                    >
                      {!s.readOnly &&
                        list.length > 0 &&
                        !s.changesets.some((c) =>
                          c.proposals.some(
                            (p) =>
                              p.translation &&
                              p.decision === "pending" &&
                              list.includes(p.blockId),
                          ),
                        ) &&
                        g.contentStatus ===
                          (!!j === reverse ? "zh_modified" : "en_modified") &&
                        !g.tombstones.length && (
                          <button
                            className="sync-here"
                            disabled={translating.has(g.groupId)}
                            onClick={() =>
                              syncGroup(
                                s,
                                !!j === reverse ? "zh" : "en",
                                g.groupId,
                                true,
                              )
                            }
                          >
                            {translating.has(g.groupId)
                              ? "正在生成提案…"
                              : !!j === reverse
                                ? "← 同步到英文"
                                : "同步到中文 →"}
                          </button>
                        )}
                      {!source &&
                      g.seed?.target === (!!j === reverse ? "en" : "zh") &&
                      ["seeded", "draft"].includes(g.translationState!) ? (
                        <div className="placeholder">
                          {g.translationState === "draft"
                            ? "候选译文待审核"
                            : "尚未生成" +
                              (g.seed.target === "en" ? "英文" : "中文") +
                              "对照"}
                          <div>
                            {g.translationState === "draft" ? (
                              <button onClick={() => set("翻译审核")}>
                                查看候选
                              </button>
                            ) : (
                              <>
                                <button
                                  onClick={() =>
                                    translate(
                                      "group",
                                      g.seed!.target === "en" ? "zh" : "en",
                                      g.groupId,
                                    )
                                  }
                                >
                                  翻译本段
                                </button>
                                <button
                                  onClick={() =>
                                    translate(
                                      "section",
                                      g.seed!.target === "en" ? "zh" : "en",
                                      g.groupId,
                                    )
                                  }
                                >
                                  翻译本节
                                </button>
                              </>
                            )}
                          </div>
                          <details>
                            <summary>查看源码</summary>
                            {list.map((id) => (
                              <pre key={id}>{byId.get(id)?.raw}</pre>
                            ))}
                          </details>
                        </div>
                      ) : (
                        list.map((k) => (
                          <BlockView
                            cite={cite}
                            after={after}
                            key={k}
                            b={byId.get(k)!}
                            s={s}
                            source={source}
                            write={write}
                          />
                        ))
                      )}
                      {!s.readOnly &&
                        g.seed &&
                        g.seed.target === (!!j === reverse ? "en" : "zh") &&
                        g.translationState === "stale" &&
                        g.contentStatus === g.seed.target + "_modified" && (
                          <button
                            onClick={() =>
                              confirm(
                                "确认当前目标稿为人工译文？同步基线保持不变。",
                              ) &&
                              write("alignment/confirm-translation", {
                                group: g.groupId,
                              })
                            }
                          >
                            确认人工译文
                          </button>
                        )}
                      {!list.length && (
                        <small>
                          {g.tombstones.length
                            ? "已删除 · 待处理"
                            : g.translationState === "missing"
                              ? !!j === reverse
                                ? "尚未生成英文对照"
                                : "尚未生成中文对照"
                              : "尚未配对"}
                          {!g.tombstones.length &&
                            g.translationState === "missing" &&
                            s.entries?.zh &&
                            s.entries.en &&
                            s.format !== "docx" &&
                            g.structureFlags.includes("inserted") && (
                              <button
                                onClick={() =>
                                  confirm(
                                    "在目标稿相邻锚点间插入本段结构占位？",
                                  ) &&
                                  write("insert_counterpart", {
                                    group: g.groupId,
                                  })
                                }
                              >
                                补齐对照
                              </button>
                            )}
                        </small>
                      )}
                    </div>
                  ),
              )}
              {!s.readOnly && g.contentStatus === "both_modified" && (
                <details className="conflict">
                  <summary>双侧修改 · 查看同步基线，手工合并后确认同步</summary>
                  <pre>{g.baselineText?.join("\n") ?? "尚未确认同步基线"}</pre>
                </details>
              )}
              {pending(g) && (
                <button className="status" onClick={() => toggle("同步")}>
                  {g.alignmentStatus === "ambiguous"
                    ? "歧义"
                    : g.tombstones.length
                      ? "删除"
                      : "待同步"}
                </button>
              )}
            </div>
          ))}
        </article>
      </main>
      {panel === "日志" && (
        <div className="log">
          <button className="close" onClick={() => set("")}>
            <X />
          </button>
          {last && ["running", "queued", "preparing"].includes(last.status) && (
            <button onClick={() => write("runs/" + last.runId + "/cancel")}>
              取消运行
            </button>
          )}
          {last?.session && (
            <button
              onClick={() =>
                navigator.clipboard.writeText(
                  "codex resume " + last.session!.thread_id,
                )
              }
            >
              复制 codex resume {last.session.thread_id}
            </button>
          )}
          {last?.session &&
            routes[last.role] === last.session.provider &&
            last.role !== "translator" &&
            last.status === "succeeded" && (
              <button
                onClick={() => run(false, last.role, last.session?.thread_id)}
              >
                沿用会话 · {targets.length ? "选中组" : "前三段"}
              </button>
            )}
          {!logs.length && "尚无运行事件"}
          {logs
            .slice()
            .reverse()
            .map((e) => (
              <div key={e.seq}>
                {e.seq}　{e.type}　{e.message}
              </div>
            ))}
        </div>
      )}
      <footer>
        <button onClick={() => toggle("角色")}>
          <Terminal />
          {directory?.mode === "trusted" ? "信任本机模式" : "严格沙箱"}
        </button>
        <button onClick={() => toggle("角色")}>
          主笔 ·{" "}
          {roleName(directory?.items.find((x) => x.name === routes.writer))}
        </button>
        <div className="space" />
        <small role="status">
          {s.readOnly
            ? "只读保护"
            : s.jobs?.some((j) => j.status === "active")
              ? "正在同步…"
              : last
                ? runLabels[last.status]
                : "已保存"}
        </small>
        <button onClick={() => toggle("日志")}>
          事件日志 <ChevronDown />
        </button>
      </footer>
    </div>
  );
}
function App() {
  const [initial, choose] = useState<string>();
  const [s, set] = useState<State>(),
    [dark, theme] = useState(localStorage.theme === "dark"),
    [err, warn] = useState(""),
    [ready, show] = useState(false);
  useEffect(() => {
    window.onunhandledrejection = (e) => warn(e.reason.message);
    void connect().then(() => show(true));
  }, []);
  useEffect(() => {
    document.documentElement.className = localStorage.theme = dark
      ? "dark"
      : "light";
  }, [dark]);
  useEffect(() => {
    if (!desktop || !ready) return;
    const menu = async (e: Event) => {
      const command = (e as CustomEvent).detail;
      if (command === "open") {
        if (s && !confirm("返回选稿界面？尚未保存的输入将丢失。")) return;
        const { path } = await HostBridge.pick();
        if (path) {
          choose(path);
          set(undefined);
        }
      } else if (s && (command === "export" || command === "reveal")) {
        if (command === "export" && !s.lastExport)
          throw Error("请先导出回复或匿名副本");
        await native({ op: command, project: s.projectId });
      }
    };
    window.addEventListener("paper-menu", menu);
    return () => window.removeEventListener("paper-menu", menu);
  }, [s, ready]);
  const button = (
    <button title="切换主题" onClick={() => theme(!dark)}>
      {dark ? <Sun /> : <Moon />}
    </button>
  );
  return (
    <>
      {err && (
        <div className="error" onClick={() => warn("")}>
          {err}　×
        </div>
      )}
      {s ? (
        <Studio
          key={s.projectId}
          s={s}
          open={(v) =>
            set((prev) =>
              v &&
              (!prev ||
                prev.projectId !== v.projectId ||
                prev.revision > v.revision)
                ? prev
                : v,
            )
          }
          theme={button}
        />
      ) : (
        ready && (
          <>
            <div className="theme">{button}</div>
            <Welcome key={initial} initial={initial} open={set} />
          </>
        )
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);

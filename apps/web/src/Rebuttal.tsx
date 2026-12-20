import { Infer } from "./Research";
import { useState } from "react";
import type { State, Round, ReviewItem, Task, Directory } from "@paper/shared";
import { permission, type Routes } from "./Providers";
import { X, ArrowUpRight, Plus, Check } from "lucide-react";
type Write = (path: string, body: object) => Promise<State>;
type Props = {
  s: State;
  routes: Routes;
  directory?: Directory;
  write: Write;
  close: () => void;
  jump: (id: string) => void;
};
export function WordExport({ s, write }: { s: State; write: Write }) {
  const [open, set] = useState(false);
  return (
    <>
      <button onClick={() => set(!open)}>匿名副本</button>
      {open && (
        <section className="anon">
          <button className="close" onClick={() => set(false)}>
            <X />
          </button>
          <h2>匿名交付检查</h2>
          <p>清除副本中的文档属性、批注署名和修订署名。原稿保持不变。</p>
          <p>
            交付前请人工核对正文、致谢、页眉页脚、批注文字、链接及图片中的个人信息。有修订记录时请在
            Word 中复核。
          </p>
          {Object.entries(s.entries ?? {}).map(([lang, name]) => {
            const file =
                "exports/anonymous-" + s.documentId + "-" + lang + ".docx",
              overwriteHash = s.exports?.[file];
            return (
              <button
                key={lang}
                onClick={() => {
                  if (!overwriteHash || confirm("确认覆盖 " + file + "？"))
                    void write("word/anonymous", { lang, overwriteHash });
                }}
              >
                导出 {name}
              </button>
            );
          })}
          <p>{s.lastExport}</p>
        </section>
      )}
    </>
  );
}
function Import({
  write,
  back,
  go,
}: {
  write: Write;
  back: () => void;
  go: (id: string) => void;
}) {
  const [text, set] = useState("");
  return (
    <form
      className="record import-review"
      onSubmit={async (e) => {
        e.preventDefault();
        const d = new FormData(e.currentTarget);
        const state = await write("rebuttal/import", {
          ...Object.fromEntries(d),
          originalQuote: text,
        });
        go(
          state
            .rebuttal!.submissions.find(
              (v) => v.name === String(d.get("submission")).trim(),
            )!
            .rounds.find((r) => r.name === String(d.get("round")).trim())!.id,
        );
      }}
    >
      <h2>导入审稿意见</h2>
      <div className="lineup">
        {["投稿版本", "轮次", "审稿人 / 领域主席", "来源"].map((name, i) => (
          <label key={name}>
            {name}
            <input
              required
              defaultValue={
                ["Submission 1", "Round 1", "Reviewer 1", "OpenReview"][i]
              }
              name={["submission", "round", "reviewer", "source"][i]}
            />
          </label>
        ))}
      </div>
      <label>
        审稿原文
        <textarea
          required
          rows={9}
          value={text}
          onChange={(e) => set(e.target.value)}
          placeholder="粘贴一位审稿人的原始意见。相同投稿版本和轮次可继续添加审稿人。"
        />
      </label>
      <input
        type="file"
        accept=".txt,.md"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (file && file.size < 400000)
            set(
              new TextDecoder("utf-8", { fatal: true }).decode(
                await file.arrayBuffer(),
              ),
            );
        }}
      />
      <p>保留原始引文与来源。拆解、合并和回复不会改动原文。</p>
      <button className="primary">保存原始意见</button>
      <button type="button" onClick={back}>
        取消
      </button>
    </form>
  );
}
function Item({
  x,
  r,
  s,
  routes,
  write,
  directory,
  jump,
  close,
}: Props & { x: ReviewItem; r: Round }) {
  const [intent, choose] = useState(x.intent ?? "edit"),
    [plan, set] = useState(x.plan ?? ""),
    [reply, type] = useState(x.reply ?? ""),
    [ev, link] = useState(x.evidence);
  const eligible = s.blocks.filter(
    (b) =>
      !b.readonly &&
      !b.card &&
      b.type === "paragraph" &&
      !b.nodes.some((n) => n.kind === "opaque"),
  );
  const [block, point] = useState(x.blockId ?? eligible[0]?.blockId);
  const [arrange, edit] = useState(false),
    [issues, split] = useState(x.issue),
    [merge, combine] = useState<string[]>([]);
  const original = r.reviewers.filter((y) => x.reviewers.includes(y.id));
  const selected = s.blocks.find((b) => b.blockId === x.blockId);
  const auth = (role: Task["role"]) => ({
    provider: routes[role],
    ...permission(routes[role], directory, role),
  });
  async function dispatch() {
    const args = auth("writer");
    const next = await write("rebuttal/dispatch", { item: x.id });
    await write("runs", {
      ...args,
      role: "writer",
      blocks: [x.blockId],
      queue: true,
      expectedRevision: next.revision,
    });
  }
  return (
    <div className="case-item">
      <div className="lineup">
        <small>
          {original.map((y) => y.name + " · " + y.source).join(" / ")}
        </small>
        <div className="space" />
        <span className={x.status === "已核验" ? "verified" : "missing"}>
          {x.status}
        </span>
      </div>
      <h2>{x.issue}</h2>
      <details>
        <summary>不可变原文与来源</summary>
        {original.map((y) => (
          <div key={y.id}>
            <p>
              {y.name} · {y.source}
            </p>
            <pre>{y.originalQuote}</pre>
            <small>SHA-256 {y.hash}</small>
          </div>
        ))}
      </details>
      {!x.plan && (
        <div className="lineup">
          {original.length === 1 && x.issue === original[0].originalQuote && (
            <Infer
              {...{ s, write }}
              label="只读拆解"
              request={{ task: "decompose_reviews", target: x.reviewers[0] }}
            />
          )}
          <button onClick={() => edit(!arrange)}>拆分或合并</button>
        </div>
      )}
      {arrange && (
        <>
          <label>
            每行一个问题
            <textarea value={issues} onChange={(e) => split(e.target.value)} />
          </label>
          {r.letter.items
            .filter((y) => !y.plan && y !== x)
            .map((y) => (
              <label key={y.id}>
                <input
                  type="checkbox"
                  onChange={(e) =>
                    combine(
                      e.target.checked
                        ? [...merge, y.id]
                        : merge.filter((k) => k !== y.id),
                    )
                  }
                />
                合并 {y.issue}
              </label>
            ))}
          <button
            onClick={() =>
              write("rebuttal/arrange", {
                round: r.id,
                items: [x.id, ...merge],
                issues: issues.split("\n").filter(Boolean),
              })
            }
          >
            保存拆解
          </button>
        </>
      )}
      <div className="ruled">
        <h2>回应计划</h2>
        {!x.plan || x.status === "待核验" ? (
          <>
            <select
              aria-label="回应方式"
              value={intent}
              onChange={(e) => choose(e.target.value as typeof intent)}
            >
              <option value="edit">修改正文</option>
              <option value="explain">仅解释，不改稿</option>
            </select>
            {intent === "edit" && (
              <select
                aria-label="关联正文"
                value={block}
                onChange={(e) => point(e.target.value)}
              >
                {eligible.map((b) => (
                  <option key={b.blockId} value={b.blockId}>
                    {b.lang.toUpperCase()} · {b.raw.slice(0, 72)}
                  </option>
                ))}
              </select>
            )}
            <textarea
              rows={3}
              placeholder="说明回应策略与拟修改内容"
              value={plan}
              onChange={(e) => set(e.target.value)}
            />
            <button
              className="primary"
              disabled={!plan.trim() || (intent === "edit" && !block)}
              onClick={() =>
                write("rebuttal/plan", {
                  item: x.id,
                  confirm: true,
                  plan,
                  intent,
                  blockId: intent === "edit" ? block : undefined,
                })
              }
            >
              确认回应计划
            </button>
          </>
        ) : (
          <p>
            <Check /> {x.plan}
          </p>
        )}
        {selected && (
          <div className="linked">
            <div className="lineup">
              <small>{selected.file}</small>
              <div className="space" />
              <button
                onClick={() => {
                  close();
                  jump(selected.blockId);
                }}
              >
                查看正文 <ArrowUpRight />
              </button>
            </div>
            <p>{selected.raw}</p>
            {x.appliedRevisionIds.map((k) => (
              <small key={k}>已采纳版本 · {k.slice(0, 18)}</small>
            ))}
          </div>
        )}
        {x.status === "计划已确认" && (
          <button className="primary" onClick={dispatch}>
            转为批注并派发主笔
          </button>
        )}
        {x.status === "待修改" && (
          <p>已关联批注。请在正文审核提案，未采纳前无法核验回复。</p>
        )}
      </div>
      {x.plan && (
        <div className="ruled">
          <h2>逐条回复</h2>
          <Infer
            {...{ s, write }}
            label="起草回复"
            request={{ task: "draft_response", target: x.id }}
          />
          <Infer
            {...{ s, write }}
            label="核查已保存回复"
            request={{ task: "verify_response", target: x.id }}
            disabled={!x.reply}
          />
          {s.research?.reviews
            .filter((v) => v.target === x.id)
            .slice(-2)
            .map((v) => (
              <div key={v.version + v.task}>
                <small>模型建议 · 仅供审核</small>
                <p>{v.answer}</p>
                {v.task === "draft_response" && (
                  <button onClick={() => type(v.answer)}>填入草稿</button>
                )}
              </div>
            ))}
          <textarea
            rows={3}
            value={reply}
            onChange={(e) => type(e.target.value)}
            placeholder="引用已确认的修改与证据"
          />
          {s.outline?.evidence
            .filter((e) => e.confirmed)
            .map((e) => (
              <label key={e.id}>
                <input
                  type="checkbox"
                  checked={ev.includes(e.id)}
                  onChange={(v) =>
                    link(
                      v.target.checked
                        ? [...ev, e.id]
                        : ev.filter((k) => k !== e.id),
                    )
                  }
                />{" "}
                {e.text}
              </label>
            ))}
          {x.intent === "edit" && !ev.length && (
            <p>请在「大纲与证据」添加并确认事实后关联。</p>
          )}
          {[false, true].map((confirm) => (
            <button
              key={String(confirm)}
              className={confirm ? "primary" : ""}
              disabled={!reply.trim()}
              onClick={() =>
                write("rebuttal/reply", {
                  item: x.id,
                  reply,
                  confirm,
                  evidence: ev,
                })
              }
            >
              {confirm ? "确认并核验" : "保存草稿"}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
export function Rebuttal(props: Props) {
  const { s, write, close } = props;
  const rounds =
    s.rebuttal?.submissions.flatMap((v) =>
      v.rounds.map((r) => ({ r, label: v.name + " / " + r.name })),
    ) ?? [];
  const [round, pick] = useState(""),
    [item, select] = useState(""),
    [adding, add] = useState(false),
    [format, change] = useState("md");
  const r = rounds.find((x) => x.r.id === round)?.r ?? rounds.at(-1)?.r;
  const list = r?.letter.items ?? [],
    active = list.find((x) => x.id === item) ?? list[0],
    done = list.filter((x) => x.status === "已核验").length;
  function save(final: boolean) {
    const path =
        "exports/response-" +
        r!.id +
        (final ? "-final" : "-draft") +
        "." +
        format,
      overwriteHash = s.exports?.[path];
    if (!overwriteHash || confirm("确认覆盖 " + path + "？"))
      void write("rebuttal/export", {
        round: r!.id,
        format,
        final,
        overwriteHash,
      });
  }
  return (
    <div className="writing">
      <div className="sheet responses">
        <div className="lineup">
          <div className="brand">REBUTTAL</div>
          <div className="space" />
          <button onClick={close}>
            <X /> 返回对照
          </button>
        </div>
        <div className="lineup">
          <h1>审稿回复</h1>
          <div className="space" />
          {!!rounds.length && (
            <>
              <select
                aria-label="选择轮次"
                value={r?.id}
                onChange={(e) => pick(e.target.value)}
              >
                {rounds.map((x) => (
                  <option key={x.r.id} value={x.r.id}>
                    {x.label}
                  </option>
                ))}
              </select>
              <button onClick={() => add(true)}>
                <Plus /> 导入意见
              </button>
            </>
          )}
        </div>
        {adding || !r ? (
          <Import
            write={write}
            go={(k) => {
              pick(k);
              add(false);
              select("");
            }}
            back={() => (r ? add(false) : close())}
          />
        ) : (
          <div className="response-grid">
            <div>
              <h2>审稿条目</h2>
              <small>
                {done} / {list.length} 已核验
              </small>
              {list.map((x, i) => (
                <button
                  className={active === x ? "chosen" : ""}
                  key={x.id}
                  onClick={() => select(x.id)}
                >
                  <small>
                    {String(i + 1).padStart(2, "0") + "　"}
                    {r.reviewers
                      .filter((v) => x.reviewers.includes(v.id))
                      .map((v) => v.name)
                      .join(" / ")}
                  </small>
                  <p>{x.issue}</p>
                  <span
                    className={x.status === "已核验" ? "verified" : "missing"}
                  >
                    {x.status}
                  </span>
                </button>
              ))}
            </div>
            <Item key={active.id} {...props} x={active} r={r} />
            <div className="response-preview">
              <div className="brand">PREVIEW</div>
              <h2>Response Letter</h2>
              {list.map((x, i) => (
                <div key={x.id}>
                  <small>
                    {r.reviewers
                      .filter((v) => x.reviewers.includes(v.id))
                      .map((v) => v.name)
                      .join(" / ")}{" "}
                    · {i + 1}
                  </small>
                  <blockquote>{x.originalQuote}</blockquote>
                  {x.status !== "已核验" && (
                    <span className="missing">TODO · {x.status}</span>
                  )}
                  <p>{x.reply || "待补回复"}</p>
                </div>
              ))}
              <div className="ruled">
                <select value={format} onChange={(e) => change(e.target.value)}>
                  <option value="md">Markdown</option>
                  <option value="tex">LaTeX</option>
                </select>
                <div className="lineup">
                  <button onClick={() => save(false)}>导出草稿</button>
                  <button
                    className="primary"
                    disabled={done !== list.length}
                    onClick={() => save(true)}
                  >
                    导出已验证终稿
                  </button>
                </div>
                <p>{s.lastExport}</p>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

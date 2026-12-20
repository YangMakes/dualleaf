import { useState, useEffect } from "react";
import {
  chapters,
  type State,
  type Fragment,
  type Preview,
  type Operation,
} from "@paper/shared";
import {
  X,
  FolderOpen,
  ShieldCheck,
  ArrowRight,
  Check,
  FileText,
} from "lucide-react";
import { api, HostBridge } from "./api";
type Write = (path: string, body: object) => Promise<State>;
type Summary = { dir?: string; local?: boolean; budget?: number };
export function Infer({
  s,
  write,
  request,
  label,
  disabled,
}: {
  s: State;
  write: Write;
  request: {
    task: Operation;
    reading?: "broker" | "direct";
    ids?: string[];
    target?: string;
    chapter?: string;
  };
  label: string;
  disabled?: boolean;
}) {
  const [preview, set] = useState<Preview>(),
    [remember, save] = useState(false),
    [busy, wait] = useState(false);
  const base = "projects/" + s.projectId + "/research/";
  const m = preview?.manifest;
  async function invoke() {
    wait(true);
    try {
      const v = preview ?? (await api<Preview>(base + "preview", request));
      if (!preview && !v.remembered) {
        save(false);
        set(v);
      } else {
        set(undefined);
        await write("research/execute", {
          ticket: v.ticket,
          remember: v.canRemember && remember,
          reuse: v.remembered,
          request,
          confirm: true,
        });
      }
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <button className="primary" disabled={busy || disabled} onClick={invoke}>
        {busy ? "处理中…" : label}
        <ArrowRight size={14} />
      </button>
      {busy && <button onClick={() => api(base + "cancel", {})}>取消</button>}
      {preview && m && (
        <div className="disclosure">
          <div>
            <button className="close" onClick={() => set(undefined)}>
              <X />
            </button>
            <small>DISCLOSURE MANIFEST</small>
            <h2>核对本次推理</h2>
            <p>
              {m.role}
              {" · "}
              {m.connection}
              {" · "}
              {m.model}
              {m.reasoningEffort && " · " + m.reasoningEffort}
            </p>
            <strong>{m.destination}</strong>
            <p>
              {m.categories.join(" · ")}
              {"　"}
              {new Blob([preview.content]).size}
              {" B"}
            </p>
            {preview.directory && (
              <p>
                {"授权目录　"}
                {preview.directory}
                <br />
                {m.categories.some(
                  (x) => x.includes("自主检索") || x.includes("只读源码"),
                )
                  ? "Agent 可自行检索目录，所读内容可能传至其模型服务，不经过逐片段脱敏。"
                  : "只提交下列打包内容。"}
              </p>
            )}
            <pre>{preview.content}</pre>
            <small>
              {"SHA-256　"}
              {m.digest}
            </small>
            {preview.canRemember ? (
              <p>
                <label>
                  <input
                    type="checkbox"
                    checked={remember}
                    onChange={(e) => save(e.target.checked)}
                  />{" "}
                  本项目记住当前目录与模型授权
                </label>
                <br />
                <small>
                  限当前角色和任务。Agent
                  默认模型跟随本机配置，可在安全与数据中清除。
                </small>
              </p>
            ) : (
              <p>授权仅供本次调用，五分钟内有效。服务或内容变化需重新确认。</p>
            )}
            <button className="primary" onClick={invoke}>
              确认披露并执行
            </button>
            <button onClick={() => set(undefined)}>取消</button>
          </div>
        </div>
      )}
    </>
  );
}
import { roleName } from "./agents";
export function ResearchPanel({
  directory,
  trusted,
  s,
  write,
  close,
  routing,
}: {
  directory?: import("@paper/shared").Directory;
  trusted: boolean;
  s: State;
  write: Write;
  close: () => void;
  routing: () => void;
}) {
  const chosen = (role: "analyst" | "writer") => {
    const saved = directory?.ui?.choices?.[role],
      id = saved?.agent ?? s.bindings?.[role].connectionId;
    return [
      roleName(directory?.items.find((i) => i.name === id)),
      saved?.selection?.modelId,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const r = s.research,
    base = "projects/" + s.projectId + "/",
    bp = r?.blueprint;
  const [fine, setFine] = useState(false),
    [summary, describe] = useState<Summary>({});
  const direct = trusted && !fine,
    reading = direct ? "direct" : "broker";
  const [items, list] = useState<Fragment[]>([]),
    [ids, select] = useState<string[]>([]),
    [confirmed, mark] = useState(
      r?.evidence.filter((e) => e.confirmed).map((e) => e.id) ?? [],
    ),
    [chapter, choose] = useState(r?.plans.at(-1)?.chapter ?? "Method");
  const plan = r?.plans.findLast(
    (p) => p.chapter === chapter && p.decision !== "rejected",
  );
  const run = r?.runs.findLast((x) => x.manifest.task === "blueprint");
  function toggle(a: string[], id: string) {
    return a.includes(id) ? a.filter((x) => x !== id) : [...a, id];
  }
  async function load() {
    const info = await api<Summary>(base + "materials/summary");
    describe(info);
    if (direct || !info.dir) {
      list([]);
      select([]);
      return;
    }
    return api<Fragment[]>(base + "materials/index").then((v) => {
      list(v);
      select(
        v
          .filter((f) => r?.evidence.some((e) => e.id === f.id))
          .map((f) => f.id),
      );
    });
  }
  useEffect(() => {
    void load().catch(() => list([]));
  }, [run?.runId, direct]);
  async function grant() {
    const g = await HostBridge.material(base);
    if (
      !g.ticket ||
      !confirm("授权工作台只读访问此目录？\n" + g.dir + "\n模型披露另行确认。")
    )
      return;
    await api(base + "materials/grant", { ticket: g.ticket, confirm: true });
    await load();
  }
  const audit = r?.reviews.findLast((x) => x.task === "audit");
  return (
    <section className="studio-panel">
      <div className="studio-head">
        <div>
          <small>CODE TO PAPER</small>
          <h2>从实验到论文</h2>
        </div>
        <div className="space" />
        {run && (
          <span className="verified">
            <ShieldCheck size={15} /> {run.manifest.connection}
            {" ·"} {run.manifest.model}
            {run.manifest.reasoningEffort &&
              " · " + run.manifest.reasoningEffort}
          </span>
        )}
        <button onClick={routing}>角色设置</button>
        <button aria-label="关闭研究" onClick={close}>
          <X />
        </button>
      </div>
      <div className="research-grid">
        <div>
          <small>01　MATERIALS</small>
          <h2>实验材料</h2>
          {trusted && (
            <div className="read-mode">
              <button
                className={direct ? "selected" : ""}
                onClick={() => setFine(false)}
              >
                全项目自主阅读
              </button>
              <button
                className={!direct ? "selected" : ""}
                onClick={() => setFine(true)}
              >
                精细片段代理
              </button>
            </div>
          )}
          {summary.dir && (
            <div className="material">
              <small>已授权 · 只读</small>
              <strong title={summary.dir}>
                {summary.dir.split(/[\\/]/).pop()}
              </strong>
            </div>
          )}
          <button onClick={grant}>
            <FolderOpen /> {summary.dir ? "重新选择" : "授权实验目录"}
          </button>
          {summary.dir && (
            <button
              onClick={async () => {
                await api(base + "materials/revoke", {});
                describe({});
                list([]);
                select([]);
              }}
            >
              撤销
            </button>
          )}
          {direct ? (
            <div className="read-scope">
              <h3>
                {summary.budget ? "模型窗口打包" : "自主检索源码与实验记录"}
              </h3>
              <p>
                {summary.budget
                  ? "按模型窗口优先选取结果、配置、日志与源码，发送前可核对脱敏内容。预算约 " +
                    summary.budget.toLocaleString() +
                    " B。"
                  : "本机 Agent 自行检索授权目录，按需读取源码、配置与日志，无需勾选片段。文件内容可能传至 Agent 使用的模型服务。"}
              </p>
              <p>
                工作台逐条复核文件、行号与哈希。只把确认的证据用于双语起草。
              </p>
              {run && (
                <div className="material">
                  <small>
                    最近分析 ·{" "}
                    {r?.reading === "repository"
                      ? "目录直读"
                      : r?.reading === "smart"
                        ? "智能打包"
                        : "片段代理"}
                  </small>
                  <strong>
                    {new Set(r?.evidence.map((e) => e.relative)).size}
                    {" 份来源"}
                    {r?.evidence.length}
                    {" 条证据"}
                  </strong>
                  {[...new Set(r?.evidence.map((e) => e.relative))].map((x) => (
                    <div key={x}>
                      <FileText size={13} /> {x}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <>
              <p>选择要分析的片段。仅传送脱敏内容，目录访问权留在本机。</p>
              {items.map((f) => (
                <div key={f.id} className="material">
                  <label>
                    <input
                      type="checkbox"
                      checked={ids.includes(f.id)}
                      onChange={() => select(toggle(ids, f.id))}
                    />
                    {f.relative}
                    {f.cell !== undefined ? " · cell " + f.cell : ""}
                  </label>
                  <details>
                    <summary>
                      {"行 "}
                      {f.start}–{f.end}
                      {"　"}
                      {f.category}
                    </summary>
                    <pre>{f.text}</pre>
                  </details>
                </div>
              ))}
              <p>
                {ids.length}
                {" 个片段 ·"}{" "}
                {
                  new Blob(
                    items.filter((f) => ids.includes(f.id)).map((f) => f.text),
                  ).size
                }{" "}
                / 48,000 B
              </p>
            </>
          )}
          <Infer
            {...{ s, write }}
            request={{
              task: "blueprint",
              reading,
              ids: direct ? undefined : ids,
            }}
            label={
              direct && summary.budget
                ? "智能全选源码与实验摘要"
                : "分析研究蓝图"
            }
            disabled={
              !summary.dir ||
              (!direct && !ids.length) ||
              r?.plans.some((p) => p.decision === "pending")
            }
          />
          <p>
            <small>
              {"Analyst　"}
              {chosen("analyst")}
              <br />
              {"Writer　"}
              {chosen("writer")}
            </small>
          </p>
        </div>
        <div>
          <small>02　BLUEPRINT</small>
          <h2>研究蓝图</h2>
          {!bp ? (
            <p>
              授权材料后，选择代码与实验记录，由分析角色提炼研究问题、方法和证据候选。
            </p>
          ) : (
            <>
              <h3>{bp.question}</h3>
              <p>{bp.method}</p>
              <details>
                <summary>
                  {"章节大纲 · "}
                  {bp.outline.length}
                  {" 项"}
                </summary>
                <ol>
                  {bp.outline.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ol>
              </details>
              <h3>
                证据溯源
                <small>
                  {r?.confirmed
                    ? "已确认 " +
                      r.evidence.filter((e) => e.confirmed).length +
                      " / " +
                      r.evidence.length
                    : "待核对"}
                </small>
              </h3>
              {[...r.evidence]
                .sort((a, b) => Number(b.confirmed) - Number(a.confirmed))
                .map((e) => (
                  <div key={e.id} className="evidence-row">
                    <label>
                      <input
                        type="checkbox"
                        checked={confirmed.includes(e.id)}
                        onChange={() => mark(toggle(confirmed, e.id))}
                      />
                      <strong>
                        {e.relative}
                        {" · "}
                        {e.start}–{e.end}
                      </strong>
                      <small>{e.kind}</small>
                    </label>
                    <p>{e.claim}</p>
                    <details>
                      <summary>
                        {"摘录与校验　"}
                        {e.fragmentHash.slice(0, 12)}
                      </summary>
                      <p>{e.explanation}</p>
                      <pre>{e.text}</pre>
                      <small>
                        {"文件 "}
                        {e.hash}
                        <br />
                        {"片段 "}
                        {e.fragmentHash}
                      </small>
                    </details>
                  </div>
                ))}
              <button
                className="primary"
                disabled={!summary.dir || !confirmed.length}
                onClick={() =>
                  confirm("确认研究蓝图、所选证据及论断可作为主笔资产？") &&
                  write("research/confirm", { ids: confirmed, confirm: true })
                }
              >
                <Check />
                确认所选证据
              </button>
            </>
          )}
        </div>
        <div>
          <small>03　MANUSCRIPT PLAN</small>
          <h2>双语草稿提案</h2>
          <div className="chapter-nav">
            {chapters.map((c) => (
              <button
                key={c}
                className={chapter === c ? "selected" : ""}
                onClick={() => choose(c)}
              >
                {c}
                {r?.plans.some(
                  (x) => x.chapter === c && x.decision === "accepted",
                )
                  ? " ✓"
                  : ""}
              </button>
            ))}
          </div>
          {!plan ? (
            <>
              <p>
                建议从 Method
                开始，按节起草。中英文共享公式、结果表和证据，采纳前不写入正文。
              </p>
              <Infer
                {...{ s, write }}
                label="起草双语章节"
                request={{ task: "chapter", chapter, reading }}
                disabled={!r?.confirmed || !summary.dir}
              />
            </>
          ) : (
            <>
              <div className="lineup">
                <small>
                  {"Writer · "}
                  {plan.audit.manifest.connection}
                  {" ·"} {plan.audit.manifest.model}
                </small>
                <div className="space" />
                <small>
                  {plan.decision === "accepted" ? "已采纳" : "待人工审核"}
                </small>
              </div>
              {plan.blocks.map((b, i) => (
                <div key={i} className="ir-block">
                  <small>
                    {b.kind.toUpperCase()}
                    {"　"}
                    {plan.risks[i] === "supported"
                      ? "已核对数据"
                      : plan.risks[i] === "gap"
                        ? "待补证据"
                        : "待审阅"}
                  </small>
                  <div className="parallel">
                    <div>{b.en}</div>
                    <div>{b.zh}</div>
                  </div>
                  {plan.risks[i] === "gap" && (
                    <p className="missing">采纳时仅写入 [TODO: 待补实验证据]</p>
                  )}
                  {b.shared && <center>{b.shared}</center>}
                  {b.kind === "table" && (
                    <table>
                      <tbody>
                        {b.evidenceIds.map((k) => (
                          <tr key={k}>
                            {Object.values(
                              r!.evidence.find((e) => e.id === k)?.fact ?? {},
                            ).map((v, j) => (
                              <td key={j}>{v}</td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  <small>
                    {b.evidenceIds
                      .map((k) => r?.evidence.find((e) => e.id === k))
                      .map((e) => e?.relative + " L" + e?.start)
                      .join("　")}
                  </small>
                </div>
              ))}
              {chapter === "Related Work" &&
                !plan.blocks.some((b) => b.kind === "citation") && (
                  <p>[TODO: 待补文献]</p>
                )}
              {plan.decision === "pending" &&
                ["accepted", "rejected"].map((decision) => (
                  <button
                    key={decision}
                    className={decision === "accepted" ? "primary" : ""}
                    onClick={() => {
                      if (
                        decision === "rejected" ||
                        confirm(
                          "确认已审核本节中英文、事实与引用，提交两侧原稿？缺口仅保留 TODO。",
                        )
                      )
                        void write("research/decide", {
                          runId: plan.audit.runId,
                          decision,
                          confirm: true,
                        });
                    }}
                  >
                    {decision === "accepted" ? "审核并采纳双语章节" : "驳回"}
                  </button>
                ))}
            </>
          )}
          <div className="audit">
            <Infer
              {...{ s, write }}
              label="全文一致性审查"
              request={{ task: "audit" }}
            />
            {audit && <p>{audit.answer}</p>}
          </div>
        </div>
      </div>
    </section>
  );
}

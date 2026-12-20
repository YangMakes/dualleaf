import { useState, useEffect } from "react";
import type {
  State,
  OutlineData,
  Evidence,
  SkillView,
  Proposal,
} from "@paper/shared";
import { X, FileText, ShieldCheck, BookOpen, Plus } from "lucide-react";
import { api, HostBridge } from "./api";
import type { Routes } from "./Providers";
type Write = (path: string, body?: object) => Promise<State>;
type Panel = { close: () => void; base: string };
const categories = {
  questions: "研究问题",
  claims: "拟提出论断",
  evidence: "学术证据",
  contributions: "论文贡献",
  gaps: "证据缺口",
  nodes: "章节大纲",
};
type Category = keyof typeof categories;
const kinds = {
  log: "实验日志",
  result: "结果文件",
  reference: "参考文献",
  fact: "用户确认事实",
  experiment: "待执行实验",
  data: "待确认数据",
  literature: "待补文献",
};
const empty: OutlineData = {
  questions: [],
  claims: [],
  evidence: [],
  contributions: [],
  gaps: [],
  nodes: [],
};
function Edit({
  o,
  category,
  id,
  save,
  back,
  base,
}: {
  o: OutlineData;
  category: Category;
  id?: string;
  save: (o: OutlineData) => Promise<void>;
  back: () => void;
  base: string;
}) {
  const rows: OutlineData[Category][number][] = o[category];
  const item = rows.find((x) => x.id === id);
  const [file, attach] = useState<Evidence["file"]>(
    item && "file" in item ? item.file : undefined,
  );
  const [relative, set] = useState("");
  const [dir, grant] = useState("");
  async function pick() {
    const v = await HostBridge.material(base);
    if (
      v.ticket &&
      confirm(
        "允许本项目在本次服务期间只读校验以下目录内指定的材料？\n" +
          v.dir +
          "\n只记录相对路径和 SHA-256，不上传材料内容。",
      )
    ) {
      await api(base + "materials/grant", { ticket: v.ticket, confirm: true });
      grant(v.dir);
      attach(undefined);
    }
  }
  const links: Category[] =
    category === "nodes"
      ? ["questions", "claims", "evidence", "gaps", "contributions"]
      : category === "claims"
        ? ["evidence", "gaps"]
        : category === "contributions"
          ? ["evidence"]
          : [];
  async function submit(form: HTMLFormElement) {
    const data = new FormData(form);
    const row: Record<string, unknown> = {
      id: id ?? crypto.randomUUID(),
      text: data.get("text"),
    };
    for (const key of ["purpose", "en", "kind"])
      if (data.has(key)) row[key] = data.get(key);
    for (const key of links) row[key] = data.getAll(key);
    if (category === "evidence")
      Object.assign(row, { file, confirmed: data.has("confirmed") });
    const rows = o[category];
    await save({
      ...o,
      [category]: id
        ? rows.map((x) => (x.id === id ? row : x))
        : [...rows, row],
    });
  }
  const choices =
    category === "gaps"
      ? ["experiment", "data", "literature"]
      : ["fact", "log", "result", "reference"];
  return (
    <form
      className="record"
      onSubmit={(e) => {
        e.preventDefault();
        void submit(e.currentTarget);
      }}
    >
      <h2>
        {id ? "编辑" : "添加"}
        {categories[category]}
      </h2>
      {["evidence", "gaps"].includes(category) && (
        <select
          name="kind"
          defaultValue={item && "kind" in item ? item.kind : choices[0]}
        >
          {choices.map((k) => (
            <option key={k} value={k}>
              {kinds[k as keyof typeof kinds]}
            </option>
          ))}
        </select>
      )}
      <label>
        {category === "nodes" ? "章节名" : "内容"}
        <textarea
          maxLength={2000}
          name="text"
          required
          defaultValue={item?.text}
        />
      </label>
      {["claims", "nodes"].includes(category) && (
        <label>
          英文表述
          <input
            name="en"
            maxLength={2000}
            defaultValue={item && "en" in item ? item.en : ""}
          />
        </label>
      )}
      {category === "nodes" && (
        <label>
          论证职责
          <input
            name="purpose"
            required
            defaultValue={item && "purpose" in item ? item.purpose : ""}
          />
        </label>
      )}
      {category === "evidence" && (
        <>
          <button type="button" onClick={pick}>
            关联只读材料目录
          </button>
          {dir && (
            <>
              <small>{dir}</small>
              <div className="lineup">
                <input
                  value={relative}
                  onChange={(e) => {
                    set(e.target.value);
                    attach(undefined);
                  }}
                  placeholder="材料相对路径，如 runs/test.log"
                />
                <button
                  type="button"
                  onClick={async () =>
                    attach(await api(base + "materials/file", { relative }))
                  }
                >
                  校验文件
                </button>
              </div>
            </>
          )}
          {file && (
            <p>
              {file.relative} · SHA-256 {file.hash}{" "}
              <button type="button" onClick={() => attach(undefined)}>
                解除关联
              </button>
            </p>
          )}
          <label>
            <input
              type="checkbox"
              name="confirmed"
              defaultChecked={item && "confirmed" in item && item.confirmed}
            />{" "}
            我已核对原始材料并确认此项事实
          </label>
        </>
      )}
      {links.map((key) => (
        <fieldset key={key}>
          <legend>关联{categories[key]}</legend>
          {o[key].map((x) => (
            <label key={x.id}>
              <input
                type="checkbox"
                name={key}
                value={x.id}
                defaultChecked={
                  !!item &&
                  key in item &&
                  (item as Partial<Record<Category, string[]>>)[key]?.includes(
                    x.id,
                  )
                }
              />{" "}
              {x.text}
            </label>
          ))}
          {!o[key].length && <small>尚未添加</small>}
        </fieldset>
      ))}
      <div className="lineup">
        <button className="primary" disabled={!!relative && !file}>
          保存
        </button>
        <button type="button" onClick={back}>
          取消
        </button>
        {item && (
          <button
            type="button"
            onClick={() => {
              if (
                Object.values(o)
                  .flat()
                  .some((x) =>
                    Object.values(x).some(
                      (a) => Array.isArray(a) && a.includes(id),
                    ),
                  )
              )
                alert("请先在关联项中取消引用。");
              else if (confirm("删除当前记录？"))
                void save({
                  ...o,
                  [category]: o[category].filter((x) => x.id !== id),
                });
            }}
          >
            删除记录
          </button>
        )}
      </div>
    </form>
  );
}

function ProposalView({
  q,
  s,
  run,
  write,
}: {
  q: Proposal;
  s: State;
  run: string;
  write: Write;
}) {
  const a = q.structure!;
  const [sync, check] = useState(false);
  const del = a.kind === "delete_block";
  const decide = (accepted: boolean) =>
    write("changesets/" + run + "/proposals/" + q.proposalId + "/decide", {
      decision: accepted ? "accepted" : "rejected",
      confirmSync: sync || undefined,
      impactHash: del ? a.impactHash : undefined,
    });
  const stale = q.validationStatus !== "valid";
  return (
    <div className="suggestion">
      {del ? (
        <>
          <strong>删除影响清单</strong>
          <p>
            <del>{q.sourcePatch}</del>
          </p>
          <p>
            标签 {a.impact.labels.join("、") || "无"} · 公式 {a.impact.math} ·
            关联批注 {a.impact.annotations.length} · 未决提案{" "}
            {a.impact.pending.length} · 外部引用 {a.impact.references.length} ·
            对侧{a.impact.oppositeModified ? "已修改" : "未独立修改"}
          </p>
          {[...a.impact.references, ...a.impact.annotations].map((x, i) => (
            <p key={i}>{x}</p>
          ))}
          <small>
            {a.impact.references.length ||
            a.impact.pending.length ||
            a.impact.oppositeModified
              ? "请先处理引用、未决提案或对侧修改，再重新分析。"
              : "删除后保留原文与批注，待人工处理对侧。"}
          </small>
        </>
      ) : (
        <>
          <div className="lineup">
            <small>段落 {String(a.sequence + 1).padStart(2, "0")}</small>
            <span
              className={a.evidenceStatus === "gap" ? "missing" : "verified"}
            >
              {a.evidenceStatus === "manual"
                ? "人工撰写"
                : a.evidenceStatus === "gap"
                  ? "证据待补"
                  : "已关联确认材料"}
            </span>
          </div>
          <details>
            <summary>核对插入位置与证据</summary>
            {[a.en, a.zh].map((v) => (
              <p key={v.plannedBlockId}>
                {v.targetFileId} ·{" "}
                {s.blocks
                  .find((b) => b.blockId === v.leftBlockId)
                  ?.raw.slice(0, 90) ?? "锚点已失效"}{" "}
                之后
              </p>
            ))}
            {s.outline?.evidence
              .filter((e) => a.evidence.includes(e.id))
              .map((e) => (
                <p key={e.id}>
                  {kinds[e.kind]} · {e.text} ·{" "}
                  {e.confirmed ? "已确认" : "待确认"}
                </p>
              ))}
          </details>
          <p className="draft-en">{a.en.text}</p>
          <p className="draft-zh">{a.zh.text}</p>
          <small>
            {a.en.targetFileId} ⇄ {a.zh.targetFileId}
          </small>
          <label>
            <input
              type="checkbox"
              checked={sync}
              onChange={(e) => check(e.target.checked)}
            />{" "}
            同时确认双语同步
          </label>
        </>
      )}
      {stale && <p className="missing">版本冲突，请驳回后人工重新定位</p>}
      <div className="lineup">
        <button
          disabled={
            stale ||
            (del &&
              !!(
                a.impact.references.length ||
                a.impact.pending.length ||
                a.impact.oppositeModified
              ))
          }
          onClick={() => decide(true)}
          className="primary"
        >
          {del ? "确认删除" : "采纳双语段落"}
        </button>
        <button onClick={() => decide(false)}>驳回</button>
      </div>
    </div>
  );
}
export function Story({
  s,
  write,
  close,
  base,
}: Panel & { s: State; write: Write }) {
  const o = s.outline ?? empty;
  const [edit, set] = useState<{
    category: Category;
    id?: string;
    revision: number;
  }>();
  const [node, choose] = useState(""),
    [slot, position] = useState(""),
    [remove, target] = useState("");
  const blocks = new Map(s.blocks.map((b) => [b.blockId, b]));
  const pairs = s.groups.filter(
    (g) =>
      g.enBlockIds.length === 1 &&
      g.zhBlockIds.length === 1 &&
      g.alignmentStatus !== "ambiguous" &&
      !g.tombstones.length &&
      !g.seed &&
      [g.enBlockIds[0], g.zhBlockIds[0]].every((k) =>
        /^(chapter|(sub){0,2}section|paragraph)$/.test(blocks.get(k)!.type),
      ),
  );
  const g = pairs.find((x) => x.groupId === slot) ?? pairs[0];
  const active = o.nodes.find((x) => x.id === node) ?? o.nodes[0];
  const proposals = s.changesets.flatMap((c) =>
    c.proposals
      .filter((q) => q.structure && q.decision === "pending")
      .map((q) => ({ q, run: c.runId })),
  );
  const start = (category: Category, id?: string) =>
    set({ category, id, revision: s.revision });
  const back = () => set(undefined);
  return (
    <div className="writing">
      <div className="sheet">
        <div className="lineup">
          <div className="brand">STORYLINE</div>
          <div className="space" />
          <small>本地保存 · {o.nodes.length} 个章节</small>
          <button onClick={close}>
            <X /> 返回对照
          </button>
        </div>
        <h1>大纲与证据</h1>
        <div className="story-grid">
          <div>
            <div className="lineup">
              <h2>研究问题</h2>
              <div className="space" />
              <button onClick={() => start("questions")}>
                <Plus /> 添加问题
              </button>
            </div>
            {o.questions.map((x) => (
              <button
                className="question"
                key={x.id}
                onClick={() => start("questions", x.id)}
              >
                {x.text}
              </button>
            ))}
            {!o.questions.length && (
              <p>先写下希望论文回答的问题，再列出拟检验的论断。</p>
            )}
            <div className="lineup ruled">
              <h2>论断与证据矩阵</h2>
              <div className="space" />
              <button onClick={() => start("claims")}>
                <Plus /> 添加论断
              </button>
            </div>
            <div className="matrix caption">
              <small>拟提出论断</small>
              <small>学术证据</small>
              <small>证据缺口</small>
            </div>
            {o.claims.map((x, i) => (
              <div className="matrix" key={x.id}>
                <button onClick={() => start("claims", x.id)}>
                  <small>C{String(i + 1).padStart(2, "0")}</small>
                  {x.text}
                </button>
                <div>
                  {o.evidence
                    .filter((y) => x.evidence.includes(y.id))
                    .map((y) => (
                      <button
                        key={y.id}
                        onClick={() => start("evidence", y.id)}
                        className={y.confirmed ? "verified" : "missing"}
                      >
                        {y.text} · {y.confirmed ? "已确认" : "待确认"}
                      </button>
                    ))}
                  {!x.evidence.length && <small>尚未关联</small>}
                </div>
                <div>
                  {o.gaps
                    .filter((y) => x.gaps.includes(y.id))
                    .map((y) => (
                      <button
                        key={y.id}
                        className="missing"
                        onClick={() => start("gaps", y.id)}
                      >
                        {y.text}
                      </button>
                    ))}
                  {!x.gaps.length && (
                    <small>
                      {x.evidence.some((k) =>
                        o.evidence.some((y) => y.id === k && y.confirmed),
                      )
                        ? "—"
                        : "待补证据"}
                    </small>
                  )}
                </div>
              </div>
            ))}
            {(["evidence", "gaps", "contributions"] as const).map((k) => (
              <div className="lineup library" key={k}>
                <button onClick={() => start(k)}>
                  <Plus />
                  {categories[k]}
                </button>
                {o[k].map((x) => (
                  <button key={x.id} onClick={() => start(k, x.id)}>
                    {x.text}
                  </button>
                ))}
              </div>
            ))}
            <div className="lineup ruled">
              <h2>章节大纲</h2>
              <div className="space" />
              <button onClick={() => start("nodes")}>
                <Plus /> 添加章节
              </button>
            </div>
            {o.nodes.map((x, i) => (
              <div
                className={"lineup chapter " + (x === active ? "chosen" : "")}
                key={x.id}
              >
                <button onClick={() => choose(x.id)}>
                  <small>{String(i + 1).padStart(2, "0")}</small>
                  <b>{x.text}</b> {x.purpose}
                </button>
                <div className="space" />
                <small>{x.claims.length} 项论断</small>
                <button onClick={() => start("nodes", x.id)}>编辑</button>
              </div>
            ))}
            {!o.nodes.length && (
              <p>为章节指定论证职责，关联问题、论断、贡献与证据。</p>
            )}
            {s.format !== "docx" && (
              <details className="ruled">
                <summary>正文删除与恢复记录</summary>
                <select value={remove} onChange={(e) => target(e.target.value)}>
                  <option value="">选择单个正文块</option>
                  {s.blocks
                    .filter((b) => b.type === "paragraph" && !b.card)
                    .map((b) => (
                      <option key={b.blockId} value={b.blockId}>
                        {b.file} · {b.raw.slice(0, 50)}
                      </option>
                    ))}
                </select>
                <button
                  disabled={!remove}
                  onClick={() => write("delete_block", { blockId: remove })}
                >
                  分析删除影响
                </button>
                {s.groups
                  .flatMap((g) => g.tombstones)
                  .map(
                    (t) =>
                      t.removed && (
                        <details key={t.blockId}>
                          <summary>
                            {t.removed.file} · {t.deletedAt}
                          </summary>
                          <pre>{t.removed.raw}</pre>
                        </details>
                      ),
                  )}
              </details>
            )}
          </div>
          <div className="drafts">
            {edit ? (
              <Edit
                key={edit.id ?? edit.category}
                base={base}
                o={o}
                {...edit}
                back={back}
                save={async (outline) => {
                  await write("outline", {
                    outline,
                    expectedRevision: edit.revision,
                  });
                  back();
                }}
              />
            ) : s.format === "docx" ? (
              <p>Word 支持大纲和证据管理。正文修改请使用安全轻改或审稿批注。</p>
            ) : (
              <>
                <h2>双语草稿提案</h2>
                <p>
                  AI
                  起草请从左栏「从实验到论文」进入。下方是离线模板，不调用模型。
                </p>
                <label>
                  起草章节
                  <select
                    value={active?.id ?? ""}
                    onChange={(e) => choose(e.target.value)}
                  >
                    {o.nodes.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.text} · {x.en}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  插入位置 · 在以下对齐组之后
                  <select
                    value={g?.groupId ?? ""}
                    onChange={(e) => position(e.target.value)}
                  >
                    {pairs.map((x) => (
                      <option key={x.groupId} value={x.groupId}>
                        {[x.enBlockIds[0], x.zhBlockIds[0]]
                          .map((k) => blocks.get(k)!.raw.slice(0, 35))
                          .join(" ⇄ ")}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="primary"
                  disabled={!active || !g}
                  onClick={() =>
                    write("outline/draft", {
                      node: active.id,
                      en: g.enBlockIds[0],
                      zh: g.zhBlockIds[0],
                    })
                  }
                >
                  按大纲生成双语草稿
                </button>
                <details>
                  <summary>手动插入双语正文</summary>
                  <form
                    className="record"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const form = e.currentTarget,
                        data = new FormData(form);
                      const en = String(data.get("en")).split("\n"),
                        zh = String(data.get("zh")).split("\n");
                      if (en.length !== zh.length) {
                        alert("中英文段落数应一致");
                        return;
                      }
                      await write("insert_block", {
                        en: g.enBlockIds[0],
                        zh: g.zhBlockIds[0],
                        paragraphs: en.map((text, i) => ({
                          en: text,
                          zh: zh[i],
                        })),
                      });
                      form.reset();
                    }}
                  >
                    <textarea
                      required
                      name="en"
                      placeholder="英文纯文本，每行一段"
                    />
                    <textarea
                      required
                      name="zh"
                      placeholder="中文纯文本，逐行对应"
                    />
                    <button disabled={!g}>生成插入提案</button>
                  </form>
                </details>
                <p>
                  本地按论断生成候选段落。缺失证据保留
                  TODO，逐段采纳后写入原稿。
                </p>
                <small>待审提案 · {proposals.length}</small>
                {proposals.map((x) => (
                  <ProposalView
                    s={s}
                    key={x.q.proposalId}
                    {...x}
                    write={write}
                  />
                ))}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
const status = {
  trusted: "已信任",
  builtin: "内置 · 只读",
  changed: "哈希变化 · 信任失效",
  untrusted: "尚未信任",
};
export function Skills({
  base,
  close,
  run,
  routes,
}: Panel & { run: (skill: SkillView) => void; routes: Routes }) {
  const [items, show] = useState<SkillView[]>([]),
    [key, select] = useState("");
  async function refresh() {
    show(await api<SkillView[]>(base + "skills"));
  }
  useEffect(() => {
    const reload = () => void refresh();
    reload();
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [base]);
  async function pick() {
    const item = await HostBridge.skill(base);
    if ("key" in item) {
      show((prev) => [...prev.filter((x) => x.key !== item.key), item]);
      select(item.key);
    }
  }
  const x = items.find((v) => v.key === key) ?? items[0];
  const trusted = x?.status === "trusted",
    builtin = x?.status === "builtin";
  const role = (skill: SkillView) =>
    skill.role === "reviewer" ? "只读审稿" : "主笔";
  return (
    <div className="writing">
      <div className="sheet">
        <div className="lineup">
          <div className="brand">SKILL LIBRARY</div>
          <div className="space" />
          <button onClick={close}>
            <X /> 返回对照
          </button>
        </div>
        <div className="lineup">
          <h1>Skill 中心</h1>
          <div className="space" />
          <button onClick={refresh}>重新校验</button>
          <button className="primary" onClick={pick}>
            <FileText /> 导入本地 SKILL.md
          </button>
        </div>
        <p>仅预览 UTF-8 文本。信任仅对当前项目、文件路径与完整内容生效。</p>
        <div className="skill-grid">
          <div>
            {["内置学术预设", "GitHub 开源写作", "外部 Skill"].map(
              (title, i) => (
                <div key={title}>
                  <h2>{title}</h2>
                  {items
                    .filter(
                      (y) =>
                        (y.status === "builtin" ? 0 : y.source ? 1 : 2) === i,
                    )
                    .map((y) => (
                      <button
                        className={"skill-item " + (x === y ? "chosen" : "")}
                        key={y.key}
                        onClick={() => select(y.key)}
                      >
                        {i ? <FileText /> : <BookOpen />}
                        {y.title}
                        <div className="space" />
                        <small>{role(y)}</small>
                        <small>{status[y.status]}</small>
                      </button>
                    ))}
                  {i === 2 &&
                    !items.some((v) => !v.source && v.status !== "builtin") && (
                      <p>请选择含 SKILL.md 的本地目录。</p>
                    )}
                </div>
              ),
            )}
          </div>
          {x && (
            <div className="skill-detail">
              <div className="lineup">
                <h2>{x.title}</h2>
                <div className="space" />
                <span className={trusted || builtin ? "verified" : "missing"}>
                  {status[x.status]}
                </span>
              </div>
              <p>
                {role(x)} ·{" "}
                {routes[x.role] === "unbound" ? "待选择 Agent" : routes[x.role]}{" "}
                ·
                {builtin
                  ? "内置预设不可修改"
                  : x.source
                    ? x.source.repo +
                      " · ★ " +
                      x.source.stars.toLocaleString() +
                      "（收录时）"
                    : x.path}
              </p>
              {x.source && (
                <details>
                  <summary>
                    MIT 许可 · {x.source.revision.slice(0, 9)} · 查看来源
                  </summary>
                  <code>
                    https://github.com/{x.source.repo}/blob/{x.source.revision}/
                    {x.source.path}
                  </code>
                  <pre>{x.source.license}</pre>
                </details>
              )}
              <small>SHA-256 · 完整内容校验</small>
              <code>{x.hash}</code>
              <h3>指令全文</h3>
              <pre key={x.key}>{x.text}</pre>
              <div className="lineup">
                <ShieldCheck /> <b>权限边界</b>
              </div>
              <p>
                不执行脚本、不访问外链、不读取凭据、不切换服务。只读审稿仅返回批注。
              </p>
              <div className="lineup">
                {!builtin && (
                  <button
                    className={trusted ? "" : "primary"}
                    onClick={async () =>
                      show(
                        await api(base + "skills/trust", {
                          key: x.key,
                          hash: x.hash,
                          enable: !trusted,
                        }),
                      )
                    }
                  >
                    {trusted ? "撤销信任" : "已阅读并信任此版本"}
                  </button>
                )}
                <button
                  className="primary"
                  disabled={!trusted && !builtin}
                  onClick={() => run(x)}
                >
                  用于{role(x)}
                </button>
              </div>
              <p>作用于画布选中组，未选择时使用前三段正文。</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

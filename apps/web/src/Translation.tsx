import { names } from "./agents";
import { useState, useEffect } from "react";
import type {
  AlignmentGroup as Group,
  State,
  Proposal,
  Lang,
} from "@paper/shared";
import { members, pending } from "@paper/shared/view";
import { diffWords } from "diff";
type Write = (path: string, body?: object) => Promise<State>;
export function heading(s: State, g?: Group) {
  const b =
    g &&
    members(g)
      .map((id) => s.blocks.find((b) => b.blockId === id))
      .find((b) => b && /^(chapter|(?:sub){0,2}section)$/.test(b.type));
  return b?.nodes
    .filter((n) => ["text", "math"].includes(n.kind))
    .map((n) => n.raw)
    .join("");
}
export function proposals(s: State) {
  return s.changesets.flatMap((c) =>
    c.proposals.filter((p) => p.translation && p.decision === "pending"),
  );
}
export function matches(s: State, g: Group, f: string) {
  switch (f) {
    case "图表":
      return members(g).some((id) =>
        ["figure", "table"].includes(
          s.blocks.find((b) => b.blockId === id)?.card ?? "",
        ),
      );
    case "待同步":
      return pending(g);
    case "冲突":
      return (
        g.contentStatus === "both_modified" ||
        g.alignmentStatus === "ambiguous" ||
        proposals(s).some(
          (p) =>
            p.translation!.lock.groupId === g.groupId &&
            p.validationStatus !== "valid",
        )
      );
    case "未翻译":
      return ["missing", "seeded", "draft"].includes(g.translationState!);
    case "有风险":
      return proposals(s).some(
        (p) =>
          p.translation!.lock.groupId === g.groupId &&
          p.translation!.risks.length,
      );
    default:
      return true;
  }
}
export function Outline({
  s,
  filter,
  choose,
  jump,
}: {
  s: State;
  filter: string;
  choose: (x: string) => void;
  jump: (x: string) => void;
}) {
  const [closed, set] = useState<string[]>([]);
  const bs = new Map(s.blocks.map((b) => [b.blockId, b]));
  const tree = s.groups.flatMap((g) => {
    const b = members(g)
      .map((id) => bs.get(id)!)
      .find((b) =>
        ["chapter", "section", "subsection", "subsubsection"].includes(b.type),
      );
    if (!b) return [];
    return [
      {
        id: g.groupId,
        text: heading(s, g),
        level: ["chapter", "section", "subsection", "subsubsection"].indexOf(
          b.type,
        ),
      },
    ];
  });
  let hidden = 10;
  const first = Math.min(...tree.map((n) => n.level));
  return (
    <nav onMouseDown={(e) => e.preventDefault()}>
      <h4>阅读筛选</h4>
      <div className="filters">
        {["全部", "图表", "待同步", "冲突", "未翻译", "有风险"].map((x) => (
          <button key={x} aria-pressed={filter === x} onClick={() => choose(x)}>
            {x}
          </button>
        ))}
      </div>
      <h4>章节大纲</h4>
      {tree.map(({ id, text, level }, i) => {
        if (level > hidden) return null;
        hidden = closed.includes(id) ? level : 10;
        return (
          <div
            key={id}
            style={{ paddingLeft: 14 * (level - first) }}
            className="branch"
          >
            {tree[i + 1]?.level > level ? (
              <button
                aria-expanded={!closed.includes(id)}
                onClick={() =>
                  set(
                    closed.includes(id)
                      ? closed.filter((k) => k !== id)
                      : [...closed, id],
                  )
                }
              >
                {closed.includes(id) ? "›" : "⌄"}
              </button>
            ) : (
              <span>·</span>
            )}
            <button onClick={() => jump(id)}>{text}</button>
          </div>
        );
      })}
    </nav>
  );
}
export function Mirror({ s, write }: { s: State; write: Write }) {
  const zh = !!s.entries?.zh;
  if (s.readOnly || (zh && s.entries?.en)) return null;
  return (
    <button
      className="primary"
      onClick={() => {
        if (s.format === "docx") {
          if (
            confirm(
              "确认在当前目录创建同级 Word 镜像？保留结构，译文需另行审核。",
            )
          )
            void write("mirror", {});
          return;
        }
        const directory = prompt(
          "新镜像目录名（项目内全新目录，保留原稿结构）",
          zh ? "en" : "zh",
        );
        if (
          directory &&
          confirm(
            "确认复制 LaTeX 结构到 " +
              directory +
              "/？不会自动生成或采纳译文。",
          )
        )
          void write("mirror", { directory });
      }}
    >
      初始化{zh ? "英文" : "中文"}镜像
    </button>
  );
}
export function Review({
  authorize,
  s,
  write,
  jump,
  start,
}: {
  s: State;
  write: Write;
  jump: (id: string) => void;
  authorize: (name: string) => object;
  start: (scope: string, source: Lang, group?: string) => void;
}) {
  const pending = proposals(s),
    sections = [...new Set(pending.map((p) => p.translation!.lock.section))];
  const [chosen, select] = useState("");
  const section = sections.includes(chosen) ? chosen : sections[0];
  const live = pending.filter((p) => p.translation!.lock.section === section);
  const [frozen, setFrozen] = useState<{
    section: string;
    versions: string[];
  }>();
  const freeze = () =>
    setFrozen({ section, versions: live.map((p) => p.translation!.version) });
  useEffect(() => {
    if (section) freeze();
    else setFrozen(undefined);
  }, [section]);
  const ps =
    frozen?.section === section
      ? live.filter((p) => frozen.versions.includes(p.translation!.version))
      : [];
  const unseen = live.length - ps.length;

  const safe = ps.filter(
    (p) =>
      !p.translation!.risks.length &&
      p.translation!.lock.seeded &&
      p.validationStatus === "valid",
  );
  const rest = ps.filter((p) => !safe.includes(p));
  function decide(list: Proposal[], single: boolean, decision = "accepted") {
    const items = list.map((p) => ({
      id: p.proposalId,
      version: p.translation!.version,
    }));
    if (
      decision === "accepted" &&
      !confirm(
        "确认将以下 " +
          items.length +
          " 块译文写入目标稿并确认双侧已同步？\n" +
          list.map((p) => p.sourcePatch).join("\n\n"),
      )
    )
      return;
    void write("translations/review", {
      section,
      items,
      single,
      decision,
      confirmSync: decision === "accepted" ? true : undefined,
    });
  }
  function groups(list: Proposal[]) {
    return [...new Set(list.map((p) => p.atomicGroupId))].map((id) => {
      const group = list.filter((p) => p.atomicGroupId === id),
        t = group[0].translation!,
        bad = group.some((p) => p.validationStatus !== "valid");
      return (
        <div className="candidate" key={id}>
          <button onClick={() => jump(t.lock.groupId)}>
            §{" "}
            {(s.groups.find((g) => g.groupId === t.lock.groupId)?.order ?? -1) +
              1}{" "}
            ↗
          </button>
          <small>{t.lock.source === "en" ? "EN → ZH" : "ZH → EN"}</small>
          {bad && <p>版本冲突 · 需重新派发</p>}
          {t.risks.map((x) => (
            <p className="risk" key={x}>
              {x}
            </p>
          ))}
          {group.map((p) => (
            <div key={p.proposalId}>
              {diffWords(
                s.blocks.find((b) => b.blockId === p.blockId)?.raw ?? "",
                p.sourcePatch,
              ).map((d, i) =>
                d.added ? (
                  <ins key={i}>{d.value}</ins>
                ) : d.removed ? (
                  <del key={i}>{d.value}</del>
                ) : (
                  d.value
                ),
              )}
            </div>
          ))}
          <button disabled={bad} onClick={() => decide(group, true)}>
            核对后采纳
          </button>
          <button onClick={() => decide(group, true, "rejected")}>驳回</button>
        </div>
      );
    });
  }
  const target = s.groups.find((g) => g.seed)?.seed?.target;
  return (
    <>
      <Mirror s={s} write={write} />
      {target && (
        <button onClick={() => start("all", target === "en" ? "zh" : "en")}>
          整篇翻译未译段落
        </button>
      )}
      {s.jobs
        ?.filter((j) => j.provider !== "mock")
        .reverse()
        .map((j) => {
          const n = j.batches.filter((b) => b.status === "done").length;
          return (
            <div className="job" key={j.id}>
              <strong>
                {
                  {
                    group: "单组",
                    section: "按节",
                    pending: "更新",
                    all: "整篇",
                  }[j.scope]
                }
                翻译 · {names[j.provider] ?? "模型服务"} {j.selection?.modelId}
              </strong>
              　{n} / {j.batches.length} 批
              <progress value={n} max={j.batches.length} />
              <small>
                {
                  {
                    active: "生成中",
                    done: "已生成 · 仅候选",
                    paused: "已暂停",
                    cancelled: "已取消",
                    failed: "部分失败",
                  }[j.status]
                }
              </small>
              {(["active", "paused", "failed"].includes(j.status)
                ? [
                    j.status === "active"
                      ? "pause"
                      : j.status === "failed"
                        ? "retry"
                        : "resume",
                    "cancel",
                  ]
                : []
              ).map((action) => (
                <button
                  key={action}
                  onClick={() =>
                    write("jobs/control", {
                      job: j.id,
                      action,
                      ...(["retry", "resume"].includes(action)
                        ? authorize(j.provider)
                        : {}),
                    })
                  }
                >
                  {
                    {
                      pause: "暂停",
                      resume: "恢复",
                      retry: "重跑失败批次",
                      cancel: "取消",
                    }[action]
                  }
                </button>
              ))}
              {j.batches
                .filter((b) => b.error)
                .map((b) => (
                  <p key={b.id}>{b.error}</p>
                ))}
            </div>
          );
        })}
      {unseen > 0 && (
        <button onClick={freeze}>刷新审核范围 · 新增 {unseen} 块</button>
      )}
      {!live.length ? (
        <p>选择翻译范围和模型，核对差异后再采纳。生成提案不会改动原稿。</p>
      ) : (
        <>
          <select
            aria-label="审核章节"
            value={section}
            onChange={(e) => select(e.target.value)}
          >
            {sections.map((k) => (
              <option key={k} value={k}>
                {heading(
                  s,
                  s.groups.find((g) => g.groupId === k),
                ) || "篇首"}
              </option>
            ))}
          </select>
          <h4>按节审核 · 首次翻译 {safe.length} 块</h4>
          <button
            className="primary"
            disabled={!safe.length}
            onClick={() => decide(safe, false)}
          >
            采纳本节已审 {safe.length} 块
          </button>
          {!!rest.length && (
            <>
              <h4>风险与已有正文 · 逐组核对</h4>
              {groups(rest)}
            </>
          )}
          {groups(safe)}
        </>
      )}
    </>
  );
}

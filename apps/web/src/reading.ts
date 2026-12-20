import type { NodeIR, State, Lang } from "@paper/shared";
/** Split display text only. Never introduce new edit spans into the document. */
export function sentences(nodes: NodeIR[], lang: "en" | "zh") {
  let index = 0;
  return nodes
    .map((n, span) => {
      const parts: { node: NodeIR; sentence: number; span: number }[] = [];
      let start = 0;
      function part(end: number) {
        if (end > start)
          parts.push({
            span,
            sentence: index,
            node:
              start === 0 && end === n.raw.length
                ? n
                : {
                    ...n,
                    start: n.start + start,
                    end: n.start + end,
                    raw: n.raw.slice(start, end),
                  },
          });
        start = end;
      }
      if (n.kind === "text")
        for (const m of n.raw.matchAll(
          lang === "en" ? /[.!?]+["’”')\]]*(?=\s|$)/g : /[。？！]+[”’」）]*/g,
        )) {
          const end = m.index + m[0].length;
          if (
            lang === "en" &&
            /(?:\b(?:figs?|eqs?|refs?|sec|tab|no|vs|dr|mr|mrs|prof|approx|cf|al|etc|e\.g|i\.e|[a-z])\.)$/i.test(
              n.raw.slice(0, end),
            )
          )
            continue;
          part(end);
          index++;
        }
      part(n.raw.length);
      return parts;
    })
    .flat();
}
const live = "linked-sentence",
  anchor = "linked-anchor";
let highlighted: Element | undefined;
function clear() {
  if (!highlighted) return;
  highlighted.classList.remove("linked-group");
  highlighted
    .querySelectorAll(".linked-sentence,.linked-anchor")
    .forEach((el) => el.classList.remove(live, anchor));
  highlighted = undefined;
}
let pinned: Element | null = null;
function highlight(target: Element | null) {
  clear();
  const row = target?.closest(".row:not(.legend)");
  if (!target || !row) return;
  highlighted = row;
  row.classList.add("linked-group");
  const left = target.closest(".en,.zh");
  if (!left) return;
  const right = row.querySelector(
    left.matches(".en") ? ":scope > .zh" : ":scope > .en",
  );
  if (!right) return;
  const chunks = (side: Element) => [
    ...side.querySelectorAll<HTMLElement>("[data-sentence]"),
  ];
  const src = target.closest<HTMLElement>("[data-sentence]");
  if (src) {
    const ids = (side: Element) => [
      ...new Set(chunks(side).map((e) => e.dataset.sentence)),
    ];
    const a = ids(left),
      b = ids(right);
    const k = a.indexOf(src.dataset.sentence);
    const mapped =
      b[Math.min(b.length - 1, Math.floor(((k + 0.5) * b.length) / a.length))];
    for (const e of chunks(left))
      if (e.dataset.sentence === src.dataset.sentence) e.classList.add(live);
    for (const e of chunks(right))
      if (e.dataset.sentence === mapped) e.classList.add(live);
  }
  const el = target.closest<HTMLElement>(".cite,.math,.term");
  if (!el) return;
  el.classList.add(anchor);
  if (el.matches(".math"))
    right
      .querySelectorAll(".math")
      [[...left.querySelectorAll(".math")].indexOf(el)]?.classList.add(anchor);
  else if (el.matches(".cite"))
    right.querySelectorAll<HTMLElement>(".cite").forEach((c) => {
      if (
        c.dataset.keys
          ?.split(",")
          .some((k) => el.dataset.keys?.split(",").includes(k))
      )
        c.classList.add(anchor);
    });
  else
    right.querySelectorAll<HTMLElement>(".term").forEach((t) => {
      if (t.title.toLowerCase() === el.textContent?.toLowerCase())
        t.classList.add(anchor);
    });
}
export function trackReading(article: HTMLElement) {
  const hover = (e: Event) => {
    if (e.target instanceof Element) highlight(e.target);
  };
  const pin = (e: Event) => {
    if (e.target instanceof Element && !e.target.closest("button,textarea")) {
      pinned = e.target;
      highlight(pinned);
    }
  };
  const leave = () => highlight(pinned?.isConnected ? pinned : null);
  const select = () => {
    const sel = getSelection();
    if (
      !sel?.isCollapsed &&
      sel?.anchorNode?.parentElement &&
      article.contains(sel.anchorNode)
    ) {
      pinned = sel.anchorNode.parentElement;
      highlight(pinned);
    }
  };
  article.addEventListener("mouseover", hover);
  article.addEventListener("click", pin);
  article.addEventListener("focusin", pin);
  article.addEventListener("mouseleave", leave);
  document.addEventListener("selectionchange", select);
  return () => {
    pinned = null;
    clear();
    article.removeEventListener("mouseover", hover);
    article.removeEventListener("click", pin);
    article.removeEventListener("focusin", pin);
    article.removeEventListener("mouseleave", leave);
    document.removeEventListener("selectionchange", select);
  };
}

export function pageLinks(
  s: State,
  lang: Lang,
  outline: { label: string; page: number }[],
) {
  const clean = (v: string) =>
    v
      .replace(/^\s*(?:[\d.]+|[A-Z]\.)\s*/, "")
      .replace(/[^\p{L}\p{N}]/gu, "")
      .toLowerCase();
  const byId = new Map(s.blocks.map((b) => [b.blockId, b]));
  const headings = s.groups.flatMap((g) =>
    (lang === "en" ? g.enBlockIds : g.zhBlockIds).flatMap((id) => {
      const b = byId.get(id);
      return b && /^(chapter|(?:sub){0,2}section)$/.test(b.type)
        ? [
            {
              key: clean(
                b.nodes
                  .filter((n) => n.kind === "text")
                  .map((n) => n.raw)
                  .join(""),
              ),
              id: g.groupId,
            },
          ]
        : [];
    }),
  );
  return outline.map((o) => {
    const key = clean(o.label),
      matches = headings.filter((h) => h.key === key);
    return {
      ...o,
      group:
        matches.length === 1 &&
        outline.filter((x) => clean(x.label) === key).length === 1
          ? matches[0].id
          : undefined,
    };
  });
}

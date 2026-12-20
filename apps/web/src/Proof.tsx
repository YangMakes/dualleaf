import { useEffect, useRef, useState } from "react";
import type { BuildView, State, Lang } from "@paper/shared";
import type {
  PDFDocumentProxy,
  PDFDocumentLoadingTask,
  RenderTask,
} from "pdfjs-dist";
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { api, asset } from "./api";
import { X, ChevronLeft, ChevronRight } from "lucide-react";

import { pageLinks } from "./reading";
function Pages({
  destination,
  follow,
  project,
  id,
  s,
  lang,
}: {
  destination: string;
  follow: (id: string) => void;
  project: string;
  id: string;
  s: State;
  lang: Lang;
}) {
  const [doc, load] = useState<PDFDocumentProxy>(),
    [page, jump] = useState(1),
    [zoom, scale] = useState(100),
    [error, fail] = useState(""),
    [outline, set] = useState<{ label: string; page: number }[]>([]);
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    let task: PDFDocumentLoadingTask | undefined;
    async function open() {
      const pdf = await import("pdfjs-dist");
      pdf.GlobalWorkerOptions.workerSrc = worker;
      const data = await (await asset(project, id, ctrl.signal)).arrayBuffer();
      ctrl.signal.throwIfAborted();
      task = pdf.getDocument({
        data,
        isEvalSupported: false,
        enableXfa: false,
        useWasm: false,
        maxImageSize: 16000000,
        canvasMaxAreaInBytes: 32000000,
        cMapUrl: location.origin + "/assets/cmaps/",
        cMapPacked: true,
        disableFontFace: false,
      });
      const timer = setTimeout(() => {
        void task?.destroy();
        fail("终稿读取超时");
      }, 20000);
      const d = await task.promise.finally(() => clearTimeout(timer));
      if (d.numPages > 1000) throw Error();
      ctrl.signal.throwIfAborted();
      load(d);
      const rows: { label: string; page: number }[] = [];
      async function visit(
        items: Awaited<ReturnType<PDFDocumentProxy["getOutline"]>>,
      ) {
        for (const item of items ?? []) {
          if (ctrl.signal.aborted || rows.length > 300) return;
          const dest =
            typeof item.dest === "string"
              ? await d.getDestination(item.dest)
              : item.dest;
          if (dest?.[0] != null) {
            const num =
              typeof dest[0] === "number"
                ? dest[0]
                : await d.getPageIndex(dest[0]);
            if (num >= 0 && num < d.numPages)
              rows.push({ label: item.title, page: num + 1 });
          }
          await visit(item.items);
        }
      }
      await visit(await d.getOutline()).catch(() => {});
      if (!rows.length) {
        const clean = (v: string) =>
          v.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
        const headings = s.blocks
          .filter(
            (b) =>
              b.lang === lang && /^(chapter|section|subsection)$/.test(b.type),
          )
          .map((b) =>
            b.nodes
              .filter((n) => n.kind === "text")
              .map((n) => n.raw)
              .join(""),
          )
          .filter((v) => clean(v).length >= 2);
        for (
          let n = 1;
          n <= Math.min(100, d.numPages) && !ctrl.signal.aborted;
          n++
        ) {
          const content = await (await d.getPage(n)).getTextContent();
          const lines = content.items
            .map((i) => ("str" in i ? i.str + (i.hasEOL ? "\n" : "") : ""))
            .join("")
            .split("\n")
            .map(clean);
          for (const label of headings)
            if (
              lines.some((line) => line.replace(/^\d+/, "") === clean(label)) &&
              !rows.some((r) => r.label === label)
            )
              rows.push({ label, page: n });
        }
      }
      set(rows);
    }
    void open().catch(() => {
      if (!ctrl.signal.aborted) fail("PDF 或章节索引无法加载");
    });
    return () => {
      ctrl.abort();
      void task?.destroy();
    };
  }, [project, id]);
  useEffect(() => {
    if (!doc) return;
    const el = host.current!;
    let disposed = false,
      job: RenderTask | undefined;
    const timer = setTimeout(() => {
      job?.cancel();
      fail("页面渲染超时");
    }, 20000);
    async function render() {
      const p = await doc!.getPage(page);
      if (disposed) return;
      const { width: w, height: h } = p.getViewport({ scale: 1 });
      const ratio = Math.min(2400 / w, 4000 / h, Math.sqrt(8000000 / (w * h)));
      if (!(ratio > 0 && Number.isFinite(ratio))) throw Error();
      const viewport = p.getViewport({ scale: ratio }),
        canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      job = p.render({
        canvas,
        viewport,
        intent: document.hidden ? "print" : "display",
        annotationMode: 0,
      });
      await job.promise;
      if (!disposed) {
        el.replaceChildren(canvas);
        el.parentElement!.scrollTop = 0;
      }
    }
    void render()
      .catch(() => {
        if (!disposed) fail("此页无法渲染");
      })
      .finally(() => clearTimeout(timer));
    return () => {
      disposed = true;
      clearTimeout(timer);
      job?.cancel();
      el.replaceChildren();
    };
  }, [doc, page]);
  const links = pageLinks(s, lang, outline);
  useEffect(() => {
    const page = links.find((l) => l.group === destination)?.page;
    if (page) jump(page);
  }, [destination, outline]);
  const go = (n: number, link?: number) => {
    if (doc && Number.isInteger(n) && n >= 1 && n <= doc.numPages) {
      fail("");
      jump(n);
      const group =
        link === undefined
          ? links.filter((l) => l.group && l.page <= n).at(-1)?.group
          : links[link]?.group;
      if (group) follow(group);
    }
  };
  return (
    <>
      <div className="pagebar">
        <button
          aria-label="上一页"
          disabled={page === 1}
          onClick={() => go(page - 1)}
        >
          <ChevronLeft />
        </button>
        <input
          key={page}
          aria-label="页码"
          type="number"
          min="1"
          max={doc?.numPages}
          defaultValue={page}
          onBlur={(e) => {
            go(+e.target.value);
            e.target.value = String(page);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />{" "}
        / {doc?.numPages ?? "…"}
        <button
          aria-label="下一页"
          disabled={page === doc?.numPages}
          onClick={() => go(page + 1)}
        >
          <ChevronRight />
        </button>
        <select
          aria-label="章节定位"
          value=""
          onChange={(e) => go(+e.target.value, e.target.selectedIndex - 1)}
        >
          <option value="" disabled>
            {outline.length ? "按章节定位" : "无章节索引"}
          </option>
          {outline.map((o, i) => (
            <option key={i} value={o.page}>
              {o.label}
            </option>
          ))}
        </select>
        <div className="space" />
        <button disabled={zoom <= 50} onClick={() => scale(zoom - 25)}>
          −
        </button>
        {zoom}%
        <button disabled={zoom >= 250} onClick={() => scale(zoom + 25)}>
          ＋
        </button>
      </div>
      <div className="paperwell">
        {error || (!doc && "正在读取终稿…")}
        <div ref={host} style={{ width: zoom + "%", margin: "auto" }} />
      </div>
    </>
  );
}
export function Proof({
  destination,
  follow,
  s,
  close,
  repair,
  jump,
}: {
  s: State;
  destination: string;
  follow: (id: string) => void;
  close: () => void;
  repair: (data: object) => void;
  jump: (group: string) => void;
}) {
  const [lang, select] = useState<Lang>(s.entries?.en ? "en" : "zh"),
    [info, show] = useState<BuildView>(),
    [busy, start] = useState(false);
  const base = "projects/" + s.projectId + "/";
  useEffect(() => {
    let closed = false;
    const read = async () => {
      const v = await api<BuildView>(base + "proof/" + lang);
      if (!closed) show(v);
    };
    if (!busy) void read();
    const timer = setInterval(() => {
      if (!busy && !document.hidden && !s.readOnly) void read();
    }, 6000);
    return () => {
      closed = true;
      clearInterval(timer);
    };
  }, [lang, busy, s.revision]);
  async function build(online = false) {
    if (
      online &&
      !confirm(
        "仅以测试文档联网准备 Tectonic 依赖，向资源服务器请求基础包及以下宏包。\n" +
          (info?.missing?.join(", ") || "基础宏包") +
          "\n继续？",
      )
    )
      return;
    start(true);
    try {
      show(
        await api<BuildView>(
          base + (online ? "build/prepare" : "build"),
          online ? { lang, confirm: true, buildId: info?.buildId } : { lang },
        ),
      );
      if (online) alert("依赖准备完成，请重新离线编译");
    } finally {
      start(false);
    }
  }
  return (
    <section className="proof">
      <div className="proofhead">
        <h2>终稿预览</h2>
        {(["en", "zh"] as const).map((l) => (
          <button
            key={l}
            disabled={!s.entries?.[l] || busy}
            aria-pressed={lang === l}
            onClick={() => {
              if (lang !== l) {
                show(undefined);
                select(l);
              }
            }}
          >
            {l === "en" ? "英文 PDF" : "中文 PDF"}
          </button>
        ))}
        <div className="space" />
        <button aria-label="关闭终稿" onClick={close}>
          <X />
        </button>
      </div>
      <div className="proofmeta">
        <b>{busy ? "构建中" : info?.status}</b>　{info?.name}
        <div className="space" />
        {s.readOnly ? (
          "只读"
        ) : busy || info?.busy ? (
          <button onClick={() => api(base + "build/cancel", {})}>
            取消编译
          </button>
        ) : (
          <>
            <button onClick={() => build(true)}>准备依赖</button>
            <button onClick={() => build()}>重新编译</button>
          </>
        )}
      </div>
      {!!info?.diagnostics.length && (
        <div className="diagnostics">
          {info.status === "编译失败" && info.assetId && "保留上次可用 PDF"}
          {info.diagnostics.map((d, index) => {
            const group = s.groups.find(
              (g) =>
                d.blockId &&
                [...g.enBlockIds, ...g.zhBlockIds].includes(d.blockId),
            );
            return (
              <div key={index}>
                {d.message}{" "}
                <button
                  disabled={!group}
                  onClick={() => group && jump(group.groupId)}
                >
                  {d.file} {d.line && "· 第 " + d.line + " 行"}
                </button>
                {d.manual && "受保护结构，请手动核对"}
                {group && !d.manual && (
                  <button
                    onClick={() =>
                      repair({ lang, index, buildId: info.buildId })
                    }
                  >
                    交主笔提案
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {info?.assetId && (
        <Pages
          destination={destination}
          follow={follow}
          key={info.assetId + lang}
          project={s.projectId}
          id={info.assetId}
          s={s}
          lang={lang}
        />
      )}
    </section>
  );
}

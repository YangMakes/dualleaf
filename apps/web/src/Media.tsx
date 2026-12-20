import { useEffect, useRef, useState } from "react";
import type { Graphic } from "@paper/shared";
import worker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { asset } from "./api";

type Props = { project: string; item: Graphic };
function Preview({
  project,
  item,
  large = false,
}: Props & { large?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(large);
  const [error, fail] = useState(false);
  const [ratio, resize] = useState(0);
  useEffect(() => {
    if (large) return;
    const observer = new IntersectionObserver(
      ([entry]) => setVisible(entry.isIntersecting),
      { rootMargin: "500px" },
    );
    observer.observe(host.current!);
    return () => observer.disconnect();
  }, [large]);
  useEffect(() => {
    if (!visible || !item.assetId) return;
    const el = host.current!,
      controller = new AbortController(),
      { signal } = controller;
    let url: string | undefined,
      task: import("pdfjs-dist").PDFDocumentLoadingTask | undefined,
      render: import("pdfjs-dist").RenderTask | undefined;
    async function load() {
      const blob = await asset(project, item.assetId!, signal);
      signal.throwIfAborted();
      if (blob.type !== "application/pdf") {
        const img = new Image();
        img.alt = item.name;
        img.src = url = URL.createObjectURL(blob);
        await img.decode();
        signal.throwIfAborted();
        resize(img.naturalWidth / img.naturalHeight);
        el.replaceChildren(img);
        return;
      }
      const pdf = await import("pdfjs-dist");
      pdf.GlobalWorkerOptions.workerSrc = worker;
      const data = await blob.arrayBuffer();
      signal.throwIfAborted();
      task = pdf.getDocument({
        data,
        isEvalSupported: false,
        useWasm: false,
        enableXfa: false,
        maxImageSize: 16000000,
        canvasMaxAreaInBytes: 32000000,
        disableFontFace: true,
        stopAtErrors: true,
      });
      const doc = await task.promise;
      if (doc.numPages > 1000 || item.page > doc.numPages) throw Error();
      const page = await doc.getPage(item.page);
      signal.throwIfAborted();
      const { width: w, height: h } = page.getViewport({ scale: 1 });
      const scale = Math.min(
        (large ? 3600 : 1400) / w,
        6000 / h,
        Math.sqrt((large ? 12000000 : 3000000) / (w * h)),
      );
      if (!(scale > 0 && Number.isFinite(scale))) throw Error();
      const viewport = page.getViewport({ scale }),
        canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      render = page.render({
        canvas,
        viewport,
        // Occluded WKWebViews suspend requestAnimationFrame. The print
        // scheduler can finish a thumbnail without a display refresh.
        intent: document.hidden ? "print" : "display",
        annotationMode: pdf.AnnotationMode.DISABLE,
      });
      await render.promise;
      signal.throwIfAborted();
      resize(w / h);
      el.replaceChildren(canvas);
      await task.destroy();
      task = undefined;
    }
    const timer = setTimeout(() => {
      if (task) {
        render?.cancel();
        void task.destroy();
        task = undefined;
        fail(true);
      }
    }, 20000);
    fail(false);
    void load().catch(() => {
      if (!signal.aborted) {
        fail(true);
        void task?.destroy();
        task = undefined;
      }
    });
    return () => {
      clearTimeout(timer);
      controller.abort();
      render?.cancel();
      void task?.destroy();
      if (url) URL.revokeObjectURL(url);
      el.replaceChildren();
    };
  }, [visible, project, item.assetId, item.page, large]);
  return (
    <>
      <div
        className="media"
        style={ratio ? { aspectRatio: String(ratio) } : {}}
        ref={host}
      />
      {error && <small>无法安全显示此页 · 查看源码</small>}
    </>
  );
}
export function Illustration(props: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, show] = useState(false);
  if (!props.item.assetId)
    return <small>资源路径待解析 · {props.item.name}</small>;
  return (
    <>
      <button
        className="illustration"
        onClick={() => {
          show(true);
          dialog.current!.showModal();
        }}
      >
        <Preview {...props} />
        <small>{props.item.name}　↗</small>
      </button>
      <dialog
        ref={dialog}
        onClose={() => show(false)}
        onClick={() => dialog.current?.close()}
      >
        <button>关闭放大图 ×</button>
        {open && <Preview {...props} large />}
      </dialog>
    </>
  );
}

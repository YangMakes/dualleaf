import type { Provider, Stream } from "../apps/server/src/runner";
import type { RunSnapshot, Task } from "@paper/shared";
export class FixtureProvider implements Provider {
  async run(snap: RunSnapshot, _task: Task, emit: Stream, signal: AbortSignal) {
    emit("TextDelta", "正在核对双语上下文");
    await new Promise((r) => setTimeout(r, 100));
    signal.throwIfAborted();
    if (snap.decompose)
      return {
        comments: snap.blocks[0].raw
          .split(/\r?\n+|(?<=[。！？?])\s*/)
          .filter((x) => x.trim())
          .map((body) => ({ blockId: snap.decompose, body: body.trim() })),
      };
    if (snap.role === "reviewer")
      return {
        comments: snap.blocks.map((b) => ({
          blockId: b.blockId,
          body: "请核对本段论断与观测证据之间的联系。",
        })),
      };

    if (snap.role === "translator") {
      return {
        proposals: snap.blocks.flatMap((b) => {
          const l = Object.values(snap.locks!).find(
            (x) => b.blockId in x.writeSet,
          )!;
          const pos = Object.keys(l.writeSet).indexOf(b.blockId);
          const src = snap.counterparts.find(
            (x) =>
              x.blockId ===
              (Object.keys(l.readSet)[pos] ?? Object.keys(l.readSet)[0]),
          )!;
          return b.nodes.flatMap((n, span) => {
            if (n.kind !== "text" || !n.raw.trim()) return [];
            const v =
              src.nodes[span]?.kind === "text" ? src.nodes[span].raw : n.raw;
            const dict: Record<string, string> = {
              Introduction: "引言",
              Methods: "方法",
              Results: "结果",
              "We measure accuracy.": "我们测量准确率。",
              "The model improves accuracy.": "该模型提高了准确率。",
              "We evaluate the model.": "我们评估该模型。",
              "We use ": "我们使用 ",
              features: "特征",
              " with ": " 与 ",
              "The gain is 12 ms.": "增益为 12 ms。",
              引言: "Introduction",
              研究背景: "Research Background",
              "我们评估模型。": "We evaluate the model.",
            };
            const text =
              (Object.hasOwn(dict, v) ? dict[v] : undefined) ??
              (!/\p{L}/u.test(v)
                ? v
                : b.lang === "zh"
                  ? "测试用例 · " + v
                  : "Test example " + v.replace(/\p{Script=Han}/gu, ""));
            return [
              {
                blockId: b.blockId,
                span,
                text,
                operation: "replace_text_span",
              },
            ];
          });
        }),
      };
    }
    return {
      proposals: snap.blocks.flatMap((b) => {
        const span = b.nodes.findIndex(
          (n) => n.kind === "text" && n.raw.trim(),
        );
        if (span < 0 || b.nodes.some((n) => n.kind === "opaque")) return [];
        const raw = b.nodes[span].raw;
        const revision = raw
          .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")
          .replace("a fleeting encounter", "a brief encounter")
          .replace("retains a trace", "preserves a record")
          .replace("We define ", "We characterize ")
          .replace(
            /^We compare (.*?) under a shared (.*)\.$/,
            "We use the same $2 to compare $1.",
          )
          .replace("can outlast", "may outlast")
          .replace("短暂的相遇", "短暂的相逢")
          .replace("持续时间", "延续时长");
        return [
          {
            blockId: b.blockId,
            operation: "replace_text_span",
            span,
            text:
              revision !== raw
                ? revision
                : (b.lang === "en" ? "In this study, " : "在本研究中，") + raw,
          },
        ];
      }),
    };
  }
}

import { modelChoice, type ModelChoice } from "@paper/shared";
import { check } from "./security";

export type Invocation = {
  selection?: ModelChoice;
  summary?: (value: string) => void;
  reported?: (model: string) => void;
};
export function modelArgs(name: string, selection?: ModelChoice) {
  if (!selection) return [];
  const { modelId: id, reasoningEffort: e } = modelChoice.parse(selection);
  const effort = e === "default" ? undefined : e;
  switch (name) {
    case "codex":
      return [
        "-m",
        id,
        ...(effort
          ? ["-c", "model_reasoning_effort=" + JSON.stringify(effort)]
          : []),
      ];
    case "claude":
    case "agy":
      return ["--model", id, ...(effort ? ["--effort", effort] : [])];
    case "opencode":
      return ["--model", id + (effort ? "#" + effort : "")];
    case "gemini":
    case "qwen":
    case "kimi":
      check(!effort);
      return ["-m", id];
    default:
      throw Error("该入口无法指定模型，请使用默认运行或切换入口");
  }
}

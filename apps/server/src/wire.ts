import { z } from "zod";
import type { Protocol, Connection } from "@paper/shared";
import { check } from "./security";
export const suffix: Record<Protocol, string> = {
  openai_chat: "chat/completions",
  openai_responses: "responses",
  anthropic_messages: "messages",
  gemini_generate_content: "models",
  ollama_native: "api/chat",
};
export function gateway(
  c: Connection,
  protocol: Protocol,
  only: string[] = [],
) {
  const h = new URL(c.endpoint).hostname;
  if (h === "openrouter.ai" || h.endsWith(".openrouter.ai")) {
    check(
      protocol === "openai_chat" &&
        only.length &&
        only.every((x) => /^[\w-]{1,64}$/.test(x)) &&
        !/(:free|:online|:nitro|:floor|auto|router)/i.test(c.model),
      "请固定网关模型和下游",
    );
    return { only, allow_fallbacks: false, require_parameters: true };
  }
  check(!only.length, "未知下游控制机制");
}
export type WireOptions = {
  preset?: string;
  effort?: string;
  summary?: (value: string) => void;
  reported?: (model: string) => void;
};
export function encode(
  c: Connection,
  protocol: Protocol,
  prompt: string,
  key?: string,
  only?: string[],
  options: WireOptions = {},
) {
  const provider = gateway(c, protocol, only);
  const headers: Record<string, string> = {};
  if (key) {
    if (protocol === "gemini_generate_content") headers["x-goog-api-key"] = key;
    else if (protocol === "anthropic_messages") headers["x-api-key"] = key;
    else headers.Authorization = "Bearer " + key;
  }
  const model = c.model,
    messages = [{ role: "user", content: prompt }],
    max_tokens = c.maxTokens;
  let body: object,
    path = "";
  switch (protocol) {
    case "openai_chat":
      body = {
        model,
        messages,
        max_tokens,
        provider,
        response_format: { type: "json_object" },
        stream: false,
      };
      break;
    case "openai_responses":
      body = {
        model,
        input: prompt,
        max_output_tokens: max_tokens,
        store: false,
        tools: [],
        text: { format: { type: "json_object" } },
      };
      break;
    case "anthropic_messages":
      headers["anthropic-version"] = "2023-06-01";
      body = { model, messages, max_tokens };
      break;
    case "gemini_generate_content":
      check(/^[\w.-]+$/.test(model) && !model.startsWith("."), "非法模型");
      path = "/" + model + ":generateContent";
      body = {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: "application/json",
          maxOutputTokens: max_tokens,
        },
      };
      break;
    case "ollama_native":
      body = {
        model,
        messages,
        stream: false,
        format: "json",
        options: { num_predict: max_tokens },
      };
  }
  const e = options.effort,
    preset = options.preset;
  const budgets: Record<string, number> = {
    low: 2048,
    medium: 8192,
    high: 16384,
    max: 32768,
  };
  let output = max_tokens;
  if (e && e !== "default") {
    const enabled = e !== "off" && e !== "none";
    switch (protocol) {
      case "openai_chat":
        if (preset === "dashscope" || preset === "siliconflow")
          Object.assign(body, { enable_thinking: enabled });
        else if (["ark", "glm", "moonshot", "deepseek"].includes(preset ?? ""))
          Object.assign(body, {
            thinking: { type: enabled ? "enabled" : "disabled" },
            ...(enabled && preset === "deepseek"
              ? { reasoning_effort: e }
              : {}),
          });
        else if (e !== "off") {
          const { max_tokens: _, ...rest } = body as { max_tokens: number };
          body = {
            ...rest,
            max_completion_tokens: output,
            reasoning_effort: e,
          };
        }
        break;
      case "openai_responses":
        if (e !== "off")
          Object.assign(body, {
            reasoning: {
              effort: e,
              ...(enabled && options.summary ? { summary: "auto" } : {}),
            },
          });
        break;
      case "ollama_native":
        Object.assign(body, { think: /^gpt-oss/.test(model) ? e : enabled });
        break;
      case "anthropic_messages":
        if (enabled) {
          check(budgets[e], "不支持此思考预算");
          output += budgets[e];
          Object.assign(body, {
            max_tokens: output,
            thinking: { type: "enabled", budget_tokens: budgets[e] },
          });
        } else Object.assign(body, { thinking: { type: "disabled" } });
        break;
      case "gemini_generate_content": {
        const thinkingConfig = model.startsWith("gemini-3")
          ? { thinkingLevel: e.toUpperCase() }
          : { thinkingBudget: enabled ? budgets[e] : 0 };
        Object.assign((body as { generationConfig: object }).generationConfig, {
          thinkingConfig,
        });
        break;
      }
    }
  }
  return { headers, path, body: JSON.stringify(body), output };
}
const one = <T extends z.ZodType>(v: T) => z.tuple([v]);
const text = z.string().min(1);
export function decode(
  bytes: Buffer,
  p: Protocol,
  key?: string,
  options: WireOptions = {},
) {
  const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  check(!key || !raw.includes(key), "响应包含凭据");
  const data = JSON.parse(raw, (k, v) => {
    check(
      !/^(?:tools?|tool_calls?|function_?call|refusal|error|tool_use|executableCode|codeExecutionResult)$/i.test(
        k,
      ) ||
        v == null ||
        (Array.isArray(v) && !v.length),
      "禁止工具输出",
    );
    return v;
  });
  check(!key || !JSON.stringify(data).includes(key), "响应包含凭据");
  const summaries: string[] = [];
  const take = (v: unknown) => {
    if (typeof v === "string" && v.trim())
      summaries.push(v.trim().slice(0, 6000));
  };
  if (p === "openai_chat")
    take(
      data.choices?.[0]?.message?.reasoning_content ??
        data.choices?.[0]?.message?.reasoning_summary,
    );
  if (p === "openai_responses" && Array.isArray(data.output))
    for (const row of data.output)
      if (row.type === "reasoning" && Array.isArray(row.summary))
        for (const part of row.summary) take(part.text);
  if (p === "anthropic_messages" && Array.isArray(data.content))
    data.content = data.content.filter(
      (part: { type: string; thinking?: string }) => {
        if (part.type === "thinking") take(part.thinking);
        return !["thinking", "redacted_thinking"].includes(part.type);
      },
    );
  const content = data.candidates?.[0]?.content;
  if (p === "gemini_generate_content" && Array.isArray(content?.parts))
    content.parts = content.parts.filter(
      (part: { thought?: boolean; text?: string }) => {
        if (part.thought === true) take(part.text);
        return part.thought !== true;
      },
    );
  if (p === "ollama_native") take(data.message?.thinking);
  let value: string;
  switch (p) {
    case "openai_chat":
      value = z
        .object({
          choices: one(
            z.object({
              finish_reason: z.literal("stop"),
              message: z.object({ content: text }),
            }),
          ),
        })
        .parse(data).choices[0].message.content;
      break;
    case "openai_responses": {
      const r = z
        .object({
          status: z.literal("completed"),
          output: z.array(
            z.discriminatedUnion("type", [
              z.object({ type: z.literal("reasoning") }),
              z.object({
                type: z.literal("message"),
                content: one(
                  z.object({ type: z.literal("output_text"), text }),
                ),
              }),
            ]),
          ),
        })
        .parse(data);
      const messages = r.output.filter((m) => m.type === "message");
      check(messages.length === 1);
      value = messages[0].content[0].text;
      break;
    }
    case "anthropic_messages":
      value = z
        .object({
          stop_reason: z.literal("end_turn"),
          content: one(z.object({ type: z.literal("text"), text })),
        })
        .parse(data).content[0].text;
      break;
    case "gemini_generate_content":
      value = z
        .object({
          candidates: one(
            z.object({
              finishReason: z.literal("STOP"),
              content: z.object({ parts: one(z.object({ text })) }),
            }),
          ),
        })
        .parse(data).candidates[0].content.parts[0].text;
      break;
    case "ollama_native":
      value = z
        .object({
          done: z.literal(true),
          done_reason: z.literal("stop"),
          message: z.object({ content: text }),
        })
        .parse(data).message.content;
  }
  const result: unknown = JSON.parse(value);
  check(!key || !JSON.stringify(result).includes(key));
  if (summaries.length) options.summary?.(summaries.join("\n").slice(0, 6000));
  const used = data.model ?? data.modelVersion;
  if (typeof used === "string") options.reported?.(used);
  return result;
}

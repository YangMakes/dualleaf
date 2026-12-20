// Browser fixtures go through the real API adapter. The server bundle never imports tests.
import http from "node:http";
import assert from "node:assert/strict";
import type { Settings } from "../apps/server/src/direct";
import type { RunSnapshot } from "@paper/shared";
import { AgentCatalog } from "../apps/server/src/catalog";
function respond(prompt: string) {
  const data = prompt.split("\nJSON schema: ")[0].split("\n").at(-1)!;
  if (!data.startsWith("{")) return { ok: true };
  const payload = JSON.parse(data);
  if (prompt.includes("Split this review"))
    return {
      comments: payload.text
        .split("?")
        .filter((t: string) => t.trim())
        .map((body: string) => ({ body, blockId: payload.blockId })),
    };
  if (payload.role === "translator") {
    const s = payload as RunSnapshot;
    return {
      proposals: s.blocks.flatMap((b) =>
        b.nodes.flatMap((n, span) =>
          n.kind === "text" && n.raw.trim()
            ? [
                {
                  blockId: b.blockId,
                  operation: "replace_text_span",
                  span,
                  text: "Research Background",
                },
              ]
            : [],
        ),
      ),
    };
  }
  const refs = payload.refs ?? payload.blocks;
  if (!refs) return { ok: true };
  const answer = payload.refs ? { answer: "Loopback test" } : {};
  if (prompt.includes("You are the reviewer"))
    return {
      ...answer,
      comments: refs.map(({ blockId }: { blockId: string }) => ({
        blockId,
        body: "核对实验依据",
      })),
    };
  return {
    ...answer,
    proposals: refs.map((b: RunSnapshot["blocks"][number]) => {
      const span = b.nodes.findIndex((n) => n.kind === "text" && n.raw.trim());
      const raw = b.nodes[span].raw;
      return {
        operation: "replace_text_span",
        blockId: b.blockId,
        span,
        text: (b.lang === "zh" ? "本研究中，" : "In this study, ") + raw,
      };
    }),
  };
}
export async function loopback(settings: Settings) {
  const api = http.createServer((req, res) => {
    if (req.method === "GET")
      return res.end(JSON.stringify({ data: [{ id: "test-model" }] }));
    let body = "";
    req.on("data", (b) => (body += b));
    req.on("end", () => {
      const content = JSON.stringify(
        respond(JSON.parse(body).messages[0].content),
      );

      res.end(
        JSON.stringify({
          choices: [{ message: { content }, finish_reason: "stop" }],
        }),
      );
    });
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", r));
  api.unref();
  const addr = api.address();
  assert(addr && typeof addr !== "string");
  const catalog = new AgentCatalog(settings);
  const id = await catalog.register({
    family: "api",
    preset: "custom",
    protocol: "openai_chat",
    only: [],
    confirm: true,
    config: {
      mode: "local_endpoint",
      endpoint: "http://127.0.0.1:" + addr.port + "/v1/chat/completions",
      model: "test-model",
      timeoutMs: 5000,
      maxTokens: 1200,
      maxBytes: 64000,
      maxCost: 0,
      pricePerMillion: 0,
    },
  });
  assert((await catalog.probe(id)).ready);
  const role = { agent: id, surface: "chat" };
  catalog.saveUI({
    view: "chat",
    transport: {},
    choices: { writer: role, reviewer: role },
  });
  return api;
}

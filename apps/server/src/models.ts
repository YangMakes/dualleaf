import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import https from "node:https";
import { stripVTControlCharacters } from "node:util";
import {
  modelId,
  modelChoice,
  effortLabels,
  services,
  type AgentModelOption as Model,
  type ModelCatalog,
  type ModelChoice,
  type Protocol,
  type Connection,
} from "@paper/shared";
import { execute } from "./process";
import { installed } from "./local";
import { destination } from "./direct";
import { check } from "./security";

const ranges: Record<string, string> = {
  codex: "gpt-6.3-astra gpt-6-astra gpt-5.4 gpt-5.4-mini gpt-5.3-codex",
  claude:
    "sonnet opus haiku claude-sonnet-4-6 claude-opus-4-6 claude-haiku-4-5",
  agy: "gemini-4-neon gemini-4-carbon gemini-helium gemini-4-hydrogen claude-opus-5-5 claude-sonnet-5-5",
  opencode: "opencode/big-pickle opencode/deepseek-v4.1-flash-free",
  gemini:
    "auto gemini-3.5-flash gemini-3-pro-preview gemini-2.5-flash gemini-2.5-pro",
  qwen: "qwen3-coder-plus qwen3-coder-flash",
  kimi: "kimi-k2.5 kimi-k2-thinking",
};
const presets: Record<string, string> = {
  deepseek: "deepseek-chat deepseek-reasoner deepseek-v4-flash deepseek-v4-pro",
  dashscope:
    "qwen3-max qwen-plus qwq-plus qwen-flash qwen3.5-plus qwen3-coder-plus",
  moonshot:
    "kimi-k2.5 kimi-k2-thinking kimi-k2-0905-preview moonshot-v1-8k moonshot-v1-32k moonshot-v1-128k",
  glm: "glm-5 glm-4.7 glm-4.6 glm-4.5 glm-4.5-air glm-4-flash",
  ark: "doubao-seed-1-6-250615 doubao-seed-1-6-flash-250615 doubao-seed-1-8-251228 doubao-1-5-pro-32k-250115",
  minimax: "MiniMax-M2.7 MiniMax-M2.5 MiniMax-M2.1 MiniMax-M2 MiniMax-Text-01",
  siliconflow:
    "deepseek-ai/DeepSeek-R1 deepseek-ai/DeepSeek-V3 Qwen/Qwen3-32B Qwen/Qwen3-8B",
  openai:
    "gpt-5.4 gpt-5.4-mini gpt-5.4-nano gpt-5.2 gpt-5-mini gpt-5 o3 o3-mini o4-mini gpt-4.1 gpt-4.1-mini gpt-4o",
  anthropic:
    "claude-opus-4-6 claude-sonnet-4-6 claude-haiku-4-5 claude-opus-4-5 claude-sonnet-4-5",
  gemini:
    "gemini-3.5-flash gemini-3.1-pro-preview gemini-3-flash-preview gemini-3-pro-preview gemini-2.5-pro gemini-2.5-flash gemini-2.5-flash-lite",
  openrouter:
    "openai/gpt-5.4 anthropic/claude-sonnet-4.6 google/gemini-2.5-pro deepseek/deepseek-r1",
  ollama: "qwen3:8b qwen3:14b deepseek-r1:8b gpt-oss:20b llama3.2",
  lmstudio: "qwen/qwen3-8b openai/gpt-oss-20b meta-llama/llama-3.1-8b-instruct",
};
const levels = "low medium high",
  extended = levels + " xhigh",
  toggle = "off on";
export function supported(key: string, id: string) {
  switch (key) {
    case "codex":
      return /^gpt-6\.3-astra$/.test(id)
        ? extended + " max ultra persistent"
        : /^gpt-6/.test(id)
          ? extended + " max ultra"
          : /^gpt-5/.test(id)
            ? extended
            : "";
    case "agy":
      return /neon|helium|hydrogen/.test(id)
        ? extended
        : /carbon|claude/.test(id)
          ? levels
          : "";
    case "claude":
      return /haiku/.test(id)
        ? ""
        : /opus|sonnet/.test(id)
          ? extended + " max"
          : "";
    case "opencode":
      return id === "opencode/deepseek-v4.1-flash-free"
        ? "default low high max"
        : "";
    case "api:anthropic":
      return /^claude-(haiku-4-5|sonnet-4|opus-4)/.test(id)
        ? "off " + levels + " max"
        : "";
    case "api:gemini":
      return /^gemini-3.*flash/.test(id)
        ? "minimal " + levels
        : /^gemini-3\.1-pro/.test(id)
          ? levels
          : /^gemini-3-pro/.test(id)
            ? "low high"
            : /^gemini-2.5-pro/.test(id)
              ? levels
              : /^gemini-2.5-flash/.test(id)
                ? "off " + levels
                : "";
    case "api:openai":
      return /^gpt-5\.[24]/.test(id)
        ? "none " + extended
        : /^gpt-5/.test(id)
          ? "minimal " + levels
          : /^o[34]/.test(id)
            ? levels
            : "";
    case "api:glm":
      return /^glm-(5|4\.[567])/.test(id) ? toggle : "";
    case "api:moonshot":
      return id === "kimi-k2.5" ? toggle : "";
    case "api:ark":
      return /^doubao-seed/.test(id) ? toggle : "";
    case "api:deepseek":
      return /^deepseek-v4/.test(id) ? "off high max" : "";
    case "api:dashscope":
      return /^qwen(3-max|3\.5-plus|-plus|-flash)/.test(id) ? toggle : "";
    case "api:siliconflow":
      return /^Qwen\/Qwen3-/.test(id) ? toggle : "";
    case "api:ollama":
      return /^qwen3:/.test(id) ? toggle : /^gpt-oss:/.test(id) ? levels : "";
    default:
      return "";
  }
}
function option(
  key: string,
  id: string,
  values = supported(key, id),
  preferred?: string,
): Model {
  const efforts = [
    ...new Set(
      values
        .split(" ")
        .filter((v) => modelChoice.shape.reasoningEffort.safeParse(v).success),
    ),
  ].map((value) => ({ value, label: effortLabels[value] }));
  return {
    id,
    label: id,
    efforts,
    defaultEffort: [
      preferred,
      "default",
      "medium",
      "off",
      "high",
      efforts[0]?.value,
    ].find((v) => v && efforts.some((e) => e.value === v)),
  };
}
export function parseOrca(raw: string) {
  const data = JSON.parse(raw),
    result: ModelCatalog = Object.create(null);
  if (!data.ok || !Array.isArray(data.result)) return result;
  for (const entry of data.result) {
    const key = entry?.agent === "antigravity" ? "agy" : entry?.agent;
    if (!Object.hasOwn(ranges, key) && key !== "dsh") continue;
    const rows = new Map<string, Model>();
    for (const m of Array.isArray(entry.models)
      ? entry.models.slice(0, 1500)
      : []) {
      if (
        !modelId.safeParse(m?.id).success &&
        !(key === "dsh" && /^\["[\w-]+","[\w.-]+"\]$/.test(m?.id))
      )
        continue;
      const values = ["gemini", "kimi", "qwen"].includes(key)
        ? ""
        : Array.isArray(m.efforts)
          ? m.efforts.map((e: { value?: string }) => e?.value).join(" ")
          : "";
      const row = option(key, m.id, values, m.defaultEffort);
      if (typeof m.label === "string") row.label = m.label.slice(0, 128);
      row.isDefault = m.isDefault === true;
      rows.set(row.id, row);
    }
    if (rows.size) result[key] = [...rows.values()];
  }
  return result;
}
export function codexDefaults(home: string) {
  const config: Record<string, string> = {};
  try {
    const file = path.join(home, ".codex/config.toml");
    if (
      fs.realpathSync.native(file) !== file ||
      !fs.lstatSync(file).isFile() ||
      fs.statSync(file).size > 1048576
    )
      return config;
    // Only extract top-level model fields. Never parse profiles or pass configuration to the UI.
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      if (/^\s*\[/.test(line)) break;
      const m =
        /^\s*(model|model_reasoning_effort)\s*=\s*["']([a-zA-Z0-9._-]+)["']\s*(?:#.*)?$/.exec(
          line,
        );
      if (m && modelId.safeParse(m[2]).success) config[m[1]] = m[2];
    }
  } catch {}
  return config;
}
function defaults(rows: Model[], id?: string) {
  const selected =
    rows.find((m) => m.id === id) ?? rows.find((m) => m.isDefault) ?? rows[0];
  return rows.map((m) => ({ ...m, isDefault: m === selected }));
}
export function apiKey(preset: string, protocol: Protocol) {
  return (
    "api:" +
    (preset !== "custom"
      ? preset
      : {
          openai_chat: "openai",
          openai_responses: "openai",
          anthropic_messages: "anthropic",
          gemini_generate_content: "gemini",
          ollama_native: "ollama",
        }[protocol])
  );
}
export function modelList(key: string, ids: string[], first?: string) {
  return defaults(
    [...new Set([...(first ? [first] : []), ...ids])]
      .filter((x) => modelId.safeParse(x).success)
      .map((id) => option(key, id)),
    first,
  );
}
async function probe(name: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "paper-models-"));
  try {
    let bin: string | undefined, args: string[];
    if (name === "orca") {
      const candidates =
        process.platform === "darwin"
          ? [
              "/Applications/Orca.app/Contents/Resources/bin/orca",
              path.join(
                os.homedir(),
                "Applications/Orca.app/Contents/Resources/bin/orca",
              ),
            ]
          : process.platform === "win32"
            ? [
                path.join(
                  process.env.LOCALAPPDATA ?? os.homedir(),
                  "Programs/Orca/resources/bin/orca.exe",
                ),
                "C:\\Program Files\\Orca\\resources\\bin\\orca.exe",
              ]
            : ["/usr/bin/orca-ide", "/usr/local/bin/orca-ide"];
      bin = candidates.find(
        (p) =>
          fs.existsSync(p) &&
          fs.statSync(p).isFile() &&
          !(fs.statSync(p).mode & 2),
      );
      args = ["agent", "models", "--json"];
    } else {
      const c = installed(name);
      if (!c) return "";
      bin = c.bin;
      args = [...c.args, name === "gemini" ? "--list-models" : "models"];
    }
    if (!bin) return "";
    const r = await execute(bin, args, dir, { timeout: 5000, limit: 3000000 });
    return r.code === 0 ? stripVTControlCharacters(r.out) : "";
  } catch {
    return "";
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
export class ModelDiscoveryService {
  private loopCache = new Map<
    string,
    { until: number; data: Promise<string[]> }
  >();
  local(
    identity: string,
    config: Connection,
    port: number,
    protocol: Protocol,
    refresh = false,
  ) {
    const old = this.loopCache.get(identity);
    if (!refresh && old && old.until > Date.now()) return old.data;
    const data = loopbackModels(config, port, protocol).catch(() => []);
    if (this.loopCache.size >= 64) this.loopCache.clear();
    this.loopCache.set(identity, { until: Date.now() + 600000, data });
    return data;
  }
  private cache?: { until: number; data: Promise<ModelCatalog> };
  constructor(
    private home = os.homedir(),
    private read = probe,
  ) {}
  list(refresh = false) {
    if (!this.cache || this.cache.until < Date.now() || refresh)
      this.cache = { until: Date.now() + 600000, data: this.load() };
    return this.cache.data;
  }
  private async load() {
    let data: ModelCatalog = Object.create(null);
    try {
      data = parseOrca(await this.read("orca"));
    } catch {}
    const hasOrcaCodex = !!data.codex;
    await Promise.all(
      ["opencode", "gemini"].map(async (key) => {
        if (data[key]) return;
        try {
          const lines = (await this.read(key)).split(/\r?\n/);
          const ids = lines.flatMap(
            (line) =>
              line.match(
                key === "opencode"
                  ? /^([\w.-]+\/[\w.:-]+)\s*$/
                  : /^(gemini-[\w.-]+|auto)\s*(?:\(|$)/,
              )?.[1] ?? [],
          );
          if (ids.length) data[key] = modelList(key, ids);
        } catch {}
      }),
    );
    for (const [key, names] of Object.entries(ranges)) {
      if (!data[key]?.length) data[key] = modelList(key, names.split(" "));
      data[key] = defaults(data[key]);
    }
    const cfg = hasOrcaCodex ? {} : codexDefaults(this.home);
    const id = process.env.PAPER_CODEX_MODEL ?? cfg.model;
    if (
      id &&
      modelId.safeParse(id).success &&
      !data.codex.some((m) => m.id === id)
    )
      data.codex.unshift(option("codex", id));
    data.codex = defaults(data.codex, id);
    const def = data.codex.find((m) => m.isDefault)!;
    if (
      cfg.model === def.id &&
      def.efforts.some((e) => e.value === cfg.model_reasoning_effort)
    )
      def.defaultEffort = cfg.model_reasoning_effort;
    for (const service of services)
      data["api:" + service.id] = modelList(
        "api:" + service.id,
        presets[service.id].split(" "),
      );
    return data;
  }
}
export async function loopbackModels(
  config: Connection,
  port: number,
  protocol: Protocol,
) {
  check(
    config.mode === "local_endpoint" &&
      ["ollama_native", "openai_chat", "openai_responses"].includes(protocol),
  );
  const { u, address } = await destination(config, port, undefined, protocol);
  const pathname = u.pathname.replace(
    /(chat\/completions|responses|api\/chat)$/,
    protocol === "ollama_native" ? "api/tags" : "models",
  );
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    const req = (u.protocol === "https:" ? https : http).get(
      {
        hostname: address,
        port: u.port,
        path: pathname,
        agent: false,
        signal: AbortSignal.timeout(3000),
      },
      (res) => {
        const data: Buffer[] = [];
        let size = 0;
        res.on("error", reject);
        if (res.statusCode !== 200) {
          res.destroy();
          reject(Error());
          return;
        }
        res.on("data", (b: Buffer) => {
          if ((size += b.length) > 1000000) res.destroy(Error());
          else data.push(b);
        });
        res.on("end", () => resolve(Buffer.concat(data)));
      },
    );
    req.on("error", reject);
  });
  const json = JSON.parse(bytes.toString());
  return (json.data ?? json.models)
    .slice(0, 1500)
    .map((v: { id?: string; name?: string }) => v.id ?? v.name) as string[];
}
export function validateChoice(
  key: string,
  models: Model[],
  choice: ModelChoice,
) {
  const parsed = modelChoice.parse(choice);
  check(
    key !== "zcode" &&
      !key.startsWith("acp-") &&
      (Object.hasOwn(ranges, key) || key.startsWith("api:")),
    "此入口仅支持默认模型",
  );
  if (key === "opencode")
    check(/^[\w.-]+\/[\w./:-]+$/.test(parsed.modelId), "请指定 provider/model");
  if (key === "api:gemini")
    check(/^[\w.-]+$/.test(parsed.modelId), "请使用有效的 Gemini 模型名");
  const info =
    models.find((m) => m.id === parsed.modelId) ?? option(key, parsed.modelId);
  check(
    !parsed.reasoningEffort ||
      info.efforts.some((e) => e.value === parsed.reasoningEffort),
    "当前模型不支持该思考档位",
  );
  return parsed;
}

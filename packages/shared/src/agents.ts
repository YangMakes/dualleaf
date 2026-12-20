import { z } from "zod";
export const agentId = z.string().regex(/^[a-z][a-z0-9_-]{0,79}$/);
export const roles = ["analyst", "writer", "reviewer", "translator"] as const;
export type AgentRole = (typeof roles)[number];
export const protocols = [
  "openai_chat",
  "openai_responses",
  "anthropic_messages",
  "gemini_generate_content",
  "ollama_native",
] as const;
export type Protocol = (typeof protocols)[number];
export type AgentDefinition = {
  id: string;
  name: string;
  protocol: Protocol | "acp" | "cli";
  endpoint?: string;
  binary?: string;
  args?: string[];
};
export type ProviderConnection = {
  id: string;
  definitionId: string;
  address: string;
  credentialRef?: string;
};
export type ModelProfile = {
  id: string;
  model: string;
  budget: number;
  output: "json";
  destination:
    "local_verified" | "remote_declared" | "gateway_restricted" | "unknown";
  downstream?: string[];
};
export type VerifiedCapabilities = {
  identity: string;
  version: string;
  level: "L1" | "L2" | "L3";
  protocol: boolean;
  isolated: boolean;
  authenticated: boolean;
  ready: boolean;
  reason: string;
};
export type RoleBinding = { connectionId: string; profileId: string };
export type Bindings = Record<AgentRole, RoleBinding>;
export const services: AgentDefinition[] = [
  ["deepseek", "DeepSeek", "https://api.deepseek.com/v1/chat/completions"],
  [
    "dashscope",
    "通义千问 · DashScope",
    "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
  ],
  [
    "moonshot",
    "Kimi · Moonshot",
    "https://api.moonshot.cn/v1/chat/completions",
  ],
  ["glm", "智谱 GLM", "https://open.bigmodel.cn/api/paas/v4/chat/completions"],
  [
    "ark",
    "火山方舟 · 豆包",
    "https://ark.cn-beijing.volces.com/api/v3/chat/completions",
  ],
  ["minimax", "MiniMax", "https://api.minimaxi.com/v1/chat/completions"],
  [
    "siliconflow",
    "SiliconFlow",
    "https://api.siliconflow.cn/v1/chat/completions",
  ],
  [
    "openai",
    "OpenAI",
    "https://api.openai.com/v1/responses",
    "openai_responses",
  ],
  [
    "anthropic",
    "Anthropic",
    "https://api.anthropic.com/v1/messages",
    "anthropic_messages",
  ],
  [
    "gemini",
    "Gemini",
    "https://generativelanguage.googleapis.com/v1beta/models",
    "gemini_generate_content",
  ],
  ["openrouter", "OpenRouter", "https://openrouter.ai/api/v1/chat/completions"],
  ["ollama", "Ollama", "http://127.0.0.1:11434/api/chat", "ollama_native"],
  ["lmstudio", "LM Studio", "http://127.0.0.1:1234/v1/chat/completions"],
].map(([id, name, endpoint, p]) => ({
  id,
  name,
  endpoint,
  protocol: (p || "openai_chat") as Protocol,
}));
export function nativeAgent(id: string) {
  return executables.some((e) => e.id === id && e.protocol === "cli");
}
export const executables: AgentDefinition[] = [
  ...[
    "Codex CLI",
    "Claude Code",
    "Gemini CLI",
    "Qwen Code",
    "Kimi CLI",
    "ZCode",
    "OpenCode CLI",
    "AGY CLI",
  ].map((name) => ({
    name,
    id: name.split(" ")[0].toLowerCase(),
    binary: name.split(" ")[0].toLowerCase(),
    protocol: "cli" as const,
  })),
  {
    id: "acp-opencode",
    name: "OpenCode",
    binary: "opencode",
    protocol: "acp",
    args: ["acp"],
  },
  {
    id: "acp-agy",
    name: "AGY",
    binary: "agy",
    protocol: "acp",
    args: ["acp", "--stdio", "--process-per-session"],
  },
];
const line = z.string().trim().min(1).max(1500);
export const fact = z.strictObject({
  subject: line,
  dataset: line,
  split: line,
  metric: line,
  value: z.number(),
  unit: line,
  aggregation: line,
});
export type ClaimSupport = z.infer<typeof fact> & { evidenceId: string };
export const blueprint = z.strictObject({
  question: line,
  method: line,
  outline: z.array(line).min(1).max(20),
  candidates: z
    .array(z.strictObject({ fragmentId: line, explanation: line, claim: line }))
    .min(1)
    .max(50),
});
export type CodebaseBlueprint = z.infer<typeof blueprint>;
export type Fragment = {
  id: string;
  relative: string;
  start: number;
  end: number;
  cell?: number;
  hash: string;
  fragmentHash: string;
  text: string;
  category: string;
};
export type EvidenceKind =
  | "implementation"
  | "configuration"
  | "execution"
  | "measurement"
  | "aggregate"
  | "literature"
  | "human_assertion";
export type VerifiedEvidence = Fragment & {
  kind: EvidenceKind;
  claim: string;
  explanation: string;
  confirmed: boolean;
  fact?: z.infer<typeof fact>;
};
export const block = z.strictObject({
  kind: z.enum([
    "section",
    "subsection",
    "paragraph",
    "equation",
    "table",
    "figure",
    "citation",
    "cross-reference",
  ]),
  en: line,
  zh: line,
  shared: z.string().max(1000),
  rows: z.array(z.array(line).max(8)).max(30),
  evidenceIds: z.array(line).max(25),
});
export const draft = z.strictObject({ blocks: z.array(block).min(2).max(40) });
export type DraftBlock = z.infer<typeof block>;
export const chapters = [
  "Method",
  "Experiments",
  "Results",
  "Related Work",
  "Introduction",
  "Conclusion",
  "Abstract",
  "Title",
] as const;
export const operations = [
  "blueprint",
  "chapter",
  "audit",
  "decompose_reviews",
  "draft_response",
  "verify_response",
] as const;
export type Operation = (typeof operations)[number];
export type DisclosureManifest = {
  reasoningEffort?: string;
  project: string;
  document?: string;
  task: string;
  role: AgentRole;
  connection: string;
  model: string;
  destination: string;
  identity: string;
  digest: string;
  categories: string[];
  policy: string;
};
export type Audit = {
  manifest: DisclosureManifest;
  thread?: string;
  runId: string;
  created: string;
};
export type ManuscriptPlan = {
  chapter: string;
  blocks: DraftBlock[];
  risks: string[];
  anchor: string;
  dependency: string;
  parents: string[];
  physical: Record<string, string>;
  decision: "pending" | "accepted" | "rejected";
  audit: Audit;
};
export type Research = {
  reading?: "repository" | "smart" | "broker";
  blueprint?: CodebaseBlueprint;
  evidence: VerifiedEvidence[];
  confirmed: boolean;
  plans: ManuscriptPlan[];
  runs: Audit[];
  reviews: { task: string; answer: string; target?: string; version: string }[];
};
export type Preview = {
  remembered?: boolean;
  canRemember?: boolean;
  directory?: string;
  manifest: DisclosureManifest;
  ticket: string;
  content: string;
};

export interface ReasoningEffortOption {
  value: string;
  label: string;
  description?: string;
}
export interface AgentModelOption {
  id: string;
  label: string;
  description?: string;
  isDefault?: boolean;
  efforts: ReasoningEffortOption[];
  defaultEffort?: string;
}
export type ModelCatalog = Record<string, AgentModelOption[]>;
export const modelId = z
  .string()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/+\[\]-]{0,159}$/)
  .refine((x) => !x.includes("..") && !x.includes("://"));
export const modelChoice = z.strictObject({
  modelId,
  reasoningEffort: z
    .enum([
      "default",
      "off",
      "on",
      "thinking",
      "minimal",
      "none",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
      "ultra",
      "persistent",
    ])
    .optional(),
});
export type ModelChoice = z.infer<typeof modelChoice>;
export const roleChoice = z.strictObject({
  agent: agentId,
  surface: z.enum(["chat", "terminal"]),
  selection: modelChoice.optional(),
});
export type RoleChoice = z.infer<typeof roleChoice>;
export const effortLabels: Record<string, string> = {
  default: "默认",
  off: "关闭",
  none: "关闭",
  on: "开启",
  thinking: "思考",
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "超高",
  max: "极限",
  ultra: "超强",
  persistent: "持续",
};

// Preserve the entire user message. A pasted absolute path can additionally
// set the process cwd, including paths adjacent to Chinese prose.
export function pastedDirectory(input: string) {
  const quoted = input.match(
    /["'“‘`]((?:~?\/|[a-z]:[\\/])[^"'”’`\n]+)["'”’`]/i,
  );
  if (quoted) return quoted[1];
  return input.match(
    /(?:^|[^A-Za-z0-9_:/.])((?:\/(?:Users|Volumes|home|var|private|tmp|opt|mnt|data|workspace)\/|~\/|[a-z]:[\\/])[^\s，。；、！？“”‘’"'<>|`]+)(?=$|[\s，。；、！？“”‘’"'<>|`])/i,
  )?.[1];
}

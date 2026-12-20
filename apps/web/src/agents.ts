import type { Directory, ProviderInfo, AgentUI } from "@paper/shared";
export const names: Record<string, string> = {
  codex: "Codex",
  claude: "Claude Code",
  agy: "AGY",
  opencode: "OpenCode",
  gemini: "Gemini CLI",
  zcode: "ZCode",
  qwen: "Qwen Code",
  kimi: "Kimi CLI",
  api: "直连翻译",
};
export const preferences = (d?: Directory): AgentUI =>
  d?.ui ?? { view: "chat", transport: {} };
export const local = (i: ProviderInfo) =>
  i.protocol === "cli" ||
  i.protocol === "acp" ||
  !!i.path ||
  (Object.hasOwn(names, i.name) && i.name !== "api");
export function family(i: ProviderInfo) {
  const key = i.name.replace(/^acp-/, "");
  if (Object.hasOwn(names, key)) return key;
  if (local(i) && i.label) return i.label.toLowerCase().replace(/ cli$/, "");
  return i.name;
}
export function roleName(i?: ProviderInfo) {
  if (!i) return "选择 Agent";
  const key = family(i);
  return Object.hasOwn(names, key) ? names[key] : (i.label ?? key);
}
export function status(i: ProviderInfo) {
  if (/需登录|未认证|请先登录/.test(i.status)) return "需登录";
  return i.ready
    ? "可用"
    : local(i)
      ? i.path
        ? "待验证"
        : "未安装"
      : "待验证";
}
export function unified(d?: Directory) {
  const groups = new Map<string, ProviderInfo[]>();
  for (const row of d?.items ?? []) {
    if (row.name === "mock") continue;
    const key = family(row);
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }
  const order = Object.keys(names);
  return [...groups]
    .map(([key, items]) => {
      const transport = preferences(d).transport[key] ?? "auto";
      const options =
        transport === "auto"
          ? items
          : items.filter((x) => x.protocol === transport);
      const score = (i: ProviderInfo) =>
        Number(i.ready) * 100 +
        Number(!i.name.startsWith("agent-")) * 10 +
        Number(i.protocol === "cli") * 3 +
        Number(!!i.path);
      const row = options.sort((a, b) => score(b) - score(a))[0] ?? items[0];
      return { key, row, items };
    })
    .sort(
      (a, b) =>
        (order.includes(a.key) ? order.indexOf(a.key) : 100) -
        (order.includes(b.key) ? order.indexOf(b.key) : 100),
    );
}
export function current(d: Directory | undefined, id: string) {
  const rows = unified(d);
  return rows.find((g) => g.key === id || g.items.some((x) => x.name === id))
    ?.row;
}

import type { AgentRole, ModelChoice, ModelCatalog } from "@paper/shared";
export function preferred(
  d: Directory | undefined,
  role: AgentRole,
  bound: string,
) {
  const saved = d?.ui?.choices?.[role]?.agent;
  for (const id of [saved, bound, "codex", "agy", "opencode", "zcode"]) {
    const row = id && current(d, id);
    if (row && row.ready && status(row) !== "需登录" && row.name !== "api")
      return row;
  }
  const rows = unified(d)
    .map((g) => g.row)
    .filter((i) => i.ready && status(i) !== "需登录" && i.name !== "api");
  return rows.find(local) ?? rows[0];
}
// A missing translator may borrow the writer's model, never its session or consent.
export function translatorRoute(
  d: Directory | undefined,
  translator: string,
  writer: string,
) {
  if (translator !== "unbound" && translator !== "mock") return translator;
  if (writer !== "unbound" && writer !== "mock") return writer;
  return (
    preferred(d, "writer", "")?.name ??
    d?.items.find((x) => x.name === "api" && x.ready)?.name ??
    "unbound"
  );
}
export function selectedModel(
  d: Directory | undefined,
  catalog: ModelCatalog,
  role: AgentRole,
  agent: string,
): ModelChoice | undefined {
  const saved =
      d?.ui?.choices?.[role] ??
      (role === "translator" ? d?.ui?.choices?.writer : undefined),
    choice = saved?.agent === agent ? saved.selection : undefined;
  const rows = catalog[agent] ?? [];
  const row = choice
    ? rows.find((m) => m.id === choice.modelId)
    : (rows.find((m) => m.isDefault) ?? rows[0]);
  if (!row) return choice;
  const value = choice?.reasoningEffort;
  return {
    modelId: row.id,
    reasoningEffort: (value && row.efforts.some((x) => x.value === value)
      ? value
      : row.defaultEffort) as ModelChoice["reasoningEffort"],
  };
}

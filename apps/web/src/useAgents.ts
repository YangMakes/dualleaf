import { useState, useRef, useEffect } from "react";
import {
  roles,
  type AgentUI,
  type AgentRole,
  type ModelCatalog,
  type Directory,
  type State,
} from "@paper/shared";
import {
  preferences,
  preferred,
  translatorRoute,
  selectedModel,
} from "./agents";
import { api } from "./api";

export function useAgents(bindings?: State["bindings"]) {
  const [directory, report] = useState<Directory>(),
    [models, catalog] = useState<ModelCatalog>({}),
    [loading, load] = useState(true);
  const [saveStatus, status] = useState(""),
    [error, fail] = useState("");
  const loadId = useRef(0),
    version = useRef(0),
    saving = useRef(Promise.resolve());
  const ui = preferences(directory);
  const routes = Object.fromEntries(
    roles.map((r) => [
      r,
      ui.choices?.[r]?.agent ?? bindings?.[r]?.connectionId ?? "unbound",
    ]),
  ) as Record<AgentRole, string>;
  if (routes.writer === "unbound")
    routes.writer = preferred(directory, "writer", "")?.name ?? "unbound";
  const inherited = routes.translator === "unbound";
  routes.translator = translatorRoute(
    directory,
    routes.translator,
    routes.writer,
  );
  const active = ui.activeRole ?? "writer";
  const agent = preferred(directory, active, routes[active])?.name ?? "";
  async function reload() {
    const at = version.current;
    await saving.current;
    const next = await api<Directory>("providers");
    report((old) => (at === version.current ? next : { ...next, ui: old?.ui }));
  }
  useEffect(() => {
    void reload().catch(() => fail("未能读取 Agent 配置，请重新检测。"));
  }, []);
  async function refreshModels(force = true) {
    const id = ++loadId.current;
    load(true);
    try {
      const data = await api<ModelCatalog>(
        "models" + (force ? "?refresh=1" : ""),
      );
      if (id === loadId.current) {
        catalog(data);
        fail("");
      }
    } catch {
      if (id === loadId.current) fail("未能读取模型，请重新检测 Agent。");
    } finally {
      if (id === loadId.current) load(false);
    }
  }
  const connections = directory?.items
    .map((i) => [i.name, i.ready, i.binding].join(":"))
    .join();
  useEffect(() => {
    if (connections) void refreshModels(false);
  }, [connections]);
  function changeUI(next: AgentUI) {
    if (!directory) return;
    const role = next.activeRole ?? "writer",
      pick = next.choices?.[role];
    if (pick && pick.surface !== next.view)
      next = {
        ...next,
        choices: { ...next.choices, [role]: { ...pick, surface: next.view } },
      };
    const id = ++version.current;
    report({ ...directory, ui: next });
    status("保存中…");
    saving.current = saving.current.then(async () => {
      try {
        await api("providers/interface", next);
        if (id === version.current) {
          status("已保存到本机");
          fail("");
        }
      } catch {
        if (id === version.current) {
          status("");
          fail("偏好保存失败，请重新检测后再试。");
        }
      }
    });
  }
  function choose(
    role: AgentRole,
    id: string,
    selection = selectedModel(directory, models, role, id),
  ) {
    const old = ui.choices?.[role];
    const surface = role === active ? ui.view : (old?.surface ?? "chat");
    changeUI({
      ...ui,
      choices: { ...ui.choices, [role]: { agent: id, selection, surface } },
    });
  }
  const pickAgent = (id: string) => choose(active, id);
  return {
    directory,
    report,
    reload,
    inherited,
    ui,
    routes,
    choose,
    saveStatus,
    error,
    switchProps: {
      d: directory,
      agent,
      pickAgent,
      changeUI,
      models,
      loading,
      refreshModels,
    },
  };
}
export type ModelAccess = Pick<
  ReturnType<typeof useAgents>["switchProps"],
  "models" | "loading" | "refreshModels"
>;

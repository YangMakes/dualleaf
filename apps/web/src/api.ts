import { desktop, native } from "./native";
import type { State, Creation, SkillView } from "@paper/shared";
let token = "";
export async function api<T>(
  path: string,
  data?: unknown,
  method = data ? "POST" : "GET",
): Promise<T> {
  const grant =
    desktop && path === "session" ? await native({ op: "session" }) : undefined;
  if (desktop && path.endsWith("/pick")) {
    const scope =
      path === "fs/pick"
        ? "project"
        : path.endsWith("/skills/pick")
          ? "skills"
          : "materials";
    const grant = await native({ op: "pick", scope });
    if (!grant) return { path: null } as T;
    data = { grant };
  }
  const r = await fetch("/api/" + path, {
    method,
    headers: {
      authorization: "Bearer " + token,
      "Content-Type": "application/json",
      "X-Paper-Client": "studio",
      ...(grant ? { "X-Paper-Grant": grant } : {}),
    },
    body: JSON.stringify(data),
  });
  const v = await r.json();
  if (!r.ok) throw new Error(v.error);
  return v;
}
export async function connect() {
  token = (await api<{ token: string }>("session", {})).token;
}
export const HostBridge = {
  create: (data: Creation) => api<State>("projects/create", data),
  chatDirectory: (base: string) =>
    api<{ path: string | null }>(base + "chat/pick", {}),
  material: (base: string) =>
    api<{ ticket?: string; dir: string }>(base + "materials/pick", {}),
  skill: (base: string) =>
    api<SkillView | { path: null }>(base + "skills/pick", {}),
  pick: () => api<{ path: string | null }>("fs/pick", {}),
  roots: () => api<string[]>("fs/roots"),
  list: (path: string) =>
    api<string[]>("fs/list?path=" + encodeURIComponent(path)),
  probe: (path: string, document?: string) =>
    api<{
      path: string;
      documents: string[];
      document: string;
      entries: NonNullable<State["entries"]>;
      files: number;
      zh: boolean;
      blocks: number;
      diagnostics: string[];
    }>("projects/probe", { path, document }),
  open: (path: string, document?: string) =>
    api<State>("projects/open", { path, document }),
  word: () => api<State>("projects/open-word", {}),
  sample: () => api<State>("projects/open-sample", {}),
};
export async function asset(project: string, id: string, signal: AbortSignal) {
  const r = await fetch("/api/projects/" + project + "/assets/" + id, {
    headers: { authorization: "Bearer " + token },
    signal,
  });
  if (!r.ok) throw Error("资源已失效");
  return r.blob();
}

export async function streamTerminal(
  base: string,
  data: object,
  signal: AbortSignal,
  onFrame: (f: import("@paper/shared").TerminalFrame) => void,
) {
  const r = await fetch("/api/" + base + "terminal/run", {
    method: "POST",
    signal,
    headers: {
      authorization: "Bearer " + token,
      "Content-Type": "application/json",
      "X-Paper-Client": "studio",
    },
    body: JSON.stringify(data),
  });
  if (!r.ok) throw Error((await r.json()).error);
  const reader = r.body!.getReader(),
    decoder = new TextDecoder();
  let rest = "",
    complete = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const lines = (rest + decoder.decode(value, { stream: true })).split(
        "\n",
      );
      rest = lines.pop()!;
      for (const line of lines) {
        const f = JSON.parse(line);
        onFrame(f);
        complete = f.type === "done" || f.type === "error";
      }
    }
    if (!complete) throw Error("终端连接已中断，请核对运行状态");
  } finally {
    await reader.cancel();
  }
}

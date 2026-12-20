import { useState, useEffect } from "react";
import type { Creation, State } from "@paper/shared";
import { HostBridge } from "./api";
export function Wizard({
  open,
  back,
  initial,
}: {
  open: (s: State) => void;
  back: () => void;
  initial: string;
}) {
  const [parent, set] = useState(initial),
    [roots, list] = useState<string[]>([]),
    [name, title] = useState(""),
    [template, choose] = useState<Creation["template"]>("general"),
    [busy, wait] = useState(false);
  useEffect(() => {
    void HostBridge.roots().then(list);
  }, []);
  async function create() {
    wait(true);
    try {
      const s = await HostBridge.create({ parent, name, template });
      localStorage.recent = JSON.stringify(
        [
          ...new Set([
            parent + (parent.includes("\\") ? "\\" : "/") + name,
            ...JSON.parse(localStorage.recent || "[]"),
          ]),
        ].slice(0, 5),
      );
      open(s);
    } finally {
      wait(false);
    }
  }
  return (
    <main className="welcome wizard">
      <button onClick={back}>← 返回</button>
      <h1>新建论文</h1>
      <p>在已授权的文件夹里创建独立的中英文稿与共享文献库。</p>
      <label>父目录</label>
      <div className="lineup">
        <select
          aria-label="父目录"
          value={parent}
          onChange={(e) => set(e.target.value)}
        >
          <option value="">选择已授权目录</option>
          {[...new Set([...roots, parent])].filter(Boolean).map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
        <button
          onClick={async () => {
            const p = await HostBridge.pick();
            if (p.path) set(p.path);
          }}
        >
          浏览本地目录
        </button>
      </div>
      <label>
        项目名称
        <input
          value={name}
          onChange={(e) => title(e.target.value)}
          placeholder="新文件夹名称"
        />
      </label>
      <label>
        写作模板
        <select
          value={template}
          onChange={(e) => choose(e.target.value as Creation["template"])}
        >
          {(["general", "icml", "ieee", "blank"] as const).map((k, i) => (
            <option value={k} key={k}>
              {
                [
                  "通用双语学术",
                  "ICML 风格双语",
                  "IEEE 风格双语",
                  "空白 LaTeX",
                ][i]
              }
            </option>
          ))}
        </select>
      </label>
      <p>
        使用 XeLaTeX 或 Tectonic
        编译。会议风格供起草使用，投稿前请核对会议模板。
      </p>
      <button
        className="primary"
        disabled={!parent || !name.trim() || busy}
        onClick={create}
      >
        创建并打开
      </button>
    </main>
  );
}

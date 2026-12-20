// The web host needs no injected API. WKWebView and WebView2 can share this
// narrow event contract without making a filesystem or a shell available.
export const desktop =
  document.documentElement.hasAttribute("data-paper-desktop");
type Request =
  | { op: "session" }
  | { op: "pick"; scope: "project" | "skills" | "materials" }
  | { op: "export" | "reveal"; project: string }
  | { op: "https"; url: string };
export function native(request: Request): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!desktop) return reject(Error("需要桌面应用"));
    const id = crypto.randomUUID();
    const name = "paper-response-" + id;
    const finish = (e: Event) => {
      clearTimeout(timer);
      const reply = (e as CustomEvent<string>).detail;
      if (reply === "!error")
        reject(Error("原生操作失败，请核对授权、文件名与保存位置"));
      else resolve(reply);
    };
    const timer = setTimeout(() => {
      document.removeEventListener(name, finish);
      reject(Error("原生操作超时"));
    }, 180000);
    document.addEventListener(name, finish, { once: true });
    document.dispatchEvent(
      new CustomEvent("paper-request", {
        detail: JSON.stringify({ ...request, id }),
      }),
    );
  });
}

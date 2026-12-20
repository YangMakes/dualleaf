import { AgentTerminal, checkpoint } from "./terminal";
import { Conversation } from "./conversation";
import { ResearchStudio } from "./research";
import { agentId } from "@paper/shared";
import type { Desktop } from "./desktop";
import { documents, selectDocument } from "./files";
import { wordGraph } from "./docx";
import { createInput } from "@paper/shared";
import { createPaper } from "./create";
import { reviewTranslations } from "./translation";
import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import { WebSocketServer } from "ws";
import { z, ZodError } from "zod";
import {
  buildInput,
  write,
  id as uuid,
  address,
  type LogEvent,
} from "@paper/shared";
import { Auth, check, posix, safe } from "./security";
import { graph } from "./latex";
import { Project } from "./project";
import { AgentRunner, decide } from "./runner";
import { Providers } from "./providers";
import { BuildRunner } from "./build";
import { Settings } from "./direct";
import { pickFolder } from "./folderPicker";
export async function serve(
  port = 0,
  root = "examples",
  dev = false,
  chooseDirectory = pickFolder,
  readOnlyRoot = process.env.PAPER_READONLY_ROOT,
  desktop?: Desktop,
  settingsHome?: string,
) {
  let picking = false,
    closing = false;
  const examples = desktop?.examples ?? path.resolve("examples");
  const protectedRoot = readOnlyRoot && fs.realpathSync.native(readOnlyRoot);
  const isProtected = (dir: string) =>
    !!protectedRoot &&
    (dir === protectedRoot ||
      dir.startsWith(protectedRoot + path.sep) ||
      protectedRoot.startsWith(dir + path.sep));
  const roots = [
    ...new Set(
      [root, examples].map((k) => fs.realpathSync.native(path.resolve(k))),
    ),
  ];
  const sample = path.join(examples, "sample-paper");
  function allowed(p: string) {
    check(!posix(p).split("/").includes(".."), "禁止穿越", 403);
    const abs = path.resolve(p);
    check(!desktop?.bundled(abs), "应用包只读", 403);
    for (const r of roots) {
      if (abs === r) {
        check(
          fs.realpathSync.native(r) === r && fs.statSync(r).isDirectory(),
          "授权目录已变化，请重新选择",
          403,
        );
        return r;
      }
      const rel = posix(path.relative(r, abs));
      if (!rel.startsWith("../") && !path.isAbsolute(rel) && rel !== "..")
        return safe(r, rel);
    }
    check(false, "目录未授权，请点击「浏览本地目录」重新选择文件夹", 403);
  }
  const auth = new Auth(port),
    ws = new WebSocketServer({ noServer: true });
  const projects = new Map<
    string,
    {
      p: Project;
      studio: ResearchStudio;
      chat: Conversation;
      terminal: AgentTerminal;
      runner: AgentRunner;
      provider: Providers;
      build: BuildRunner;
    }
  >();
  function checkMaterials(dir: string) {
    if (!isProtected(dir))
      for (const { p } of projects.values())
        if (p.materials.active) {
          const material = p.materials.directory();
          check(
            dir !== material &&
              !dir.startsWith(material + path.sep) &&
              !material.startsWith(dir + path.sep),
            "先撤销与论文重叠的只读材料授权",
          );
        }
  }
  const settings = new Settings(
    () => auth.port,
    undefined,
    settingsHome,
    "trusted",
  );
  if (protectedRoot) settings.protectedRoots.add(protectedRoot);
  const globalProvider = new Providers("", settings);
  const web = path.resolve("apps/web"),
    dist = desktop?.web ?? path.join(web, dev ? "dev-dist" : "dist");
  // Watch the web sources without opening a second listener or exposing Vite's filesystem routes.
  async function watchWeb() {
    const vite = await import("vite");
    const watcher = await vite.build({
      root: web,
      logLevel: "error",
      build: { outDir: dist, watch: {}, minify: false },
    });
    check("on" in watcher, "无法启动构建监听");
    await new Promise<void>((resolve, reject) =>
      watcher.on("event", (e) => {
        if (e.code === "END") resolve();
        if (e.code === "ERROR") reject(e.error);
      }),
    );
    return watcher;
  }
  const vite = dev ? await watchWeb() : undefined;
  function lookup(id: string) {
    const item = projects.get(id);
    check(item, "请重新打开项目", 404);
    return item;
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self' ws://127.0.0.1:" +
        auth.port +
        "; img-src 'self' blob:; worker-src 'self'; frame-ancestors 'none'; object-src 'none'",
    );
    const send = (v: unknown, status = 200) => {
      res.writeHead(status, {
        "Content-Type": "application/json;charset=utf-8",
      });
      res.end(JSON.stringify(v));
    };
    try {
      check(!closing, "正在退出", 503);
      auth.guard(req);
      const url = new URL(req.url!, "http://127.0.0.1"),
        route = url.pathname,
        method = req.method;
      if (!route.startsWith("/api/")) {
        if (route === "/favicon.ico") {
          res.writeHead(204).end();
          return;
        }

        if (desktop && route === "/") {
          const challenge = req.headers["x-paper-navigation"];
          check(
            typeof challenge === "string" && /^[0-9a-f-]{36}$/i.test(challenge),
            "仅限桌面宿主",
            403,
          );
          res.setHeader("X-Paper-Proof", desktop.proof("page:" + challenge));
        }
        const key = route === "/" ? "index.html" : route.slice(1);
        check(key === "index.html" || key.startsWith("assets/"), "404", 404);
        const file = safe(dist, key);
        const types: Record<string, string> = {
          ".html": "text/html",
          ".js": "text/javascript",
          ".mjs": "text/javascript",
          ".css": "text/css",
          ".woff2": "font/woff2",
          ".woff": "font/woff",
          ".ttf": "font/ttf",
          ".svg": "image/svg+xml",
        };
        res.setHeader(
          "Content-Type",
          types[path.extname(file)] || "application/octet-stream",
        );
        if (desktop && key === "index.html")
          res.end(
            fs
              .readFileSync(file, "utf8")
              .replace("<html ", "<html data-paper-desktop "),
          );
        else res.end(fs.readFileSync(file));
        return;
      }
      const op = method + " " + route.slice(5);
      if (op === "POST session") {
        if (desktop) {
          auth.guard(req, true);
          desktop.launch.take(String(req.headers["x-paper-grant"] ?? ""));
          auth.rotate();
          for (const c of ws.clients) c.terminate();
        }
        return send({ token: auth.bootstrap(req) });
      }
      auth.authorize(req);
      const chunks: Buffer[] = [];
      let len = 0;
      for await (const b of req) {
        len += b.length;
        check(len <= 1024 * 1024, "请求过大", 413);
        chunks.push(b);
      }
      check(!closing, "正在退出", 503);
      const data: unknown = JSON.parse(
        Buffer.concat(chunks).toString() || "{}",
      );
      const picker =
        method === "POST" &&
        /^\/api\/projects\/[^/]+\/(?:materials|skills|chat)\/pick$/.test(route);
      switch (picker ? "POST fs/pick" : op) {
        case "GET health":
          return send({ ok: true });
        case "POST ws-ticket":
          return send({ ticket: auth.issue() });
        case "POST providers/interface":
          return send(globalProvider.catalog.saveUI(data));
        case "GET models":
          return send(
            await globalProvider.catalog.models(
              url.searchParams.get("refresh") === "1",
            ),
          );
        case "GET providers":
          return send(await globalProvider.directory());
        case "POST providers/security": {
          const pref = z
            .strictObject({
              mode: z.enum(["trusted", "strict"]),
              confirm: z.literal(true),
            })
            .parse(data);
          for (const { runner, studio, chat, terminal } of projects.values()) {
            terminal.cancel();
            chat.cancel();
            runner.abort();
            studio.cancel();
          }
          settings.policy.reset(pref.mode);
          return send(await globalProvider.directory());
        }
        case "POST providers/register":
          return send({ id: await globalProvider.catalog.register(data) });
        case "POST providers/probe": {
          const { id } = z
            .strictObject({ id: agentId, confirm: z.literal(true) })
            .parse(data);
          return send(await globalProvider.catalog.probe(id));
        }
        case "POST providers":
          await settings.configure(data);
          return send(await globalProvider.directory());
        case "GET fs/roots":
          return send(roots);
        case "POST fs/pick": {
          const target = route.split("/");
          const scoped =
            target[2] === "projects" ? lookup(target[3]).p : undefined;
          if (scoped) check(!scoped.state.readOnly, "只读项目", 403);
          if (!desktop)
            check(
              data &&
                typeof data === "object" &&
                !Array.isArray(data) &&
                !Object.keys(data).length,
              "选择目录不接受路径或参数",
              400,
            );
          check(!picking, "系统文件夹选择器已打开");
          picking = true;
          const dialog = new AbortController();
          const closeDialog = () => dialog.abort();
          res.once("close", closeDialog);
          try {
            const scope = scoped
              ? target[4] === "chat"
                ? "materials"
                : target[4]
              : "project";
            const grant = desktop?.selection.take(
              z.strictObject({ grant: z.string() }).parse(data).grant,
            );
            check(!grant || grant.scope === scope, "授权用途不一致", 403);
            const selected = grant
              ? grant.dir
              : await chooseDirectory(dialog.signal, scope);
            if (res.destroyed) return;
            if (!selected) return send({ path: null });
            check(path.isAbsolute(selected), "系统未返回完整目录路径");
            const dir = fs.realpathSync.native(selected);
            check(!desktop || dir === selected, "所选目录已变化", 403);
            check(
              fs.statSync(dir).isDirectory() && dir !== path.parse(dir).root,
              "请选择具体的论文文件夹",
            );
            if (scoped && target[4] === "chat") {
              check(
                globalProvider.catalog.settings.policy.mode === "trusted",
                "严格模式不支持目录直连",
              );
              return send({ path: dir });
            }
            if (scoped && scope === "materials") {
              check(!isProtected(dir), "验收目录禁止用作模型材料");
              for (const { p } of projects.values())
                check(
                  p.root !== dir &&
                    !p.root.startsWith(dir + path.sep) &&
                    !dir.startsWith(p.root + path.sep),
                  "材料目录与已打开的论文重叠",
                );
            }
            if (scoped)
              return send(
                target[4] === "skills"
                  ? scoped.materials.preview(dir)
                  : scoped.materials.offer(dir),
              );
            if (!roots.includes(dir)) roots.push(dir);
            return send({ path: dir });
          } finally {
            res.off("close", closeDialog);
            picking = false;
          }
        }
        case "GET fs/list": {
          const dir = allowed(url.searchParams.get("path") || "");
          return send(
            fs
              .readdirSync(dir, { withFileTypes: true })
              .filter(
                (d) =>
                  d.isDirectory() &&
                  !d.name.startsWith(".") &&
                  d.name !== "node_modules",
              )
              .map((d) => path.join(dir, d.name)),
          );
        }
        case "POST projects/probe": {
          const dir = allowed(address.parse(data).path),
            doc = selectDocument(dir, address.parse(data).document),
            g = doc ? wordGraph(dir, doc, { versions: {} }) : graph(dir);
          return send({
            path: dir,
            documents: documents(dir),
            document: doc?.name ?? "LaTeX",
            entries: g.entries,
            files: g.sources.size,
            blocks: g.blocks.length,
            zh: g.blocks.some((b) => b.lang === "zh"),
            diagnostics: g.diagnostics,
          });
        }
        case "POST projects/create":
        case "POST projects/open":
        case "POST projects/open-word":
        case "POST projects/open-sample": {
          let dir: string;
          if (op === "POST projects/open-word") desktop?.copy("sample-docx");
          if (op === "POST projects/open-sample") desktop?.copy("sample-paper");
          if (op === "POST projects/create") {
            const input = createInput.parse(data),
              parent = allowed(input.parent);
            check(!isProtected(safe(parent, input.name)), "只读目录", 403);
            checkMaterials(safe(parent, input.name));
            dir = createPaper(parent, input);
          } else
            dir = allowed(
              op.endsWith("word")
                ? path.join(examples, "sample-docx")
                : op.endsWith("sample")
                  ? sample
                  : address.parse(data).path,
            );
          const name =
              op === "POST projects/open"
                ? address.parse(data).document
                : undefined,
            doc = selectDocument(dir, name);
          for (const { p } of projects.values())
            if (p.root === dir && p.word?.base === doc?.base)
              return send(p.state);
          checkMaterials(dir);
          if (doc) wordGraph(dir, doc, { versions: {} });
          else graph(dir);
          let locked = isProtected(dir);
          if (!locked)
            try {
              fs.accessSync(dir, fs.constants.W_OK);
              if (fs.existsSync(path.join(dir, ".paper-workbench")))
                fs.accessSync(safe(dir, ".paper-workbench"), fs.constants.W_OK);
            } catch {
              locked = true;
            }
          const p = new Project(dir, true, locked, name),
            id = p.state.projectId;
          check(!projects.has(id), "项目身份重复");
          settings.protectedRoots.add(p.root);
          const provider = new Providers(id, settings, p);
          const studio = new ResearchStudio(p, provider.catalog);
          const saved =
            !p.readOnly && settings.policy.directory(studio.projectScope);
          if (
            saved &&
            !isProtected(saved) &&
            !desktop?.bundled(saved) &&
            ![...projects.values()].some(
              ({ p }) =>
                p.root === saved ||
                p.root.startsWith(saved + path.sep) ||
                saved.startsWith(p.root + path.sep),
            )
          ) {
            try {
              p.materials.grant({
                ticket: p.materials.offer(saved).ticket,
                confirm: true,
              });
            } catch {
              p.materials.revoke();
            }
          }
          projects.set(id, {
            p,
            provider,
            studio,
            chat: new Conversation(p, provider.catalog),
            terminal: new AgentTerminal(p, provider.catalog),
            runner: new AgentRunner(p, provider),
            build: new BuildRunner(p),
          });
          return send(p.state);
        }
      }
      const [, id, action] =
        route.match(/^\/api\/projects\/([^/]+)\/(.+)$/) || [];
      const { p, runner, build, studio, chat, terminal } = lookup(id);
      if (p.word)
        check(!/^(build|proof)(\/|$)/.test(action), "Word 不使用 LaTeX 编译器");
      if (method === "GET") {
        if (action === "materials/summary" && !p.readOnly)
          return send(studio.summary());
        if (action === "materials/index" && !p.readOnly)
          return send(p.materials.active ? studio.index() : []);
        if (action === "skills" && !p.readOnly)
          return send(p.materials.catalog());
        if (action === "proof/en" || action === "proof/zh")
          return send(build.view(action === "proof/en" ? "en" : "zh"));
        if (action.startsWith("assets/")) {
          check(
            /^assets\/[a-f0-9]{64}$/.test(action) && !url.search,
            "仅接受资源 ID",
            400,
          );
          const assetId = action.slice(7);
          check(
            p.assets.isProof(assetId) ||
              p.state.blocks.some((b) =>
                b.assets?.some((item) => item.assetId === assetId),
              ),
            "资源已失效",
            404,
          );
          const { type, bytes } = p.assets.get(assetId);
          res.writeHead(200, {
            "Content-Type": type,
            "Content-Length": bytes.length,
            "Content-Security-Policy": "default-src 'none'; sandbox",
            "Content-Disposition": "attachment",
          });
          res.end(bytes);
          return;
        }
        if (action === "state" || action === "document") return send(p.state);
        if (action === "annotations") return send(p.state.notes);
        if (action === "changesets") return send(p.state.changesets);
        if (action === "glossary") return send(p.state.glossary);
        if (action === "recovery") return send(p.state.recovery || []);
        const run = action.match(/^runs\/([^/]+)\/events$/);
        if (run)
          return send(
            p.events.filter(
              (e) =>
                e.runId === run[1] &&
                e.seq > Number(url.searchParams.get("after") || 0),
            ),
          );
        check(false, "404", 404);
      }
      check(
        method === "POST" ||
          (["annotations", "glossary"].includes(action) &&
            ["PATCH", "DELETE"].includes(method!)),
        "405",
        405,
      );
      const cancel = action.match(/^runs\/([^/]+)\/cancel$/),
        decision = action.match(
          /^changesets\/([^/]+)\/proposals\/([^/]+)\/decide$/,
        );
      if (action === "guard" && method === "POST") {
        const { locked } = z.strictObject({ locked: z.boolean() }).parse(data);
        if (locked) {
          studio.cancel();
          terminal.cancel();
          chat.cancel();
          build.cancel();
        }
        return send(await p.guard(locked));
      }
      check(!p.readOnly && !p.state.guarded, "只读项目", 403);
      if (action === "chat/grant")
        return send({ allowed: chat.grant(data).allowed });
      if (action === "terminal/snapshot")
        return send(await checkpoint(p, data));
      if (action === "terminal/run") {
        const disconnected = new AbortController();
        res.once("close", () => {
          if (!res.writableEnded) disconnected.abort();
        });
        const emit = (frame: import("@paper/shared").TerminalFrame) => {
          if (res.destroyed) return;
          if (!res.headersSent) {
            res.writeHead(200, {
              "Content-Type": "application/x-ndjson;charset=utf-8",
            });
          }
          if (res.writableLength > 1000000) {
            terminal.cancel();
            return;
          }
          res.write(JSON.stringify(frame) + "\n");
        };
        await terminal.run(data, emit, disconnected.signal);
        res.end();
        return;
      }
      if (action === "chat") return send(await chat.send(data));
      if (action === "chat/cancel") {
        chat.cancel();
        return send({ ok: true });
      }
      if (method === "POST") {
        if (
          action.startsWith("research/") ||
          action === "bindings" ||
          action === "materials/revoke"
        )
          return send(await studio.command(action, data));
        if (action === "materials/grant") {
          studio.cancel();
          const grant = p.materials.grant(data);
          if (settings.policy.directory(studio.projectScope) !== grant.dir)
            settings.policy.forget(studio.projectScope);
          return send(grant);
        }
        if (action === "materials/file")
          return send(p.materials.fingerprint(data));
        if (action === "skills/trust") return send(p.materials.trust(data));
        if (action === "build")
          return send(await build.run(buildInput.parse(data).lang));
        if (action === "build/cancel") {
          build.cancel();
          return send({ ok: true });
        }
        if (action === "build/prepare") {
          const d = buildInput
            .extend({ confirm: z.literal(true), buildId: uuid.optional() })
            .parse(data);
          check(
            build.view(d.lang).buildId === d.buildId,
            "依赖列表已变更，请重新核对",
          );
          return send(await build.run(d.lang, true));
        }
        if (action === "build/repair") {
          const { lang, index, buildId, ...task } = write
            .extend({
              lang: z.enum(["en", "zh"]),
              index: z.int().nonnegative(),
              buildId: uuid,
              provider: agentId,
              binding: z.string().optional(),
              remoteConsent: z.literal(true).optional(),
            })
            .strict()
            .parse(data);
          return send(
            await runner.start({
              ...task,
              ...build.repair(lang, index, buildId),
            }),
          );
        }
      }
      if (action === "jobs") return send(await runner.job(data));
      if (action === "jobs/control") return send(await runner.control(data));
      if (action === "translations/review")
        return send(await reviewTranslations(p, data));
      if (action === "runs") return send(await runner.start(data));
      if (cancel) return send(await runner.cancel(cancel[1], data));
      if (decision)
        return send(await decide(p, decision[1], decision[2], data));
      return send(await p.command(action, data, method));
    } catch (e) {
      const error = e as Error & { status?: number };
      send(
        { error: e instanceof ZodError ? "请求格式不正确" : error.message },
        error.status || 400,
      );
    }
  });
  server.on("upgrade", (req, socket, head) => {
    try {
      const url = new URL(req.url!, "http://127.0.0.1");
      check(!closing);
      auth.consume(req, url.searchParams.get("ticket") || "");
      check(url.pathname === "/live");
      const { p } = lookup(url.searchParams.get("project") || ""),
        after = Number(url.searchParams.get("after") || 0);
      ws.handleUpgrade(req, socket, head, (client) => {
        const emit = (e: LogEvent) => client.send(JSON.stringify(e));
        p.events.filter((e) => e.seq > after).forEach(emit);
        p.bus.on("event", emit);
        client.on("close", () => p.bus.off("event", emit));
        client.on("error", () => client.terminate());
      });
    } catch {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    }
  });
  await new Promise<void>((ok, fail) =>
    server.once("error", fail).listen(port, "127.0.0.1", ok),
  );
  const addressInfo = server.address();
  check(addressInfo && typeof addressInfo === "object");
  auth.port = addressInfo.port;
  return {
    port: auth.port,
    projects,
    settings,
    close: async () => {
      closing = true;
      server.close();
      for (const { runner } of projects.values()) runner.pause();
      await Promise.all(
        [...projects.values()].map(({ p }) => p.tx.serial(() => {})),
      );
      for (const {
        runner,
        build,
        studio,
        chat,
        terminal,
      } of projects.values()) {
        terminal.cancel();
        chat.cancel();
        studio.cancel();
        runner.abort();
        build.cancel();
      }
      for (const c of ws.clients) c.terminate();
      ws.close();
      for (const { p } of projects.values()) {
        await p.watcher?.close();
      }
      await vite?.close();
      server.closeAllConnections();
    },
  };
}

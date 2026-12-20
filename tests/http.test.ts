import { it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import http from "node:http";
import { serve } from "../apps/server/src/http";
import type { State, LogEvent } from "@paper/shared";
let app: Awaited<ReturnType<typeof serve>>,
  root: string,
  url: string,
  token: string,
  s: State;
const request = (
  name: string,
  data?: object,
  origin = url,
  credential = token,
) =>
  fetch(url + "/api/" + name, {
    method: data ? "POST" : "GET",
    headers: {
      origin,
      authorization: "Bearer " + credential,
      "x-paper-client": "studio",
    },
    body: JSON.stringify(data),
  });
const ticket = async () =>
  (await (await request("ws-ticket", {})).json()).ticket;
const socket = (key: string, origin = url, after = 0) =>
  new WebSocket(
    url.replace("http", "ws") +
      "/live?project=" +
      s.projectId +
      "&ticket=" +
      key +
      "&after=" +
      after,
    { origin },
  );
function rejectWS(ws: WebSocket) {
  return new Promise<number>((ok, fail) => {
    ws.on("unexpected-response", (_, res) => {
      res.resume();
      ok(res.statusCode!);
      ws.terminate();
    });
    ws.on("error", () => {});
    ws.on("open", () => {
      ws.close();
      fail(Error("跨域已连接"));
    });
  });
}
const receive = (ws: WebSocket) =>
  new Promise<LogEvent>((ok, fail) => {
    ws.on("error", fail);
    ws.once("message", (v) => {
      ok(JSON.parse(v.toString()));
      ws.close();
    });
  });
async function start() {
  app = await serve(0, root);
  url = "http://127.0.0.1:" + app.port;
  token = (await (await request("session", {})).json()).token;
}
beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "paper http ")));
  fs.writeFileSync(path.join(root, "main.tex"), "Test.");
  await start();
  expect((await request("projects/probe", { path: root })).ok).toBe(true);
  expect(fs.readdirSync(root)).toEqual(["main.tex"]);
  s = await (await request("projects/open", { path: root })).json();
});
afterEach(async () => {
  await app.close();
  fs.rmSync(root, { recursive: true, force: true });
});
it("T16 · 真 WS 重连按序补发、票据不可复用、幂等持久化", async () => {
  const key = await ticket(),
    first = await receive(socket(key));
  expect(first.seq).toBe(1);
  expect(await rejectWS(socket(key))).toBe(403);
  const api = "projects/" + s.projectId + "/annotations",
    data = {
      expectedRevision: s.revision,
      idempotencyKey: crypto.randomUUID(),
      blockId: s.blocks[0].blockId,
      body: "Hi",
    };
  expect((await request(api, data)).ok).toBe(true);
  expect((await receive(socket(await ticket(), url, first.seq))).seq).toBe(2);
  await app.close();
  await start();
  await request("projects/open", { path: root });
  expect((await (await request(api, data)).json()).notes).toHaveLength(1);
});
it("T22 · 真实跨域 HTTP、Host、WS、无令牌与恶意 CLI 参数", async () => {
  const bad = "https://foreign.example";
  expect((await request("session", {}, bad)).status).toBe(403);
  expect((await request("health", undefined, bad)).status).toBe(403);
  expect((await request("health", undefined, url, "bad")).status).toBe(401);
  expect(await rejectWS(socket(await ticket(), bad))).toBe(403);
  const code = await new Promise<number | undefined>((resolve) =>
    http.get(
      url + "/api/health",
      {
        headers: {
          Host: "foreign.example",
          origin: url,
          authorization: "Bearer " + token,
        },
      },
      (r) => {
        r.resume();
        resolve(r.statusCode);
      },
    ),
  );
  expect(code).toBe(403);
  expect(
    (
      await request("projects/" + s.projectId + "/runs", {
        provider: "codex",
        role: "writer",
        blocks: [s.blocks[0].blockId],
        expectedRevision: s.revision,
        idempotencyKey: crypto.randomUUID(),
        args: ["--trust"],
      })
    ).status,
  ).toBe(400);
});

it("只有系统选择的目录可获授权，取消、跨域及伪造路径均不扩大范围", async () => {
  const picked = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "授权 空格 ")),
  );
  try {
    fs.writeFileSync(path.join(picked, "main.tex"), "Text.");
    await app.close();
    let calls = 0;
    app = await serve(0, root, false, async () =>
      ++calls === 1 ? null : picked,
    );
    url = "http://127.0.0.1:" + app.port;
    token = (await (await request("session", {})).json()).token;
    expect(
      (await request("fs/pick", {}, "https://foreign.example")).status,
    ).toBe(403);
    expect((await request("fs/pick", {}, url, "bad")).status).toBe(401);
    expect((await request("fs/pick", { path: picked })).status).toBe(400);
    expect(calls).toBe(0);
    expect(await (await request("fs/pick", {})).json()).toEqual({ path: null });
    expect((await request("projects/probe", { path: picked })).status).toBe(
      403,
    );
    expect(await (await request("fs/pick", {})).json()).toEqual({
      path: picked,
    });
    expect((await request("projects/probe", { path: picked })).ok).toBe(true);
    expect(
      (
        await request(
          "fs/list?path=" + encodeURIComponent(path.dirname(picked)),
        )
      ).status,
    ).toBe(403);
    expect(fs.readdirSync(picked)).toEqual(["main.tex"]);
  } finally {
    fs.rmSync(picked, { recursive: true, force: true });
  }
});

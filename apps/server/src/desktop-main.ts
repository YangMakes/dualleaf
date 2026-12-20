import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { serve } from "./http";
import { Desktop } from "./desktop";
import { check } from "./security";
import { stopProcesses } from "./process";

async function run() {
  check(process.argv.includes("--desktop"));
  const pipe = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let server: Awaited<ReturnType<typeof serve>> | undefined,
    closing = false;
  const end = async () => {
    if (closing) return;
    closing = true;
    setTimeout(() => process.exit(1), 6500).unref();
    await server?.close();
    await stopProcesses();
    process.exit(0);
  };
  pipe.once("close", end);
  process.once("SIGTERM", end);
  process.once("SIGINT", end);
  process.stdout.on("error", end);
  const timer = setTimeout(() => process.exit(1), 8000);
  let desktop: Desktop | undefined;
  for await (const line of pipe) {
    check(line.length < 16384);
    const m = JSON.parse(line);
    const reply = (value: unknown) =>
      process.stdout.write(JSON.stringify({ id: m.id, value }) + "\n");
    if (!desktop) {
      check(m.op === "start" && /^[a-f0-9]{64}$/.test(m.key));
      const resources = fileURLToPath(new URL("../", import.meta.url));
      desktop = new Desktop(
        Buffer.from(m.key, "hex"),
        resources,
        process.env.PAPER_DATA_DIR!,
        process.env.PAPER_CACHE_DIR!,
      );
      server = await serve(
        0,
        desktop.examples,
        false,
        undefined,
        undefined,
        desktop,
      );
      clearTimeout(timer);
      reply({
        port: server.port,
        proof: desktop.proof("ready:" + server.port),
      });
      continue;
    }
    try {
      check(server && !closing);
      if (m.op === "shutdown") {
        await end();
        break;
      }
      if (m.op === "mint") {
        reply(desktop.launch.issue(true));
        continue;
      }
      if (m.op === "choose") {
        reply(desktop.register(m.scope, m.path));
        continue;
      }
      const p = server.projects.get(m.project)?.p;
      check(p);
      if (m.op === "reveal") reply(p.root);
      else if (m.op === "export") reply(desktop.export(p, m.path));
      else check(false);
    } catch {
      reply(null);
    }
  }
}
run().catch(() => process.exit(1));

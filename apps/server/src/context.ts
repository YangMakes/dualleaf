import fs from "node:fs";
import {
  fact,
  type State,
  type Fragment,
  type VerifiedEvidence,
  type ClaimSupport,
  type CodebaseBlueprint,
  type DisclosureManifest,
} from "@paper/shared";
import { check, safe, sha, uid } from "./security";
export function redact(text: string) {
  return text
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi,
      "[private]",
    )
    .replace(
      /^.*(?:password|passwd|api[-_ ]?key|authorization|secret|access[-_ ]?key|(?:^|[\s"._-])token["']?\s*[:=]|bearer\s|cookie\s*[:=]|patient|姓名|身份证|手机号|住址).*$/gim,
      "[redacted]",
    )
    .replace(
      /\b(?:sk-|gh[pousr]_|AKIA|AIza|eyJ)[\w.+/=-]{8,}|[a-zA-Z0-9_+-]{40,}/g,
      "[secret]",
    )
    .replace(
      /[\w.+-]+@[\w.-]+\.\w+|(?<!\d)(?:\+?\d[\s()-]?){10,18}(?!\d)/g,
      "[personal]",
    )
    .replace(
      /(?:[A-Za-z]:[\\/]|\\\\|\/(?:Users|home|private|var|opt|root|Volumes|tmp|mnt|etc|srv|data)\/)[^\n"']+/gi,
      "[path]",
    );
}
export function assertions(s: State): Fragment[] {
  return (s.outline?.evidence ?? [])
    .filter((e) => e.confirmed && e.kind === "fact" && !e.file)
    .map((e) => ({
      id: sha(JSON.stringify([e.id, e.text])).slice(0, 16),
      hash: sha(e.text),
      fragmentHash: sha(e.text),
      relative: "outline.json · 人工事实",
      category: "human_assertion",
      start: 1,
      end: 1,
      text: redact(e.text),
    }));
}
const excluded =
  /(?:^|[._-])(?:auth|passwords?|secrets?|credentials?|keys?|tokens?|id_rsa|id_ed25519|patients?|customers?|users?|data(?:sets?)?|raw|private|instances|subjects|samples|train_data|annotations|pii|health|medical|node_modules|venv|dist|build|cache|weights?|checkpoints?|env|api_key|access_token)(?:[._-]|$)/i;
export class MaterialsIndexer {
  constructor(private root: string) {}
  list(wide = false) {
    const entries: Fragment[] = [];
    let count = 0,
      bytes = 0;
    const walk = (prefix = "", depth = 0) => {
      for (const item of fs
        .readdirSync(prefix ? safe(this.root, prefix) : this.root, {
          withFileTypes: true,
        })
        .sort((a, b) => a.name.localeCompare(b.name))) {
        check(++count <= (wide ? 200000 : 10000), "请缩小索引范围");
        const n = item.name,
          relative = prefix ? prefix + "/" + n : n;
        if (
          n.startsWith(".") ||
          (wide
            ? /^(?:node_modules|venv|__pycache__|credentials|secrets|private|patients|raw|passwords?|id_rsa|id_ed25519)(?:[._-]|$)/i.test(
                n,
              )
            : excluded.test(n)) ||
          item.isSymbolicLink() ||
          /[\\:\x00-\x1f]/.test(n)
        )
          continue;
        if (item.isDirectory()) {
          if (depth < (wide ? 64 : 6)) walk(relative, depth + 1);
          continue;
        }
        if (
          !wide &&
          /^(train|val|valid|test|dev|records?)\d*\.jsonl?$/i.test(n)
        )
          continue;
        if (
          !item.isFile() ||
          (wide
            ? /\.(?:pt|pth|ckpt|safetensors|onnx|pkl|bin|np[yz]|pem|key|p12|sqlite3?|pdf|png|jpe?g|gif|zip|gz|tar|mp[34]|dmg)$/i.test(
                n,
              )
            : !/\.(?:py|rs|js|ts|r|cpp|md|jsonl?|toml|ya?ml|log|bib|ipynb)$|^(metrics|results|summary)\.csv$/i.test(
                n,
              ))
        )
          continue;
        let file;
        try {
          file = safe(this.root, relative);
        } catch {
          continue;
        }
        const stat = fs.statSync(file);
        if (stat.size > (wide ? 16000000 : 512000)) continue;
        if (wide && (bytes + stat.size > 128000000 || entries.length >= 30000))
          continue;
        check(
          (bytes += stat.size) <= (wide ? 128000000 : 16000000),
          "材料超过 16 MB，请缩小范围",
        );
        const raw = fs.readFileSync(file),
          hash = sha(raw),
          text = raw.toString();
        if (
          /["'](?:patient_id|full_name|phone_number|social_security_number|credit_card|user_email|home_address|passport|ssn)["']\s*:/i.test(
            text,
          )
        )
          continue;
        if (
          text.includes("\0") ||
          !Buffer.from(text).equals(raw) ||
          /-----BEGIN [^-]*PRIVATE KEY|["']?private_key["']?\s*:/i.test(text)
        )
          continue;
        const category = categoryOf(n);
        function add(v: string, cell?: number) {
          const lines = v.split(/\r?\n/);
          const step = category === "aggregate" ? 1 : 60;
          for (let i = 0; i < lines.length; i += step) {
            const raw = lines.slice(i, i + step).join("\n"),
              text = redact(raw);
            if (!text.trim() || Buffer.byteLength(text) > 32000) continue;
            const fragmentHash = sha(raw),
              id = sha(
                JSON.stringify([relative, hash, i, cell, fragmentHash]),
              ).slice(0, 16);
            if (wide && entries.length >= 30000) return;
            check(wide || entries.length < 2000, "片段过多");
            entries.push({
              relative,
              hash,
              start: i + 1,
              end: Math.min(i + step, lines.length),
              cell,
              fragmentHash,
              text,
              id,
              category,
            });
          }
        }
        if (/\.ipynb$/i.test(n)) {
          try {
            const { cells } = JSON.parse(text);
            if (Array.isArray(cells))
              cells.forEach((c, index) => {
                if (["code", "markdown"].includes(c?.cell_type))
                  add(
                    Array.isArray(c.source)
                      ? c.source.join("")
                      : String(c.source),
                    index,
                  );
              });
          } catch {
            continue;
          }
        } else add(text);
      }
    };
    walk();
    return entries;
  }
}
export class ContextBroker {
  private grants = new Map<string, { digest: string; until: number }>();
  bundle(items: Fragment[], ids: string[], budget = 48000) {
    const chosen = items.filter((f) => ids.includes(f.id));
    check(
      chosen.length > 0 && chosen.length === ids.length,
      "材料已变化或未授权",
    );
    const content = chosen.map(({ id, text, category }) => ({
      id,
      text,
      category,
    }));
    check(Buffer.byteLength(JSON.stringify(content)) <= budget, "片段超出预算");
    return Object.freeze(chosen.map((x) => Object.freeze(x)));
  }
  preview(
    scope: Omit<DisclosureManifest, "digest" | "policy">,
    content: string,
    budget = 96000,
  ) {
    check(Buffer.byteLength(content) <= budget, "超出披露预算");
    const manifest = { ...scope, digest: sha(content), policy: "m5.1" },
      ticket = uid();
    this.grants.clear();
    this.grants.set(ticket, {
      digest: sha(JSON.stringify(manifest)),
      until: Date.now() + 300000,
    });
    return { manifest, ticket, content };
  }
  consume(ticket: string, manifest: DisclosureManifest) {
    const g = this.grants.get(ticket);
    this.grants.delete(ticket);
    check(
      g && g.until > Date.now() && g.digest === sha(JSON.stringify(manifest)),
      "披露范围或连接发生变化，请重新确认",
    );
  }
}
export class EvidenceVerifier {
  rebuild(bundle: readonly Fragment[], bp: CodebaseBlueprint) {
    const seen = new Set<string>();
    return bp.candidates.map(
      ({ fragmentId, claim, explanation }): VerifiedEvidence => {
        const f = bundle.find((x) => x.id === fragmentId);
        check(f && !seen.has(f.id), "未知或重复片段");
        seen.add(f.id);
        let parsed;
        if (f.category === "aggregate" || f.category === "execution") {
          try {
            parsed = fact.safeParse(JSON.parse(f.text)).data;
          } catch {
            /* unstructured data requires review */
          }
        }
        return {
          ...f,
          claim,
          explanation,
          confirmed: false,
          kind:
            parsed && f.category === "execution"
              ? "measurement"
              : (f.category as VerifiedEvidence["kind"]),
          fact: parsed,
        };
      },
    );
  }
  status(c: ClaimSupport, evidence: VerifiedEvidence[], current: Fragment[]) {
    const e = evidence.find((f) => f.id === c.evidenceId);
    if (!e) return "gap";
    const f = current.find(
      (f) =>
        f.id === e.id && f.hash === e.hash && f.fragmentHash === e.fragmentHash,
    );
    if (!f) return "stale";
    if (
      !e.confirmed ||
      !e.fact ||
      !["measurement", "aggregate"].includes(e.kind)
    )
      return "needs_review";
    let actual;
    try {
      actual = fact.parse(JSON.parse(f.text));
    } catch {
      return "needs_review";
    }
    if (JSON.stringify(actual) !== JSON.stringify(e.fact))
      return "contradicted";
    return Object.keys(fact.shape).every(
      (k) => e.fact![k as keyof typeof e.fact] === c[k as keyof ClaimSupport],
    )
      ? "supported"
      : "contradicted";
  }
}
export function categoryOf(n: string) {
  return /\.bib$/i.test(n)
    ? "literature"
    : /^(summary|metrics|results)[._]/i.test(n)
      ? "aggregate"
      : /\.log$|\.jsonl$/i.test(n)
        ? "execution"
        : /\.(yaml|yml|toml|json)$/i.test(n)
          ? "configuration"
          : "implementation";
}

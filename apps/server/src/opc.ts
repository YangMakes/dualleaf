import { inflateRawSync, crc32 } from "node:zlib";
import path from "node:path";
import JSZip from "jszip";
import { zipSync } from "fflate";
import { SaxesParser } from "saxes";
import { check } from "./security";

const MiB = 1024 * 1024;
export const maxPackage = 64 * MiB;
const decode = (b: Buffer) =>
  new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(b);
type Parts = Map<string, Buffer>;
function partName(name: string) {
  check(
    name.length <= 512 &&
      !/[\\:%\x00-\x1f]/.test(name) &&
      name
        .replace(/\/$/, "")
        .split("/")
        .every(
          (p) => p && !Object.hasOwn(Object.prototype, p) && !/[. ]$/.test(p),
        ),
    "ZIP 路径越界",
  );
  return name.normalize().toLowerCase();
}
// Reject aliases before any library can collapse duplicate names. Never trust
// the advertised inflated length as an allocation or a decompression limit.
export function unzip(data: Buffer): Parts {
  check(
    data.length >= 22 &&
      data.length <= maxPackage &&
      data.readUInt32LE() === 0x04034b50,
    "加密、超限或非 ZIP 文档",
  );
  const end = data.lastIndexOf(Buffer.from("504b0506", "hex"));
  const u = (i: number) => data.readUInt16LE(i),
    v = (i: number) => data.readUInt32LE(i);
  check(
    end >= 0 &&
      end + 22 <= data.length &&
      end + 22 + u(end + 20) === data.length &&
      !v(end + 4),
    "ZIP 目录异常",
  );
  const count = u(end + 10),
    directory = v(end + 16);
  check(
    count > 0 &&
      count <= 2048 &&
      count === u(end + 8) &&
      directory + v(end + 12) === end,
    "ZIP 条目数量或目录异常",
  );
  let cursor = directory,
    remaining = 128 * MiB;
  const parts: Parts = new Map(),
    seen = new Set<string>(),
    ranges: [number, number][] = [];
  for (let i = 0; i < count; i++) {
    const c = cursor;
    check(c + 46 <= end && v(c) === 0x02014b50, "ZIP 目录损坏");
    const flags = u(c + 8),
      method = u(c + 10),
      len = v(c + 20),
      size = v(c + 24),
      off = v(c + 42);
    const n = u(c + 28),
      name = decode(data.subarray(c + 46, c + 46 + n)),
      canonical = partName(name);
    cursor += 46 + n + u(c + 30) + u(c + 32);
    check(!seen.has(canonical), "ZIP 重名条目");
    seen.add(canonical);
    check(
      !u(c + 34) &&
        !(flags & ~0x80e) &&
        [0, 8].includes(method) &&
        off + 30 <= directory &&
        v(off) === 0x04034b50 &&
        u(off + 6) === flags &&
        u(off + 8) === method,
      "加密或不支持的 ZIP 条目",
    );
    const start = off + 30 + u(off + 26) + u(off + 28);
    check(
      start + len <= directory &&
        decode(data.subarray(off + 30, off + 30 + u(off + 26))) === name &&
        (flags & 8 ||
          (v(off + 18) === len &&
            v(off + 22) === size &&
            v(off + 14) === v(c + 16))),
      "ZIP 本地头不一致",
    );
    check(
      ranges.every(([a, b]) => off >= b || start + len <= a),
      "ZIP 区间重叠",
    );
    ranges.push([off, start + len]);
    const limit = Math.min(
      remaining,
      /\.(xml|rels)$/i.test(name) ? 12 * MiB : 32 * MiB,
    );
    check(size <= limit, "解压预算超限");
    const compressed = data.subarray(start, start + len);
    const bytes =
      method === 0
        ? compressed
        : inflateRawSync(compressed, { maxOutputLength: Math.max(1, limit) });
    check(
      bytes.length === size &&
        bytes.length <= limit &&
        crc32(bytes) === v(c + 16),
      "ZIP 解压长度或 CRC 不符",
    );
    remaining -= bytes.length;
    if (!name.endsWith("/")) parts.set(name, bytes);
    else check(!size, "目录条目异常");
  }
  check(cursor === end, "ZIP 目录尾异常");
  return parts;
}
export type Element = {
  name: string;
  uri: string;
  attrs: Record<string, string>;
  start: number;
  open: number;
  close: number;
  end: number;
  text: string;
  children: Element[];
};
export const all = (e: Element, name?: string): Element[] => {
  const out: Element[] = [];
  function walk(x: Element) {
    if (!name || x.name === name) out.push(x);
    x.children.forEach(walk);
  }
  walk(e);
  return out;
};
export function xml(raw: string) {
  check(!/<!DOCTYPE|<!ENTITY/i.test(raw), "拒绝 DTD 或实体声明");
  const p = new SaxesParser({ xmlns: true });
  const stack: Element[] = [];
  let root: Element | undefined,
    count = 0;
  p.on("doctype", () => check(false, "拒绝 DTD"));
  p.on("opentag", (t) => {
    check(++count <= 160000 && stack.length < 96, "XML 结构超限");
    const attrs: Record<string, string> = Object.create(null);
    for (const a of Object.values(t.attributes)) {
      if (a.prefix === "xmlns") continue;
      check(!Object.hasOwn(attrs, a.local), "XML 属性歧义");
      attrs[a.local] = a.value;
    }
    const e: Element = {
      name: t.local,
      uri: t.uri,
      attrs,
      start: raw.lastIndexOf("<", p.position - 1),
      open: p.position,
      close: p.position,
      end: p.position,
      text: "",
      children: [],
    };
    if (stack.length) stack.at(-1)!.children.push(e);
    else root = e;
    stack.push(e);
  });
  p.on("text", (v) => {
    if (stack.length) stack.at(-1)!.text += v;
  });
  p.on("cdata", (v) => {
    if (stack.length) stack.at(-1)!.text += v;
  });
  p.on("closetag", (tag) => {
    const x = stack.pop()!;
    x.end = p.position;
    if (!tag.isSelfClosing) x.close = raw.lastIndexOf("</", p.position - 1);
  });
  p.write(raw).close();
  check(root, "缺少 XML 根节点");
  return root;
}
export function pack(parts: Parts) {
  const out = Buffer.from(zipSync(Object.fromEntries(parts), { level: 4 }));
  const opened = unzip(out);
  check(
    parts.size === opened.size &&
      [...parts].every(([k, b]) => opened.get(k)?.equals(b)),
    "候选包部件不一致",
  );
  return out;
}
// Independent decoder before the transaction publishes any rebuilt package.
export async function verifyPackage(bytes: Buffer) {
  const parts = unzip(bytes);
  const archive = await JSZip.loadAsync(bytes, { checkCRC32: true });
  for (const [name, part] of parts) {
    const file = archive.file(name);
    check(
      file && (await file.async("nodebuffer")).equals(part),
      "DOCX 二次打开失败",
    );
  }
}
export function openPackage(data: Buffer) {
  const parts = unzip(data),
    trees = new Map<string, Element>(),
    relations = new Map<
      string,
      Map<string, { target: string; type: string }>
    >();
  let total = 0;
  for (const [k, bytes] of parts) {
    check(
      !/(?:_xmlsignatures|vbaproject|activex|embeddings\/|encryptedpackage|encryptioninfo|vbadata|\.bin$)/i.test(
        k,
      ),
      "拒绝签名、宏、嵌入程序或加密部件",
    );
    if (!/\.(xml|rels)$/i.test(k)) continue;
    check((total += bytes.length) <= 24 * MiB, "XML 总量超限");
    const raw = decode(bytes),
      tree = xml(raw);
    trees.set(k, tree);
    if (!/\.rels$/i.test(k)) continue;
    const owner =
      k === "_rels/.rels" ? "" : k.replace(/(^|\/)_rels\//, "$1").slice(0, -5);
    const map = new Map<string, { target: string; type: string }>();
    check(
      tree.name === "Relationships" && !relations.has(owner),
      "关系部件异常",
    );
    relations.set(owner, map);
    for (const x of tree.children) {
      const { Id, Target, Type, TargetMode } = x.attrs;
      check(
        x.name === "Relationship" &&
          Id &&
          Type &&
          Target &&
          !map.has(Id) &&
          (!TargetMode || TargetMode === "Internal") &&
          !/^(?:[a-z]+:|\/\/)|[\\\x00-\x1f]/i.test(Target),
        "外部关系或关系冲突",
      );
      check(
        !/signature|vbaProject|activeX|oleObject|attachedTemplate|aFChunk/i.test(
          Type,
        ),
        "不支持主动部件",
      );
      const decoded = decodeURIComponent(Target.split("#")[0]);
      const target = path.posix.normalize(
        decoded.startsWith("/")
          ? decoded.slice(1)
          : path.posix.join(path.posix.dirname(owner), decoded),
      );
      check(parts.has(target), "OPC 关系目标缺失或越界");
      map.set(Id, { target, type: Type });
    }
  }
  const mains = [...(relations.get("")?.values() ?? [])].filter((x) =>
    x.type.endsWith("/officeDocument"),
  );
  const types = trees.get("[Content_Types].xml");
  check(types?.name === "Types" && mains.length === 1, "缺少 OPC 主文档关系");
  const main = mains[0].target;
  const overrides = types.children.filter(
    (x) => x.attrs.PartName === "/" + main,
  );
  check(
    !types.children.some((x) =>
      /macroEnabled|activeX|vbaProject|digital-signature/i.test(
        x.attrs.ContentType,
      ),
    ) &&
      overrides.length === 1 &&
      overrides[0].attrs.ContentType ===
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
    "不支持的 Content Types 或宏文档",
  );
  const document = trees.get(main);
  check(
    document?.name === "document" &&
      /\/wordprocessingml\/(?:2006\/)?main$/.test(document.uri),
    "Word 主部件无效",
  );
  return {
    parts,
    trees,
    relations,
    main,
    document,
    raw: decode(parts.get(main)!),
  };
}

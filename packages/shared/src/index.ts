export * from "./agents";
import {
  agentId,
  roleChoice,
  roles,
  modelChoice,
  type ModelChoice,
  type Research,
  type Bindings,
  type ModelProfile,
  type VerifiedCapabilities,
} from "./agents";
import { z } from "zod";
export const id = z.uuid(),
  hash = z.string().regex(/^[a-f0-9]{64}$/),
  str = z.string().min(1).max(100000);
export const write = z.object({
  expectedRevision: z.int().nonnegative(),
  idempotencyKey: id,
});
export const address = z.strictObject({ path: str, document: str.optional() });
export const edit = write
  .extend({
    expectedSourceHash: hash,
    span: z.int().nonnegative().optional(),
    mode: z.literal("source").optional(),
    text: str,
  })
  .strict()
  .refine((p) => (p.span === undefined) === (p.mode === "source"));
export const regroup = write
  .extend({
    groups: z.array(id).min(1),
    mode: z.enum(["merge", "split", "pair", "confirm"]),
    en: z.array(id).optional(),
    zh: z.array(id).optional(),
  })
  .strict();
export const role = z.enum(["writer", "translator", "reviewer"]);
export const skillRef = z.strictObject({ key: str, hash });
export const task = write
  .extend({
    selection: modelChoice.optional(),
    provider: agentId,
    binding: hash.optional(),
    role,
    blocks: z.array(id).min(1).max(100),
    remoteConsent: z.literal(true).optional(),
    resume: z
      .string()
      .regex(/^[a-zA-Z0-9_-]{1,150}$/)
      .optional(),
    skill: skillRef.optional(),
    instruction: z.string().max(2000).optional(),
    decompose: id.optional(),
    queue: z.boolean().optional(),
  })
  .strict();
export const decision = write
  .extend({
    confirmSync: z.literal(true).optional(),
    impactHash: hash.optional(),
    decision: z.enum(["accepted", "rejected"]),
  })
  .strict();
export const noteInput = write
  .extend({
    id: id.optional(),
    blockId: id.optional(),
    quote: str.optional(),
    start: z.int().nonnegative().optional(),
    body: str.optional(),
    status: z.enum(["resolved", "queued", "paused"]).optional(),
  })
  .strict();
export const termInput = write.extend({ en: str, zh: str.optional() }).strict();
export const resolve = write
  .extend({ action: z.enum(["finish", "rollback"]) })
  .strict();
export const modification = z.strictObject({
  blockId: id,
  operation: z.enum(["replace_text_span", "replace_block_text"]),
  span: z.int().nonnegative(),
  text: str,
});
export const output = z.strictObject({
  proposals: z.array(modification).min(1),
});
export const review = z.strictObject({
  comments: z.array(z.strictObject({ blockId: id, body: str })),
});
export type ReviewResult = z.infer<typeof review>;
export type Task = z.infer<typeof task>;
export type Lang = "en" | "zh";
export type DocxSourceAnchor = {
  format: "docx";
  file: string;
  start: number;
  end: number;
  fileRevisionId: string;
  partUri: string;
  storyId: string;
  paragraphId?: string;
  paragraphIndex: number;
  runSpans: {
    start: number;
    end: number;
    openEnd: number;
    preserve: boolean;
    hash: string;
  }[];
  rawXmlRange: [number, number];
  expectedNodeHash: string;
  contextFingerprint: string;
  protectionFlags: string[];
  nativeComments?: string[];
};
export type SourceAnchor =
  | { format: "latex"; file: string; start: number; end: number }
  | DocxSourceAnchor;
export type NodeIR = {
  kind:
    | "text"
    | "math"
    | "cite"
    | "ref"
    | "label"
    | "comment"
    | "syntax"
    | "opaque"
    | "glyph";
  raw: string;
  start: number;
  end: number;
  hash: string;
  style?: string;
  key?: string;
};
export type Block = SourceAnchor & {
  blockId: string;
  lang: Lang;
  fileRevisionId: string;
  raw: string;
  hash: string;
  type: string;
  nodes: NodeIR[];
  assets?: Graphic[];
  table?: TableIR;
  card?: string;
  captions?: { nodes: NodeIR[]; label?: string }[];
  number?: number;
  label?: string;
  readonly?: boolean;
};
export type Flag = "inserted" | "deleted" | "split" | "merged" | "moved";
export type AlignmentGroup = {
  groupId: string;
  order: number;
  translationState?: TranslationState;
  seed?: { target: Lang; hash: string };
  accepted?: [string, string];
  baselineText?: string[];
  initialText?: Partial<Record<Lang, string[]>>;
  baselineHash?: string;
  mappingVersion?: string;
  enBlockIds: string[];
  zhBlockIds: string[];
  alignmentStatus: "confirmed" | "provisional" | "ambiguous" | "unpaired";
  contentStatus: "unchanged" | "en_modified" | "zh_modified" | "both_modified";
  structureFlags: Flag[];
  tombstones: {
    lang: Lang;
    blockId: string;
    deletedAt: string;
    removed?: Block;
    baselineSnapshotRef?: string;
  }[];
  syncBaseline?: {
    baselineId: string;
    enFullHash: string;
    zhFullHash: string;
    syncedAt: string;
  };
  initial: [string, string];
};
export type Note = {
  id: string;
  blockId: string;
  groupId: string;
  quote: string;
  start: number;
  end: number;
  prefix: string;
  suffix: string;
  body: string;
  baseFileRevisionId: string;
  anchorState: "attached" | "needs_reanchor";
  status:
    | "paused"
    | "queued"
    | "in_progress"
    | "awaiting_review"
    | "resolved"
    | "failed";
  ai: boolean;
  stale?: boolean;
};
export type Proposal = Omit<z.infer<typeof modification>, "operation"> &
  (
    | {
        operation: z.infer<typeof modification>["operation"];
        structure?: never;
      }
    | { operation: "insert_block" | "delete_block"; structure: Structure }
  ) & {
    translation?: TranslationProposal;
    proposalId: string;
    baseRevisionId: string;
    targetBlockIds: string[];
    expectedSourceHash: string;
    sourcePatch: string;
    dependencies: string[];
    atomicGroupId: string;
    decision: "pending" | "accepted" | "rejected";
    validationStatus: "valid" | "stale" | "conflicted" | "invalid";
    applyStatus: "not_applied" | "applying" | "applied" | "failed";
    appliedRevisionId?: string;
  };
export type PendingChangeset = {
  role: "writer" | "translator";
  runId: string;
  structuralVersions?: Record<string, string>;
  contextChanged: boolean;
  status:
    | "pending"
    | "partially_applied"
    | "completed"
    | "stale"
    | "conflicted"
    | "rejected";
  proposals: Proposal[];
  notes: string[];
};
export type RunSnapshot = {
  previousSources?: Record<string, string[]>;
  decompose?: string;
  wordEpoch?: string;
  plan?: Structure[];
  outline?: OutlineData;
  runId: string;
  role: Task["role"];
  locks?: Record<string, TranslationLock>;
  allowedBlockIds: string[];
  blocks: Block[];
  counterparts: Block[];
  protectedNodes: { id: string; raw: string }[];
  annotations: Note[];
  versions: Record<string, string>;
  glossary: Record<string, string>;
};
export type Session = {
  provider: string;
  version: string;
  projectId: string;
  role: Task["role"] | "analyst";
  permissionMode: "structured_readonly";
  sandbox: "read-only";
  thread_id: string;
};
export type Run = {
  selection?: ModelChoice;
  contextDigest?: string;
  runId: string;
  snapshotHash?: string;
  session?: Session;
  status:
    | "queued"
    | "preparing"
    | "running"
    | "collecting"
    | "validating"
    | "failed"
    | "succeeded"
    | "cancelling"
    | "cancelled";
  role: Task["role"];
  provider: Task["provider"];
  notes: string[];
};
export type LogEvent = {
  seq: number;
  runId: string;
  type: string;
  message: string;
};
export type State = {
  guarded?: boolean;
  termCandidates?: TermCandidate[];
  dismissedTerms?: string[];
  chat?: ChatTurn[];
  terminalRuns?: {
    runId: string;
    created: string;
    role: import("./agents").AgentRole;
    provider: string;
    binding: string;
    model: string;
    reasoningEffort?: string;
  }[];
  bindings?: Bindings;
  research?: Research;
  rebuttal?: RebuttalCase;
  exports?: Record<string, string>;
  documentId?: string;
  format?: "docx" | "latex";
  wordName?: string;
  wordEpoch?: string;
  wordBase?: string;
  wordProtection?: string[];
  lastExport?: string;
  outline?: OutlineData;
  macros: Record<Lang, Record<string, string>>;
  entries?: Entries;
  mirrorEntries?: Entries;
  schemaVersion?: number;
  readOnly?: boolean;
  jobs?: TranslationJob[];
  termVersion?: number;
  projectId: string;
  name: string;
  revision: number;
  blocks: Block[];
  groups: AlignmentGroup[];
  versions: Record<string, string>;
  instances: string[];
  diagnostics: string[];
  bib: Record<string, Record<string, string>>;
  notes: Note[];
  glossary: Record<string, string>;
  changesets: PendingChangeset[];
  runs: Run[];
  recovery?: string[];
};
export { members, pending } from "./view";

export type Entries = Partial<Record<Lang, string>>;
export type Graphic = { name: string; page: number; assetId?: string };
export type TableIR = {
  columns: string[];
  rows: {
    rule: number[][];
    cells: { nodes: NodeIR[]; span: number; align: string }[];
  }[];
};
export type TranslationState =
  | "missing"
  | "seeded"
  | "draft"
  | "accepted"
  | "stale"
  | "excluded"
  | "unsupported";
export type TranslationLock = {
  wordEpoch?: string;
  groupId: string;
  section: string;
  source: Lang;
  readSet: Record<string, string>;
  writeSet: Record<string, string>;
  mapping: string;
  baseline: string;
  terms: string;
  seeded: boolean;
};
export type TranslationProposal = {
  lock: TranslationLock;
  spans: { span: number; text: string }[];
  risks: string[];
  version: string;
};
export type SectionBatch = {
  id: string;
  section: string;
  groups: string[];
  locks: Record<string, string>;
  attempts: number;
  runId?: string;
  status: "queued" | "running" | "failed" | "done";
  error?: string;
};
export type TranslationJob = {
  selection?: ModelChoice;
  binding?: string;
  id: string;
  provider: Task["provider"];
  source: Lang;
  scope: "group" | "section" | "all" | "pending";
  batches: SectionBatch[];
  status: "active" | "paused" | "cancelled" | "done" | "failed";
};
export const mirrorInput = write
  .extend({ directory: z.string().min(1).max(120).optional() })
  .strict();
export const groupInput = write.extend({ group: id }).strict();
export const jobInput = write
  .extend({
    selection: modelChoice.optional(),
    provider: agentId,
    binding: hash.optional(),
    remoteConsent: z.literal(true).optional(),
    source: z.enum(["en", "zh"]),
    scope: z.enum(["group", "section", "all", "pending"]),
    group: id.optional(),
  })
  .strict();
export const jobControl = write
  .extend({
    job: id,
    binding: hash.optional(),
    action: z.enum(["pause", "resume", "cancel", "retry"]),
    remoteConsent: z.literal(true).optional(),
  })
  .strict();
export const reviewInput = write
  .extend({
    confirmSync: z.literal(true).optional(),
    section: str,
    items: z.array(z.strictObject({ id, version: hash })).min(1),
    single: z.boolean().optional(),
    decision: z.enum(["accepted", "rejected"]),
  })
  .strict();

export const connection = z.strictObject({
  mode: z.enum(["cloud_https", "local_endpoint"]),
  endpoint: z.string().max(512),
  model: z.string().regex(/^[a-zA-Z0-9._:/-]{1,128}$/),
  timeoutMs: z.int().min(1000).max(180000),
  maxTokens: z.int().positive().max(32000),
  maxBytes: z.int().min(1024).max(4000000),
  pricePerMillion: z.number().nonnegative().max(100000),
  maxCost: z.number().nonnegative().max(1000),
});
export type Connection = z.infer<typeof connection>;
export type ProviderInfo = {
  localEndpoint?: boolean;
  trusted?: boolean;
  label?: string;
  binding?: string;
  profile?: ModelProfile;
  verified?: VerifiedCapabilities;
  protocol?: string;
  name: Task["provider"];
  version: string;
  status: string;
  path?: string;
  level: "L1" | "L2" | "L3" | "模拟";
  target: string;
  ready: boolean;
};
export const agentUI = z.strictObject({
  activeRole: z.enum(roles).optional(),
  choices: z.partialRecord(z.enum(roles), roleChoice).optional(),
  view: z.enum(["chat", "terminal"]),
  transport: z.record(agentId, z.enum(["acp", "cli", "auto"])),
});
export type AgentUI = z.infer<typeof agentUI>;
export type TerminalFrame = {
  type: "stdout" | "stderr" | "resume" | "status" | "error" | "done";
  text: string;
};
export type Directory = {
  ui?: AgentUI;
  mode?: "strict" | "trusted";
  items: ProviderInfo[];
  connection?: Connection;
  binding?: string;
  credential?: string;
};
export const buildInput = z.strictObject({ lang: z.enum(["en", "zh"]) });
export type Diagnostic = {
  manual?: boolean;
  message: string;
  file?: string;
  line?: number;
  blockId?: string;
};
export type BuildView = {
  assetId?: string;
  name: string;
  status: "当前版本" | "可能过期" | "编译失败" | "暂无终稿";
  diagnostics: Diagnostic[];
  buildId?: string;
  busy?: Lang;
  missing?: string[];
};

export const createInput = z.strictObject({
  parent: str,
  name: z
    .string()
    .max(96)
    .regex(/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _.-]*$/u),
  template: z.enum(["general", "icml", "ieee", "blank"]),
});
export type Creation = z.infer<typeof createInput>;
const item = z.strictObject({ id, text: z.string().trim().min(1).max(2000) });
const links = z.array(id).max(100);
const bilingual = item.extend({ en: z.string().max(2000) });
const claim = bilingual.extend({ evidence: links, gaps: links });
const evidence = item.extend({
  kind: z.enum(["log", "result", "reference", "fact"]),
  confirmed: z.boolean(),
  file: z.strictObject({ relative: str, hash }).optional(),
});
const gap = item.extend({ kind: z.enum(["experiment", "data", "literature"]) });
const contribution = item.extend({ evidence: links });
const node = claim.extend({
  purpose: str,
  claims: links,
  questions: links,
  contributions: links,
});
export const outline = z
  .strictObject({
    questions: z.array(item),
    claims: z.array(claim),
    evidence: z.array(evidence),
    contributions: z.array(contribution),
    gaps: z.array(gap),
    nodes: z.array(node),
  })
  .superRefine((o, ctx) => {
    const all = new Set<string>();
    for (const row of Object.values(o).flat()) {
      if (all.has(row.id))
        ctx.addIssue({ code: "custom", message: "重复身份" });
      all.add(row.id);
    }
    for (const row of [...o.claims, ...o.contributions, ...o.nodes]) {
      for (const key of [
        "questions",
        "claims",
        "evidence",
        "gaps",
        "contributions",
      ] as const) {
        const refs = (row as Partial<OutlineNode>)[key] ?? [];
        if (
          new Set(refs).size !== refs.length ||
          refs.some((k) => !o[key].some((v) => v.id === k))
        )
          ctx.addIssue({ code: "custom", message: "关联无效" });
      }
    }
  });
export type ResearchQuestion = z.infer<typeof item>;
export type Claim = z.infer<typeof claim>;
export type Evidence = z.infer<typeof evidence>;
export type Gap = z.infer<typeof gap>;
export type Contribution = z.infer<typeof contribution>;
export type OutlineNode = z.infer<typeof node>;
export type OutlineData = z.infer<typeof outline>;
export const outlineInput = write.extend({ outline }).strict();
export const draftInput = write.extend({ node: id, en: id, zh: id }).strict();
const paragraphText = z
  .string()
  .trim()
  .min(1)
  .max(5000)
  .refine((x) => x.isWellFormed() && !/[\\{}$%&#_^~\x00-\x1f]/.test(x));
export const insertInput = write
  .extend({
    en: id,
    zh: id,
    paragraphs: z
      .array(z.strictObject({ en: paragraphText, zh: paragraphText }))
      .min(1)
      .max(50),
  })
  .strict();
export const deleteInput = write.extend({ blockId: id }).strict();
export type InsertionSlot = {
  insertionSlotId: string;
  leftBlockId: string;
  rightBlockId: string | null;
  parentSectionId: string | null;
  targetFileId: string;
  plannedBlockId: string;
  text: string;
};
export type Impact = {
  references: string[];
  labels: string[];
  math: number;
  annotations: string[];
  pending: string[];
  oppositeModified: boolean;
};
export type Structure = {
  operationId: string;
  sequence: number;
  mapping: string;
} & (
  | {
      kind: "insert_block";
      en: InsertionSlot;
      zh: InsertionSlot;
      node?: string;
      claim?: string;
      evidence: string[];
      evidenceStatus: "gap" | "confirmed" | "manual";
      outlineHash?: string;
    }
  | { kind: "delete_block"; impact: Impact; impactHash: string }
);

export type SkillView = z.infer<typeof skillRef> & {
  source?: {
    repo: string;
    revision: string;
    license: string;
    stars: number;
    path: string;
  };
  title: string;
  text: string;
  role: "writer" | "reviewer";
  status: "builtin" | "trusted" | "changed" | "untrusted";
  path?: string;
};

export type Reviewer = {
  id: string;
  name: string;
  source: string;
  originalQuote: string;
  hash: string;
};
export type ReviewItem = {
  id: string;
  reviewers: string[];
  issue: string;
  originalQuote: string;
  plan?: string;
  intent?: "edit" | "explain";
  blockId?: string;
  planHash?: string;
  noteId?: string;
  appliedRevisionIds: string[];
  boundHash?: string;
  reply?: string;
  evidence: string[];
  evidenceHash?: string;
  status: "待规划" | "计划已确认" | "待修改" | "待核验" | "待回复" | "已核验";
  confirmed?: boolean;
};
export type ResponseLetter = { items: ReviewItem[] };
export type Round = {
  id: string;
  name: string;
  reviewers: Reviewer[];
  letter: ResponseLetter;
};
export type SubmissionVersion = {
  id: string;
  name: string;
  versions: Record<string, string>;
  rounds: Round[];
};
export type RebuttalCase = {
  id: string;
  documentId: string;
  submissions: SubmissionVersion[];
};
const brief = z.string().trim().min(1).max(300);
export const reviewImport = write
  .extend({
    submission: brief,
    round: brief,
    reviewer: brief,
    source: brief,
    originalQuote: str.refine((v) => !!v.trim()),
  })
  .strict();
export const arrangeItems = write
  .extend({
    round: id,
    items: z.array(id).min(1),
    issues: z.array(str).min(1).max(50),
  })
  .strict();
export const responsePlan = write
  .extend({
    item: id,
    plan: str.refine((v) => !!v.trim()),
    intent: z.enum(["edit", "explain"]),
    blockId: id.optional(),
    confirm: z.literal(true),
  })
  .strict();
export const responseDispatch = write.extend({ item: id }).strict();
export const responseBody = write
  .extend({ item: id, reply: str, evidence: z.array(id), confirm: z.boolean() })
  .strict();
export const exportLetter = write
  .extend({
    round: id,
    format: z.enum(["md", "tex"]),
    final: z.boolean(),
    overwriteHash: hash.optional(),
  })
  .strict();
export const exportWord = write
  .extend({ lang: z.enum(["en", "zh"]), overwriteHash: hash.optional() })
  .strict();

export const termPair = z.strictObject({
  en: z.string().trim().min(1).max(180),
  zh: z.string().trim().min(1).max(180),
});
export type TermCandidate = z.infer<typeof termPair> & {
  origin: "标题" | "强调" | "缩写" | "AI";
  group?: string;
};
export const spanEdit = write
  .extend({
    expectedSourceHash: hash,
    spans: z
      .array(z.strictObject({ span: z.int().nonnegative(), text: str }))
      .min(1)
      .max(500),
  })
  .strict();
export type ChatRef = { blockId: string; hash: string; quote?: string };
export type ChatTurn = {
  native?: boolean;
  usedPastedDirectory?: boolean;
  reasoningEffort?: string;
  reasoningSummary?: string;
  reportedModel?: string;
  id: string;
  conversation: string;
  role: import("./agents").AgentRole;
  provider: string;
  model: string;
  request: string;
  answer: string;
  refs: ChatRef[];
  notes: string[];
  thread?: string;
  binding?: string;
};

import { constants, type BigIntStats } from "node:fs";
import { lstat, mkdir, open, realpath, rename, rmdir, unlink } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { arr, compile, lit, obj, oneOf, opt, str, union, unknown, type Static } from "@earendil-works/pi-schema";

const thoughtDays = 5;
const evidenceDays = 21;
const traitDays = 60;
const traitLimit = 6;
const thoughtLimit = 4;
const fileLimit = 64 * 1024;
const dayMs = 86_400_000;
const memoryFile = "memory.json";

const dateSchema = str({ format: "date" });
const sourceSchema = str({
  pattern: "^(video:BV[A-Za-z0-9]{10}|dm:(key|seq):[1-9][0-9]{0,19}|comment:[1-9][0-9]{0,19}:[1-9][0-9]{0,19})$",
});
const evidenceSchema = obj({ date: dateSchema, source: sourceSchema });
const singleLine = { minLength: 1, pattern: "^[^\\x00-\\x1f\\x7f-\\x9f\\u2028\\u2029]+$" };
const topicSchema = str({ ...singleLine, maxLength: 24 });
const thoughtFields = { topic: topicSchema, text: str({ ...singleLine, maxLength: 60 }) };
const traitFields = { topic: topicSchema, direction: oneOf(["prefer", "avoid"]), text: str({ ...singleLine, maxLength: 80 }) };
const memorySchema = obj({
  version: lit(1),
  lastApplied: opt(dateSchema),
  thoughts: arr(obj({ ...thoughtFields, evidence: evidenceSchema }), { maxItems: thoughtLimit }),
  traits: arr(obj({
    ...traitFields,
    basis: arr(evidenceSchema, { minItems: 3, maxItems: 3 }),
    latest: evidenceSchema,
  }), { maxItems: traitLimit }),
  pending: arr(obj({ ...traitFields, evidence: evidenceSchema }), { maxItems: evidenceDays }),
  recentSources: arr(evidenceSchema, { maxItems: 2 * traitDays }),
});
const isMemory = compile(memorySchema).check;
const isProposal = compile(obj({ thought: opt(unknown()), trait: opt(unknown()) })).check;
const sourceHandle = str({ maxLength: 24 });
const isThought = compile(union([
  obj({ ...thoughtFields, source: sourceHandle }),
  obj({ topic: topicSchema, close: lit(true) }),
])).check;
const isTrait = compile(obj({ ...traitFields, source: sourceHandle })).check;
const isSource = compile(sourceSchema).check;

type Memory = Static<typeof memorySchema>;
type Evidence = Static<typeof evidenceSchema>;
type Snapshot = { directoryId: string; version?: string; value: Memory };
type CleanText = (text: string) => string;

function within(date: string, today: string, days: number) {
  const age = (Date.parse(today) - Date.parse(date)) / dayMs;
  return age >= 0 && age < days;
}

function activeMemory(memory: Memory, today: string): Memory {
  return {
    ...memory,
    thoughts: memory.thoughts.filter(thought => within(thought.evidence.date, today, thoughtDays + 1)),
    traits: memory.traits.filter(trait => within(trait.latest.date, today, traitDays)),
    pending: memory.pending.filter(note => within(note.evidence.date, today, evidenceDays)),
    recentSources: memory.recentSources.filter(evidence => within(evidence.date, today, traitDays)),
  };
}

export function recallNightMemory(snapshot: Snapshot | undefined, today: string, clean: CleanText) {
  if (!snapshot) return { traits: [], thoughts: [] };
  const active = activeMemory(snapshot.value, today);
  return {
    traits: active.traits.map(({ topic, direction, text }) => ({ topic: clean(topic), direction, text: clean(text) })),
    thoughts: active.thoughts.map(({ topic, text }) => ({ topic: clean(topic), text: clean(text) })),
  };
}

function normalizedTopic(text: string) {
  return text.normalize("NFKC").trim().replace(/ +/g, " ").toLowerCase();
}

function applyProposal(memory: Memory, today: string, proposal: unknown, sources: ReadonlyMap<string, string>, clean: CleanText) {
  const next = activeMemory(memory, today);
  let rejected = 0;
  let changed = false;
  if (proposal !== undefined && !isProposal(proposal)) return { next, rejected: 1, changed };
  const draft = proposal === undefined ? {} : proposal;
  const used = new Set([
    ...next.recentSources,
    ...next.traits.flatMap(trait => [...trait.basis, trait.latest]),
  ].map(evidence => evidence.source));
  const accepted = new Map<string, Evidence>();
  const evidenceFor = (handle: string) => {
    const source = sources.get(handle);
    if (isSource(source) && !used.has(source)) return { date: today, source };
  };
  const saveEvidence = (evidence: Evidence) => {
    accepted.set(evidence.source, evidence);
    changed = true;
  };

  if (draft.thought !== undefined) {
    const thought = draft.thought;
    if (!isThought(thought)) {
      rejected += 1;
    } else {
      const topic = normalizedTopic(clean(thought.topic));
      const previous = next.thoughts.find(entry => normalizedTopic(entry.topic) === topic);
      if ("close" in thought) {
        if (previous) {
          next.thoughts = next.thoughts.filter(entry => entry !== previous);
          changed = true;
        }
      } else {
        const text = clean(thought.text).trim();
        const evidence = evidenceFor(thought.source);
        if (!evidence || !topic || !text) {
          rejected += 1;
        } else if (previous?.text !== text) {
          next.thoughts = [...next.thoughts.filter(entry => entry !== previous), { topic, text, evidence }]
            .sort((a, b) => a.evidence.date.localeCompare(b.evidence.date)).slice(-thoughtLimit);
          saveEvidence(evidence);
        }
      }
    }
  }

  if (draft.trait !== undefined) {
    const trait = draft.trait;
    if (!isTrait(trait)) {
      rejected += 1;
    } else {
      const topic = normalizedTopic(clean(trait.topic));
      const text = clean(trait.text).trim();
      const evidence = evidenceFor(trait.source);
      if (!evidence || !topic || !text) {
        rejected += 1;
      } else {
        const { direction } = trait;
        const prior = next.traits.find(entry => normalizedTopic(entry.topic) === topic);
        if (prior?.direction === direction && prior.text === text) {
          next.traits = next.traits.map(entry => entry === prior ? { ...prior, latest: evidence } : entry);
        } else {
          const matching = next.pending.filter(note => normalizedTopic(note.topic) === topic &&
            note.direction === direction && note.evidence.source !== evidence.source &&
            note.evidence.date < today && (!prior || note.evidence.date > prior.latest.date));
          const basis = [...new Map(matching.map(note => [note.evidence.source, note.evidence])).values()]
            .sort((a, b) => a.date.localeCompare(b.date));
          const byDate = [...new Map(basis.map(item => [item.date, item])).values()];
          if (byDate.length >= 2) {
            next.traits = [...next.traits.filter(entry => entry !== prior), {
              topic, direction, text, basis: [...byDate.slice(-2), evidence], latest: evidence,
            }].sort((a, b) => a.latest.date.localeCompare(b.latest.date)).slice(-traitLimit);
            next.pending = next.pending.filter(note => normalizedTopic(note.topic) !== topic);
          } else {
            next.pending.push({ topic, direction, text, evidence });
          }
        }
        saveEvidence(evidence);
      }
    }
  }

  next.recentSources.push(...accepted.values());
  next.lastApplied = today;
  return { next, rejected, changed };
}

function fileVersion(info: BigIntStats) {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}:${info.nlink}`;
}

function missing(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function workspaceId(workspace: string) {
  if (!isAbsolute(workspace) || await realpath(workspace) !== workspace) throw new Error("invalid_memory_workspace");
  const directory = await lstat(workspace, { bigint: true });
  const uid = process.getuid?.();
  if (!directory.isDirectory() || (directory.mode & 0o077n) !== 0n ||
      (uid !== undefined && directory.uid !== BigInt(uid))) throw new Error("invalid_memory_workspace");
  return `${directory.dev}:${directory.ino}`;
}

export async function loadNightMemory(workspace: string): Promise<Snapshot> {
  const directoryId = await workspaceId(workspace);
  const path = join(workspace, memoryFile);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch((error: unknown) => { if (!missing(error)) throw error; });
  if (!file) return { directoryId, value: { version: 1, thoughts: [], traits: [], pending: [], recentSources: [] } };
  try {
    const info = await file.stat({ bigint: true });
    if (!info.isFile() || info.nlink !== 1n || info.uid !== BigInt(process.getuid?.() ?? -1) ||
        (info.mode & 0o077n) !== 0n || info.size > BigInt(fileLimit)) throw new Error("unsafe_memory_file");
    const bytes = Buffer.alloc(Number(info.size) + 1);
    let read = 0;
    while (read < bytes.length) {
      const { bytesRead } = await file.read(bytes, read, bytes.length - read, read);
      if (!bytesRead) break;
      read += bytesRead;
    }
    const version = fileVersion(info);
    if (read !== Number(info.size) || fileVersion(await file.stat({ bigint: true })) !== version ||
        fileVersion(await lstat(path, { bigint: true })) !== version) throw new Error("memory_changed");
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, read)));
    if (!isMemory(value)) throw new Error("invalid_memory");
    return { directoryId, version, value };
  } finally {
    await file.close();
  }
}

export async function saveNightMemory(workspace: string, snapshot: Snapshot, today: string, proposal: unknown,
  sources: ReadonlyMap<string, string>, clean: CleanText) {
  if (snapshot.value.lastApplied && snapshot.value.lastApplied >= today) return { status: "already_applied" as const };
  const { next, rejected, changed } = applyProposal(snapshot.value, today, proposal, sources, clean);
  const fields = ["thoughts", "traits", "pending", "recentSources"] as const;
  if (!changed && fields.every(field => next[field].length === snapshot.value[field].length)) {
    return { status: "unchanged" as const, rejected };
  }
  if (!isMemory(next)) return { status: "invalid_update" as const };
  const contents = JSON.stringify(next, null, 2) + "\n";
  if (Buffer.byteLength(contents) > fileLimit) return { status: "invalid_update" as const };
  if (await workspaceId(workspace).catch(() => undefined) !== snapshot.directoryId) return { status: "edit_conflict" as const };

  const lock = join(workspace, ".bili-whale-memory.lock");
  const staged = join(lock, memoryFile);
  await mkdir(lock, { mode: 0o700 });
  try {
    const file = await open(staged, "wx", 0o600);
    try {
      await file.writeFile(contents);
      await file.sync();
    } finally {
      await file.close();
    }
    const current = await loadNightMemory(workspace).catch(() => undefined);
    if (current?.directoryId !== snapshot.directoryId || current.version !== snapshot.version) {
      return { status: "edit_conflict" as const };
    }
    await rename(staged, join(workspace, memoryFile));
    const directory = await open(workspace, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
    return { status: "saved" as const, thoughts: next.thoughts.length, traits: next.traits.length,
      pending: next.pending.length, rejected };
  } finally {
    try {
      await unlink(staged).catch((error: unknown) => { if (!missing(error)) throw error; });
    } finally {
      await rmdir(lock);
    }
  }
}

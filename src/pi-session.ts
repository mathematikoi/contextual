/**
 * pi session-file (JSONL) reading and replaying into the memory store.
 * Session format from pi's session-format.md: one JSON object per line,
 * entries chains via id/parentId. Assistant messages carry toolCall blocks;
 * memory.* tool calls are the write path we replay with entry-id provenance.
 */
import type { MemStore } from "./store.js";

export interface PiEntry {
  type: string;
  id: string;
  parentId?: string | null;
  timestamp?: string;
  message?: {
    role: string;
    content: unknown;
  };
  summary?: string;
  firstKeptEntryId?: string;
  [k: string]: unknown;
}

export interface ToolCall {
  tool: "memory.assert" | "memory.supersede";
  args: Record<string, unknown>;
  entryId: string;
}

export interface Session {
  header: Record<string, unknown>;
  entries: PiEntry[];
  /** Message text, flattened, per entry id (for compaction seed matching). */
  textById: Map<string, string>;
  entryIds: Set<string>;
}

export function parseSession(text: string): Session {
  const lines = text.split("\n").filter((l) => l.trim());
  const objects = lines.map((l) => JSON.parse(l));
  const header = objects[0] as Record<string, unknown>;
  const entries = objects.slice(1) as PiEntry[];
  const textById = new Map<string, string>();
  const entryIds = new Set<string>();
  for (const e of entries) {
    entryIds.add(e.id);
    // normalize message content to text for seed matching
    let t = "";
    if (e.message) {
      const content = Array.isArray(e.message.content) ? e.message.content : [e.message.content];
      for (const c of content as any[]) {
        if (typeof c === "string") t += c + "\n";
        else if (c?.type === "text") t += c.text + "\n";
        else if (c?.type === "toolCall") t += `${c.name}(${JSON.stringify(c.arguments)})\n`;
      }
    }
    if (e.summary) t += e.summary + "\n";
    textById.set(e.id, t);
  }
  return { header, entries, textById, entryIds };
}

/** Extract memory tool calls in order, keyed to the assistant entry they were made in. */
export function memoryCalls(session: Session): ToolCall[] {
  const calls: ToolCall[] = [];
  for (const e of session.entries) {
    if (e.type !== "message" || !e.message || e.message.role !== "assistant") continue;
    const content = Array.isArray(e.message.content) ? e.message.content : [e.message.content];
    for (const c of content as any[]) {
      if (c?.type === "toolCall" && typeof c.name === "string" && c.name.startsWith("memory.")) {
        if (c.name !== "memory.assert" && c.name !== "memory.supersede") {
          throw new Error(`unknown memory tool: ${c.name}`);
        }
        calls.push({ tool: c.name, args: c.arguments, entryId: e.id });
      }
    }
  }
  return calls;
}

/** The write path: replay every memory tool call with its true origin entry id. */
export function replay(kb: MemStore, session: Session): { kb: MemStore; calls: ToolCall[] } {
  const sessionId = String(session.header.id ?? "unknown-session");
  const calls = memoryCalls(session);
  for (const call of calls) {
    if (call.tool === "memory.assert") {
      kb.assert({
        session: sessionId,
        entryId: call.entryId,
        s: String(call.args.s),
        p: String(call.args.p),
        o: String(call.args.o),
        model: (call.args.model as string) ?? undefined,
        confidence: (call.args.confidence as number) ?? undefined,
      });
    } else {
      kb.supersede({
        session: sessionId,
        entryId: call.entryId,
        by: String(call.args.by),
        dead: (call.args.dead as string[]) ?? String(call.args.dead),
        rationale: call.args.rationale as string,
        model: call.args.model as string,
      });
    }
  }
  return { kb, calls };
}

/** Kept tail: entries from firstKeptEntryId of the last compaction onwards (text only). */
export function keptTail(session: Session): { text: string; after: string | null } {
  const compactions = session.entries.filter((e) => e.type === "compaction");
  const last = compactions[compactions.length - 1];
  if (!last) return { text: "", after: null };
  // retain-none compaction: nothing kept, everything rides on the summary
  if (last.firstKeptEntryId === last.id) return { text: "", after: null };
  const kept = session.entries.slice(session.entries.findIndex((e) => e.id === last.firstKeptEntryId));
  return {
    text: kept.map((e) => session.textById.get(e.id) ?? "").join("\n"),
    after: last.firstKeptEntryId ?? null,
  };
}

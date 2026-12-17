/**
 * The OpenCode harness.
 *
 * Session ingestion: OpenCode exposes a session to plugins as
 * `ctx.session.context({ sessionID })` (SessionMessageInfo[]) and users can
 * export the same shape as JSON. Assistant `tool` parts carry the memory tool
 * calls in `state.input`; message ids (msg_...) are the receipts.
 *
 * Mounting lives in src/harness/opencode-plugin.ts (the V2 plugin).
 */
import type { HarnessDefinition, Session, SessionEntry, ToolCall } from "./types.js";

/** The subset of OpenCode's SessionMessageInfo this adapter reads. */
export interface OcMessage {
  id: string;
  type: string;
  time?: { created?: number };
  /** user / synthetic messages */
  text?: string;
  /** assistant messages */
  content?: Array<{
    type: string;
    text?: string;
    name?: string;
    state?: { status?: string; input?: Record<string, unknown> };
  }>;
  /** compaction messages */
  summary?: string;
  status?: string;
  [k: string]: unknown;
}

/** OpenCode registers `memory.assert` as `memory_assert` (dots are not tool-name characters). */
export function normalizeToolName(name: string): string {
  if (name === "memory_assert" || name === "memory.assert") return "memory.assert";
  if (name === "memory_supersede" || name === "memory.supersede") return "memory.supersede";
  return name;
}

const TOOL_NAMES: Record<string, ToolCall["tool"]> = {
  "memory.assert": "memory.assert",
  "memory.supersede": "memory.supersede",
};

/** Message types that can carry knowledge or receipts. */
const KEPT_TYPES = new Set(["user", "assistant", "synthetic", "compaction"]);

function textOf(m: OcMessage): string {
  const out: string[] = [];
  if (typeof m.text === "string") out.push(m.text);
  const content = Array.isArray(m.content) ? m.content : [];
  for (const c of content) {
    if (c.type === "text" && c.text) out.push(c.text);
    else if (c.type === "tool" && c.name) out.push(`${c.name}(${JSON.stringify(c.state?.input ?? {})})`);
  }
  if (m.summary) out.push(m.summary);
  return out.join("\n");
}

/** A memory call is replayable only when its arguments are well-formed. */
function validMemoryCall(tool: ToolCall["tool"], args: Record<string, unknown>): boolean {
  if (tool === "memory.assert") {
    return ["s", "p", "o"].every((k) => typeof args[k] === "string" && (args[k] as string).length > 0);
  }
  const deadOk =
    typeof args.dead === "string" && args.dead.length > 0
      ? true
      : Array.isArray(args.dead) && args.dead.length > 0 && args.dead.every((d) => typeof d === "string" && d.length > 0);
  return typeof args.by === "string" && args.by.length > 0 && deadOk;
}

/**
 * Normalize assistant content into the neutral entry content: text parts stay
 * text, memory tool parts become pi-shaped toolCall entries so the shared
 * replay path (memoryCalls) reads every harness identically. Only completed
 * calls with well-formed arguments replay: a streaming/error/malformed part has
 * no trustworthy input to attribute, and one bad call must not poison the rest
 * of the session.
 */
function contentOf(m: OcMessage): unknown {
  if (m.type === "assistant") {
    const content = Array.isArray(m.content) ? m.content : [];
    const modelId = (m.model as { id?: string } | undefined)?.id;
    const parts: unknown[] = [];
    for (const c of content) {
      if (c.type === "text" && c.text) parts.push({ type: "text", text: c.text });
      else if (c.type === "tool") {
        if (c.state?.status !== "completed") continue;
        const name = normalizeToolName(c.name ?? "");
        const tool = TOOL_NAMES[name];
        if (!tool) continue; // memory.query and non-memory tools are not replayable writes
        const input = (c.state?.input ?? {}) as Record<string, unknown>;
        if (!validMemoryCall(tool, input)) continue;
        const args = modelId && input.model === undefined ? { ...input, model: modelId } : input;
        parts.push({ type: "toolCall", name, arguments: args });
      }
    }
    return parts;
  }
  if (typeof m.text === "string") return m.text;
  if (Array.isArray(m.content)) {
    return m.content
      .map((c) => (typeof c === "string" ? c : c?.type === "text" ? c.text : ""))
      .filter(Boolean)
      .join("\n");
  }
  return m.summary ?? "";
}

/** Convert an OpenCode message list into the neutral session the engine reads. */
export function sessionFromMessages(messages: readonly OcMessage[], sessionId = "unknown-session"): Session {
  const entries: SessionEntry[] = [];
  const textById = new Map<string, string>();
  const entryIds = new Set<string>();
  for (const m of messages) {
    if (!m || !KEPT_TYPES.has(m.type)) continue;
    entryIds.add(m.id);
    textById.set(m.id, textOf(m));
    if (m.type === "compaction") {
      // OpenCode compactions are retain-none; the pi convention for that is
      // firstKeptEntryId === the compaction's own id.
      entries.push({
        type: "compaction",
        id: m.id,
        summary: m.summary ?? "",
        firstKeptEntryId: (m as any).firstKeptEntryId ?? (m as any).firstKeptMessageID ?? m.id,
      });
    } else {
      entries.push({
        type: "message",
        id: m.id,
        timestamp: m.time?.created ? new Date(m.time.created).toISOString() : undefined,
        message: { role: m.type, content: contentOf(m) },
      });
    }
  }
  return { header: { id: sessionId }, entries, textById, entryIds };
}

/** Read an exported session: SessionMessageInfo[] or { session, messages }. */
export function parseSessionExport(text: string): Session {
  const parsed = JSON.parse(text);
  if (Array.isArray(parsed)) return sessionFromMessages(parsed);
  if (parsed && typeof parsed === "object" && Array.isArray(parsed.messages)) {
    const wrapper = parsed as {
      id?: string;
      info?: { id?: string };
      session?: { id?: string };
      messages: OcMessage[];
    };
    return sessionFromMessages(wrapper.messages, wrapper.info?.id ?? wrapper.session?.id ?? wrapper.id ?? "unknown-session");
  }
  throw new Error("OpenCode session export: expected SessionMessageInfo[] or { session, messages }");
}

export const opencodeHarness: HarnessDefinition = {
  id: "opencode",
  label: "OpenCode",
  prefix: "oc",
  namespace: "https://contextual.project/ns/oc#",
  receiptPrefix: "oc:entry:",
  memoryDir: ".opencode/memory",
  capabilities: {
    tools: true,
    commands: true,
    contextHook: true,
    compactionHook: true,
    idleExtraction: true,
  },
  session: {
    extension: ".json",
    format: "OpenCode SessionMessageInfo[] as JSON",
    parse: parseSessionExport,
  },
};

export { TOOL_NAMES };

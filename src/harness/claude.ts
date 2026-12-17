/**
 * The Claude Code harness.
 *
 * Session ingestion: Claude Code writes a transcript as JSONL, one object per
 * line. Assistant messages carry `tool_use` blocks; memory writes appear as
 * `mcp__<server>__memory_assert` / `...memory_supersede`, whose `id` (the
 * `toolu_...` id) is also what the MCP server receives in `_meta`. We keep the
 * prose and each memory call as separate entries so the call's receipt is its
 * tool-use id, matching the live write exactly.
 *
 * Mounting is the generated plugin bundle (src/plugin.ts): hooks + MCP server.
 */
import type { HarnessDefinition, Session, SessionEntry, ToolCall } from "./types.js";

interface ClaudeBlock {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
}

interface ClaudeLine {
  type?: string;
  uuid?: string;
  parentUuid?: string | null;
  timestamp?: string;
  sessionId?: string;
  summary?: string;
  leafUuid?: string;
  message?: { role?: string; content?: string | ClaudeBlock[] };
  [k: string]: unknown;
}

/** Memory writes are MCP tools, optionally plugin-scoped (`mcp__plugin_x_y__...`). */
const MEMORY_TOOL = /(?:^|__)memory_(assert|supersede)$/;

export function claudeMemoryTool(name: string): ToolCall["tool"] | null {
  const m = MEMORY_TOOL.exec(name);
  if (!m) return null;
  return m[1] === "assert" ? "memory.assert" : "memory.supersede";
}

function blocksOf(content: string | ClaudeBlock[] | undefined): ClaudeBlock[] {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  return Array.isArray(content) ? content : [];
}

function textOf(blocks: ClaudeBlock[]): string {
  return blocks
    .map((b) =>
      b.type === "text" ? b.text ?? "" : b.type === "tool_use" ? `${b.name}(${JSON.stringify(b.input ?? {})})` : ""
    )
    .filter(Boolean)
    .join("\n");
}

export function parseClaudeSession(text: string): Session {
  const entries: SessionEntry[] = [];
  const textById = new Map<string, string>();
  const entryIds = new Set<string>();
  let header: Record<string, unknown> = {};

  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    const line = JSON.parse(raw) as ClaudeLine;

    if (line.type === "summary") {
      const id = line.uuid ?? line.leafUuid ?? `summary-${entries.length}`;
      const summary = line.summary ?? "";
      entryIds.add(id);
      textById.set(id, summary);
      // Claude summaries point at the last kept message; absent that, the
      // summary is retain-none (the pi convention: firstKeptEntryId === id).
      entries.push({ type: "compaction", id, summary, firstKeptEntryId: line.leafUuid ?? id });
      continue;
    }

    if (!line.uuid) continue;
    if (!header.id && line.sessionId) header = { id: line.sessionId };

    const blocks = blocksOf(line.message?.content);
    const role = line.message?.role ?? line.type;
    if (!role || !["user", "assistant", "system"].includes(role)) continue;

    const prose = blocks.filter((b) => !(b.type === "tool_use" && claudeMemoryTool(b.name ?? "")));
    const calls = blocks.filter(
      (b): b is ClaudeBlock & { name: string; id?: string } =>
        b.type === "tool_use" && typeof b.name === "string" && claudeMemoryTool(b.name) !== null
    );
    const text = textOf(blocks);

    entryIds.add(line.uuid);
    textById.set(line.uuid, text);
    entries.push({
      type: "message",
      id: line.uuid,
      timestamp: line.timestamp,
      message: {
        role,
        content: prose.map((b) => (b.type === "text" ? { type: "text", text: b.text ?? "" } : b)),
      },
    });

    for (const b of calls) {
      const tool = claudeMemoryTool(b.name)!;
      const id = b.id ?? `${line.uuid}:${tool}`;
      entryIds.add(id);
      textById.set(id, text);
      entries.push({
        type: "message",
        id,
        timestamp: line.timestamp,
        message: { role: "assistant", content: [{ type: "toolCall", name: tool, arguments: b.input ?? {} }] },
      });
    }
  }

  return { header, entries, textById, entryIds };
}

export const claudeHarness: HarnessDefinition = {
  id: "claude",
  label: "Claude Code",
  prefix: "claude",
  namespace: "https://contextual.project/ns/claude#",
  receiptPrefix: "claude:entry:",
  memoryDir: ".claude/memory",
  capabilities: {
    tools: true,
    // No slash commands are mounted: the skill plus MCP tools are the surface.
    commands: false,
    contextHook: true,
    // Neither Claude Code nor Codex lets a hook replace the compaction
    // summary; rehydration happens on SessionStart(source=compact) instead.
    compactionHook: false,
    idleExtraction: false,
  },
  session: {
    extension: ".jsonl",
    format: "Claude Code transcript JSONL",
    parse: parseClaudeSession,
  },
  plugin: {
    manifestDir: ".claude-plugin",
    manifestFile: "plugin.json",
    marketplaceFile: ".claude-plugin/marketplace.json",
    marketplaceTop: {
      $schema: "https://anthropic.com/claude-code/marketplace.schema.json",
      owner: { name: "contextual" },
    },
    marketplaceSource: "path",
    hooksFile: "hooks/hooks.json",
    mcpFile: ".mcp.json",
    mcp: { args: ["${CLAUDE_PLUGIN_ROOT}/dist/mcp.js"] },
    skills: true,
    install: ["claude plugin marketplace add <root>", "claude plugin install contextual@contextual"],
  },
};

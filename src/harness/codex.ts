/**
 * The Codex CLI harness.
 *
 * Session ingestion: Codex writes a rollout as JSONL. Messages are
 * `response_item` / `payload.type = "message"`; tool calls are
 * `response_item` / `payload.type = "function_call"` with `call_id` and a JSON
 * `arguments` string. Memory writes appear as `mcp__<server>__memory_assert`
 * and are replayed under their `call_id`, which is the id the PreToolUse hook
 * spools for the MCP server (Codex sends no tool-use id in MCP `_meta`).
 *
 * Mounting is the generated plugin bundle (src/plugin.ts): hooks + MCP server.
 */
import type { HarnessDefinition, Session, SessionEntry, ToolCall } from "./types.js";

interface CodexLine {
  type?: string;
  timestamp?: string;
  payload?: Record<string, any>;
}

const MEMORY_TOOL = /(?:^|__)memory_(assert|supersede)$/;

export function codexMemoryTool(name: string): ToolCall["tool"] | null {
  const m = MEMORY_TOOL.exec(name);
  if (!m) return null;
  return m[1] === "assert" ? "memory.assert" : "memory.supersede";
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b: any) => (typeof b === "string" ? b : b?.text ?? ""))
    .filter(Boolean)
    .join("\n");
}

function callArguments(p: Record<string, any>): Record<string, unknown> {
  const raw = p.arguments ?? p.input;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return raw && typeof raw === "object" ? raw : {};
}

export function parseCodexSession(text: string): Session {
  const entries: SessionEntry[] = [];
  const textById = new Map<string, string>();
  const entryIds = new Set<string>();
  let header: Record<string, unknown> = {};

  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    const line = JSON.parse(raw) as CodexLine;
    const p = line.payload ?? {};

    if (line.type === "session_meta") {
      header = { ...p, id: p.id ?? p.session_id };
      continue;
    }

    // Compaction shows up as a top-level `compacted` record in older rollouts
    // and as an `event_msg` in newer ones.
    if (line.type === "compacted" || (line.type === "event_msg" && /compact/i.test(String(p.type ?? "")))) {
      const id = `compact-${entries.length}`;
      const summary = String(p.summary ?? p.message ?? p.text ?? "");
      entryIds.add(id);
      textById.set(id, summary);
      entries.push({ type: "compaction", id, summary, firstKeptEntryId: id });
      continue;
    }

    if (line.type !== "response_item") continue;

    if (p.type === "message") {
      const role = String(p.role ?? "");
      if (!["user", "assistant", "system", "developer"].includes(role)) continue;
      const id = String(p.id ?? `msg-${entries.length}`);
      const body = contentText(p.content);
      entryIds.add(id);
      textById.set(id, body);
      entries.push({ type: "message", id, timestamp: line.timestamp, message: { role, content: body } });
      continue;
    }

    if (p.type === "function_call" || p.type === "custom_tool_call") {
      const name = String(p.name ?? "");
      const tool = codexMemoryTool(name);
      if (!tool) continue;
      const id = String(p.call_id ?? p.id ?? `call-${entries.length}`);
      const args = callArguments(p);
      entryIds.add(id);
      if (p.id) entryIds.add(String(p.id));
      textById.set(id, `${name}(${JSON.stringify(args)})`);
      entries.push({
        type: "message",
        id,
        timestamp: line.timestamp,
        message: { role: "assistant", content: [{ type: "toolCall", name: tool, arguments: args }] },
      });
    }
  }

  return { header, entries, textById, entryIds };
}

export const codexHarness: HarnessDefinition = {
  id: "codex",
  label: "Codex CLI",
  prefix: "codex",
  namespace: "https://contextual.project/ns/codex#",
  receiptPrefix: "codex:entry:",
  memoryDir: ".codex/memory",
  capabilities: {
    tools: true,
    // No slash commands are mounted: the skill plus MCP tools are the surface.
    commands: false,
    contextHook: true,
    compactionHook: false,
    idleExtraction: false,
  },
  session: {
    extension: ".jsonl",
    format: "Codex rollout JSONL",
    parse: parseCodexSession,
  },
  plugin: {
    manifestDir: ".codex-plugin",
    manifestFile: "plugin.json",
    marketplaceFile: ".agents/plugins/marketplace.json",
    marketplaceTop: { interface: { displayName: "contextual" } },
    // Codex reads the MCP and hooks paths from the manifest; Claude Code
    // auto-discovers `.mcp.json` and `hooks/hooks.json`.
    manifestExtra: { mcpServers: "./.mcp.codex.json", hooks: "./hooks/hooks.codex.json" },
    marketplaceEntry: {
      policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
      category: "Productivity",
    },
    marketplaceSource: "local",
    hooksFile: "hooks/hooks.codex.json",
    mcpFile: ".mcp.codex.json",
    // Codex does not expand ${CLAUDE_PLUGIN_ROOT} in MCP args, but it does
    // resolve a relative cwd against the installed plugin root. That puts the
    // server in the plugin dir, so the hook records the project and the server
    // looks it up by the session id Codex sends in `_meta`.
    mcp: { args: ["dist/mcp.js"], cwd: ".", env: { CONTEXTUAL_PLUGIN_CWD: "1" } },
    skills: true,
    install: ["codex plugin marketplace add <root>", "codex plugin add contextual@contextual"],
  },
};

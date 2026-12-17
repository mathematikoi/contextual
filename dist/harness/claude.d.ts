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
import type { HarnessDefinition, Session, ToolCall } from "./types.js";
export declare function claudeMemoryTool(name: string): ToolCall["tool"] | null;
export declare function parseClaudeSession(text: string): Session;
export declare const claudeHarness: HarnessDefinition;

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
import type { HarnessDefinition, Session, ToolCall } from "./types.js";
export declare function codexMemoryTool(name: string): ToolCall["tool"] | null;
export declare function parseCodexSession(text: string): Session;
export declare const codexHarness: HarnessDefinition;

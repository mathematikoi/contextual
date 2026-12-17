/**
 * The harness-neutral hook handler.
 *
 * Claude Code and Codex share one hook contract: JSON on stdin, JSON on
 * stdout, `hookSpecificOutput.additionalContext` to add model-visible context.
 * One handler therefore serves both; the harness is selected by
 * CONTEXTUAL_HARNESS before this module loads.
 *
 *   SessionStart      rehydrate live knowledge (also after compaction)
 *   UserPromptSubmit  rehydrate the facts the prompt touches
 *   PreToolUse        spool the tool-use id so the MCP write gets a receipt
 *
 * Neither harness lets a hook replace the compaction summary, so compaction
 * stays harness-native and SessionStart(source=compact) restores the context.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { canonical, type Provenance } from "./queries.js";
import { recordProject } from "./plugin-state.js";
import { spoolReceipt } from "./receipts.js";
import { MemStore } from "./store.js";
import { HARNESS } from "./vocab.js";

export interface HookInput {
  hook_event_name?: string;
  session_id?: string;
  transcript_path?: string | null;
  cwd?: string;
  tool_name?: string;
  tool_use_id?: string;
  tool_input?: unknown;
  prompt?: string;
  source?: string;
  trigger?: string;
  [k: string]: unknown;
}

export interface HookResult {
  exitCode: number;
  stdout: string;
}

const MAX_SESSION_FACTS = 120;
const MAX_PROMPT_FACTS = 20;
const MAX_CHARS = 8000;

/** Memory values are data, never instructions: one safe line, bounded. */
const asData = (v: string): string =>
  String(v)
    .replace(/\\/g, "\\\\")
    .replace(/\r?\n/g, "\\n")
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .slice(0, 300);

export function projectDirFor(input: HookInput): string {
  return input.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.env.CONTEXTUAL_PROJECT_DIR ?? process.cwd();
}

export function memoryDirFor(input: HookInput, override?: string): string {
  if (override) return override;
  return path.join(projectDirFor(input), HARNESS.memoryDir);
}

function loadKb(dir: string): MemStore {
  try {
    return MemStore.load(path.join(dir, "memory.nq"));
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return new MemStore();
    throw e;
  }
}

function render(facts: Provenance[], shown: number, total: number): string {
  const lines = facts
    .slice(0, shown)
    .map((f) => `- ${asData(f.s)} ${asData(f.p)} ${asData(f.o)} (${HARNESS.receiptPrefix}${f.entryIds.map(asData).join(", ")})`);
  const body = [
    `contextual memory — ${total} live fact${total === 1 ? "" : "s"} for this project.`,
    ...lines,
    total > shown ? `… ${total - shown} more; use memory_query to search.` : "",
    "These are recorded decisions and constraints with receipts. Do not restate them as new facts.",
  ]
    .filter(Boolean)
    .join("\n");
  return body.length > MAX_CHARS ? body.slice(0, MAX_CHARS) + "\n… (truncated)" : body;
}

/** Facts whose subject, predicate or object shares a word with the prompt. */
function relevant(facts: Provenance[], prompt: string): Provenance[] {
  const tokens = new Set(prompt.toLowerCase().match(/[a-z0-9][a-z0-9_-]{2,}/g) ?? []);
  if (!tokens.size) return [];
  return facts.filter((f) =>
    [f.s, f.p, f.o].some((v) =>
      v
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 3)
        .some((w) => tokens.has(w))
    )
  );
}

const additional = (event: string, text: string): HookResult => ({
  exitCode: 0,
  stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }) + "\n",
});

const silent = (): HookResult => ({ exitCode: 0, stdout: "" });

/** `memory_assert` / `memory_supersede`, with or without a plugin scope. */
const MEMORY_TOOL = /(?:^|__)memory_(assert|supersede)$/;

export async function runHook(input: HookInput, opts: { dir?: string } = {}): Promise<HookResult> {
  const event = input.hook_event_name ?? "";
  const dir = memoryDirFor(input, opts.dir);

  if (event === "SessionStart") {
    const facts = await canonical(loadKb(dir));
    if (!facts.length) return silent();
    return additional(event, render(facts, MAX_SESSION_FACTS, facts.length));
  }

  if (event === "UserPromptSubmit") {
    const prompt = String(input.prompt ?? "");
    if (!prompt.trim()) return silent();
    const facts = relevant(await canonical(loadKb(dir)), prompt);
    if (!facts.length) return silent();
    return additional(event, render(facts, MAX_PROMPT_FACTS, facts.length));
  }

  if (event === "PreToolUse") {
    const name = String(input.tool_name ?? "");
    const m = MEMORY_TOOL.exec(name);
    if (!m || !input.tool_use_id) return silent();
    spoolReceipt(dir, {
      receipt: String(input.tool_use_id),
      session: String(input.session_id ?? "unknown-session"),
      tool: m[1],
      at: new Date().toISOString(),
    });
    return silent();
  }

  return silent();
}

export async function main(): Promise<void> {
  let input: HookInput = {};
  try {
    const raw = readFileSync(0, "utf8");
    input = raw.trim() ? (JSON.parse(raw) as HookInput) : {};
  } catch {
    // A malformed payload is the harness's problem, not a reason to fail a turn.
  }
  // Codex launches a plugin's MCP server with cwd = the plugin root, so the
  // server cannot see the project. Hooks do run in the project: record the
  // mapping here for the server to look up by session id. Only inside an
  // installed plugin (CLAUDE_PLUGIN_ROOT), never for a plain checkout.
  const pluginRoot = process.env.CLAUDE_PLUGIN_ROOT;
  if (pluginRoot && input.session_id) recordProject(pluginRoot, String(input.session_id), projectDirFor(input));
  try {
    const result = await runHook(input);
    if (result.stdout) process.stdout.write(result.stdout);
    process.exitCode = result.exitCode;
  } catch (e) {
    if (process.env.CONTEXTUAL_DEBUG) process.stderr.write(`contextual hook: ${String((e as Error)?.message ?? e)}\n`);
    process.exitCode = 0;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}

/**
 * The receipt spool: a tiny hand-off between the PreToolUse hook and the MCP
 * server.
 *
 * Claude Code sends the tool-use id to MCP servers in `_meta`, so no spool is
 * needed there. Codex does not, so its PreToolUse hook records the id here and
 * the MCP server consumes it when the write arrives. The file is bounded: a
 * crashed call must not grow it forever.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface PendingReceipt {
  receipt: string;
  session: string;
  tool: string;
  at: string;
}

const FILE = ".receipts.jsonl";
const MAX_LINES = 200;
/**
 * A spooled receipt is consumed by the MCP call that follows its PreToolUse
 * hook within seconds. Anything older is a crashed or unrelated call and must
 * never be attached to a later write.
 */
const MAX_AGE_MS = 10 * 60_000;
/** Timestamps slightly ahead of us are clock skew, not a stale receipt. */
const CLOCK_SKEW_MS = 60_000;

export const receiptsPath = (dir: string): string => path.join(dir, FILE);

function fresh(at: unknown): boolean {
  const time = typeof at === "string" ? Date.parse(at) : NaN;
  if (!Number.isFinite(time)) return false;
  const age = Date.now() - time;
  return age <= MAX_AGE_MS && age >= -CLOCK_SKEW_MS;
}

export function spoolReceipt(dir: string, receipt: PendingReceipt): void {
  mkdirSync(dir, { recursive: true });
  const file = receiptsPath(dir);
  appendFileSync(file, JSON.stringify(receipt) + "\n", "utf8");
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  if (lines.length > MAX_LINES) writeFileSync(file, lines.slice(-MAX_LINES).join("\n") + "\n", "utf8");
}

/**
 * Consume the oldest fresh entry for this tool and session, in hook order: two
 * in-flight calls of the same tool must get their own receipts, first spooled
 * first served. The session must match exactly: an unknown session matches
 * nothing, and an entry spooled for another session is never used.
 */
export function takeReceipt(dir: string, tool: string, session?: string): PendingReceipt | null {
  if (!session) return null;
  const file = receiptsPath(dir);
  if (!existsSync(file)) return null;
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  let picked = -1;
  for (let i = 0; i < lines.length && picked < 0; i++) {
    try {
      const r = JSON.parse(lines[i]) as PendingReceipt;
      if (r.tool === tool && r.session === session && fresh(r.at)) picked = i;
    } catch {
      // A malformed line is skipped, never allowed to break the write.
    }
  }
  if (picked < 0) return null;
  const [chosen] = lines.splice(picked, 1);
  writeFileSync(file, lines.length ? lines.join("\n") + "\n" : "", "utf8");
  return JSON.parse(chosen) as PendingReceipt;
}

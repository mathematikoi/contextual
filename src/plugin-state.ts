/**
 * The session → project hand-off for plugin installs whose MCP server is
 * launched from inside the plugin directory.
 *
 * Codex expands no variables in MCP args, so the bundled engine is found by
 * running it with cwd = the plugin root. That loses the project directory, so
 * the hook (which runs in the project) records it here and the MCP server looks
 * it up by the session id Codex sends in `_meta` on every tool call.
 *
 * Best effort: a hook must never fail a turn because this file is unreadable.
 */
import { readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const FILE = ".contextual-sessions.json";
const MAX = 64;

interface Entry {
  project: string;
  at: string;
}

type State = Record<string, Entry>;

export const statePath = (root: string): string => path.join(root, FILE);

function load(root: string): State {
  try {
    const parsed = JSON.parse(readFileSync(statePath(root), "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const state: State = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const e = v as Partial<Entry> | null;
      if (e && typeof e.project === "string" && typeof e.at === "string") state[k] = { project: e.project, at: e.at };
    }
    return state;
  } catch {
    return {};
  }
}

function save(root: string, state: State): void {
  const entries = Object.entries(state).sort((a, b) => b[1].at.localeCompare(a[1].at)).slice(0, MAX);
  const file = statePath(root);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(Object.fromEntries(entries)), "utf8");
  renameSync(tmp, file);
}

/** Remember which project a harness session runs in. */
export function recordProject(root: string, session: string, project: string): void {
  if (!session || !project) return;
  try {
    const state = load(root);
    state[session] = { project, at: new Date().toISOString() };
    save(root, state);
  } catch {
    /* read-only plugin dir or racing writer: the MCP fallback still works */
  }
}

/**
 * The project recorded for exactly this session, else undefined. An unknown
 * session must never inherit another project's directory, and a recorded
 * directory that no longer exists is not trusted (it would be recreated):
 * the caller decides how to fail, and never reads or writes a ledger it
 * cannot attribute.
 */
export function projectFor(root: string, session?: string): string | undefined {
  if (!session) return undefined;
  const project = load(root)[session]?.project;
  if (!project) return undefined;
  try {
    return statSync(project).isDirectory() ? project : undefined;
  } catch {
    return undefined;
  }
}

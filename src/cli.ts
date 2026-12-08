/**
 * Headless CLI — the PoC demos without pi and without API keys:
 *   contextual load <session.jsonl>   replay memory calls into .pi/memory
 *   contextual knowledge             canonical (live) knowledge, rendered
 *   contextual audit <s> <p> <o>     provenance chain of one fact
 *   contextual validate <session>    the four audit checks
 *   contextual compact <session>     KB-grounded compaction vs fixture default
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { kbCompaction } from "./compaction.js";
import { canonical, provenanceOf, shrink, stale } from "./queries.js";
import { keptTail, parseSession, replay, type Session } from "./pi-session.js";
import { MemStore } from "./store.js";
import { Studio, serve } from "./studio.js";
import { validateAll } from "./validate.js";

const [cmd, ...args] = process.argv.slice(2);
const dir = (() => {
  const i = args.indexOf("--dir");
  return i >= 0 ? args[i + 1] : path.join(process.cwd(), ".pi", "memory");
})();
const sessionArg = () => args.find((a) => a.endsWith(".jsonl"));

function loadKb(): MemStore {
  try {
    return MemStore.load(path.join(dir, "memory.nq"));
  } catch {
    return new MemStore();
  }
}

function loadSession(): Session {
  const f = sessionArg();
  if (!f) {
    console.error("need a fixture session .jsonl");
    process.exit(1);
  }
  return parseSession(readFileSync(f, "utf8"));
}

switch (cmd) {
  case "load": {
    const session = loadSession();
    const { kb, calls } = replay(new MemStore(), session);
    const saved = await kb.save(dir);
    console.log(`replayed ${calls.length} memory calls; ${kb.store.size} quads; kbSha256=${saved.sha256}`);
    console.log(`saved ${saved.file}`);
    break;
  }
  case "knowledge": {
    const kb = loadKb();
    for (const f of await canonical(kb)) console.log(`${f.s} ${f.p} ${f.o}  (pi:entry:${f.entryIds.join(", ")})`);
    break;
  }
  case "audit": {
    const kb = loadKb();
    const [s, p, o] = args.filter((a) => !a.startsWith("--"));
    if (s && p && o) {
      console.log(JSON.stringify(await provenanceOf(kb, { s, p, o }), null, 2));
    } else {
      console.log("--- live ---");
      for (const f of await canonical(kb)) console.log(`${f.s} ${f.p} ${f.o}  ← pi:entry:${f.entryIds.join(", ")}`);
      console.log("--- stale (kept for audit) ---");
      for (const f of await stale(kb)) console.log(`${f.s} ${f.p} ${f.o}  ← pi:entry:${f.entryIds.join(", ")}`);
    }
    break;
  }
  case "validate": {
    const kb = loadKb();
    const session = loadSession();
    for (const c of await validateAll(kb, session.entryIds)) {
      console.log(`${c.ok ? "PASS" : "FAIL"} ${c.name}`);
      for (const f of c.findings) console.log(`      ${f}`);
    }
    break;
  }
  case "compact": {
    const kb = loadKb();
    const session = loadSession();
    const { text, after } = keptTail(session);
    const result = await kbCompaction(kb, after ? { keptText: text } : {});
    const defaultCmp = session.entries.filter((e) => e.type === "compaction").at(-1);
    console.log("=== pi default compaction (fixture) ===");
    console.log(defaultCmp?.summary ?? "(none)");
    console.log("\n=== contextual KB-grounded compaction ===");
    console.log(result.summary);
    console.log("\n=== details (what pi's CompactionEntry.details would carry) ===");
    console.log(JSON.stringify(result.details));
    break;
  }
  case "studio": {
    const port = Number(args.find((a) => /^\d+$/.test(a)) ?? 4141);
    const studio = Studio.load(dir);
    const { sha256 } = await studio.kb.serialize();
    console.log(`memory: ${studio.kb.store.size} quads, kbsha:${sha256}`);
    await serve(studio, port);
    break;
  }
  default:
    console.log("commands: load | knowledge | audit [s p o] | validate <session.jsonl> | compact <session.jsonl> | studio [port]");
}

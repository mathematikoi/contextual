/**
 * plugin-smoke-opencode: drive the real OpenCode V2 plugin through a mocked context.
 *
 * No server, no model, no API key: setup() registers everything against the
 * same interfaces OpenCode uses, then we execute the registered tools, fire
 * the session hooks and run the slash commands, and check the memory file and
 * the rendered receipts.
 *
 * Run: CONTEXTUAL_HARNESS=opencode npx tsx scripts/plugin-smoke-opencode.ts
 */
import { existsSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// The harness is resolved once, when the engine loads. Check the environment
// before importing anything from src/ so a missing variable fails fast instead
// of silently exercising the pi adapter.
if (process.env.CONTEXTUAL_HARNESS !== "opencode") {
  console.error(
    `plugin-smoke-opencode: CONTEXTUAL_HARNESS must be "opencode" before the engine loads ` +
      `(got ${JSON.stringify(process.env.CONTEXTUAL_HARNESS ?? null)}).\n` +
      "Run: CONTEXTUAL_HARNESS=opencode npx tsx scripts/plugin-smoke-opencode.ts"
  );
  process.exit(2);
}

const { default: plugin } = await import("../src/harness/opencode-plugin.js");
const { MemStore } = await import("../src/store.js");

const dir = mkdtempSync(path.join(os.tmpdir(), "contextual-plugin-smoke-"));

let failures = 0;
const check = (name: string, ok: boolean, note?: string) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${note ? ` — ${note}` : ""}`);
  if (!ok) failures++;
};

// ---- mocked OpenCode V2 plugin context -------------------------------------
const tools: any[] = [];
const namespaces: string[] = [];
const commands = new Map<string, any>();
const hooks = new Map<string, (event: any) => Promise<void> | void>();
const synthetic: string[] = [];

const toolEditor = {
  list: () => tools,
  get: (id: string) => tools.find((t) => t.name === id),
  namespace: (ns: { name: string }) => {
    namespaces.push(ns.name);
  },
  add: (tool: any) => {
    tools.push(tool);
  },
  update: () => {},
  remove: () => {},
};

const registration = { dispose: async () => {} };

const ctx: any = {
  options: { memoryDir: dir },
  location: { directory: dir },
  tool: {
    transform: async (cb: (editor: any) => void) => {
      cb(toolEditor);
      return registration;
    },
  },
  command: {
    transform: async (cb: (editor: any) => void) => {
      cb({ add: (command: any) => commands.set(command.name, command) });
      return registration;
    },
  },
  session: {
    hook: async (name: string, callback: (event: any) => Promise<void> | void) => {
      hooks.set(name, callback);
      return registration;
    },
    synthetic: async (input: { text: string }) => {
      synthetic.push(input.text);
    },
    context: async () => [],
  },
  event: {
    // Extraction is off in this run: the generator yields nothing.
    subscribe: async function* () {},
  },
  model: { default: async () => ({ location: {}, data: null }) },
  experimental: { generate: { text: async () => ({ text: "[]" }) } },
};

// ---- setup ----------------------------------------------------------------
const cleanup = await (plugin as any).setup(ctx);

const toolNames = tools.map((t) => t.name);
check(
  "memory tools registered (assert, supersede, query)",
  ["assert", "supersede", "query"].every((n) => toolNames.includes(n)),
  toolNames.join(", ")
);
check("memory namespace declared", namespaces.includes("memory"), namespaces.join(", "));

// ---- memory_assert through the real tool -----------------------------------
const assertTool = tools.find((t) => t.name === "assert");
const assertResult = await assertTool.execute(
  { s: "ex:plugin-smoke", p: "a", o: "mem:Decision" },
  { messageID: "msg_smoke_1", sessionID: "ses_smoke", agent: "build", id: "call_1" }
);
const assertText = String(assertResult?.content?.[0]?.text ?? "");
check("memory_assert returns an oc:entry receipt", assertText.includes("oc:entry:msg_smoke_1"), assertText);
check("memory_assert persisted memory.nq", existsSync(path.join(dir, "memory.nq")));

// ---- memory_supersede through the real tool --------------------------------
const supersedeTool = tools.find((t) => t.name === "supersede");
const supersedeResult = await supersedeTool.execute(
  { by: "ex:plugin-smoke-v2", dead: "ex:plugin-smoke-v1", rationale: "smoke test" },
  { messageID: "msg_smoke_2", sessionID: "ses_smoke", agent: "build", id: "call_2" }
);
const supersedeText = String(supersedeResult?.content?.[0]?.text ?? "");
check(
  "memory_supersede executes",
  supersedeText.includes("superseded by") && supersedeText.includes("oc:entry:msg_smoke_2"),
  supersedeText
);

// ---- memory_query: a SPARQL SELECT over the KB ------------------------------
const queryTool = tools.find((t) => t.name === "query");
const queryResult = await queryTool.execute({
  sparql: "SELECT ?p ?o WHERE { GRAPH ?g { ex:plugin-smoke ?p ?o } }",
});
const queryPayload = JSON.parse(String(queryResult?.content?.[0]?.text ?? "{}"));
const rows: Record<string, string>[] = queryPayload.rows ?? [];
check(
  "memory_query sees the asserted type (full IRIs)",
  rows.some(
    (r) =>
      r.p === "http://www.w3.org/1999/02/22-rdf-syntax-ns#type" &&
      r.o === "https://contextual.project/ns/mem#Decision"
  ),
  JSON.stringify(rows)
);

// ---- context hook: rehydration with receipts -------------------------------
const system: any[] = [];
await hooks.get("context")!({ sessionID: "ses_smoke", agent: "build", system, messages: [], tools: {}, options: {} });
const contextText = String(system[0]?.text ?? "");
check(
  "context hook rehydrates the fact with its receipt",
  system.length === 1 &&
    system[0]?.type === "text" &&
    contextText.includes("<memory-contextual>") &&
    contextText.includes("ex:plugin-smoke") &&
    contextText.includes("oc:entry:msg_smoke_1"),
  contextText.split("\n")[1]
);

const systemAgain: any[] = [];
await hooks.get("context")!({ sessionID: "ses_smoke", agent: "build", system: systemAgain, messages: [], tools: {}, options: {} });
check("context hook rehydrates once per session", systemAgain.length === 0);

// ---- compaction hook: KB-grounded summary ----------------------------------
const compactionEvent: any = { sessionID: "ses_smoke", agent: "build", system: [], messages: [], tools: {}, options: {} };
await hooks.get("compaction")!(compactionEvent);
const summary = String(compactionEvent.result?.summary ?? "");
check(
  "compaction hook sets a KB-grounded summary",
  summary.includes("plugin-smoke") &&
    summary.includes("msg_smoke_1") &&
    compactionEvent.result?.metadata?.source === "contextual-kb",
  summary.split("\n")[1]
);

// ---- /why and /memory commands ---------------------------------------------
await commands.get("why")!.execute({ sessionID: "ses_smoke", prompt: { text: "plugin-smoke" }, delivery: "steer" });
const whyText = synthetic.at(-1) ?? "";
check(
  "/why narrates the fact and its receipt",
  whyText.includes("ex:plugin-smoke") && whyText.includes("msg_smoke_1"),
  whyText.split("\n")[0]
);

await commands.get("memory")!.execute({ sessionID: "ses_smoke", prompt: { text: "" }, delivery: "steer" });
const memoryText = synthetic.at(-1) ?? "";
check(
  "/memory lists live knowledge with receipts",
  memoryText.includes("--- live ---") &&
    memoryText.includes("ex:plugin-smoke") &&
    memoryText.includes("oc:entry:msg_smoke_1"),
  memoryText.split("\n")[0]
);

// ---- a broken engine must not take the session down ------------------------
// Reads run in a Node subprocess. When that subprocess fails (bad node binary,
// broken dependency tree, unreadable KB) the hooks must degrade to "no memory",
// never abort the session that hosts them.
const degradedCtx: any = { ...ctx, options: { memoryDir: dir, nodeBinary: "/nonexistent/node" } };
const degradedCleanup = await (plugin as any).setup(degradedCtx);
let hookThrew = "";
const degradedSystem: any[] = [];
const degradedEvent: any = { sessionID: "ses_degraded", agent: "build", system: degradedSystem, messages: [], tools: {}, options: {} };
try {
  await hooks.get("context")!(degradedEvent);
  await hooks.get("compaction")!({ ...degradedEvent, system: [] });
} catch (e) {
  hookThrew = String(e).slice(0, 200);
}
await degradedCleanup();
check("hooks degrade instead of throwing when the engine is broken", hookThrew === "", hookThrew);
check("degraded context hook injects nothing", degradedSystem.length === 0, `${degradedSystem.length} entries`);

// ---- cleanup persists -----------------------------------------------------
await cleanup();
let loadedQuads = 0;
let loadedOk = false;
try {
  const loaded = MemStore.load(path.join(dir, "memory.nq"));
  loadedQuads = loaded.store.size;
  loadedOk = loadedQuads > 0;
} catch (e) {
  console.error(`  memory.nq did not load: ${String(e)}`);
}
check("cleanup persisted a KB that MemStore.load reads back", loadedOk, `${loadedQuads} quads`);

console.log(failures === 0 ? "\nPLUGIN SMOKE (OpenCode) PASSED" : `\nPLUGIN SMOKE (OpenCode) FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);

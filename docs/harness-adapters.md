# Harness adapters

contextual's memory engine is harness-neutral. A *harness* is the coding agent
contextual runs inside (pi, OpenCode, ...). This branch turns the pi-specific
edges into a small adapter layer so another harness can be added by writing one
file under `src/harness/` and registering it in `src/harness/index.ts`.

**Status on this branch:** pi is fully supported (behavior unchanged, `npm test`
green). OpenCode is implemented: the session adapter, the V2
plugin mounting layer (`src/harness/opencode-plugin.ts`), the loadable entry
(`opencode-plugin/`) and its own acceptance/smoke suites. Claude Code and Codex
CLI are implemented as one generated plugin bundle: a shared hook handler
(`src/hook.ts`), a shared MCP server (`src/mcp.ts`) and a bundle generator
(`src/plugin.ts`) that emits each harness's manifests. No pi file is touched by
the OpenCode, Claude or Codex work. The registry is ready for additional
harnesses: the engine reads identity, workspace and session parsing only
through the active adapter, and `shapes.ttl` accepts any harness-prefixed
receipt structurally while the active adapter resolves its own receipts in
code.

Each harness currently keeps its own project workspace and namespace, so pi and
OpenCode do not share one ledger by default. Sharing across harnesses/projects
is the downstream contextual-hub; adding a harness does not change existing
harnesses' storage.

## The contract

`src/harness/types.ts`:

```ts
interface HarnessDefinition {
  id: string;              // "pi" | "opencode" | "claude" | "codex" — selected by CONTEXTUAL_HARNESS
  label: string;
  prefix: string;          // Turtle/SPARQL prefix label: "pi" | "oc" | "claude" | "codex"
  namespace: string;       // receipt + graph namespace IRI
  receiptPrefix: string;   // "pi:entry:" | "oc:entry:" | "claude:entry:" | "codex:entry:"
  memoryDir: string;       // project-relative workspace: ".pi/memory" | ".opencode/memory" | ".claude/memory" | ".codex/memory"
  capabilities: {
    tools: boolean;
    commands: boolean;
    contextHook: boolean;    // pre-model-call memory injection
    compactionHook: boolean; // replace the compaction summary
    idleExtraction: boolean; // background extraction trigger
  };
  session: {
    extension: string;     // ".jsonl" | ".json"
    format: string;        // human description of the export format
    parse(text: string): Session; // -> { header, entries, textById, entryIds }
  };
  plugin?: PluginTarget;   // present when the harness mounts a generated plugin bundle
}
```

`PluginTarget` is the whole per-harness delta for plugin mounting: manifest
directory and file, marketplace file and its top-level fields, extra manifest
fields, the hooks and MCP files it loads, whether it wants a skill, and the
install commands shown to the user. Everything else in the bundle is generated
once by `src/plugin.ts`.

`Session` is the neutral transcript shape (`header`, `entries`, `textById`,
`entryIds`); `replay()` and `keptTail()` in `src/pi-session.ts` operate on it, so
they work for any harness that can produce it.

## Selection

`CONTEXTUAL_HARNESS` picks the adapter; the default is `pi`, so existing
deployments are untouched:

```sh
CONTEXTUAL_HARNESS=pi       ctx knowledge        # .pi/memory, pi:entry receipts
CONTEXTUAL_HARNESS=opencode ctx knowledge        # .opencode/memory, oc:entry receipts
CONTEXTUAL_HARNESS=claude   ctx knowledge        # .claude/memory, claude:entry receipts
CONTEXTUAL_HARNESS=codex    ctx knowledge        # .codex/memory, codex:entry receipts
```

The selection feeds `src/vocab.ts` (`HARNESS`, `HARNESS_NS`, `PREFIXES`,
session/changelog/meta graph IRIs), and every module that used to hardcode `pi:`
now reads the active adapter: store (annotations and receipts), queries
(session join, receipt stripping), extraction (quarantine graph, provenance,
known prefixes), validation, compaction rendering, and the CLI (workspace,
session file extension and parser).

## Current adapter inventory

| harness | identity | workspace | session adapter | mounting |
| --- | --- | --- | --- | --- |
| pi | `pi:` / `.../ns/pi#` | `.pi/memory` | implemented (`pi-session.ts`) | `.pi/extensions/contextual.ts` |
| OpenCode | `oc:` / `.../ns/oc#` | `.opencode/memory` | implemented (`harness/opencode.ts`) | V2 plugin: `harness/opencode-plugin.ts`, entry `opencode-plugin/` |
| Claude Code | `claude:` / `.../ns/claude#` | `.claude/memory` | implemented (`harness/claude.ts`) | generated bundle: hooks + MCP, installed via marketplace |
| Codex CLI | `codex:` / `.../ns/codex#` | `.codex/memory` | implemented (`harness/codex.ts`) | generated bundle: hooks + MCP, installed via marketplace |

## OpenCode: how it is mounted

`opencode-plugin/index.ts` selects `CONTEXTUAL_HARNESS=opencode` before the
engine loads, then re-exports the V2 plugin from `dist/` (the built engine is
committed, so an installed package needs no build step). The package's `"."`
export points at that entry.

`contextual-memory` is not published on npm yet, so name-based installs do not
resolve. Install the package into the project and point `plugins` at the
installed directory:

```bash
npm pack && npm install ./contextual-memory-0.0.1.tgz   # or npm install /path/to/contextual
```

```jsonc
// opencode.json
{ "plugins": ["./node_modules/contextual-memory"] }
// a checkout directory also works while developing
{ "plugins": ["/path/to/contextual"] }
// or place the package under .opencode/plugins/ and omit the config entry
```

After `npm publish`, `opencode plugin add contextual-memory` (or
`{ "plugins": ["contextual-memory"] }`) is the normal install. OpenCode's docs
also accept npm-compatible Git specs (https://opencode.ai/docs/plugins); on
OpenCode 2.5.1 a Git spec failed during git dependency preparation, so use a
directory install until that is fixed.

Requires **Node >= 22** on `PATH` in addition to OpenCode: reads and extraction
run in a short-lived Node process because Comunica cannot execute under the
Bun runtime OpenCode embeds. The plugin is a thin client and fails open — if
the Node process cannot start, the session continues without memory.

Plugin options: `memoryDir` (default `.opencode/memory`), `nodeBinary` (node
executable when not `node` on `PATH`), `allowOutsideMemoryDir`, `extract: "on"`
and `extractModel: "provider/model"`.

`npm run verify:pack` proves the published artifact outside this checkout: it
packs, installs the tarball with production dependencies only, imports the
plugin by package name under Bun, and runs the spawned Node CLI.

The plugin registers:

- tools via `ctx.tool.transform` (`memory.assert`, `memory.supersede`, `memory.query`),
- commands via `ctx.command.transform` (`/why`, `/memory`, `/studio`),
- rehydration via `ctx.session.hook("context")`,
- grounded compaction via `ctx.session.hook("compaction")` + `event.result`,
- idle extraction via `ctx.event.subscribe({ types: ["session.idle"] })`.

Tests: `npm run test:opencode` runs `scripts/acceptance-opencode.ts` and
`scripts/plugin-smoke-opencode.ts`, both with `CONTEXTUAL_HARNESS=opencode`.

## OpenCode: known limits

- Concurrency: the ledger is loaded once per plugin instance and saved after
  each write. Saves merge quads another writer appended since load, but a true
  concurrent write from another process can still race. One server per project
  is the supported setup.
- `/why`, `/memory` and `/studio` output is delivered as synthetic session
  messages; there is no TUI overlay in a server plugin.
- Extraction notifications go to the server log.
- OpenCode compactions are retain-none: `ctx compact` uses the full canonical
  set rather than a kept-tail subset.
- Replaying the same session twice is not a no-op: provenance accumulates a new
  `mem:assertedAt` per replay (append-only by design).

## Claude Code and Codex: one generated plugin bundle

Both harnesses mount plugins from the same pieces, so contextual generates one
bundle for them instead of hardcoding each harness's configuration:

```sh
npm install && npm run build
ctx plugin install                 # -> ~/.contextual/plugin
claude plugin marketplace add ~/.contextual/plugin
claude plugin install contextual@contextual
codex plugin marketplace add ~/.contextual/plugin
codex plugin add contextual@contextual
```

`src/plugin.ts` writes a single marketplace root containing each harness's
marketplace manifest, and one self-contained plugin directory with:

- `dist/` plus its production dependency closure (`node_modules/`) and a
  `package.json` with `"type": "module"` — the engine travels with the plugin,
- `hooks/entry.js` selecting `CONTEXTUAL_HARNESS` and loading `dist/hook.js`
  through a path relative to its own location,
- the hooks file(s): `SessionStart`, `UserPromptSubmit`, `PreToolUse`,
- the MCP config file(s) launching `dist/mcp.js`,
- `skills/contextual-memory/SKILL.md`,
- `.claude-plugin/plugin.json` and `.codex-plugin/plugin.json`.

Only the descriptor in `src/harness/claude.ts` / `codex.ts` differs: manifest
paths, marketplace fields, the file names each harness reads, and how the MCP
server is launched.

The bundle references nothing outside itself, so it can be moved, copied or
installed from any directory; `ctx plugin install` only chooses where to write
it. The two harnesses launch its MCP server differently:

- Claude Code expands `${CLAUDE_PLUGIN_ROOT}` in MCP arguments, so the config
  names `${CLAUDE_PLUGIN_ROOT}/dist/mcp.js` and the server keeps the project as
  its working directory.
- Codex expands no variables in MCP arguments or environment values. The
  convention shipped by OpenAI's own plugins (`data-analytics`,
  `creative-production`, `codex-security`) is a relative launch from the
  plugin root: `"cwd": "."` with `args: ["dist/mcp.js"]`. That makes the plugin
  directory the server's working directory, so the hook (which Codex runs in
  the project) records `session → project` in `.contextual-sessions.json` under
  the plugin root, and the MCP server looks it up by the `sessionId` Codex sends
  in `_meta`, moving into the project before touching memory. If the hook has
  not recorded the session (for example it is not enabled or trusted yet), the
  MCP call fails with an explicit error instead of writing into another
  project or into the plugin directory.

`CONTEXTUAL_PROJECT_DIR`, then `CLAUDE_PROJECT_DIR`, still override project
resolution when set.

Writes from the MCP server take a cross-process lock (`<memory>/.lock`), so two
sessions in one project do not lose each other's quads. Writers that do not go
through the MCP server (pi, OpenCode, the CLI) do not take that lock; one
server per project remains the supported setup, as for OpenCode.

The MCP server (`src/mcp.ts`) exposes `memory_assert`, `memory_supersede`,
`memory_query` and `memory_why`. The hook handler (`src/hook.ts`) rehydrates
live knowledge on `SessionStart` (including after compaction, which no hook may
replace in either harness) and on `UserPromptSubmit`, and spools the tool-use id
on `PreToolUse` so an MCP write can carry a receipt: Claude Code passes
`_meta["claudecode/toolUseId"]` directly; Codex does not, so the PreToolUse hook
records `tool_use_id` in `.receipts.jsonl` and the MCP server consumes it. A
miss falls back to a session-scoped id rather than claiming a turn receipt.

`npm test` runs `scripts/acceptance-harness.ts`, which checks the two session
adapters, both hooks, the MCP request handling, the receipt spool and the
generated bundle.

## Feature parity across harnesses

The memory engine and its guarantees are identical everywhere; only the
harness surface differs.

| feature | pi | OpenCode | Claude Code / Codex |
| --- | --- | --- | --- |
| `assert` / `supersede` / `query` | native tools | native tools | MCP tools |
| receipts on writes | tool-call entry id | message entry id | tool-use id (Claude Code) / PreToolUse `tool_use_id` spooled for the MCP server (Codex) |
| `why` / `memory` views | `/why`, `/memory` commands | `/why`, `/memory` commands | `memory_why`, `memory_query` tools + skill |
| rehydration before the model | `before_agent_start` | `context` hook | `SessionStart`, `UserPromptSubmit` hooks |
| KB-grounded compaction | replaces the summary | replaces the summary | not replaceable by a hook (both harnesses); `SessionStart(source=compact)` rehydrates instead |
| background extraction | `agent_settled` | `session.idle` | not available: hooks have no model access; deliberate MCP writes replace it |
| session ingestion / replay | `pi-session.ts` | `harness/opencode.ts` | `harness/claude.ts`, `harness/codex.ts` |
| `studio` | `/studio` | `/studio` | not ported (CLI `ctx studio` still runs) |
| SHACL validation | `ctx validate` | `ctx validate` | `ctx validate` |

## Adding a harness

1. Add `src/harness/<id>.ts` exporting a `HarnessDefinition` (identity,
   project-relative `memoryDir`, capabilities, session parser).
2. Register it in `src/harness/index.ts` (`HARNESSES`).
3. If the harness mounts plugins, give it a `PluginTarget`: manifest directory
   and file, marketplace file and fields, hooks/MCP file names, skill flag and
   install commands. `ctx plugin install` then emits its bundle with no new
   code. Otherwise add a thin mounting entry that selects
   `CONTEXTUAL_HARNESS=<id>` before the engine loads and reuses the core library.
4. Use the harness's own acceptance fixture to verify parsing, replay,
   compaction and `shaclValidation`.

## Vocabulary note

`mem:` is shared across harnesses. The harness namespace is per-adapter
(`pi:`, `oc:`, `claude:`, `codex:`), and receipts are `<prefix>:entry:<id>`.
`shapes.ttl` checks the structural receipt pattern for any adapter;
`validate.ts` resolves the active harness's receipt prefix against real
session entry ids.

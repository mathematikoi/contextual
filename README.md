# contextual

An experimental memory implementation for coding-agent harnesses ([pi](https://github.com/earendil-works/pi), [OpenCode](https://opencode.ai), Claude Code and Codex CLI today), built on semantic-web technologies. The bet: a project-scoped RDF knowledge base of typed, RDF-star-provenance-carrying statements makes context compaction **targeted** and memory traceability **auditable** — in ways flat LLM summaries and vector recall are not.

The engine is harness-neutral: harness-specific behavior lives behind adapters in `src/harness/`, so another coding agent can be supported by adding one adapter and a thin mounting entry (see [docs/harness-adapters.md](docs/harness-adapters.md)).

Sharing knowledge across agents and projects is the downstream **[contextual-hub](https://github.com/mathematikoi/contextual-hub)** (spec ratified; M1 next).

## Quickstart

```bash
# pi package (extension + tools + compaction + rehydration)
pi install git:github.com/mathematikoi/contextual  # from source; npm publish pending
CONTEXTUAL_EXTRACT=on pi        # background extraction, gated (default off)

# OpenCode plugin (npm publish pending: install the package, then point OpenCode at it)
npm pack && npm install ./contextual-memory-0.0.1.tgz
# opencode.json: { "plugins": ["./node_modules/contextual-memory"] }

# Claude Code / Codex plugin bundle (self-contained; from a checkout, after npm install)
ctx plugin install                # writes ~/.contextual/plugin and prints the commands
claude plugin marketplace add ~/.contextual/plugin && claude plugin install contextual@contextual
codex plugin marketplace add ~/.contextual/plugin && codex plugin add contextual@contextual

# CLI (after npm install / npm link)
ctx knowledge                   # what memory holds, each fact citing its turn
ctx why <subject>               # the receipts, narrated
ctx validate <session.jsonl>    # five audit arms incl. SHACL contract
ctx studio                      # visual graph editor

# without leaving pi (registered by the extension)
/why <subject>     # receipts overlay, Tab-completes live subjects
/memory [--as-of]  # the knowledge view, in place
/studio            # spawns the graph editor
```

Requires a configured model provider (extraction uses the session model).
Memory lives in the harness workspace per project (`.pi/memory/` on pi) — line-oriented N-Quads, git-diffable.

## OpenCode plugin

The same memory layer mounts in [OpenCode](https://opencode.ai) as a V2 plugin.
`contextual-memory` is not on npm yet, so `opencode plugin add contextual-memory`
cannot resolve; install the package into the project and point OpenCode at the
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

Once published, `opencode plugin add contextual-memory` writes the global
config for you and `{ "plugins": ["contextual-memory"] }` is the normal entry.

Requires Node >= 22 on `PATH`: the plugin runs in OpenCode's Bun server but
shells out to a Node process for SPARQL reads and extraction (Comunica cannot
run under Bun). If that process fails, the session continues without memory.
The package's root export is the TypeScript OpenCode entry for Bun; Node
consumers should use the CLI (`dist/cli.js`) or the `contextual-memory/mcp` /
`contextual-memory/hook` entries.

Registers `memory.assert` / `memory.supersede` / `memory.query` tools, `/why`
`/memory` `/studio` commands, session rehydration, KB-grounded compaction and
opt-in idle extraction. Plugin options: `memoryDir`, `nodeBinary`,
`allowOutsideMemoryDir`, `extract`, `extractModel`.
`npm run verify:pack` checks the packed artifact from a clean install.

## Layout

```
src/store.ts        MemStore: n3 quad store; one named graph per pi session;
                    RDF-star provenance on every statement (URI reifiers);
                    append-only changelog (supersession tombstones, never delete)
src/queries.ts      SPARQL via Comunica: canonical / stale / provenanceOf /
                    extractedBy / contextAbout (property paths for staleness)
src/compaction.ts   KB-grounded compaction: what session_before_compact returns
src/validate.ts     audit checks: dangling provenance, disjointness contradiction,
                    stale-fact leak, supersede cycles
src/pi-session.ts   pi JSONL session parsing + memory.* tool-call replay
src/harness/        harness-neutral adapter contract, registry, and the pi,
                    OpenCode, Claude Code and Codex adapters
                    (see docs/harness-adapters.md)
src/hook.ts         harness-neutral hook handler: rehydrate memory, spool receipts
src/mcp.ts          MCP stdio server: memory_assert/supersede/query/why
src/plugin.ts       generates the Claude Code / Codex plugin bundle
src/receipts.ts     hook-to-MCP receipt spool
src/cli.ts          headless CLI (no pi, no API keys)
src/studio.ts       the studio: local graph UI over the KB (see Studio)
src/studio.html     the studio client: canvas force-graph, provenance panel,
                    visual edits — all writes through the store's own path
.pi/extensions/     thin pi extension: memory.* tools, custom compaction,
                    session rehydration
fixtures/session.jsonl   scripted session with a decision reversal and pi's
                        default compaction (the control arm)
```

## Demo (headless)

```bash
npm install && npm run build
npx tsx src/cli.ts load fixtures/session.jsonl     # replay memory calls → .pi/memory/memory.nq
npx tsx src/cli.ts compact fixtures/session.jsonl   # default vs KB-grounded compaction, side by side
npx tsx src/cli.ts audit                            # live vs stale (kept for audit), with entry ids
npx tsx src/cli.ts validate fixtures/session.jsonl  # the four audit checks
npm run acceptance                                  # the machine-checked asymmetry demo
npx tsx src/cli.ts studio                           # visual graph editor at http://127.0.0.1:4141
```

## Studio (`npx tsx src/cli.ts studio [port]`)

A local web UI over `.pi/memory`: the knowledge base as a canvas force-graph —
blue nodes are entities, green are literal values, deleted dots carry their
provenance (entry ids, assertedAt, confidence, model, rationale) in the side
panel. Visual edits are real store writes with authorship `ctx-studio`:

- **edit value / withdraw** (a statement): asserts the replacement and stamps
  `mem:retiredBy` on the old statement's reifier — the exact value-update
  tombstone of the v2 write path; withdraw self-retires. Nothing is deleted;
  the audit trail keeps every version, and canonical/stale now show two views
  of the same history.
- **supersede** (entities): the changelog tombstone, same as the tool.
- **edit-value resolution**: reifier hashes cover a term AS WRITTEN — NQ
  serialization normalizes datatypes, so the studio resolves reifier URIs from
  the store's own rdf:reifies annotations instead of reconstructing terms
  (store.retire takes optional oldReifier/newReifier overrides for this).

```bash

## The asymmetry (acceptance A5)

The fixture carries pi's default compaction summary and the same session's memory tool calls. After replay:

- the **default summary** asserts facts with **0** references to raw turns — nothing it claims can be verified mechanically, and it drifts (presents the superseded approach as current, "details fuzzy");
- the **KB-grounded summary** lists exactly the canonical decisions/constraints/tasks with **every fact citing its origin entry id**, is provably complete (A1: every non-superseded decision/constraint present), provably stale-free (A2), and provenance-resolved (A3) — while a contradicted KB correctly trips disjointness detection (A4).

## In-s harness

`.pi/extensions/contextual.ts` (build first: `npm run build`):

- `memory.assert` / `memory.supersede` / `memory.query` — agent-authored writes; provenance stamps the current session-entry id (`ctx.sessionManager.getLeafId()`)
- `session_before_compact` — replaces pi's default summary with the KB-grounded one; `details` carries `{ source, query, kbSha256, revisions, generatedAt }`
- `before_agent_start` — rehydrates what-we-know once per session (cross-session memory, which pi has none of beyond AGENTS.md)

## In-harness live smoke (2026-12-07, pi 1.7.0)

Run against a real session (`hetzner/zai-org/GLM-5.3`, same-session continuation):

- the model called `memory.assert` twice unprompted-by-anything-but-a-request; provenance landed as `pi:entry:cb879611` in the session graph `contextual-live-smoke`
- a follow-up prompt answered purely from the injected `<memory-contextual>` block, citing each fact's origin entry id — cross-session memory pi has no other source of
- with project-local compaction settings forced to trip (`reserveTokens` above the window, deleted afterwards), `session_before_compact` fired three times; each `CompactionEntry` carries `fromHook: true` and `details: { source: "contextual-kb", query: "canonical", kbSha256, generatedAt, liveFacts }`, with every fact in the summary cited to its entry id
- the model raw-querying with `memory.query` noticed `ex:use-flat-summaries` present in the store but absent from the canonical header — the stale/canonical split visible from the inside

## Benchmarks (mechanical, seeded; `npm run bench`)

Deterministic multi-session scenarios (typed statements, scripted reversals, relations, injected contradictions + dangling provenance), replayed through the real library. Artifacts in `bench/results-*.json`.

| scale | quads | completeness | stale leaks | provenance | violations detected | assert µs | canonical ms | compaction ms | context tok | flat-JSON tok | sha stable |
|-------|-------|-------------|-------------|------------|--------------------|----------|--------------|---------------|-------------|---------------|-------------|
| 40 entities | 647 | 1.0 | 0 | 1.0 | 5/5 + 5/5 | 0.11 | 26 | 28 | 905 | 1039 | ✓ |
| 100 | 1490 | 1.0 | 0 | 1.0 | 5/5 + 5/5 | 0.05 | 66 | 86 | 2079 | 2413 | ✓ |
| 250 | 3585 | 1.0 | 0 | 1.0 | 5/5 + 5/5 | 0.04 | 330 | 372 | 4783 | 5501 | ✓ |

The bench earned its keep twice over — both product optimizations were found by it, not by intuition:

1. **Star sugar is expensive**: four `<< ?s ?p ?o >>` OPTIONAL joins cost >100× in Comunica; one explicit `?r rdf:reifies <<( s p o )>>` join performs the same retrieval in ~1/170th the time.
2. **`FILTER NOT EXISTS` + property paths re-walk per binding**: `MINUS` over the changelog graph is ~50× (14.5s → 330ms at 3.6k quads), with a `OPTIONAL`-inside-MINUS trap worth remembering: optionals there cost more than required joins given our annotate-everything invariant.

Byte-order of the N-Quads file may drift across save→load→save; sorted-content stability (which `kbSha256` hashes) does not.

Behavioural benchmarks (LongMemEval / MemoryAgentBench class) are deliberately parked until the v2 auto-extraction write path exists — agent-authored memory can't honestly compete on recall QA, and the survey already showed update/forgetting/provenance (contextual's strengths) are thinnest there anyway.

## v2 write path: propose → quarantine → gate → promote

`src/extract.ts` + the extension's `agent_settled` hook (env `CONTEXTUAL_EXTRACT=on`, default off). An LLM extractor mines only watermarked-new transcript entries at idle — never the rehydration block or tool calls, so extraction cannot feed on itself. Candidates land solely in a quarantine graph; mechanical gates (shape/predicate allowlist, confidence ≥ 0.7, provenance must resolve to a real entry id, type-consistency vs canonical, duplicates no-op) decide promotion through the same assert path as tool-written memory — provenance and authorship (`extraction:agent:<model>`) intact. Value changes retire the superseded statement (`mem:retiredBy`, never deleted; canonical excludes it, stale shows it). `scripts/acceptance-v2.ts` proves the seven candidate archetypes headlessly; the acceptance famously caught an inverted-map gate bug that would have retired a live Decision while promoting a contradiction.

Live (hetzner/GLM-5.3): with memory tools denied, three stated decisions were mined from the settled run — 6 candidates, 6/6 promoted with true origin entry ids; second in-session prompt mined only the new pair; save→load→save stable with quarantine records on board. Reasoning models need maxTokens ≥ 8192 for this call — small budgets are eaten by thinking before any text block.

## Notes (findings the code records)

- n3 2.x parses `<< s p o >>` into RDF 1.2 shape (`?r rdf:reifies <<( s p o )>>`); Comunica 5's classic SPARQL-star patterns match it — verified end-to-end (`scripts/check-rdf-star.mjs`, `scripts/check-sparql-star.mjs`).
- Blank nodes are poison for stable serialization (n3's writer renames them per save). Reifiers are explicit URIs derived from the triple hash: save→load→save is byte-stable, and `kbSha256` is a meaningful "which statements was the model acting on" pointer.
- Traqula (Comunica's parser) rejects `/` inside prefixed local names: query-side graph references use full IRIs.

Out of PoC scope (per the specification in Notion): auto-extraction, embeddings, cross-project federation, /tree branch semantics, full SHACL.

## Appendix — premises and results, without the jargon

### The problem

A coding agent works like someone whose entire working day — every message received, every command run, every file inspected — lives on one whiteboard with limited room (the "context window"). When the whiteboard fills, something must be erased. Existing tools (pi included) erase the old scribbles by asking the model itself to rewrite them into one prose paragraph — the "compaction summary" — and hand that paragraph forward. The hazards are exactly what you'd expect: the paragraph forgets decisions, resurrects ideas that were abandoned mid-conversation, or states events with fuzzy confidence. And once the original is summarized away, you can no longer check what was claimed or why.

### The premise

Contextual keeps a second record — a structured ledger — that the agent writes to deliberately as it works. When the whiteboard must be cleared, instead of gambling on one paragraph, the ledger is queried for exactly the statements that are still valid for the job at hand. Two bets ride on this:

1. **Targeted memory.** What stays on the whiteboard is chosen by query, not by prose: an abandoned approach can provably never come back; a live decision can provably never fall off.
2. **Auditable memory.** Every ledger entry carries its receipt: which original conversation turn it was condensed from, when, by which model. "Why does the agent believe this?" is always checkable back to the transcript.

### The semantic-web words, translated

The ledger is built on public standards for machine-checkable knowledge — the same family of standards behind how libraries and governments describe data — rather than a private format:

- **Statement (triple).** The ledger's unit is a tiny three-part sentence: subject — predicate — object. *"the flat-summaries approach" — "is a" — "decision".* Atomic sentences are easy to check, query, and count; prose paragraphs are not.
- **RDF.** The standard grammar for those sentences. Being a standard matters the way being HTML matters: any tool can read our ledger, not just ours.
- **Named graph.** Each conversation files its statements in its own drawer, so audit can always say which drawer (which session) a fact came from.
- **RDF-star (the receipt mechanism).** The standard's extension that lets you attach facts about facts — chiefly *"this was recorded from original message xyz"*, plus when and with what confidence. Every contextual statement carries this.
- **Supersession (never delete).** Decisions change. Instead of erasing the old one, the newer one is linked as its replacement: *"the RDF approach replaces the flat-summaries approach."* The old entry stays put, marked dead — like a corrected line in a lab notebook, still legible, still countable, just no longer current. Queries exclude the dead automatically; auditors can always see the full history.
- **SPARQL.** The query language for such ledgers — the SQL of statements. "Which still-valid decisions and constraints apply to this file?" is one SPARQL query, receipts included.
- **Ontology and reasoning (budget-sized).** A small machine-checked rulebook about the vocabulary: a Decision and a Constraint are different kinds of thing, so a statement claiming to be both is flagged automatically — the way a spellchecker catches a typo, not a human writing prose "feelings".

### The memory-benchmark words, translated

A **benchmark** is a standardized measuring rod: the same exam administered the same way, so numbers can be compared. The well-known public benchmarks for chat-memory systems — LoCoMo, LongMemEval, MemoryArena, MemoryAgentBench and cousins — are mostly **recall exams**: "given a long chat history, did the system remember the answer to question Q?", graded by another LLM acting as judge. That is a fine exam for systems whose whole job is hoovering up chat history and answering trivia about it. It is the wrong exam for contextual in this stage: contextual's memory is written deliberately by the agent (high quality, low volume), not mass-extracted — so a recall exam would measure the wrong thing until the extraction layer exists (v2). And notably, the standard benchmarks under-test precisely what contextual is strongest at — updating a fact when reality changes, forgetting cleanly (with receipts!), and provenance back to source — because the survey in the discovery workload found that grading those dimensions is where public benchmarks are thinnest. So we built a mechanical exam instead (below), and the public recall exams stay on the roadmap until the v2 write path can honestly sit them.

### The results, translated

**1. The courtroom demo (headless).** We scripted a session that decides approach A, later reverses to approach B, then fills the whiteboard. Read mechanically: the ledger-grounded context contained every still-valid decision and constraint — provably, not plausibly; the abandoned approach A never reappeared; every fact named the original message it came from; and a deliberately planted contradicting entry was flagged automatically. The control — pi's own prose summary of the same session — contained zero checkable references and described the abandoned approach as current. That asymmetry is the entire thesis: one summary can be *verified*, the other can only be re-read.

**2. The live run.** A real model, in a real pi session, wrote two facts to the ledger and the receipts pointed at the true transcript turns; a later session, asked "what do you know?", answered purely from the ledger with per-fact sources; and pi accepted the ledger-grounded summary in place of its own, recording a fingerprint of the ledger state into the session's compaction record — pinning “exactly this knowledge, in this state, was what the model acted on.”

**3. The mechanical exam suite.** No LLM opinions: seeded, reproducible scenarios replayed through the real system at three sizes, scored on all-or-nothing checks — every valid fact present, zero dead facts resurrected, every receipt resolving to a real transcript turn, planted mistakes (contradictions, fake receipts) caught. All passed at every scale (647 / 1490 / 3585 ledger records), and the ledger-grounded context needed ~12% fewer tokens than a naive dump of the same facts — relevance beats brute force.

**4. The exam earned its keep.** It immediately caught two efficiency mistakes no one would have spotted by intuition — one query phrasing that made answers take 14.5 seconds (fixed to 0.33), one worth another ~50× — both fixed in the product with numbers to show for it. That is what a benchmark is for.

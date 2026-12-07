# contextual

An experimental memory implementation for the [pi](https://github.com/earendil-works/pi) coding-agent harness, built on semantic-web technologies. The bet: a project-scoped RDF knowledge base of typed, RDF-star-provenance-carrying statements makes context compaction **targeted** and memory traceability **auditable** — in ways flat LLM summaries and vector recall are not.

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
src/cli.ts          headless CLI (no pi, no API keys)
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
```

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

## Notes (findings the code records)

- n3 2.x parses `<< s p o >>` into RDF 1.2 shape (`?r rdf:reifies <<( s p o )>>`); Comunica 5's classic SPARQL-star patterns match it — verified end-to-end (`scripts/check-rdf-star.mjs`, `scripts/check-sparql-star.mjs`).
- Blank nodes are poison for stable serialization (n3's writer renames them per save). Reifiers are explicit URIs derived from the triple hash: save→load→save is byte-stable, and `kbSha256` is a meaningful "which statements was the model acting on" pointer.
- Traqula (Comunica's parser) rejects `/` inside prefixed local names: query-side graph references use full IRIs.

Out of PoC scope (per the specification in Notion): auto-extraction, embeddings, cross-project federation, /tree branch semantics, full SHACL.

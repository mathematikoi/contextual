# v3 direction — shared knowledge infrastructure for agentic workflows

> Status: direction document (Dec 2026). This is where contextual goes next:
> from a single agent's memory to the epistemic spine of a software factory —
> a knowledge repository knowledge can be **imported into** and **co-authored**,
> where knowledge is **reviewed** like code, and where every statement carries
> metadata about its **volatility** and **epistemic status** (under-/over-specified).

## The premise

Agentic software factories — spec → plan → implement → review → test → deploy loops,
many agents, many sessions, humans and machines collaborating — produce knowledge
constantly: decisions, invariants, API contracts, incident lessons, environment
quirks. Today that knowledge dies in session transcripts, or calcifies in READMEs
nobody trusts and nobody updates.

contextual's core primitive — statements with receipts, tombstoned rather than
deleted, queryable as data — is the natural substrate for that knowledge. What
follows is the direction for turning it from a personal memory layer into a shared
knowledge repository.

## What already ships (head start inventory)

- **Multi-author provenance** — every statement records who wrote it (agent + model,
  human via tools, systems like `ctx-studio`). A factory can tell an implementation
  agent's assertion from a reviewer's veto from a human's mandate. Confidence
  values ride along.
- **Per-session named graphs in one store** — parallel agents writing one project
  ledger append conflict-free; session graphs keep authorship and timing separable.
- **Gated promotion** — the extraction pipeline already implements a *review by
  machine*: proposals land in quarantine, mechanical gates (provenance must
  resolve, schema must hold, no ontology contradictions) promote or reject with
  recorded reasons. v3 generalizes this: gates become data, states become
  reviewable.
- **Validity windows & time travel** — `validFrom`/`validTo`, `--as-of` queries,
  supersession tombstones. Volatility metadata is a small extension of machinery
  that exists.
- **Sampled review in git** — the ledger is line-oriented N-Quads that diff
  cleanly: reviewing "what did this session teach the agent" branch-by-branch,
  commit-by-commit, is **already possible today** and is the best current review
  surface.
- **SHACL contracts** — machine-checked invariants over everything above; new
  vocabularies ship with their own shapes so the whole factory shares the same
  epistemic grammar.

## The four builds

### 1. Review lifecycle (statements become knowledge items)

A state machine on statements: `proposed → reviewed → accepted | challenged →
superseded`, where **every transition is itself a receipt-ed statement** (reviewer,
rationale, timestamp) written through the same store API. A challenge attaches a
rebuttal statement; the challenged item may be superseded in context or left
standing — *disagreements stay in the graph*, both claims live and linked, exactly
what a multi-agent factory needs when a fact is true in prod and false in staging
(this combines with context namespaces below).

### 2. Epistemic status & activity vocabulary (volatile / under-specified / over-specified / hot / cold)

- `mem:volatility: stable | durable | volatile` — expected change frequency,
  distinct from observed validity. Volatile statements carry expiry hints:
  agents get "true as of T, verify if operating after T+Δ"; validate flags
  stale-prone unrefreshed claims; compaction prunes them first.
- `mem:status: underSpecified | overSpecified` — the interesting one:
  - **under-specified**: true but boundary conditions are unknown (which env?
    which version? which flag?). Under-specified knowledge becomes a
    *queryable TODO list*: "what do we believe that we don't understand the
    boundaries of?" — the knowledge base prorogues the engineering agenda.
  - **over-specified**: context was collapsed away dangerously (a prod-only
    fact generalized to all environments). Cheap to mark, expensive to miss;
    flag for de-scoping review.
- **Activity metadata — reads are writes.** Knowledge access is recorded:
  every retrieval that surfaces a statement, and every consumer that cites it,
  appends an *access receipt* (timestamp, reader, session, query class) into
  a machine-authored access graph; periodic aggregation rolls this into
  windowed activity metadata on statements — recency-weighted, counted by
  *distinct readers* rather than raw hits. The payoff is a two-sided
  inventory:
  - **high-activity knowledge** = the factory's true spine — the facts every
    session leans on (which may differ from what the documented process
    *claims* is important; that gap is itself a finding); pinned in
    compaction, prioritized for review, its under-specified instances are the
    highest-value boundary probes.
  - **low-activity knowledge** = cold inventory — dead weight, or simply
    niche; cold + volatile + past-expiry = the natural retirement queue.
  - **activity × volatility × specificity** composes into automatic review
    triage: high-activity + volatile → urgent review; high-activity +
    under-specified → investigate boundaries now; low-activity + contested →
    stale dispute, reopen or close.
- Hazard declared up front: activity-guided ranking has a feedback loop
  (popular knowledge attracts more reads → more popularity; compaction that
  preserves the hot starves the cold). Mitigations are contract, not policy:
  decayed windows over all-time counts, distinct-reader weighting, and the
  invariants that (a) access receipts never override provenance or recency in
  ranking, and (b) nothing is ever deleted, so cold knowledge is always
  recoverable by query. v2's "no feedback loop" principle is kept — read-path
  telemetry records; it does not steer silently.
- Both statuses and activity aggregates are assertable, reviewable, and
  citable — same as any statement. Extraction proposes them; reviewers
  confirm them.

### 3. Knowledge crystals — import/export (sharing between projects & factories)

- **Export**: a named subgraph ("everything we know about deploying service X")
  as a signed bundle (N-Quads + SHACL contracts + a manifest). RDF-star
  provenance survives distribution: imported facts *keep their receipts* — your
  repo can still answer "who claimed this and when, upstream".
- **Import**: into a namespaced graph, with URI mapping (foreign → local,
  owl:sameAs receipt-ed), contract-validated on arrival (garbage knowledge is
  rejected at the border, like bad data in a build).
- **Authoring surface**: humans author in whatever they use today — for us,
  Notion; a notation bridge turns curated human knowledge into receipt-ed
  statements. Machines author through the tools that already exist.
- **Governance tiers**: human mandates, post-review verified statements, and raw
  agent assertions (~"signed by whom") — a reader agent reasons over provenance
  tiers instead of treating all knowledge as equal, and its outputs cite what
  they were built on, PR by PR, audit by audit.

### 4. Context namespaces

The missing piece behind all of the above: statements belong to a *scope*
(environment, branch, team, project). A dev-context claim and a prod-context claim can
coexist, linked, without polluting each other. Queries take an explicit context;
`ctx why` shows what changed *between* contexts — the reconciliation surface for
the factory's most common failure mode: "works on my machine" as a first-class,
queryable object.

## Sequencing (honest about building order)

1. **v3.0 — shared session store demo**: humans + implementation agents + reviewer
   agents writing the same project ledger across parallel sessions; authorship-aware
   `ctx why`; a real factory loop (implementation scope) as the proof workplace.
   ~90% already exists — this is mostly dogfood + presentation.
2. **v3.1 — epistemic & activity vocabulary**: volatility + specificity + review
   states + access receipts and their aggregates, extended SHACL, `ctx knowledge`
   gains a status view, extraction proposes annotations, the read path records
   access receipts. The first genuinely new query classes: the under-specified
   inventory, and the hot/cold inventory of the knowledge the factory actually
   uses vs. pretends to use.
3. **v3.2 — crystals**: export/import with preserved provenance, contract validation
   at the border, review-via-PR on Gitea; factory-to-factory share.

## Open questions (deliberately unanswered here)

- Stable URI strategy for cross-factory identity (namespace conventions per org).
- Conflict policy when two crystals disagree (RDF-star provenance lets us *store*
  the disagreement; what surfaces show it is design work).
- Whether the review workflow meta-state lives in the same graph or a governance
  graph beside it (lean: same graph, different shapes).

/**
 * The query layer: SPARQL via Comunica. The two bets get exercised here:
 *  - canonical()    : statements alive now (subject not superseded+)
 *  - stale()        : tombstoned statements (kept for audit, never rehydrated)
 *  - provenanceOf() : fact -> origin turn(s)
 *  - extractedBy()  : turn -> facts that crystallized from it
 *  - contextAbout() : targeted rehydration subgraph for seed entities
 */
import { QueryEngine } from "@comunica/query-sparql";
import type { MemStore } from "./store.js";
import { MEM, PI, RDF, RDFS, XSD } from "./vocab.js";

const EX = "https://contextual.project/ns/ex#";
const NS: Record<string, string> = { mem: MEM, pi: PI, rdf: RDF, rdfs: RDFS, xsd: XSD, ex: EX };

export const HEAD = Object.entries(NS)
  .map(([k, v]) => `PREFIX ${k}: <${v}> `)
  .join("\n");

const engine = new QueryEngine();

export interface Fact {
  s: string;
  p: string;
  o: string;
}

export interface Provenance extends Fact {
  entryIds: string[];
  assertedAt?: string;
  confidence?: string;
  model?: string;
  rationale?: string;
}

export const shrink = (iri: string): string =>
  Object.entries(NS).reduce((acc, [p, ns]) => acc.replaceAll(ns, p + ":"), iri ?? "");

/** Supersession edges live in the changelog graph; paths through them must be scoped. */
export const CHANGELOG_SCOPE = `GRAPH <${PI}graph/changelog> { ?x <${MEM}supersedes>+ ?s }`;

/** Statement-level retirement (mem:retiredBy): excluded from canonical, surfaced by stale. */
export const RETIRED_MINUS = `MINUS { ?r <${MEM}retiredBy> ?retiredBy }`;

const expand = (term: string): string =>
  term === "a"
    ? RDF + "type"
    : term.startsWith('"') || term.startsWith("<")
      ? term
      : /:/.test(term) && !/^https?:/.test(term)
        ? (() => {
            const [pfx, ...rest] = term.split(":");
            if (!NS[pfx]) throw new Error(`unknown prefix: ${term}`);
            return NS[pfx] + rest.join(":");
          })()
        : term;

const sparqlName = (term: string): string =>
  term.startsWith('"') ? term : `<${expand(term).replace(/^<|>$/g, "")}>`;

async function run(kb: MemStore, body: string): Promise<Record<string, string>[]> {
  const bindings = await engine.queryBindings(HEAD + "\n" + body, { sources: [kb.store] });
  const rows: Record<string, string>[] = [];
  for await (const b of bindings) {
    const r: Record<string, string> = {};
    for (const [k, v] of b) r[k.value] = v.value.replace(/^pi:entry:/, "");
    rows.push(r);
  }
  return rows;
}

const PI_IRI = PI;

/** Session graphs are joined via the meta registry (full IRIs: traqula rejects '/' in prefixed local names). */
export const SESSION_JOIN = `GRAPH <${PI_IRI}graph/meta> { ?entry <${PI_IRI}seenIn> ?g }`;

/** Provenance join through the explicit reifier node. Note: NOT star-sugar —
 *  repeated OPTIONAL star joins cost >100x more in Comunica at scale; REQUIRED
 *  joins are ~50x faster still. Invariant: every writer annotates what it
 *  asserts (store.assert/supersede do), so required joins are safe here; a
 *  payload row without annotations is a validator finding, not something the
 *  query layer should silently tolerate. */
export const ANNO = `
    ?r <${RDF}reifies> <<( ?s ?p ?o )>> .
    ?r <${MEM}extractedFrom> ?e .
    ?r <${MEM}assertedAt> ?when .
    ?r <${MEM}confidence> ?c .
    ?r <${MEM}model> ?m .`;

/** The canonical (rehydratable) set: live session facts minus entity-superseded minus statement-retired. */
const CANONICAL_BODY = `{ ${SESSION_JOIN}
      GRAPH ?g { ?s ?p ?o }
      ${ANNO} }
    MINUS { ${CHANGELOG_SCOPE} }
    ${RETIRED_MINUS}`;

/** Temporal-validity MINUSes, injected when canonical() runs with asOf:
 *  statements not yet valid (validFrom > asOf) or expired (validUntil < asOf)
 *  are excluded — first-class validity windows, not ad-hoc predicates. */
const WINDOW_MINUS = (asOf: string) => `
    MINUS { ?r <${MEM}validFrom> ?vf .
            FILTER(?vf > "${asOf}"^^<${XSD}dateTime>) }
    MINUS { ?r <${MEM}validUntil> ?vu .
            FILTER(?vu < "${asOf}"^^<${XSD}dateTime>) }`;

function merge(rows: Record<string, string>[]): Provenance[] {
  const byTriple = new Map<string, Provenance>();
  for (const r of rows) {
    const key = `${r.s}|${r.p}|${r.o}`;
    const e: Provenance = byTriple.get(key) ?? {
      s: shrink(r.s),
      p: shrink(r.p),
      o: shrink(r.o),
      entryIds: [],
    };
    if (r.e && !e.entryIds.includes(r.e)) e.entryIds.push(r.e);
    if (r.when) e.assertedAt = r.when;
    if (r.c) e.confidence = r.c;
    if (r.m) e.model = r.m;
    if (r.r) e.rationale = r.r;
    byTriple.set(key, e);
  }
  return [...byTriple.values()];
}

export async function canonical(kb: MemStore, opts?: { asOf?: string }): Promise<Provenance[]> {
  // MINUS + explicit reifier join: ~50x faster than FILTER NOT EXISTS with
  // star-sugar annotations at S3 scale (see bench, 2026-12-07 probe);
  // statement-retired excluded; an asOf adds the temporal-validity MINUSes
  // (first-class windows: validFrom/validUntil).
  const windows = opts?.asOf ? WINDOW_MINUS(opts.asOf) : "";
  return merge(
    await run(
      kb,
      `SELECT ?s ?p ?o ?e ?when ?c ?m WHERE {
    ${CANONICAL_BODY}${windows}
  }`
    )
  );
}

export async function stale(kb: MemStore): Promise<Provenance[]> {
  return merge(
    await run(
      kb,
      `SELECT ?s ?p ?o ?e ?when ?c ?m WHERE {
    { { ${SESSION_JOIN}
        GRAPH ?g { ?s ?p ?o }
        ${ANNO}
        ?r <${MEM}retiredBy> ?retiredBy } }
    UNION
    { { ${SESSION_JOIN}
        GRAPH ?g { ?s ?p ?o }
        ${ANNO} }
      ${CHANGELOG_SCOPE} }
  }`
    )
  );
}

export async function provenanceOf(kb: MemStore, fact: Fact): Promise<Provenance> {
  const rows = await run(
    kb,
    `SELECT ?e ?when ?c ?m ?rat ?r WHERE {
    ?r <${RDF}reifies> <<( ${sparqlName(fact.s)} ${sparqlName(fact.p)} ${sparqlName(fact.o)} )>> .
    ?r <${MEM}extractedFrom> ?e .
    OPTIONAL { ?r <${MEM}assertedAt> ?when }
    OPTIONAL { ?r <${MEM}confidence> ?c }
    OPTIONAL { ?r <${MEM}model> ?m }
    OPTIONAL { ?r <${MEM}rationale> ?rat }
  }`
  );
  const pick = (k: string) => rows.find((r) => r[k])?.[k];
  return {
    s: shrink(expand(fact.s)),
    p: shrink(expand(fact.p)),
    o: shrink(expand(fact.o)),
    entryIds: [...new Set(rows.map((r) => r.e).filter(Boolean))],
    assertedAt: pick("when"),
    confidence: pick("c"),
    model: pick("m"),
    rationale: pick("rat"),
  };
}

export async function extractedBy(kb: MemStore, entryId: string): Promise<Provenance[]> {
  return merge(
    await run(
      kb,
      `SELECT ?s ?p ?o ?e ?when ?c ?m WHERE {
    { VALUES ?e { "pi:entry:${entryId}" } }
    ${SESSION_JOIN}
    GRAPH ?g { ?s ?p ?o }
    ${ANNO}
  }`
    )
  );
}

export async function contextAbout(kb: MemStore, seeds: string[]): Promise<Provenance[]> {
  if (seeds.length === 0) return [];
  const values = seeds.map((s) => `${sparqlName(s)}`).join(" ");
  return merge(
    await run(
      kb,
      `SELECT ?s ?p ?o ?e ?when ?c ?m WHERE {
    { VALUES ?seed { ${values} }
      ${SESSION_JOIN}
      GRAPH ?g { ?s ?p ?o }
      ${ANNO} }
    MINUS { ${CHANGELOG_SCOPE} }
  }`
    )
  );
}

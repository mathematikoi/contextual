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

const HEAD = Object.entries(NS)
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
const CHANGELOG_SCOPE = `GRAPH <${PI}graph/changelog> { ?x <${MEM}supersedes>+ ?s }`;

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
const SESSION_JOIN = `GRAPH <${PI_IRI}graph/meta> { ?entry <${PI_IRI}seenIn> ?g }`;

const ANNO = `
    OPTIONAL { << ?s ?p ?o >> mem:extractedFrom ?e }
    OPTIONAL { << ?s ?p ?o >> mem:assertedAt ?when }
    OPTIONAL { << ?s ?p ?o >> mem:confidence ?c }
    OPTIONAL { << ?s ?p ?o >> mem:model ?m }`;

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

export async function canonical(kb: MemStore): Promise<Provenance[]> {
  return merge(
    await run(
      kb,
      `SELECT ?s ?p ?o ?e ?when ?c ?m WHERE {
    ${SESSION_JOIN}
    GRAPH ?g { ?s ?p ?o }
    FILTER NOT EXISTS { ${CHANGELOG_SCOPE} }
    ${ANNO}
  }`
    )
  );
}

export async function stale(kb: MemStore): Promise<Provenance[]> {
  return merge(
    await run(
      kb,
      `SELECT ?s ?p ?o ?e ?when ?c ?m WHERE {
    ${SESSION_JOIN}
    GRAPH ?g { ?s ?p ?o }
    ${CHANGELOG_SCOPE} .
    ${ANNO}
  }`
    )
  );
}

export async function provenanceOf(kb: MemStore, fact: Fact): Promise<Provenance> {
  const t3 = `<< ${sparqlName(fact.s)} ${sparqlName(fact.p)} ${sparqlName(fact.o)} >>`;
  const rows = await run(
    kb,
    `SELECT ?e ?when ?c ?m ?r WHERE {
    ${t3} mem:extractedFrom ?e .
    OPTIONAL { ${t3} <${MEM}assertedAt> ?when }
    OPTIONAL { ${t3} <${MEM}confidence> ?c }
    OPTIONAL { ${t3} <${MEM}model> ?m }
    OPTIONAL { ${t3} <${MEM}rationale> ?r }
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
    rationale: pick("r"),
  };
}

export async function extractedBy(kb: MemStore, entryId: string): Promise<Provenance[]> {
  return merge(
    await run(
      kb,
      `SELECT ?s ?p ?o ?e ?when ?c ?m WHERE {
    ${SESSION_JOIN}
    GRAPH ?g { ?s ?p ?o }
    << ?s ?p ?o >> mem:extractedFrom ?e .
    FILTER(?e = "pi:entry:${entryId}")
    ${ANNO.replace(/<< \?s \?p \?o >>/g, "<< ?s ?p ?o >>")}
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
    VALUES ?seed { ${values} }
    ${SESSION_JOIN}
    GRAPH ?g { ?s ?p ?o }
    FILTER(?s = ?seed || ?o = ?seed)
    FILTER NOT EXISTS { ${CHANGELOG_SCOPE} }
    ${ANNO}
  }`
    )
  );
}

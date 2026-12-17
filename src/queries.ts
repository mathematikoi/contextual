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
import { HARNESS, HARNESS_NS, MEM, RDF, RDFS, XSD } from "./vocab.js";

const EX = "https://contextual.project/ns/ex#";
const NS: Record<string, string> = { mem: MEM, [HARNESS.prefix]: HARNESS_NS, rdf: RDF, rdfs: RDFS, xsd: XSD, ex: EX };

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

/**
 * Blank strings and IRIs, and drop comments, token-aware. A `#` inside an IRI
 * (`<http://x/#>`) is a fragment, not a comment, and a `#` inside a string is
 * data: stripping either as a comment would hide whatever follows on the line
 * from the guard below. IRI and string contents become placeholders (`<>`,
 * `""`) so their text is never searched for keywords and a `#` in them never
 * starts a comment.
 *
 * Escapes outside strings and IRIs are rejected: `\#` in a prefixed name or a
 * `\uXXXX` global escape is exactly where a `#` or a keyword can hide, and
 * decoding every escape form is not worth the risk. IRIs are scanned with
 * escape awareness because the engine accepts `\uXXXX` inside them.
 */
function sparqlCode(query: string): string {
  let out = "";
  let i = 0;
  while (i < query.length) {
    const c = query[i];
    if (c === "<") {
      // An IRIREF ends at the first unescaped `>` and allows `\` escapes
      // (`\uXXXX` included). Unescaped whitespace or a forbidden character
      // means it was the less-than operator, e.g. `?x<5`.
      let j = i + 1;
      let iri = true;
      while (j < query.length && query[j] !== ">") {
        const ch = query[j];
        if (ch === "\\") {
          const esc = query[j + 1] ?? "";
          j += esc === "u" ? 6 : esc === "U" ? 10 : 2;
          continue;
        }
        if (/[\s<>"{}|^`]/.test(ch)) {
          iri = false;
          break;
        }
        j++;
      }
      if (iri && j < query.length) {
        out += "<>";
        i = j + 1;
        continue;
      }
    }
    if (c === '"' || c === "'") {
      const quote = query.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      let j = i + quote.length;
      while (j < query.length && !query.startsWith(quote, j)) j += query[j] === "\\" ? 2 : 1;
      j = Math.min(query.length, j + quote.length);
      out += '""';
      i = j;
      continue;
    }
    if (c === "#") {
      while (i < query.length && query[i] !== "\n") i++;
      continue;
    }
    if (c === "\\") {
      throw new Error("query rejected: escaped identifiers are not accepted in memory queries");
    }
    out += c;
    i++;
  }
  return out;
}

/**
 * The ledger is a reader surface. Reject SERVICE/LOAD/FROM (dereferencing and
 * unbounded joins), SPARQL-update forms, and non-SELECT query forms, for the
 * CLI and the MCP server alike. Strings and comments are stripped first so a
 * quoted "DELETE" or a commented SERVICE is not a false positive, and `?from`
 * / `ex:delete` are not mistaken for keywords.
 */
export function assertReadOnlySparql(query: string): void {
  const code = sparqlCode(query);
  const keyword = (words: string) => new RegExp(`(?<![?$:])\\b(${words})\\b`, "i").exec(code);
  const banned = keyword("SERVICE|LOAD|FROM|INSERT|DELETE|CLEAR|DROP|CREATE|MOVE|COPY|ADD|WITH");
  if (banned) {
    throw new Error(`query rejected: ${banned[1].toUpperCase()} is not allowed (read-only SELECT queries only)`);
  }
  if (code.includes(";")) throw new Error("query rejected: multiple statements are not allowed");
  const form = keyword("DESCRIBE|CONSTRUCT|ASK");
  if (form) throw new Error(`query rejected: only SELECT queries are supported, not ${form[1].toUpperCase()}`);
}

/** Supersession edges live in the changelog graph; paths through them must be scoped. */
export const CHANGELOG_SCOPE = `GRAPH <${HARNESS_NS}graph/changelog> { ?x <${MEM}supersedes>+ ?s }`;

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
    for (const [k, v] of b) r[k.value] = v.value.startsWith(HARNESS.receiptPrefix) ? v.value.slice(HARNESS.receiptPrefix.length) : v.value;
    rows.push(r);
  }
  return rows;
}

const HARNESS_IRI = HARNESS_NS;

/** Session graphs are joined via the meta registry (full IRIs: traqula rejects '/' in prefixed local names). */
export const SESSION_JOIN = `GRAPH <${HARNESS_IRI}graph/meta> { ?entry <${HARNESS_IRI}seenIn> ?g }`;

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
    OPTIONAL { ?r <${MEM}model> ?m }`;

/** The canonical (rehydratable) set: live session facts minus entity-superseded minus statement-retired. */
const CANONICAL_BODY = `{ ${SESSION_JOIN}
      GRAPH ?g { ?s ?p ?o }
      ${ANNO} }
    MINUS { ${CHANGELOG_SCOPE} }
    ${RETIRED_MINUS}`;

/** Temporal-validity MINUSes, injected when canonical() runs with asOf:
 *  statements not yet valid (validFrom > asOf) or expired (validUntil < asOf)
 *  are excluded — first-class validity windows, not ad-hoc predicates. */
const WINDOW_MINUS = (asOf: string) => {
  // asOf is spliced into SPARQL: accept only a real timestamp, re-serialized.
  const time = Date.parse(asOf);
  if (Number.isNaN(time)) throw new Error(`invalid asOf timestamp: ${JSON.stringify(asOf)}`);
  const iso = new Date(time).toISOString();
  return `
    MINUS { ?r <${MEM}validFrom> ?vf .
            FILTER(?vf > "${iso}"^^<${XSD}dateTime>) }
    MINUS { ?r <${MEM}validUntil> ?vu .
            FILTER(?vu < "${iso}"^^<${XSD}dateTime>) }`;
};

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

export async function queryBindings(kb: MemStore, sparql: string) {
  // Streaming form for harness calls: the caller bounds rows and time.
  return engine.queryBindings(HEAD + "\n" + sparql, { sources: [kb.store] });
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
    { VALUES ?e { "${HARNESS.receiptPrefix}${entryId}" } }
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

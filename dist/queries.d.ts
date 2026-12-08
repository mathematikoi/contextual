import type { MemStore } from "./store.js";
export declare const HEAD: string;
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
export declare const shrink: (iri: string) => string;
/** Supersession edges live in the changelog graph; paths through them must be scoped. */
export declare const CHANGELOG_SCOPE = "GRAPH <https://contextual.project/ns/pi#graph/changelog> { ?x <https://contextual.project/ns/mem#supersedes>+ ?s }";
/** Statement-level retirement (mem:retiredBy): excluded from canonical, surfaced by stale. */
export declare const RETIRED_MINUS = "MINUS { ?r <https://contextual.project/ns/mem#retiredBy> ?retiredBy }";
/** Session graphs are joined via the meta registry (full IRIs: traqula rejects '/' in prefixed local names). */
export declare const SESSION_JOIN = "GRAPH <https://contextual.project/ns/pi#graph/meta> { ?entry <https://contextual.project/ns/pi#seenIn> ?g }";
/** Provenance join through the explicit reifier node. Note: NOT star-sugar —
 *  repeated OPTIONAL star joins cost >100x more in Comunica at scale; REQUIRED
 *  joins are ~50x faster still. Invariant: every writer annotates what it
 *  asserts (store.assert/supersede do), so required joins are safe here; a
 *  payload row without annotations is a validator finding, not something the
 *  query layer should silently tolerate. */
export declare const ANNO = "\n    ?r <http://www.w3.org/1999/02/22-rdf-syntax-ns#reifies> <<( ?s ?p ?o )>> .\n    ?r <https://contextual.project/ns/mem#extractedFrom> ?e .\n    ?r <https://contextual.project/ns/mem#assertedAt> ?when .\n    ?r <https://contextual.project/ns/mem#confidence> ?c .\n    ?r <https://contextual.project/ns/mem#model> ?m .";
export declare function canonical(kb: MemStore, opts?: {
    asOf?: string;
}): Promise<Provenance[]>;
export declare function stale(kb: MemStore): Promise<Provenance[]>;
export declare function provenanceOf(kb: MemStore, fact: Fact): Promise<Provenance>;
export declare function extractedBy(kb: MemStore, entryId: string): Promise<Provenance[]>;
export declare function contextAbout(kb: MemStore, seeds: string[]): Promise<Provenance[]>;

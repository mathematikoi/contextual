import { Store, type Quad, type Quad_Subject, type Quad_Predicate, type Quad_Object, type Term } from "n3";
export interface TriplePart {
    s: string;
    p: string;
    o: string;
}
export interface AssertInput extends TriplePart {
    session: string;
    /** pi session entry id this assertion was made in (the tool-call turn). */
    entryId: string;
    model?: string;
    confidence?: number;
    /** Validity window (first-class temporal truth): the statement holds from
     *  validFrom until validUntil. Absent = always-from-until-superseded. */
    validFrom?: string;
    validUntil?: string;
}
export interface SupersedeInput {
    session: string;
    entryId: string;
    by: string;
    dead: string | string[];
    model?: string;
    rationale?: string;
    confidence?: number;
}
/** Full-IRI expansion for DataFactory building. */
export declare function expand(x: string): string;
/** Turtle token form: prefixed names stay (fragments declare them), URIs get <>. */
export declare function t(term: string): string;
/** Same resolution, but as an RDF/JS term for DataFactory building. */
export declare function subjectOf(termStr: string): Quad_Subject;
export declare function predicateOf(termStr: string): Quad_Predicate;
export declare function objectOf(termStr: string): Quad_Object;
export declare function term(termStr: string): Term;
/**
 * Validate a term string before it is spliced into the annotation fragment
 * that is parsed back into the store. Terms arrive from tool arguments,
 * session exports and extraction output, so "it looks like an IRI" is not
 * enough: it must be a single Turtle token.
 */
export declare function assertSafeTerm(termStr: string): string;
/** True when a term survives the annotation-fragment grammar. */
export declare function isSafeTerm(termStr: string): boolean;
export declare class MemStore {
    readonly store: Store<import("@rdfjs/types").Quad, Quad, import("@rdfjs/types").Quad, import("@rdfjs/types").Quad>;
    revisions: number;
    private addQuads;
    /** RDF-star annotation fragment for one asserted triple. Turtle, default graph.
     *  Reifier blank nodes get labels derived from the triple itself, so a saved
     *  file parses back to byte-identical knowledge (provenance identities must not drift). */
    private annotationFragment;
    private ingestAnnotations;
    /** The raw asserted triple lands in the session's named graph. */
    private payloadQuad;
    private metaQuad;
    assert(input: AssertInput): TriplePart;
    supersede(input: SupersedeInput): {
        by: string;
        dead: string[];
    };
    /** Reifier URI for a statement's annotation node (stable identity: hash of the triple). */
    static reifierOf(s: string, p: string, o: string): string;
    /** Statement-level retirement (the value-update tombstone): annotations on
     *  the given statement's reifier node say it was replaced by `by` — kept,
     *  auditable, excluded from future context. Never deletes. Everything lives
     *  in the default graph next to the original provenance annotations.
     *  `oldReifier`/`newReifier` let a caller resolve reifier URIs from the
     *  store's own rdf:reifies annotations when the original term string
     *  can't be reconstructed byte-identically (hashes are over the term
     *  AS WRITTEN, and NQ serialization normalizes datatypes). */
    retire(input: {
        s: string;
        p: string;
        o: string;
        by: {
            s: string;
            p: string;
            o: string;
        };
        entryId: string;
        session: string;
        model?: string;
        rationale?: string;
        oldReifier?: string;
        newReifier?: string;
    }): {
        retired: string;
        by: string;
    };
    /** entry id -> which session graph it appeared in (audit reverse index). */
    markEntry(session: string, ...entryIds: string[]): void;
    snapshots(...formats: string[]): Promise<Record<string, string>>;
    serialize(format?: string): Promise<{
        text: string;
        sha256: string;
        file: string;
    }>;
    save(dir: string): Promise<{
        file: string;
        sha256: string;
    }>;
    static load(file: string): MemStore;
    static fromString(text: string): MemStore;
}

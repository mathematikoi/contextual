import { MemStore } from "./store.js";
export interface FactEdge {
    id: string;
    s: string;
    p: string;
    o: string;
    status: "live" | "superseded" | "retired";
    entryIds: string[];
    assertedAt?: string;
    confidence?: string;
    model?: string;
    rationale?: string;
}
export declare class Studio {
    kb: MemStore;
    dir: string;
    constructor(kb: MemStore, dir: string);
    static load(dir: string): Studio;
    graph(): Promise<{
        facts: FactEdge[];
        kbSha256: string;
    }>;
    /** Studio writes carry a fresh entry id per edit — each edit is its own provenance turn. */
    private entryId;
    /** Turn plain UI text into a term: literal values get quoted, term-ish input passes through. */
    static termify(o: string): string;
    /** Reifier node URI for a statement, resolved from the store's own
     *  rdf:reifies annotations (display-form lookup). Ground truth beats term
     *  reconstruction: the reifier hash covers the term AS WRITTEN, which NQ
     *  serialization no longer knows. Falls back to the reconstruction hash. */
    private findReifier;
    persist(): Promise<{
        kbSha256: string;
        file: string;
    }>;
    private assert;
    addFact(input: {
        s: string;
        p: string;
        o: string;
        confidence?: number;
    }): Promise<{
        kbSha256: string;
        file: string;
    }>;
    /** Literal edit / replacement: new object asserted, old statement retired by it. */
    editFact(input: {
        s: string;
        p: string;
        o: string;
        newO: string;
        confidence?: number;
        rationale?: string;
    }): Promise<{
        kbSha256: string;
        file: string;
    }>;
    /** Visual delete: self-retirement — no replacement statement, kept for audit. */
    removeFact(input: {
        s: string;
        p: string;
        o: string;
        rationale?: string;
    }): Promise<{
        kbSha256: string;
        file: string;
    }>;
    supersede(input: {
        by: string;
        dead: string;
        rationale?: string;
    }): Promise<{
        kbSha256: string;
        file: string;
    }>;
    query(sparql: string): Promise<Record<string, string>[]>;
}
export interface StudioBody {
    s?: string;
    p?: string;
    o?: string;
    newO?: string;
    by?: string;
    dead?: string;
    sparql?: string;
    confidence?: number;
    rationale?: string;
}
export declare function serve(studio: Studio, port: number): Promise<import("node:http").Server>;

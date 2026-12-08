import type { MemStore } from "./store.js";
export interface Candidate {
    s: string;
    p: string;
    o: string;
    /** pi entry id the candidate was extracted from (must resolve). */
    fromEntryId: string;
    confidence?: number;
    rationale?: string;
}
export interface Extractor {
    name: string;
    extract(input: {
        session: string;
        newEntries: {
            id: string;
            text: string;
        }[];
    }): Promise<Candidate[]>;
}
/** Deterministic scripted extractor — headless tests and the acceptance demo. */
export declare function scriptExtractor(name: string, script: (input: {
    session: string;
    newEntries: {
        id: string;
        text: string;
    }[];
}) => Candidate[]): Extractor;
export type Reason = "unknown-predicate" | "low-confidence" | "origin-not-found" | "type-conflict" | "unparseable";
export interface Outcome {
    candidate: Candidate;
    disposition: "promoted" | "value-updated" | "duplicate" | "rejected";
    reason?: Reason | "duplicate";
}
export interface RunReport {
    extractor: string;
    runId: string;
    quarantineGraph: string;
    outcomes: Outcome[];
    promoted: number;
    valueUpdated: number;
    duplicate: number;
    rejected: number;
}
declare const quarantineGraph: (session: string, runId: string) => string;
/**
 * Triage all candidates from one extraction run against the current KB.
 * Mutates kb: quarantine records always; promotions/retirements when gates pass.
 */
export declare function runExtraction(kb: MemStore, opts: {
    session: string;
    entryIds: Set<string>;
    candidates: Candidate[];
    extractorName?: string;
}): Promise<RunReport>;
export { quarantineGraph };
/** Quarantine proposals touching a subject — the "what did extraction say about this"
 *  half of `ctx why`. Old runs stay queryable forever; nothing is ever deleted. */
export interface QuarantineRecord {
    id: string;
    s: string;
    p: string;
    o: string;
    disposition?: string;
    reason?: string;
    confidence?: string;
    fromRun?: string;
    extractedFrom?: string;
    rationale?: string;
}
export declare function quarantineFor(kb: MemStore, subject: string): QuarantineRecord[];
/** Soft rules ("constraints as data"): ex:rule/<name> mem:value <number>.
 *  Absent -> default. Changing a rule is itself a receipt-ed memory write. */
export declare function ruleValue(kb: MemStore, rule: string, fallback: number): number;
/** Predicate allowlist as data: ex:rule/allowed-predicates mem:value 1 ->
 *  the set comes from the mem:target list of predicates... simple form:
 *  ex:rule/allowed-predicates mem:value "a,mem:label,mem:relatesTo,mem:decides". */
export declare function rulePredicates(kb: MemStore, fallback: Set<string>): Set<string>;

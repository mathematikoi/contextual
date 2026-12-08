import type { Provenance } from "./queries.js";
import { extractedBy } from "./queries.js";
import type { MemStore } from "./store.js";
export interface Check {
    name: string;
    ok: boolean;
    findings: string[];
}
declare const allAnnotatedEntryIds: (kb: MemStore) => Set<string>;
/** Every provenance pointer must resolve to a real entry id in the session file. */
export declare function danglingProvenance(kb: MemStore, sessionEntryIds: Set<string>): Check;
/** Disjointness: mem:Decision and mem:Constraint must not share a subject (flat POC TBox). */
export declare function disjointViolation(kb: MemStore): Check;
/** The leak check: nothing stale may be rehydrated. */
export declare function staleLeak(contextFacts: Provenance[], staleFacts: Provenance[]): Check;
/** Cycles in supersedes+ would corrupt the tombstone semantics. */
export declare function supersedeCycle(kb: MemStore): Check;
/** The SHACL shapes contract: hard invariants checked by a standard engine
 *  (shapes.ttl is the versioned, machine-readable contract; the annotate-
 *  everything minimums, disjointness, and quarantine record completeness are
 *  shared by every writer — tools, extraction, studio, humans). */
export declare function shaclValidation(kb: MemStore, shapesFile?: string): Promise<Check>;
/** Convenience: run all checks that need only the KB plus a session. */
export declare function validateAll(kb: MemStore, sessionEntryIds: Set<string>): Promise<Check[]>;
export declare const _auditHelpers: {
    allAnnotatedEntryIds: typeof allAnnotatedEntryIds;
};
export type { Provenance };
export { extractedBy };

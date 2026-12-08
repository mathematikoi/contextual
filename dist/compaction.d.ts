/**
 * KB-grounded compaction: what pi's session_before_compact would return.
 *
 * Targeted: when a kept tail exists, the context is the canonical facts
 * about entities mentioned there. Retain-none: the context is the full
 * canonical set — exactly complete, provably stale-free.
 */
import { type Provenance } from "./queries.js";
import type { MemStore } from "./store.js";
import { MEM } from "./vocab.js";
export interface CompactionResult {
    summary: string;
    facts: Provenance[];
    details: {
        source: "contextual-kb";
        query: "canonical" | "contextAbout";
        kbSha256: string;
        revisions: number;
        generatedAt: string;
    };
}
/** Render the KB-grounded summary: live knowledge, then retired knowledge with why. */
export declare function kbCompaction(kb: MemStore, opts?: {
    keptText?: string;
}): Promise<CompactionResult>;
/** Entity slugs mentioned in the kept tail (seed extraction for targeted context). */
export declare function seedsFromText(kb: MemStore, text: string): string[];
export { MEM };

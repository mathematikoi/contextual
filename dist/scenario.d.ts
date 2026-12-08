interface Op {
    kind: "assert" | "supersede";
    s?: string;
    p?: string;
    o?: string;
    by?: string;
    dead?: string;
    rationale?: string;
    entryId: string;
    session: string;
    dangling?: boolean;
}
interface Scenario {
    ops: Op[];
    realEntryIds: Set<string>;
    /** canonical facts the context MUST contain: [s, p, o] normalized */
    required: [string, string, string][];
    deadSubjects: Set<string>;
    contradictions: number;
    dangles: number;
    entities: number;
}
type Scale = {
    name: string;
    entities: number;
    revRate: number;
    labelRate: number;
    relRate: number;
};
export declare const SCALES: Scale[];
export declare function generate(scale: Scale): Scenario;
export type { Scale, Scenario, Op };

/**
 * Seeded scenario generator for benchmarks: multi-session typed statements,
 * scripted reversals, relations, injected contradictions and dangling provenance.
 * Deterministic: seed 42 in mulberry32; same scale -> same scenario.
 */
import { shrink } from "./queries.js";

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- scenario ----------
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

const KINDS = ["mem:Decision", "mem:Constraint", "mem:Task"];
type Scale = { name: string; entities: number; revRate: number; labelRate: number; relRate: number };
export const SCALES: Scale[] = [
  { name: "S1/40", entities: 40, revRate: 0.12, labelRate: 0.4, relRate: 0.3 },
  { name: "S2/100", entities: 100, revRate: 0.12, labelRate: 0.4, relRate: 0.3 },
  { name: "S3/250", entities: 250, revRate: 0.12, labelRate: 0.4, relRate: 0.3 },
];

export function generate(scale: Scale): Scenario {
  const rng = mulberry32(42); // same seed every run for every scale
  const SESSIONS = 3;
  const ops: Op[] = [];
  const realEntryIds = new Set<string>();
  const dead = new Set<string>();
  const required: [string, string, string][] = [];
  let entryCounter = 0;
  const id = () => {
    entryCounter += 1;
    const e = (entryCounter * 2654435761 % 0xffffffff).toString(16).padStart(8, "0");
    realEntryIds.add(e);
    return e;
  };

  const perSession = Math.ceil(scale.entities / SESSIONS);
  for (let s = 0; s < SESSIONS; s++) {
    const session = `s${s + 1}`;
    const start = s * perSession;
    const entityCount = Math.min(perSession, scale.entities - start);
    const ent = (k: number) => `ex:e${start + k + 1}`;
    const kindOf = (k: number) => KINDS[(start + k) % 3];

    for (let k = 0; k < entityCount; k++) {
      ops.push({ kind: "assert", s: ent(k), p: "a", o: kindOf(k), entryId: id(), session });
      required.push([ent(k), "rdf:type", shrink(`https://contextual.project/ns/mem#${kindOf(k).split(":")[1]}`)]);
      if (rng() < scale.labelRate) {
        const label = `entity ${start + k + 1} subject`;
        ops.push({ kind: "assert", s: ent(k), p: "mem:label", o: `"${label}"`, entryId: id(), session });
        required.push([ent(k), "mem:label", label]);
      }
      if (rng() < scale.relRate) {
        const target = ent((k + 1) % entityCount);
        ops.push({ kind: "assert", s: ent(k), p: "mem:relatesTo", o: target, entryId: id(), session });
        required.push([ent(k), "shrink:p", target]); // normalized below; placeholder marker
      }
    }

    // scripted reversals: deaden some of this session's entities via successors
    for (let k = 0; k < entityCount; k++) {
      if (rng() < scale.revRate) {
        const succ = `ex:e${start + k + 1}v2`;
        ops.push({ kind: "assert", s: succ, p: "a", o: kindOf(k), entryId: id(), session });
        if (rng() < 0.5) {
          ops.push({ kind: "assert", s: succ, p: "mem:label", o: `"${succ} successor"`, entryId: id(), session });
          required.push([succ, "mem:label", `${succ} successor`]);
        }
        required.push([succ, "rdf:type", shrink(`https://contextual.project/ns/mem#${kindOf(k).split(":")[1]}`)]);
        ops.push({
          kind: "supersede",
          by: succ,
          dead: ent(k),
          rationale: `bench reversal ${start + k + 1}`,
          entryId: id(),
          session,
        });
        dead.add(ent(k));
      }
    }
  }

  // injected violations: contradictions (5) and dangling provenance (5)
  for (let c = 0; c < 5; c++) {
    const session = `s${(c % SESSIONS) + 1}`;
    const x = `ex:c${c + 1}`;
    ops.push({ kind: "assert", s: x, p: "a", o: "mem:Decision", entryId: id(), session });
    ops.push({ kind: "assert", s: x, p: "a", o: "mem:Constraint", entryId: id(), session });
  }
  for (let d = 0; d < 5; d++) {
    const session = `s${(d % SESSIONS) + 1}`;
    ops.push({
      kind: "assert",
      s: `ex:dang${d + 1}`,
      p: "a",
      o: "mem:Task",
      entryId: `deadbe${d}${d}`, // deliberately not a real entry id
      session,
      dangling: true,
    });
  }

  // fix up required: replace ["shrink:p" marker entries] with real normalization
  const fixed: [string, string, string][] = [];
  for (const [as, ap, ao] of required) {
    if (ap === "shrink:p") {
      fixed.push([as, "mem:relatesTo", shrink(`https://contextual.project/ns/ex#${ao.split(":")[1]}`)]);
    } else {
      fixed.push([as, ap, ao]);
    }
  }
  return {
    ops,
    realEntryIds,
    required: fixed.filter((r) => !dead.has(r[0])),
    deadSubjects: dead,
    contradictions: 5,
    dangles: 5,
    entities: scale.entities,
  };
}


export type { Scale, Scenario, Op };

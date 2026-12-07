/**
 * v2 write path: propose → quarantine → gate → promote.
 *
 * An extractor (LLM or scripted mock) reads new transcript entries and
 * proposes candidate statements. Proposals land ONLY in a quarantine
 * graph. Every candidate then faces mechanical gates — shape, confidence,
 * provenance, consistency, value-update vs duplicate — and only survivors
 * are written through the same assert path as agent-authored memory
 * (provenance + authorship marks), or they retire the statement they
 * update. Rejected candidates stay in quarantine with recorded reasons.
 */
import { createHash } from "node:crypto";
import { DataFactory } from "n3";
import type { MemStore } from "./store.js";
import { canonical, shrink } from "./queries.js";
import { MEM, PI } from "./vocab.js";

const { namedNode, literal, quad } = DataFactory;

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
  extract(input: { session: string; newEntries: { id: string; text: string }[] }): Promise<Candidate[]>;
}

/** Deterministic scripted extractor — headless tests and the acceptance demo. */
export function scriptExtractor(name: string, script: (input: { session: string; newEntries: { id: string; text: string }[] }) => Candidate[]): Extractor {
  return { name, extract: async (input) => script(input) };
}

export type Reason =
  | "unknown-predicate"
  | "low-confidence"
  | "origin-not-found"
  | "type-conflict"
  | "unparseable";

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

/** Predicates the extractor may write. v2 POC allowlist; grow deliberately. */
const ALLOWED_PREDICATES = new Set(["a", "rdf:type", "mem:label", "mem:relatesTo", "mem:decides"]);
const CONFIDENCE_FLOOR = 0.7;
const TYPES = new Set(["mem:Decision", "mem:Constraint", "mem:Task"]);
const RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";

function isTermish(v: string): boolean {
  return v === "a" || v.startsWith('"') || /^[a-z][a-z0-9-]*:/i.test(v) || v.startsWith("<");
}

function parseableTerms(c: Candidate): boolean {
  return isTermish(c.s) && !/\s/.test(c.s) && isTermish(c.p) && !/\s/.test(c.p) && isTermish(c.o);
}

/** Object keys strip literal quoting so "B" and B compare equal. */
const objKey = (v: string) => shrink(v).replace(/^"/, "").replace(/"$/, "");

const quarantineGraph = (session: string, runId: string) => `${PI}graph/quarantine/${encodeURIComponent(session)}/${runId}`;

/** Quarantine bookkeeping: one record per candidate, auditable, never rehydrated. */
function quarantineRecord(kb: MemStore, graph: string, runId: string, c: Candidate, disposition: string, reason?: string) {
  const id = createHash("sha256").update(`${runId}|${c.s}|${c.p}|${c.o}|${disposition}`).digest("hex").slice(0, 12);
  const rec = namedNode(`${MEM}q/${id}`);
  const g = namedNode(graph);
  const add = (p: string, o: ReturnType<typeof literal> | ReturnType<typeof namedNode>) =>
    kb.store.addQuad(quad(rec, namedNode(p), o, g));
  add(`${MEM}qs`, literal(c.s));
  add(`${MEM}qp`, literal(c.p));
  add(`${MEM}qo`, literal(c.o));
  add(`${MEM}confidence`, literal(String(c.confidence ?? "n/a")));
  add(`${MEM}disposedAs`, namedNode(`${MEM}${disposition}`));
  add(`${MEM}extractedFrom`, literal(`pi:entry:${c.fromEntryId}`));
  add(`${MEM}fromRun`, literal(runId));
  if (c.rationale) add(`${MEM}rationale`, literal(c.rationale));
  if (reason) add(`${MEM}reason`, namedNode(`${MEM}${reason}`));
  kb.revisions += 1;
}

/**
 * Triage all candidates from one extraction run against the current KB.
 * Mutates kb: quarantine records always; promotions/retirements when gates pass.
 */
export async function runExtraction(
  kb: MemStore,
  opts: { session: string; entryIds: Set<string>; candidates: Candidate[]; extractorName?: string }
): Promise<RunReport> {
  const runId = createHash("sha256")
    .update(`${opts.session}|${Date.now()}`)
    .digest("hex")
    .slice(0, 8);
  const graph = quarantineGraph(opts.session, runId);
  const extractor = `extraction:${opts.extractorName ?? "v2"}`;
  const outcomes: Outcome[] = [];

  const live = await canonical(kb);
  const liveKeys = new Set(live.map((f) => `${shrink(f.s)}|${f.p}|${objKey(f.o)}`));
  // subject -> its live types; the type-conflict gate reads THIS orientation
  const typeOf = new Map<string, Set<string>>();
  for (const f of live) {
    if (f.p.includes("type")) {
      const subj = shrink(f.s);
      if (!typeOf.has(subj)) typeOf.set(subj, new Set());
      typeOf.get(subj)!.add(shrink(f.o));
    }
  }

  for (const c of opts.candidates) {
    const reject = (reason: Reason | "duplicate", disposition: "rejected" | "duplicate" = "rejected"): void => {
      outcomes.push({ candidate: c, disposition, reason: disposition === "duplicate" ? undefined : reason });
      quarantineRecord(kb, graph, runId, c, disposition, disposition === "duplicate" ? "duplicate" : reason);
    };

    if (!parseableTerms(c)) {
      reject("unparseable");
      continue;
    }
    const pNorm = c.p === "a" ? "rdf:type" : c.p;
    if (!ALLOWED_PREDICATES.has(c.p) && !ALLOWED_PREDICATES.has(pNorm)) {
      reject("unknown-predicate");
      continue;
    }

    const confidence = c.confidence ?? 0;
    if (confidence < CONFIDENCE_FLOOR) {
      reject("low-confidence");
      continue;
    }

    if (!opts.entryIds.has(c.fromEntryId)) {
      reject("origin-not-found");
      continue;
    }

    // type-consistency gates
    if (pNorm === "rdf:type" && TYPES.has(c.o)) {
      const existing = typeOf.get(shrink(c.s));
      const conflict = existing ? [...existing].some((t) => t !== shrink(c.o) && TYPES.has(t)) : false;
      if (conflict) {
        reject("type-conflict");
        continue;
      }
    }

    // duplicate?
    const key = `${shrink(c.s)}|${pNorm}|${objKey(c.o)}`;
    if (liveKeys.has(key)) {
      reject("duplicate", "duplicate");
      continue;
    }

    // value update? same s+p with different live object
    const prior = live.find((f) => shrink(f.s) === shrink(c.s) && f.p === pNorm && objKey(f.o) !== objKey(c.o));
    if (prior) {
      kb.assert({
        session: opts.session,
        entryId: c.fromEntryId,
        s: c.s,
        p: c.p,
        o: c.o,
        model: extractor,
        confidence: c.confidence,
      });
      // prior values come back from queries shrink'd (literals lose quotes —
      // restore them so the retirement hash matches the original statement)
      const priorObjRaw = /\s/.test(prior.o) ? `"${prior.o}"` : prior.o;
      kb.retire({
        s: prior.s,
        p: pNorm,
        o: priorObjRaw,
        by: { s: c.s, p: c.p, o: c.o },
        entryId: c.fromEntryId,
        session: opts.session,
        model: extractor,
        rationale: c.rationale,
      });
      outcomes.push({ candidate: c, disposition: "value-updated" });
      quarantineRecord(kb, graph, runId, c, "value-updated");
      continue;
    }

    // promote
    kb.assert({
      session: opts.session,
      entryId: c.fromEntryId,
      s: c.s,
      p: c.p,
      o: c.o,
      model: extractor,
      confidence: c.confidence,
    });
    outcomes.push({ candidate: c, disposition: "promoted" });
    quarantineRecord(kb, graph, runId, c, "promoted");

    // update local live view
    liveKeys.add(key);
    if (pNorm === "rdf:type" && TYPES.has(c.o)) {
      if (!typeOf.has(shrink(c.s))) typeOf.set(shrink(c.s), new Set());
      typeOf.get(shrink(c.s))!.add(shrink(c.o));
    }
  }

  return {
    extractor: extractor,
    runId,
    quarantineGraph: graph,
    outcomes,
    promoted: outcomes.filter((o) => o.disposition === "promoted").length,
    valueUpdated: outcomes.filter((o) => o.disposition === "value-updated").length,
    duplicate: outcomes.filter((o) => o.disposition === "duplicate").length,
    rejected: outcomes.filter((o) => o.disposition === "rejected").length,
  };
}

export { quarantineGraph };

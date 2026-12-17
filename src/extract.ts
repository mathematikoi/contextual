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
import { expand, isSafeTerm } from "./store.js";
import { canonical, shrink } from "./queries.js";
import { HARNESS, HARNESS_NS, MEM } from "./vocab.js";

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

/** Hard defaults for the soft rules; the live values are read from the KB
 *  ("constraints as data") so rule changes are receipt-ed memory writes. */
const DEFAULT_ALLOWED_PREDICATES = new Set(["a", "rdf:type", "mem:label", "mem:relatesTo", "mem:decides"]);
const DEFAULT_CONFIDENCE_FLOOR = 0.7;
const TYPES = new Set(["mem:Decision", "mem:Constraint", "mem:Task"]);
const RDF_TYPE = "http://www.w3.org/1999/02/22-rdf-syntax-ns#type";

const KNOWN_PREFIXES = ["mem:", `${HARNESS.prefix}:`, "rdf:", "rdfs:", "ex:", "xsd:"];
function isTermish(v: unknown): boolean {
  if (typeof v !== "string") return false;
  if (v === "a" || v.startsWith('"') || v.startsWith("<") || v.startsWith("https://")) return true;
  const colon = v.indexOf(":");
  return colon > 0 && KNOWN_PREFIXES.includes(v.slice(0, colon + 1).toLowerCase()) && !v.slice(colon + 1).includes(" ");
}

/** Total: malformed candidates (LLM output shape drift) reject, never throw. */
function parseableTerms(c: Candidate): boolean {
  const entity = (v: unknown) => typeof v === "string" && !v.startsWith('"') && isSafeTerm(v);
  const object = (v: unknown) => typeof v === "string" && isSafeTerm(v);
  return entity(c.s) && entity(c.p) && object(c.o);
}

/** Object keys strip literal quoting so "B" and B compare equal. */
const objKey = (v: string) => shrink(v).replace(/^"/, "").replace(/"$/, "");

const quarantineGraph = (session: string, runId: string) => `${HARNESS_NS}graph/quarantine/${encodeURIComponent(session)}/${runId}`;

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
  add(`${MEM}extractedFrom`, literal(`${HARNESS.receiptPrefix}${c.fromEntryId}`));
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
  const ALLOWED_PREDICATES = rulePredicates(kb, DEFAULT_ALLOWED_PREDICATES);
  const CONFIDENCE_FLOOR = ruleValue(kb, "confidence-floor", DEFAULT_CONFIDENCE_FLOOR);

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
    if (!c || typeof c !== "object") {
      outcomes.push({
        candidate: { s: "?", p: "?", o: "?", fromEntryId: "?" },
        disposition: "rejected",
        reason: "unparseable",
      });
      continue;
    }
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

    const confidence = Number(c.confidence ?? 0);
    if (!Number.isFinite(confidence) || confidence < CONFIDENCE_FLOOR) {
      reject("low-confidence");
      continue;
    }

    if (!opts.entryIds.has(c.fromEntryId)) {
      reject("origin-not-found");
      continue;
    }

    // type-consistency gates (compare expanded IRIs, so full-IRI spellings
    // cannot dodge the disjointness check)
    if (pNorm === "rdf:type") {
      const objType = shrink(expand(c.o));
      if (TYPES.has(objType)) {
        const existing = typeOf.get(shrink(c.s));
        const conflict = existing ? [...existing].some((t) => t !== objType && TYPES.has(t)) : false;
        if (conflict) {
          reject("type-conflict");
          continue;
        }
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
      try {
      kb.assert({
        session: opts.session,
        entryId: c.fromEntryId,
        s: c.s,
        p: c.p,
        o: c.o,
        model: extractor,
        confidence,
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
      } catch {
        reject("unparseable");
        continue;
      }
      outcomes.push({ candidate: c, disposition: "value-updated" });
      quarantineRecord(kb, graph, runId, c, "value-updated");
      continue;
    }

    // promote (contained: a store-level failure means the candidate was
    // malformed in ways the shape gate missed — quarantine it, never crash)
    try {
      kb.assert({
        session: opts.session,
        entryId: c.fromEntryId,
        s: c.s,
        p: c.p,
        o: c.o,
        model: extractor,
        confidence,
      });
    } catch {
      reject("unparseable");
      continue;
    }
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

export function quarantineFor(kb: MemStore, subject: string): QuarantineRecord[] {
  const records = new Map<string, QuarantineRecord>();
  for (const q of kb.store.match(null, null, null, null)) {
    if (!q.graph.value.includes("/quarantine/")) continue;
    if (q.subject.termType !== "NamedNode") continue;
    const id = q.subject.value.split("/").pop()!;
    const rec: QuarantineRecord = records.get(id) ?? { id, s: "", p: "", o: "" };
    const pred = q.predicate.value.split("#").pop()!;
    const val = q.object.value;
    if (pred === "qs" && (val === subject || val.endsWith("#" + subject.split("#").pop()))) rec.s = val;
    if (pred === "qp") rec.p = val;
    if (pred === "qo") rec.o = val;
    if (pred === "disposedAs") rec.disposition = val.split("#").pop();
    if (pred === "reason") rec.reason = val.split("#").pop();
    if (pred === "confidence") rec.confidence = val;
    if (pred === "fromRun") rec.fromRun = val;
    if (pred === "extractedFrom") rec.extractedFrom = val;
    if (pred === "rationale") rec.rationale = val;
    records.set(id, rec);
  }
  const want = subject.split("#").pop()!;
  return [...records.values()].filter((r) => r.s && (r.s === subject || r.s === want || r.s.endsWith(`#${want}`)));
}

const RULES = "https://contextual.project/ns/ex#rule/";
const MEM_VALUE = `${MEM}value`;

/** Soft rules ("constraints as data"): ex:rule/<name> mem:value <number>.
 *  Absent -> default. Changing a rule is itself a receipt-ed memory write. */
export function ruleValue(kb: MemStore, rule: string, fallback: number): number {
  for (const q of kb.store.match(namedNode(`${RULES}${rule}`), namedNode(MEM_VALUE), null, null)) {
    const v = Number(q.object.value);
    if (!Number.isNaN(v)) return v;
  }
  return fallback;
}

/** Predicate allowlist as data: ex:rule/allowed-predicates mem:value 1 ->
 *  the set comes from the mem:target list of predicates... simple form:
 *  ex:rule/allowed-predicates mem:value "a,mem:label,mem:relatesTo,mem:decides". */
export function rulePredicates(kb: MemStore, fallback: Set<string>): Set<string> {
  for (const q of kb.store.match(namedNode(`${RULES}allowed-predicates`), namedNode(MEM_VALUE), null, null)) {
    const parsed = q.object.value.split(",").map((s: string) => s.trim()).filter(Boolean);
    if (parsed.length > 0) return new Set(parsed);
  }
  return fallback;
}

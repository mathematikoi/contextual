/**
 * Validation checks — the audit arm. Each returns { ok, findings }.
 *  - danglingProvenance : every extractedFrom must resolve to a real entry id
 *  - disjointViolation  : a thing typed both Decision and Constraint (owl land)
 *  - staleLeak          : a generated context rehydrating a superseded fact
 *  - supersedeCycle     : cycles in the supersedes+ graph (tombstone sanity)
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { Validator } from "shacl-engine";
import type { Provenance } from "./queries.js";
import { canonical, extractedBy, stale } from "./queries.js";
import type { MemStore } from "./store.js";
import { DataFactory, Parser, Store } from "n3";
import { MEM, PI } from "./vocab.js";

const { namedNode: asNN } = DataFactory;

export interface Check {
  name: string;
  ok: boolean;
  findings: string[];
}

const allAnnotatedEntryIds = (kb: MemStore): Set<string> => {
  const ids = new Set<string>();
  for (const q of kb.store.match(null, null, null, null)) {
    if (q.predicate.value === `${MEM}extractedFrom`) ids.add(q.object.value.replace(/^pi:entry:/, ""));
  }
  return ids;
};

/** Every provenance pointer must resolve to a real entry id in the session file. */
export function danglingProvenance(kb: MemStore, sessionEntryIds: Set<string>): Check {
  const referenced = allAnnotatedEntryIds(kb);
  const findings = [...referenced].filter((id) => !sessionEntryIds.has(id));
  return { name: "dangling-provenance", ok: findings.length === 0, findings };
}

/** Disjointness: mem:Decision and mem:Constraint must not share a subject (flat POC TBox). */
export function disjointViolation(kb: MemStore): Check {
  const typeOf = new Map<string, Set<string>>();
  for (const q of kb.store.match(null, null, null, null)) {
    if (q.predicate.value === "http://www.w3.org/1999/02/22-rdf-syntax-ns#type") {
      if (!typeOf.has(q.subject.value)) typeOf.set(q.subject.value, new Set());
      typeOf.get(q.subject.value)!.add(q.object.value);
    }
  }
  const findings: string[] = [];
  for (const [thing, types] of typeOf) {
    if (types.has(`${MEM}Decision`) && types.has(`${MEM}Constraint`)) {
      findings.push(`${thing} is both mem:Decision and mem:Constraint`);
    }
  }
  return { name: "disjointness (Decision vs Constraint)", ok: findings.length === 0, findings };
}

/** The leak check: nothing stale may be rehydrated. */
export function staleLeak(contextFacts: Provenance[], staleFacts: Provenance[]): Check {
  const staleSubjects = new Set(staleFacts.map((f) => f.s));
  const findings = contextFacts.filter((f) => staleSubjects.has(f.s)).map((f) => `${f.s} ${f.p} ${f.o}`);
  return { name: "stale-fact-leak", ok: findings.length === 0, findings };
}

/** Cycles in supersedes+ would corrupt the tombstone semantics. */
export function supersedeCycle(kb: MemStore): Check {
  const supersedes = new Map<string, Set<string>>();
  for (const q of kb.store.match(null, null, null, null)) {
    const p = q.predicate.value;
    if (!p.endsWith("#supersedes")) continue;
    if (!supersedes.has(q.subject.value)) supersedes.set(q.subject.value, new Set());
    supersedes.get(q.subject.value)!.add(q.object.value);
  }
  const findings: string[] = [];
  const visiting = new Set<string>();
  const walkCycle = (n: string, seen: Set<string>): boolean => {
    if (seen.has(n)) return true;
    if (visiting.has(n)) return false;
    visiting.add(n);
    for (const m of supersedes.get(n) ?? []) {
      if (walkCycle(m, new Set([...seen, n]))) {
        findings.push(`cycle: ${[...seen, n, m].join(" → ")}`);
        return true;
      }
    }
    return false;
  };
  for (const n of supersedes.keys()) walkCycle(n, new Set());
  return { name: "supersede-cycle", ok: findings.length === 0, findings };
}

/** The SHACL shapes contract: hard invariants checked by a standard engine
 *  (shapes.ttl is the versioned, machine-readable contract; the annotate-
 *  everything minimums, disjointness, and quarantine record completeness are
 *  shared by every writer — tools, extraction, studio, humans). */
export async function shaclValidation(kb: MemStore, shapesFile = path.join(process.cwd(), "shapes.ttl")): Promise<Check> {
  const shapes = new Store();
  for (const q of new Parser().parse(readFileSync(shapesFile, "utf8")) as never[]) shapes.add(q);
  const report: any = await new Validator(shapes as never, { factory: DataFactory as never }).validate({ dataset: kb.store as never });
  const findings: string[] = (report.results ?? []).map(
    (r: any) => `${String(r.focusNode?.value ?? "?").split("#").pop()} on ${String(r.path?.value ?? "?").split("#").pop()}${(r.messages ?? [])[0]?.value ? ` — ${(r.messages ?? [])[0].value}` : ""}`
  );
  void asNN;
  return { name: "shacl shapes contract (hard invariants)", ok: Boolean(report.conforms), findings };
}

/** Convenience: run all checks that need only the KB plus a session. */
export async function validateAll(kb: MemStore, sessionEntryIds: Set<string>): Promise<Check[]> {
  const contextFacts = await canonical(kb);
  const staleFacts = await stale(kb);
  return [
    danglingProvenance(kb, sessionEntryIds),
    disjointViolation(kb),
    staleLeak(contextFacts, staleFacts),
    supersedeCycle(kb),
    await shaclValidation(kb),
  ];
}

export const _auditHelpers = { allAnnotatedEntryIds }; // referenced by cli; see audit command
export type { Provenance };
export { extractedBy };

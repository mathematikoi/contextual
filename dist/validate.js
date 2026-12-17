/**
 * Validation checks — the audit arm. Each returns { ok, findings }.
 *  - danglingProvenance : every extractedFrom must resolve to a real entry id
 *  - disjointViolation  : a thing typed both Decision and Constraint (owl land)
 *  - staleLeak          : a generated context rehydrating a superseded fact
 *  - supersedeCycle     : cycles in the supersedes+ graph (tombstone sanity)
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Validator } from "shacl-engine";
import { canonical, extractedBy, stale } from "./queries.js";
import { DataFactory, Parser, Store } from "n3";
import { HARNESS, MEM } from "./vocab.js";
const { namedNode: asNN } = DataFactory;
const RECEIPT = /^[A-Za-z][A-Za-z0-9_-]*:entry:(.*)$/;
const allAnnotatedEntryIds = (kb) => {
    const ids = new Set();
    for (const q of kb.store.match(null, null, null, null)) {
        if (q.predicate.value !== `${MEM}extractedFrom`)
            continue;
        const raw = q.object.value;
        const m = RECEIPT.exec(raw);
        // Another harness's receipt (shared ledger) cannot be resolved against
        // this session, so it is not evidence of dangling provenance.
        if (m && !raw.startsWith(HARNESS.receiptPrefix))
            continue;
        ids.add(m ? m[1] : raw);
    }
    return ids;
};
/** Every provenance pointer must resolve to a real entry id in the session file. */
export function danglingProvenance(kb, sessionEntryIds) {
    const referenced = allAnnotatedEntryIds(kb);
    const findings = [...referenced].filter((id) => !sessionEntryIds.has(id));
    return { name: "dangling-provenance", ok: findings.length === 0, findings };
}
/** Disjointness: mem:Decision and mem:Constraint must not share a subject (flat POC TBox). */
export function disjointViolation(kb) {
    const typeOf = new Map();
    for (const q of kb.store.match(null, null, null, null)) {
        if (q.predicate.value === "http://www.w3.org/1999/02/22-rdf-syntax-ns#type") {
            if (!typeOf.has(q.subject.value))
                typeOf.set(q.subject.value, new Set());
            typeOf.get(q.subject.value).add(q.object.value);
        }
    }
    const findings = [];
    for (const [thing, types] of typeOf) {
        if (types.has(`${MEM}Decision`) && types.has(`${MEM}Constraint`)) {
            findings.push(`${thing} is both mem:Decision and mem:Constraint`);
        }
    }
    return { name: "disjointness (Decision vs Constraint)", ok: findings.length === 0, findings };
}
/** The leak check: nothing stale may be rehydrated. */
export function staleLeak(contextFacts, staleFacts) {
    const staleSubjects = new Set(staleFacts.map((f) => f.s));
    const findings = contextFacts.filter((f) => staleSubjects.has(f.s)).map((f) => `${f.s} ${f.p} ${f.o}`);
    return { name: "stale-fact-leak", ok: findings.length === 0, findings };
}
/** Cycles in supersedes+ would corrupt the tombstone semantics. */
export function supersedeCycle(kb) {
    const supersedes = new Map();
    for (const q of kb.store.match(null, null, null, null)) {
        const p = q.predicate.value;
        if (!p.endsWith("#supersedes"))
            continue;
        if (!supersedes.has(q.subject.value))
            supersedes.set(q.subject.value, new Set());
        supersedes.get(q.subject.value).add(q.object.value);
    }
    const findings = [];
    const visiting = new Set();
    const walkCycle = (n, seen) => {
        if (seen.has(n))
            return true;
        if (visiting.has(n))
            return false;
        visiting.add(n);
        for (const m of supersedes.get(n) ?? []) {
            if (walkCycle(m, new Set([...seen, n]))) {
                findings.push(`cycle: ${[...seen, n, m].join(" → ")}`);
                return true;
            }
        }
        return false;
    };
    for (const n of supersedes.keys())
        walkCycle(n, new Set());
    return { name: "supersede-cycle", ok: findings.length === 0, findings };
}
/** The SHACL shapes contract: hard invariants checked by a standard engine
 *  (shapes.ttl is the versioned, machine-readable contract; the annotate-
 *  everything minimums, disjointness, and quarantine record completeness are
 *  shared by every writer — tools, extraction, studio, humans). */
export async function shaclValidation(kb, shapesFile) {
    // pi historically read ./shapes.ttl from the working directory; keep that
    // first, and fall back to the shapes shipped with the package.
    const local = path.join(process.cwd(), "shapes.ttl");
    const file = shapesFile ?? (existsSync(local) ? local : fileURLToPath(new URL("../shapes.ttl", import.meta.url)));
    const shapes = new Store();
    for (const q of new Parser().parse(readFileSync(file, "utf8")))
        shapes.add(q);
    const report = await new Validator(shapes, { factory: DataFactory }).validate({ dataset: kb.store });
    const findings = (report.results ?? []).map((r) => `${String(r.focusNode?.value ?? "?").split("#").pop()} on ${String(r.path?.value ?? "?").split("#").pop()}${(r.messages ?? [])[0]?.value ? ` — ${(r.messages ?? [])[0].value}` : ""}`);
    void asNN;
    return { name: "shacl shapes contract (hard invariants)", ok: Boolean(report.conforms), findings };
}
/** Convenience: run all checks that need only the KB plus a session. */
export async function validateAll(kb, sessionEntryIds) {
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
export { extractedBy };

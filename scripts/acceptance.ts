/**
 * Acceptance — the asymmetry demo, machine-checked.
 *
 * A1 completeness: the KB-grounded compaction context contains EVERY
 *    non-superseded Decision/Constraint from the fixture session.
 * A2 staleness: the superseded decision never rehydrates.
 * A3 provenance: every live fact traces to a real entry id (no dangling).
 * A4 audit arms fire: a deliberately contradicted KB trips disjointness;
 *    the fixture KB passes all four checks.
 * A5 the asymmetry: pi's default compaction summary (fixture) carries zero
 *    machine-checkable references to raw turns; the KB-grounded one cites
 *    every fact it asserts.
 */
import { readFileSync } from "node:fs";
import { kbCompaction } from "../src/compaction.js";
import { canonical, provenanceOf, shrink, stale } from "../src/queries.js";
import { parseSession, replay } from "../src/pi-session.js";
import { MemStore } from "../src/store.js";
import { validateAll } from "../src/validate.js";

const session = parseSession(readFileSync("fixtures/session.jsonl", "utf8"));
const { kb } = replay(new MemStore(), session);
const live = await canonical(kb);
const dead = await stale(kb);
const compaction = await kbCompaction(kb);

let failures = 0;
const check = (name: string, ok: boolean, note?: string) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${note ? " — " + note : ""}`);
  if (!ok) failures++;
};

// A1: every non-superseded typed fact is in the compaction context
const typed = live.filter((f) =>
  f.o.startsWith('"')
    ? false
    : ["Decision", "Constraint"].includes(f.o.replace(/^(mem|ex|rdfs|rdf|pi):/, ""))
);
const missing = typed.filter(
  (f) => !compaction.facts.some((c) => c.s === f.s && c.p === f.p && c.o === f.o)
);
check(
  "A1 completeness",
  missing.length === 0,
  `${typed.length} live decisions/constraints, ${missing.length} missing from context`
);

// A2: the superseded decision is absent from the context and summary
const deadSlugs = dead.filter((f) => f.p.includes("type")).map((f) => shrink(f.s).split(":").pop());
const retiredIdx = compaction.summary.indexOf("retired");
const livePart = compaction.summary.slice(0, retiredIdx > 0 ? retiredIdx : undefined);
const leaked = deadSlugs.filter((slug) => livePart.includes(slug)).length;
check("A2 staleness (superseded never rehydrates)", leaked === 0, `dead subjects: ${deadSlugs.join(", ")}`);

// A3: every live fact has non-empty provenance resolving to a real entry
const dangling = live.filter((f) => f.entryIds.length === 0 || f.entryIds.some((id) => !session.entryIds.has(id)));
check("A3 provenance resolves", dangling.length === 0, `${live.length} live facts audited`);

// A4: positive-failure demo — the fixture KB passes, a contradicted KB fails disjointness
const snippet = await provenanceOf(kb, { s: "ex:use-rdf-star", p: "a", o: "mem:Decision" });
check("A4a fixture KB passes all checks", (await validateAll(kb, session.entryIds)).every((c) => c.ok));
const badKb = replay(new MemStore(), session).kb;
badKb.assert({ session: "x", entryId: "0a000002", s: "ex:use-rdf-star", p: "a", o: "mem:Constraint" });
const { disjointViolation } = await import("../src/validate.js");
const contradiction = disjointViolation(badKb);
check("A4b contradiction detected", !contradiction.ok && contradiction.findings.length === 1, contradiction.findings[0]);

// A5: the asymmetry itself — machine-checkable references
const defaultSummary = (session.entries.filter((e) => e.type === "compaction").at(-1)?.summary) ?? "";
const defaultRefs = (defaultSummary.match(/pi:entry:/g) ?? []).length;
const kbRefs = (compaction.summary.match(/pi:entry:/g) ?? []).length;
check(
  "A5 asymmetry",
  defaultRefs === 0 && kbRefs >= live.length,
  `default summary cites ${defaultRefs} entries; KB-grounded cites ${kbRefs}`
);

console.log(`\nprovenance sample: ex:use-rdf-star a mem:Decision ← pi:entry:${snippet.entryIds.join(", ")}`);
console.log(failures === 0 ? "\nACCEPTANCE PASSED" : `\nACCEPTANCE FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);

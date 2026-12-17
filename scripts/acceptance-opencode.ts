/**
 * Acceptance for the OpenCode harness adapter (fixtures/session-opencode.json).
 *
 * Mirrors scripts/acceptance.ts: the same asymmetry demo, machine-checked, but
 * the session is parsed by the OpenCode adapter and every harness-specific
 * string (receipt prefix, namespace prefix) comes from src/vocab.ts.
 *
 * Must run under the OpenCode harness:
 *   CONTEXTUAL_HARNESS=opencode npx tsx scripts/acceptance-opencode.ts
 *
 * A1 completeness: the KB-grounded compaction context contains EVERY
 *    non-superseded Decision/Constraint from the fixture session.
 * A2 staleness: the superseded decision never rehydrates.
 * A3 provenance: every live fact traces to a real entry id (no dangling).
 * A4 audit arms fire: a deliberately contradicted KB trips disjointness;
 *    the fixture KB passes all checks.
 * A5 the asymmetry: the fixture's default compaction summary carries zero
 *    machine-checkable references to raw turns; the KB-grounded one cites
 *    every fact it asserts.
 */
import { readFileSync } from "node:fs";
import { kbCompaction } from "../src/compaction.js";
import { opencodeHarness } from "../src/harness/opencode.js";
import { replay } from "../src/pi-session.js";
import { canonical, provenanceOf, shrink, stale } from "../src/queries.js";
import { MemStore } from "../src/store.js";
import { validateAll } from "../src/validate.js";
import { HARNESS } from "../src/vocab.js";

// The adapter under test is selected by the environment, and vocab.ts resolves
// HARNESS from it at import time: refuse to run under any other harness.
if (process.env.CONTEXTUAL_HARNESS !== "opencode") {
  console.error(
    "acceptance-opencode requires CONTEXTUAL_HARNESS=opencode (the adapter under test).\n" +
      "Run: CONTEXTUAL_HARNESS=opencode npx tsx scripts/acceptance-opencode.ts"
  );
  process.exit(2);
}

const session = opencodeHarness.session.parse(readFileSync("fixtures/session-opencode.json", "utf8"));
const { kb } = replay(new MemStore(), session);
const live = await canonical(kb);
const dead = await stale(kb);
const compaction = await kbCompaction(kb);

let failures = 0;
const check = (name: string, ok: boolean, note?: string) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${note ? " — " + note : ""}`);
  if (!ok) failures++;
};

/** Occurrences of the active harness receipt prefix (never hardcoded). */
const countReceipts = (text: string): number => text.split(HARNESS.receiptPrefix).length - 1;

// A1: every non-superseded typed fact is in the compaction context
const harnessPrefix = new RegExp(`^(mem|ex|rdfs|rdf|${HARNESS.prefix}):`);
const typed = live.filter((f) =>
  f.o.startsWith('"') ? false : ["Decision", "Constraint"].includes(f.o.replace(harnessPrefix, ""))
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
badKb.assert({ session: "x", entryId: "msg_0a000002", s: "ex:use-rdf-star", p: "a", o: "mem:Constraint" });
const { disjointViolation } = await import("../src/validate.js");
const contradiction = disjointViolation(badKb);
check("A4b contradiction detected", !contradiction.ok && contradiction.findings.length === 1, contradiction.findings[0]);

// A5: the asymmetry itself — machine-checkable references
const defaultSummary = session.entries.filter((e) => e.type === "compaction").at(-1)?.summary ?? "";
const defaultRefs = countReceipts(defaultSummary);
const kbRefs = countReceipts(compaction.summary);
check(
  "A5 asymmetry",
  defaultRefs === 0 && kbRefs >= live.length,
  `default summary cites ${defaultRefs} entries; KB-grounded cites ${kbRefs}`
);

console.log(`\nprovenance sample: ex:use-rdf-star a mem:Decision ← ${HARNESS.receiptPrefix}${snippet.entryIds.join(", ")}`);
console.log(failures === 0 ? "\nACCEPTANCE PASSED" : `\nACCEPTANCE FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);

/**
 * acceptance-v2: the extraction write path, headless with a scripted extractor.
 *
 * Fixture session + seven candidate archetypes:
 *   legit        → promoted, with provenance and extraction authorship
 *   value-update → new label promoted, old label retired (never deleted)
 *   duplicate    → no-op, recorded
 *   low-conf     → rejected, quarantined
 *   dangling     → origin not found, rejected
 *   bad-pred     → unknown predicate, rejected
 *   type-conf    → conflicts with a live type, rejected
 * Plus: quarantine is invisible to canonical/compaction; everything survives a
 * save→load→save round-trip (bnodes poison stability — retire() writes URIs).
 */
import { readFileSync } from "node:fs";
import { kbCompaction } from "../src/compaction.js";
import { runExtraction, type Candidate } from "../src/extract.js";
import { canonical, stale } from "../src/queries.js";
import { parseSession, replay } from "../src/pi-session.js";
import { MemStore } from "../src/store.js";

const session = parseSession(readFileSync("fixtures/session.jsonl", "utf8"));
const { kb } = replay(new MemStore(), session);
const before = await canonical(kb);
const beforeKeys = new Set(before.map((f) => `${f.s}|${f.p}|${f.o}`));

const candidates: Candidate[] = [
  // promoted: new entity, typed, from a real entry
  { s: "ex:kimi-provider", p: "a", o: "mem:Decision", fromEntryId: "0a000006", confidence: 0.9, rationale: "user named the default model" },
  // value-update: rdf-star-verified label gets a newer value from a later turn
  { s: "ex:rdf-star-verified", p: "mem:label", o: "\"RDF-star verified on n3 2.13.12 + Comunica 5.5.1 + Node 24\"", fromEntryId: "0a000015", confidence: 0.85, rationale: "node version recorded later in the conversation" },
  // duplicate: owl-rl-only already a Constraint
  { s: "ex:owl-rl-only", p: "a", o: "mem:Constraint", fromEntryId: "0a000010", confidence: 0.95 },
  // low confidence
  { s: "ex:maybe-now", p: "mem:label", o: "\"whatever\"", fromEntryId: "0a000010", confidence: 0.4 },
  // dangling provenance
  { s: "ex:ghost", p: "a", o: "mem:Task", fromEntryId: "zzzz9999", confidence: 0.9 },
  // unknown predicate
  { s: "ex:newthing", p: "mem:whatever", o: "ex:other", fromEntryId: "0a000010", confidence: 0.9 },
  // type conflict: use-rdf-star is already a Decision; claiming Constraint
  { s: "ex:use-rdf-star", p: "a", o: "mem:Constraint", fromEntryId: "0a000010", confidence: 0.9 },
];

const report = await runExtraction(kb, {
  session: "2026-12-07_contextual-kickoff",
  entryIds: session.entryIds,
  candidates,
  extractorName: "mock-acceptance",
});

let failures = 0;
const check = (name: string, ok: boolean, note?: string) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${note ? " — " + note : ""}`);
  if (!ok) failures++;
};

const dispositions = report.outcomes.map((o) => `${o.candidate.s}=${o.disposition}:${o.reason ?? ""}`).sort();
const expect = [
  "ex:ghost=rejected:origin-not-found",
  "ex:kimi-provider=promoted:",
  "ex:maybe-now=rejected:low-confidence",
  "ex:newthing=rejected:unknown-predicate",
  "ex:owl-rl-only=duplicate:",
  "ex:rdf-star-verified=value-updated:",
  "ex:use-rdf-star=rejected:type-conflict",
].sort();
check("V2-1 exact dispositions", JSON.stringify(dispositions) === JSON.stringify(expect), dispositions.join(", "));

const after = await canonical(kb);
const afterKeys = new Set(after.map((f) => `${f.s}|${f.p}|${f.o}`));
check(
  "V2-2 promoted fact is canonical with provenance",
  afterKeys.has("ex:kimi-provider|rdf:type|mem:Decision") &&
    after.find((f) => f.s === "ex:kimi-provider")?.model === "extraction:mock-acceptance",
  after.find((f) => f.s === "ex:kimi-provider")?.entryIds.join(",")
);

const newLabel = after.find((f) => f.s === "ex:rdf-star-verified" && f.o.includes("Node 24"));
const oldLabel = after.find((f) => f.s === "ex:rdf-star-verified" && f.o.includes("2.13.12") && !f.o.includes("Node"));
check("V2-3 value update promoted", !!newLabel && newLabel.model === "extraction:mock-acceptance");
check("V2-4 retired old label excluded from canonical", !oldLabel);

const staleAfter = await stale(kb);
const retiredInStale = staleAfter.find((f) => f.s === "ex:rdf-star-verified" && f.o.includes("2.13.12") && !f.o.includes("Node"));
check("V2-5 retired statement still auditable in stale", !!retiredInStale, retiredInStale?.assertedAt);

// quarantine invisibility: compaction context must not mention rejected things
const compaction = await kbCompaction(kb);
for (const bad of ["ex:ghost", "ex:maybe-now", "ex:newthing"]) {
  if (compaction.summary.includes(bad)) {
    check(`V2-6 quarantine invisibility (${bad})`, false);
  }
}
check("V2-6 quarantine invisible to compaction", true);

// every pre-existing fact still live (no collateral damage)
const intact = [...beforeKeys].every((k) => afterKeys.has(k) || k.includes("rdf-star-verified|mem:label"));
check("V2-7 no collateral loss", intact);

// round-trip stability with retirement annotations on board
const { text } = await kb.serialize();
const rt = MemStore.fromString(text);
const { sha256: a1 } = await kb.serialize();
const { sha256: a2 } = await rt.serialize();
check("V2-8 save→load→save stability", a1 === a2, `${a1} / ${a2}`);

// V2-9/V2-10: first-class validity windows
const future = new Date(Date.now() + 86_400_000).toISOString();
kb.assert({ session: "2026-12-07_contextual-kickoff", entryId: "0a000016", s: "ex:upcoming-feature", p: "a", o: "mem:Task", model: "window-test", validFrom: future });
kb.assert({ session: "2026-12-07_contextual-kickoff", entryId: "0a000016", s: "ex:expired-feature", p: "a", o: "mem:Task", model: "window-test", validUntil: "2020-01-01T00:00:00.000Z" });

const nowFacts = await canonical(kb, { asOf: new Date().toISOString() });
const later = new Date(Date.now() + 90_000_000).toISOString();
const laterFacts = await canonical(kb, { asOf: later });
check(
  "V2-9 validity windows",
  !nowFacts.some((f) => f.s === "ex:upcoming-feature") &&
    !nowFacts.some((f) => f.s === "ex:expired-feature") &&
    laterFacts.some((f) => f.s === "ex:upcoming-feature") &&
    !laterFacts.some((f) => f.s === "ex:expired-feature"),
  "future hidden now, visible after validFrom; expired gone at any asOf"
);

// V2-10: the SHACL contract fires on violation like the TS arm does
const { shaclValidation } = await import("../src/validate.js");
const shaclClean = await shaclValidation(kb);
check("V2-10a clean KB conforms to shapes", shaclClean.ok);
const badKb2 = replay(new MemStore(), session).kb;
badKb2.assert({ session: session.header.id as string, entryId: "0a000002", s: "ex:use-rdf-star", p: "a", o: "mem:Constraint", model: "test" });
const shaclBad = await shaclValidation(badKb2);
check("V2-10b shapes flag contradiction", !shaclBad.ok && shaclBad.findings.length >= 1, shaclBad.findings[0]);

// V2-11: soft rules are data — receipt-ed writes reconfigure the gate
const { runExtraction: reextract } = await import("../src/extract.js");
const before07 = await reextract(new MemStore(), {
  session: session.header.id as string,
  entryIds: session.entryIds,
  candidates: [{ s: "ex:borderline-fact", p: "a", o: "mem:Task", fromEntryId: "0a000010", confidence: 0.5 }],
  extractorName: "rule-test",
});
check("V2-11a 0.5 confidence rejects at default floor 0.7", before07.rejected === 1);
const ruleKb = replay(new MemStore(), session).kb;
ruleKb.assert({ session: "rules", entryId: "0a000002", s: "https://contextual.project/ns/ex#rule/confidence-floor", p: "a", o: "mem:Rule", model: "rule-test" });
ruleKb.assert({ session: "rules", entryId: "0a000002", s: "https://contextual.project/ns/ex#rule/confidence-floor", p: "mem:value", o: "\"0.4\"", model: "rule-test" });
// value is a literal — ruleValue parses Number(object.value)
const after04 = await reextract(ruleKb, {
  session: session.header.id as string,
  entryIds: session.entryIds,
  candidates: [{ s: "ex:borderline-fact", p: "a", o: "mem:Task", fromEntryId: "0a000010", confidence: 0.5 }],
  extractorName: "rule-test",
});
check("V2-11b same candidate promotes after receipt-ed rule change", after04.promoted === 1);

console.log(`\nrun: promoted=${report.promoted} valueUpdated=${report.valueUpdated} duplicate=${report.duplicate} rejected=${report.rejected}`);
console.log(failures === 0 ? "ACCEPTANCE V2 PASSED" : `ACCEPTANCE V2 FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);

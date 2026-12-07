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

console.log(`\nrun: promoted=${report.promoted} valueUpdated=${report.valueUpdated} duplicate=${report.duplicate} rejected=${report.rejected}`);
console.log(failures === 0 ? "ACCEPTANCE V2 PASSED" : `ACCEPTANCE V2 FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);

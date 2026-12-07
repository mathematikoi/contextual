import { MemStore } from "../src/store.js";
import { canonical, stale, provenanceOf, extractedBy, contextAbout } from "../src/queries.js";

const kb = new MemStore();
kb.assert({ session: "s1", entryId: "a1b2c3d4", s: "ex:use-flat-summaries", p: "a", o: "mem:Decision", model: "fixture" });
kb.assert({ session: "s1", entryId: "e5f6a7b8", s: "ex:use-flat-summaries", p: "mem:label", o: '"Use flat JSON summaries"' });
kb.assert({ session: "s1", entryId: "g1h2i3j4", s: "ex:owl-profiling", p: "a", o: "mem:Constraint", model: "fixture" });
kb.supersede({ session: "s1", entryId: "c9d0e1f2", by: "ex:use-rdf-star", dead: "ex:use-flat-summaries", rationale: "provenance verified" });

console.log("--- canonical ---");
for (const f of await canonical(kb)) console.log(f.s, f.p, f.o, "→", f.entryIds);

console.log("--- stale ---");
for (const f of await stale(kb)) console.log(f.s, f.p, f.o, "→", f.entryIds);

console.log("--- provenance of stale decision ---");
console.log(await provenanceOf(kb, { s: "ex:use-flat-summaries", p: "a", o: "mem:Decision" }));

console.log("--- extracted by entry e5f6a7b8 ---");
for (const f of await extractedBy(kb, "e5f6a7b8")) console.log(f.s, f.p, f.o);

console.log("--- context about ex:use-rdf-star (seed is superseder; its own facts minimal) ---");
for (const f of await contextAbout(kb, ["ex:use-flat-summaries"])) console.log(f.s, f.p, f.o);

console.log("--- registry from file round-trip: reload check ---");
const { text } = await kb.serialize("application/n-quads");
const rt = MemStore.fromString(text);
console.log("canonical after reload:", (await canonical(rt)).length);

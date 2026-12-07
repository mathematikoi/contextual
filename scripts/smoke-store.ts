import { MemStore } from "../src/store.js";

const kb = new MemStore();
kb.assert({
  session: "2026-12-07_fixture",
  entryId: "a1b2c3d4",
  s: "ex:use-flat-summaries",
  p: "a",
  o: "mem:Decision",
  model: "fixture-model",
});
kb.assert({
  session: "2026-12-07_fixture",
  entryId: "e5f6a7b8",
  s: "ex:use-flat-summaries",
  p: "mem:wins-over",
  o: "ex:naive-recall",
});
kb.supersede({
  session: "2026-12-07_fixture",
  entryId: "c9d0e1f2",
  by: "ex:use-rdf-star",
  dead: "ex:use-flat-summaries",
  rationale: "RDF-star provenance verified end-to-end on n3+Comunica",
});

console.log("quads:", kb.store.size, "revisions:", kb.revisions);
const { text, sha256 } = await kb.serialize("application/n-quads");
console.log("sha256:", sha256);
console.log(text);

// round-trip
const rt = MemStore.fromString(text);
console.log("round-trip quads:", rt.store.size, "== upstream:", rt.store.size === kb.store.size);
const triG = (await kb.snapshots("application/trig"))["application/trig"];
console.log("-- first 400 chars of trig --");
console.log(triG.slice(0, 400));

// Feasibility check: does the chosen stack (n3 for parse/store, Comunica for SPARQL)
// support RDF-star end-to-end? Run: node scripts/check-rdf-star.mjs
import { Parser, Store, Writer } from "n3";

const ttl = `
@prefix mem: <https://contextual.project/ns/mem#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix ex: <https://example.org/> .

mem:Decision a rdfs:Class ; rdfs:subClassOf mem:Statement .
ex:auth58 mem:decides ex:use-rdf-star .

# RDF-star: the statement itself is the subject of provenance triples
<< ex:auth58 mem:decides ex:use-rdf-star >>
    mem:extractedFrom "pi:entry:c3f1a9b4" ;
    mem:confidence 0.9 .
`;

const parser = new Parser({ format: "turtle" });
const store = new Store();
const quads = await parser.parse(ttl);
for (const q of quads) store.add(q);

console.log("parsed quads:", store.size);
const star = quads.filter((q) => q.subject.termType === "Quad");
console.log("rdf-star embedded quads parsed:", star.length);

// serialize back
const w = new Writer({ prefixes: { mem: "https://contextual.project/ns/mem#", ex: "https://example.org/" } });
for (const q of quads) w.addQuad(q);
const out = await new Promise((resolve, reject) => w.end((err, res) => (err ? reject(err) : resolve(res))));
console.log("---- serialized ----");
console.log(out);

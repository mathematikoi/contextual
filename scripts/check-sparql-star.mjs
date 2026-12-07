// Which SPARQL patterns match RDF 1.2 triple terms via Comunica?
// Run: node scripts/check-sparql-star.mjs
import { Parser, Store } from "n3";
import { QueryEngine } from "@comunica/query-sparql";

const ttl = `
@prefix mem: <https://contextual.project/ns/mem#> .
@prefix ex: <https://example.org/> .

ex:auth58 mem:decides ex:use-rdf-star .

<< ex:auth58 mem:decides ex:use-rdf-star >>
    mem:extractedFrom "pi:entry:c3f1a9b4" ;
    mem:confidence 0.9 .
`;
const store = new Store();
for (const q of await new Parser({ format: "turtle" }).parse(ttl)) store.add(q);

const engine = new QueryEngine();
const queries = {
  "classic star (<< t >> mem:p ?o)": `
    SELECT ?o WHERE {
      << <https://example.org/auth58> <https://contextual.project/ns/mem#decides> <https://example.org/use-rdf-star> >>
         <https://contextual.project/ns/mem#extractedFrom> ?o .
    }`,
  "star variable triple (<< ?s ?p ?o >> ?mp ?mo)": `
    SELECT ?mp ?mo WHERE {
      << ?s ?p ?o >> ?mp ?mo .
      FILTER(?mp = <https://contextual.project/ns/mem#extractedFrom>)
    }`,
  "rdf 1.2 reifies (<<( t )>>)": `
    SELECT ?src WHERE {
      <<( <https://example.org/auth58> <https://contextual.project/ns/mem#decides> <https://example.org/use-rdf-star> )>>
      <https://contextual.project/ns/mem#extractedFrom> ?src .
    }`,
  "reifier blank node walk": `
    SELECT ?src WHERE {
      ?reifier <http://www.w3.org/1999/02/22-rdf-syntax-ns#reifies>
        <<( <https://example.org/auth58> <https://contextual.project/ns/mem#decides> <https://example.org/use-rdf-star> )>> .
      ?reifier <https://contextual.project/ns/mem#extractedFrom> ?src .
    }`,
};

for (const [name, q] of Object.entries(queries)) {
  try {
    const bindings = await engine.queryBindings(q, { sources: [store] });
    const rows = [];
    for await (const b of bindings) rows.push(b.toString());
    console.log(`${name}: ${rows.length ? "MATCH " + JSON.stringify(rows) : "no match"}`);
  } catch (e) {
    console.log(`${name}: ERROR ${e.message.split("\n")[0]}`);
  }
}

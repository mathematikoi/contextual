/**
 * Migrate a memory ledger from one harness vocabulary to another:
 *
 *   tsx scripts/migrate-harness.ts --from pi --to opencode --dir .opencode/memory
 *
 * Rewrites, in every term position, the source harness namespace (named
 * graphs, meta entry IRIs, predicates) and the receipt literal prefix. All
 * other content is copied verbatim, and a timestamped backup is written
 * before anything changes. Nothing is deleted.
 */
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DataFactory, Parser, Writer, type Quad, type Term } from "n3";
import { HARNESSES } from "../src/harness/index.js";

const { namedNode, literal, quad } = DataFactory;

const args = process.argv.slice(2);
const opt = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const pick = (value: string | undefined, fallback: string) => {
  const harness = Object.values(HARNESSES).find((h) => h.id === value || h.prefix === value) ?? HARNESSES[fallback];
  if (!harness) throw new Error(`unknown harness "${value}" (known: ${Object.values(HARNESSES).map((h) => h.id).join(", ")})`);
  return harness;
};

const from = pick(opt("from"), "pi");
const to = pick(opt("to"), "opencode");
const dir = path.resolve(opt("dir") ?? path.join(process.cwd(), to.memoryDir));
const file = path.join(dir, "memory.nq");

if (from.id === to.id) {
  console.log(`nothing to do: both sides are the ${from.id} harness`);
  process.exit(0);
}

const mapTerm = (term: Term): Term => {
  if (term.termType === "NamedNode" && term.value.startsWith(from.namespace)) {
    return namedNode(to.namespace + term.value.slice(from.namespace.length));
  }
  if (term.termType === "Literal" && term.value.startsWith(from.receiptPrefix)) {
    return literal(to.receiptPrefix + term.value.slice(from.receiptPrefix.length), term.language || term.datatype);
  }
  return term;
};

const parser = new Parser({ format: "application/n-quads" });
const source = readFileSync(file, "utf8");
let quads: Quad[];
try {
  quads = parser.parse(source) as Quad[];
} catch {
  // the ledger may contain Turtle-isms ("a" inside RDF-star terms); the
  // store's own loader falls back the same way
  quads = new Parser().parse(source) as Quad[];
}
const migrated = quads.map((q) =>
  quad(mapTerm(q.subject) as Quad["subject"], mapTerm(q.predicate) as Quad["predicate"], mapTerm(q.object), mapTerm(q.graph) as Quad["graph"])
);
const changed = quads.filter((q, i) => q.subject.value !== migrated[i].subject.value || q.object.value !== migrated[i].object.value || q.graph.value !== migrated[i].graph.value).length;

const backup = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`;
copyFileSync(file, backup);

const writer = new Writer({ format: "application/n-quads" });
for (const q of migrated) writer.addQuad(q);
await new Promise<void>((resolve, reject) => writer.end((err, text) => (err ? reject(err) : (writeFileSync(file, text ?? ""), resolve()))));

console.log(`migrated ${from.id} -> ${to.id}: ${quads.length} quads, ${changed} changed`);
console.log(`backup: ${backup}`);

/**
 * The memory store: an n3 quad store with one named graph per agent session,
 * RDF-star provenance on every statement, and an append-only changelog
 * (tombstones, never deletes).
 *
 * Graphs (namespace supplied by the active harness adapter):
 *   <harness>:graph/session/<id>   payload statements the agent asserted
 *   default graph                  RDF-star annotations (provenance, confidence, ...)
 *   <harness>:graph/changelog      mem:supersedes edges + their annotations
 *   <harness>:graph/meta           entry id -> session graph registry
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DataFactory, Parser, Store } from "n3";
import { CHANGELOG, HARNESS, HARNESS_NS, MEM, META, PREFIXES, RDF, XSD, sessionGraph } from "./vocab.js";
const { namedNode, literal, quad, defaultGraph, blankNode } = DataFactory;
const EX = "https://contextual.project/ns/ex#";
const NS = { ...PREFIXES, ex: EX };
/** Full-IRI expansion for DataFactory building. */
export function expand(x) {
    if (x === "a")
        return RDF + "type";
    if (x.startsWith('"') || x.startsWith("<"))
        return x.replace(/^<|>$/g, "");
    if (/^https?:/.test(x))
        return x;
    const colon = x.indexOf(":");
    const pfx = colon > 0 ? x.slice(0, colon) : null;
    if (pfx && pfx in NS)
        return NS[pfx] + x.slice(colon + 1);
    throw new Error(`unresolvable term: ${x}`);
}
/** Turtle token form: prefixed names stay (fragments declare them), URIs get <>. */
export function t(term) {
    if (term === "a")
        return "rdf:type"; // 'a' is not accepted inside RDF-star triple terms
    if (term.startsWith('"') || term.startsWith("<"))
        return term;
    if (/^https?:/.test(term))
        return `<${term}>`;
    const colon = term.indexOf(":");
    const pfx = colon > 0 ? term.slice(0, colon) : null;
    if (pfx && pfx in NS)
        return term;
    return term;
}
/** Same resolution, but as an RDF/JS term for DataFactory building. */
export function subjectOf(termStr) {
    return namedNodeOf(termStr);
}
export function predicateOf(termStr) {
    return namedNodeOf(termStr);
}
export function objectOf(termStr) {
    if (termStr.startsWith('"'))
        return literalOf(termStr);
    return namedNodeOf(termStr);
}
function namedNodeOf(termStr) {
    const iri = termStr === "a" ? RDF + "type" : termStr.startsWith("<") ? termStr.slice(1, -1) : expand(termStr);
    return namedNode(iri);
}
function literalOf(termStr) {
    const m = termStr.match(/^"((?:[^"\\]|\\.)*)"(?:\^\^(.+))?$/);
    if (!m)
        throw new Error(`bad literal: ${termStr}`);
    const value = m[1].replace(/\\n/g, "\n").replace(/\\t/g, "\t").replace(/\\"/g, '"');
    if (m[2]) {
        const dt = m[2].startsWith("<") ? m[2].slice(1, -1) : expand(m[2]);
        return literal(value, namedNode(dt));
    }
    return literal(value);
}
export function term(termStr) {
    if (termStr.startsWith('"'))
        return literalOf(termStr);
    return namedNodeOf(termStr);
}
/** Characters that would let a term escape its slot in a Turtle fragment. */
const UNSAFE_IRI = /[\s<>"{}|^`\\]/;
function safeIri(iri) {
    if (!iri || UNSAFE_IRI.test(iri))
        throw new Error(`unsafe IRI term: ${JSON.stringify(iri)}`);
    return iri;
}
/**
 * Validate a term string before it is spliced into the annotation fragment
 * that is parsed back into the store. Terms arrive from tool arguments,
 * session exports and extraction output, so "it looks like an IRI" is not
 * enough: it must be a single Turtle token.
 */
export function assertSafeTerm(termStr) {
    if (termStr.startsWith('"')) {
        const m = termStr.match(/^"((?:[^"\\]|\\.)*)"(?:\^\^(.+))?$/);
        if (!m)
            throw new Error(`unsafe literal term: ${JSON.stringify(termStr)}`);
        if (m[2])
            safeIri(m[2].startsWith("<") ? m[2].slice(1, -1) : expand(m[2]));
        return termStr;
    }
    const iri = termStr === "a" ? RDF + "type" : termStr.startsWith("<") ? termStr.slice(1, -1) : expand(termStr);
    safeIri(iri);
    return termStr;
}
/** True when a term survives the annotation-fragment grammar. */
export function isSafeTerm(termStr) {
    try {
        assertSafeTerm(termStr);
        return true;
    }
    catch {
        return false;
    }
}
export class MemStore {
    store = new Store();
    revisions = 0;
    addQuads(quads) {
        for (const q of quads)
            this.store.addQuad(q);
        this.revisions += quads.length;
    }
    /** RDF-star annotation fragment for one asserted triple. Turtle, default graph.
     *  Reifier blank nodes get labels derived from the triple itself, so a saved
     *  file parses back to byte-identical knowledge (provenance identities must not drift). */
    annotationFragment(s, p, o, meta) {
        // Terms are spliced into Turtle text below: validate before building.
        const ss = assertSafeTerm(s);
        const sp = assertSafeTerm(p);
        const so = assertSafeTerm(o);
        const confidence = Number.isFinite(Number(meta.confidence)) ? Math.min(1, Math.max(0, Number(meta.confidence))) : 1;
        const dateLiteral = (v) => {
            const time = Date.parse(v);
            if (Number.isNaN(time))
                throw new Error(`invalid dateTime: ${JSON.stringify(v)}`);
            return `${JSON.stringify(new Date(time).toISOString())}^^xsd:dateTime`;
        };
        // explicit reifier URI, no blank nodes: the n3 writer renames blank nodes
        // on every save, which would break save→load→save identity.
        const id = createHash("sha256")
            .update(`${expand(s)}|${expand(p)}|${expand(o)}`)
            .digest("hex")
            .slice(0, 12);
        const reifier = `<${MEM}ann/${id}>`;
        const lines = [
            `${reifier} rdf:reifies <<( ${t(ss)} ${t(sp)} ${t(so)} )>> ;`,
            `mem:extractedFrom ${JSON.stringify(HARNESS.receiptPrefix + meta.entryId)}`,
            `mem:assertedAt "${new Date().toISOString()}"^^xsd:dateTime`,
            `mem:confidence "${confidence}"^^xsd:decimal`,
        ];
        if (meta.model)
            lines.push(`mem:model ${JSON.stringify(meta.model)}`);
        if (meta.validFrom)
            lines.push(`mem:validFrom ${dateLiteral(meta.validFrom)}`);
        if (meta.validUntil)
            lines.push(`mem:validUntil ${dateLiteral(meta.validUntil)}`);
        if (meta.rationale)
            lines.push(`mem:rationale ${JSON.stringify(meta.rationale)}`);
        const head = lines[0];
        const rest = lines.slice(1).join(" ;\n    ");
        return (Object.entries({ ...PREFIXES, ex: EX })
            .map(([k, v]) => `@prefix ${k}: <${v}> .`)
            .join("\n") +
            "\n" +
            head +
            "\n    " +
            rest +
            " .\n");
    }
    ingestAnnotations(fragment) {
        const parser = new Parser();
        const seen = new Set();
        for (const q of parser.parse(fragment)) {
            const g = defaultGraph();
            const k = `${q.subject.value}|${q.predicate.value}|${q.object.value}|${g.value}`;
            if (seen.has(k))
                continue; // same annotation asserted twice: keep one
            seen.add(k);
            this.store.addQuad(quad(q.subject, q.predicate, q.object, g));
            this.revisions++;
        }
    }
    /** The raw asserted triple lands in the session's named graph. */
    payloadQuad(s, p, o, session) {
        return quad(subjectOf(s), predicateOf(p), objectOf(o), namedNode(sessionGraph(session)));
    }
    metaQuad(s, p, o, graph = META) {
        return quad(subjectOf(s), predicateOf(p), objectOf(o), namedNode(graph));
    }
    assert(input) {
        this.addQuads([this.payloadQuad(input.s, input.p, input.o, input.session)]);
        this.ingestAnnotations(this.annotationFragment(input.s, input.p, input.o, {
            entryId: input.entryId,
            model: input.model,
            confidence: input.confidence ?? 1.0,
            validFrom: input.validFrom,
            validUntil: input.validUntil,
        }));
        this.markEntry(input.session, input.entryId);
        this.revisions++;
        return { s: input.s, p: input.p, o: input.o };
    }
    supersede(input) {
        const deadArr = Array.isArray(input.dead) ? input.dead : [input.dead];
        this.addQuads(deadArr.map((d) => quad(subjectOf(input.by), predicateOf("mem:supersedes"), objectOf(d), namedNode(CHANGELOG))));
        const meta = {
            entryId: input.entryId,
            model: input.model,
            confidence: input.confidence ?? 1.0,
            rationale: input.rationale,
        };
        for (const d of deadArr) {
            this.ingestAnnotations(this.annotationFragment(input.by, "mem:supersedes", d, meta));
        }
        this.markEntry(input.session, input.entryId);
        return { by: input.by, dead: deadArr };
    }
    /** Reifier URI for a statement's annotation node (stable identity: hash of the triple). */
    static reifierOf(s, p, o) {
        const id = createHash("sha256")
            .update(`${expand(s)}|${expand(p)}|${expand(o)}`)
            .digest("hex")
            .slice(0, 12);
        return `${MEM}ann/${id}`;
    }
    /** Statement-level retirement (the value-update tombstone): annotations on
     *  the given statement's reifier node say it was replaced by `by` — kept,
     *  auditable, excluded from future context. Never deletes. Everything lives
     *  in the default graph next to the original provenance annotations.
     *  `oldReifier`/`newReifier` let a caller resolve reifier URIs from the
     *  store's own rdf:reifies annotations when the original term string
     *  can't be reconstructed byte-identically (hashes are over the term
     *  AS WRITTEN, and NQ serialization normalizes datatypes). */
    retire(input) {
        const old = safeIri(input.oldReifier ?? MemStore.reifierOf(input.s, input.p, input.o));
        const next = safeIri(input.newReifier ?? MemStore.reifierOf(input.by.s, input.by.p, input.by.o));
        const lines = [
            `<${old}> <${MEM}retiredBy> <${next}>`,
            `<${old}> <${MEM}retiredAt> "${new Date().toISOString()}"^^<${XSD}dateTime>`,
            `<${old}> <${MEM}extractedFrom> ${JSON.stringify(HARNESS.receiptPrefix + input.entryId)}`,
        ];
        if (input.model)
            lines.push(`<${old}> <${MEM}model> ${JSON.stringify(input.model)}`);
        if (input.rationale)
            lines.push(`<${old}> <${MEM}rationale> ${JSON.stringify(input.rationale)}`);
        this.ingestAnnotations(lines.join(" .\n") + " .\n");
        return { retired: `${input.s} ${input.p} ${input.o}`, by: `${input.by.s} ${input.by.p} ${input.by.o}` };
    }
    /** entry id -> which session graph it appeared in (audit reverse index). */
    markEntry(session, ...entryIds) {
        for (const id of entryIds) {
            this.addQuads([
                quad(namedNode(`${HARNESS_NS}entry/${encodeURIComponent(id)}`), namedNode(`${HARNESS_NS}seenIn`), namedNode(sessionGraph(session)), namedNode(META)),
            ]);
        }
    }
    async snapshots(...formats) {
        const out = {};
        for (const format of formats) {
            const writer = new (await import("n3")).Writer({ format });
            for (const q of this.store.match(null, null, null, null))
                writer.addQuad(q);
            out[format] = await new Promise((res, rej) => writer.end((err, text) => (err ? rej(err) : res(text ?? ""))));
        }
        return out;
    }
    async serialize(format = "application/n-quads") {
        const text = (await this.snapshots(format))[format];
        const stable = text.trim().split("\n").sort().join("\n");
        const ext = format.includes("n-quads") ? "memory.nq" : "memory.ttl";
        return {
            text,
            sha256: createHash("sha256").update(stable).digest("hex").slice(0, 16),
            file: ext,
        };
    }
    async save(dir) {
        mkdirSync(dir, { recursive: true });
        const { text, sha256, file } = await this.serialize();
        writeFileSync(path.join(dir, file), text);
        return { file: path.join(dir, file), sha256 };
    }
    static load(file) {
        return MemStore.fromString(readFileSync(file, "utf8"));
    }
    static fromString(text) {
        const kb = new MemStore();
        let parser;
        try {
            parser = new Parser({ format: "application/n-quads" });
            for (const q of parser.parse(text))
                kb.store.addQuad(q);
        }
        catch {
            parser = new Parser(); // turtle/trig fallback
            for (const q of parser.parse(text))
                kb.store.addQuad(q);
        }
        return kb;
    }
}

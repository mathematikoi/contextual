#!/usr/bin/env node
/**
 * Headless CLI — the PoC demos without pi and without API keys:
 *   contextual load <session.jsonl>   replay memory calls into .pi/memory
 *   contextual knowledge             canonical (live) knowledge, rendered
 *   contextual audit <s> <p> <o>     provenance chain of one fact
 *   contextual validate <session>    the four audit checks
 *   contextual compact <session>     KB-grounded compaction vs fixture default
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { kbCompaction } from "./compaction.js";
import { assertReadOnlySparql, canonical, provenanceOf, queryBindings, stale } from "./queries.js";
import { keptTail, replay } from "./pi-session.js";
import { HARNESS } from "./vocab.js";
import { MemStore } from "./store.js";
import { Studio, serve } from "./studio.js";
import { validateAll } from "./validate.js";
import { quarantineFor, runExtraction } from "./extract.js";
const [cmd, ...args] = process.argv.slice(2);
const dir = (() => {
    const i = args.indexOf("--dir");
    return i >= 0 ? args[i + 1] : path.join(process.cwd(), HARNESS.memoryDir);
})();
const sessionArg = () => args.find((a) => a.endsWith(HARNESS.session.extension));
function loadKb() {
    try {
        return MemStore.load(path.join(dir, "memory.nq"));
    }
    catch {
        return new MemStore();
    }
}
function loadSession() {
    const f = sessionArg();
    if (!f) {
        console.error(`need a session export (${HARNESS.session.format})`);
        process.exit(1);
    }
    return HARNESS.session.parse(readFileSync(f, "utf8"));
}
/** All sessions named on the command line, merged: the KB carries provenance
 *  across every session it was built from. */
function allSessionEntryIds() {
    const ids = new Set();
    for (const f of args.filter((a) => a.endsWith(HARNESS.session.extension))) {
        for (const id of HARNESS.session.parse(readFileSync(f, "utf8")).entryIds)
            ids.add(id);
    }
    return ids;
}
switch (cmd) {
    case "load": {
        const session = loadSession();
        const { kb, calls } = replay(new MemStore(), session);
        const saved = await kb.save(dir);
        console.log(`replayed ${calls.length} memory calls; ${kb.store.size} quads; kbSha256=${saved.sha256}`);
        console.log(`saved ${saved.file}`);
        break;
    }
    case "knowledge": {
        const kb = loadKb();
        const i = args.indexOf("--as-of");
        const facts = await canonical(kb, i >= 0 ? { asOf: args[i + 1] } : undefined);
        if (args.includes("--json")) {
            console.log(JSON.stringify(facts));
            break;
        }
        for (const f of facts)
            console.log(`${f.s} ${f.p} ${f.o}  (${HARNESS.receiptPrefix}${f.entryIds.join(", ")})`);
        break;
    }
    case "audit": {
        const kb = loadKb();
        const [s, p, o] = args.filter((a) => !a.startsWith("--"));
        if (s && p && o) {
            console.log(JSON.stringify(await provenanceOf(kb, { s, p, o }), null, 2));
        }
        else {
            console.log("--- live ---");
            for (const f of await canonical(kb))
                console.log(`${f.s} ${f.p} ${f.o}  ← ${HARNESS.receiptPrefix}${f.entryIds.join(", ")}`);
            console.log("--- stale (kept for audit) ---");
            for (const f of await stale(kb))
                console.log(`${f.s} ${f.p} ${f.o}  ← ${HARNESS.receiptPrefix}${f.entryIds.join(", ")}`);
        }
        break;
    }
    case "validate": {
        const kb = loadKb();
        for (const c of await validateAll(kb, allSessionEntryIds())) {
            console.log(`${c.ok ? "PASS" : "FAIL"} ${c.name}`);
            for (const f of c.findings)
                console.log(`      ${f}`);
        }
        break;
    }
    case "compact": {
        const kb = loadKb();
        const session = loadSession();
        const { text, after } = keptTail(session);
        const result = await kbCompaction(kb, after ? { keptText: text } : {});
        const defaultCmp = session.entries.filter((e) => e.type === "compaction").at(-1);
        console.log("=== pi default compaction (fixture) ===");
        console.log(defaultCmp?.summary ?? "(none)");
        console.log("\n=== contextual KB-grounded compaction ===");
        console.log(result.summary);
        console.log("\n=== details (what pi's CompactionEntry.details would carry) ===");
        console.log(JSON.stringify(result.details));
        break;
    }
    case "studio": {
        const port = Number(args.find((a) => /^\d+$/.test(a)) ?? 4141);
        const studio = Studio.load(dir);
        const { sha256 } = await studio.kb.serialize();
        console.log(`memory: ${studio.kb.store.size} quads, kbsha:${sha256}`);
        await serve(studio, port);
        break;
    }
    case "why": {
        // ctx why <subject> | ctx why <s> <p> <o> — the receipts, narrated
        const [as, ap, ao] = args.filter((a) => !a.startsWith("--"));
        const kb = loadKb();
        if (as && ap && ao) {
            console.log(JSON.stringify(await provenanceOf(kb, { s: as, p: ap, o: ao }), null, 2));
            break;
        }
        if (!as) {
            console.log("usage: why <subject> | why <s> <p> <o>");
            break;
        }
        const live = await canonical(kb);
        const dead = await stale(kb);
        const factsAbout = [...live, ...dead].filter((f) => f.s === as);
        const liveSet = new Set(live.map((f) => `${f.s}|${f.p}|${f.o}`));
        const slug = as.replace(/^.*:/, "");
        const supersedesBy = [];
        const replacedBy = [];
        const { shrink } = await import("./queries.js");
        for (const q of kb.store.match(null, null, null, null)) {
            if (!q.predicate.value.endsWith("#supersedes"))
                continue;
            const subjSlug = shrink(q.subject.value).replace(/^.*:/, "");
            const objSlug = shrink(q.object.value).replace(/^.*:/, "");
            if (subjSlug === slug)
                supersedesBy.push(shrink(q.object.value));
            if (objSlug === slug)
                replacedBy.unshift(shrink(q.subject.value));
        }
        const proposals = quarantineFor(kb, `https://contextual.project/ns/ex#${slug}`);
        if (args.includes("--json")) {
            // structured mode for the harness: data for human presentation, not raw
            console.log(JSON.stringify({
                subject: as,
                status: live.some((f) => f.s === as) ? "canonical" : factsAbout.length ? "stale" : "unknown",
                replacedBy: [...new Set(replacedBy)],
                replaces: [...new Set(supersedesBy)],
                proposals: proposals.map((r) => ({
                    disposition: r.disposition ?? null, reason: r.reason ?? null,
                    run: r.fromRun ?? null, confidence: r.confidence ?? null, rationale: r.rationale ?? null,
                })),
                statements: factsAbout.map((f) => ({
                    s: f.s, p: f.p, o: f.o,
                    status: liveSet.has(`${f.s}|${f.p}|${f.o}`) ? "live" : "stale",
                    model: f.model ?? null, entryIds: f.entryIds,
                    assertedAt: f.assertedAt ?? null, confidence: f.confidence ?? null,
                    rationale: f.rationale ?? null,
                })),
            }, null, 2));
            break;
        }
        const status = live.some((f) => f.s === as)
            ? "canonical (live knowledge)"
            : factsAbout.length
                ? "stale (superseded or retired; kept for audit, never rehydrated)"
                : "unknown to memory";
        console.log(`=== ${as} — ${status}`);
        for (const f of factsAbout) {
            const author = f.model?.startsWith("extraction:")
                ? `extracted (${f.model})`
                : f.model
                    ? `agent-authored (${f.model})`
                    : "agent-authored";
            const stated = liveSet.has(`${f.s}|${f.p}|${f.o}`) ? "live" : "stale";
            console.log(`  - ${f.p} ${f.o.startsWith('"') ? f.o : f.o} — ${stated} · ${author} · ${HARNESS.receiptPrefix}${f.entryIds.join(", ")} · ${f.assertedAt ?? "?"} · conf ${f.confidence ?? "?"}${f.rationale ? ` · ${f.rationale}` : ""}`);
        }
        if (supersedesBy.length)
            console.log(`  replaced: ${[...new Set(supersedesBy)].join(", ")}`);
        if (replacedBy.length)
            console.log(`  replaced by: ${[...new Set(replacedBy)].join(", ")}`);
        if (proposals.length) {
            console.log("  extraction proposals about it:");
            for (const r of proposals) {
                console.log(`    - ${r.disposition ?? "?"}${r.reason ? ` (${r.reason})` : ""} · run ${r.fromRun ?? "?"} · conf ${r.confidence ?? "?"}${r.rationale ? ` · ${r.rationale}` : ""}`);
            }
        }
        break;
    }
    case "query": {
        // Arbitrary SPARQL for the harness. The engine dereferences SERVICE/LOAD
        // and can evaluate unbounded joins, so this is a ledger reader only.
        const sparql = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1] === "--dir")).join(" ");
        try {
            assertReadOnlySparql(sparql);
        }
        catch (e) {
            console.error(String(e.message));
            process.exit(1);
        }
        const bindings = await queryBindings(loadKb(), sparql);
        const timer = setTimeout(() => {
            try {
                bindings.destroy?.(new Error("query timeout (5s)"));
            }
            catch {
                /* already finished */
            }
        }, 5000);
        const rows = [];
        let truncated = false;
        try {
            for await (const row of bindings) {
                if (rows.length >= 25) {
                    truncated = true;
                    break;
                }
                const r = {};
                for (const [k, v] of row)
                    r[k.value] = v.value;
                rows.push(r);
            }
        }
        finally {
            clearTimeout(timer);
        }
        console.log(JSON.stringify({ rows, truncated }));
        break;
    }
    case "compact-context": {
        // The harness compaction hook: kept transcript on stdin, summary JSON out.
        const keptText = readFileSync(0, "utf8").trim();
        const result = await kbCompaction(loadKb(), keptText ? { keptText } : {});
        console.log(JSON.stringify(result));
        break;
    }
    case "extract": {
        // The harness extraction path: request JSON on stdin (session, entryIds,
        // candidates, extractorName), run the gates, save, report JSON out.
        const req = JSON.parse(readFileSync(0, "utf8"));
        const kb = loadKb();
        const report = await runExtraction(kb, {
            session: String(req.session),
            entryIds: new Set(req.entryIds ?? []),
            candidates: req.candidates ?? [],
            extractorName: req.extractorName,
        });
        await kb.save(dir);
        console.log(JSON.stringify(report));
        break;
    }
    case "hook": {
        // The generated plugin's hook entry: harness JSON on stdin, JSON on stdout.
        const { main } = await import("./hook.js");
        await main();
        break;
    }
    case "mcp": {
        // The generated plugin's MCP server: newline-delimited JSON-RPC on stdio.
        const { main } = await import("./mcp.js");
        await main();
        break;
    }
    case "plugin": {
        // Emit an installable bundle (hooks + MCP + skill + manifests) for every
        // harness that declares a plugin target.
        const { pluginCommand } = await import("./plugin.js");
        await pluginCommand(args);
        break;
    }
    default:
        console.log("commands: load | knowledge [--json] | audit [s p o] | validate <session.json> | compact <session.json> | studio [port] | why <subject> | query <sparql> | compact-context | extract | hook | mcp | plugin install");
}

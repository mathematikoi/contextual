/**
 * contextual's MCP server — the tool surface shared by Claude Code and Codex.
 *
 * Both harnesses mount MCP servers from a plugin bundle, so one stdio server
 * exposes the same writes pi and OpenCode get as native tools:
 *
 *   memory_assert / memory_supersede   deliberate writes with a receipt
 *   memory_query                       read-only SPARQL over the ledger
 *   memory_why                         the receipt chain for a subject
 *
 * Transport: newline-delimited JSON-RPC 2.0 on stdin/stdout. The harness is
 * selected by CONTEXTUAL_HARNESS before this module loads.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { withFileLock } from "./lock.js";
import { projectFor } from "./plugin-state.js";
import { assertReadOnlySparql, canonical, queryBindings, shrink, stale } from "./queries.js";
import { takeReceipt } from "./receipts.js";
import { expand, MemStore } from "./store.js";
import { HARNESS } from "./vocab.js";
const SERVER = { name: "contextual", version: "0.0.1" };
const MAX_ROWS = 25;
const QUERY_TIMEOUT_MS = 5000;
// The dir the process was launched in: the plugin root under Codex (cwd "."),
// where the hook records the session → project mapping.
const LAUNCH_DIR = process.cwd();
const TOOLS = [
    {
        name: "memory_assert",
        description: `Persist a typed statement to the project's knowledge base. s/p/o accept prefix:name (mem:, ${HARNESS.prefix}:, rdf:, rdfs:, ex:, xsd:), full IRIs inside <>, or quoted literals for o. 'a' means rdf:type. The write carries a receipt back to this conversation.`,
        inputSchema: {
            type: "object",
            properties: {
                s: { type: "string", description: "subject, e.g. ex:use-rdf-star" },
                p: { type: "string", description: "predicate, e.g. a or mem:label" },
                o: { type: "string", description: "object: IRI/prefixed name or literal, e.g. mem:Decision or \"Use RDF\"" },
                confidence: { type: "number", description: "0..1, default 1" },
            },
            required: ["s", "p", "o"],
            additionalProperties: false,
        },
    },
    {
        name: "memory_supersede",
        description: "Tombstone old knowledge: records that `by` replaces `dead` (entity IRIs). Old statements are kept for audit but never rehydrated. Never deletes.",
        inputSchema: {
            type: "object",
            properties: {
                by: { type: "string", description: "the surviving thing, e.g. ex:use-rdf-star" },
                dead: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }], description: "the thing(s) now dead" },
                rationale: { type: "string", description: "why the replacement happened" },
            },
            required: ["by", "dead"],
            additionalProperties: false,
        },
    },
    {
        name: "memory_query",
        description: `Run a SPARQL SELECT over the knowledge base (prefixes mem:, ${HARNESS.prefix}:, rdf:, rdfs:, ex:, xsd: declared; RDF-star << s p o >> matches provenance). Returns up to ${MAX_ROWS} rows as JSON.`,
        inputSchema: {
            type: "object",
            properties: { sparql: { type: "string", description: "SELECT query" } },
            required: ["sparql"],
            additionalProperties: false,
        },
    },
    {
        name: "memory_why",
        description: "Return the live and stale statements about one subject, with their receipts and authorship.",
        inputSchema: {
            type: "object",
            properties: { subject: { type: "string", description: "subject IRI or prefixed name, e.g. ex:use-rdf-star" } },
            required: ["subject"],
            additionalProperties: false,
        },
    },
];
function metaSession(meta) {
    const turn = meta["x-codex-turn-metadata"];
    const id = meta["claudecode/sessionId"] ?? meta["codex/sessionId"] ?? meta.sessionId ?? turn?.session_id;
    return typeof id === "string" && id ? id : undefined;
}
/**
 * The project directory for this call, or undefined when it cannot be known.
 * An explicit override always wins. Under Codex the server starts in the
 * plugin dir, so the project is only what the hook recorded for this exact
 * session; no record means the caller must fail closed rather than write into
 * another project or the plugin cache.
 */
function projectDir(meta = {}) {
    const explicit = process.env.CONTEXTUAL_PROJECT_DIR ?? process.env.CLAUDE_PROJECT_DIR;
    if (explicit)
        return explicit;
    if (process.env.CONTEXTUAL_PLUGIN_CWD === "1") {
        const project = projectFor(LAUNCH_DIR, metaSession(meta));
        if (!project)
            return undefined;
        try {
            if (process.cwd() !== project)
                process.chdir(project);
        }
        catch {
            /* the recorded project is still the answer */
        }
        return project;
    }
    return process.cwd();
}
function contextFor(project) {
    const dir = path.join(project, HARNESS.memoryDir);
    return { dir, receipt: (tool, m) => receiptFor(dir, tool, m) };
}
const UNRESOLVED = "contextual: cannot resolve this session's project. " +
    "Enable or trust the contextual hook for this project (it records the session), " +
    "or set CONTEXTUAL_PROJECT_DIR.";
export function defaultContext(meta = {}) {
    const project = projectDir(meta);
    // Fail closed: no exported path may silently write into the plugin cache.
    if (!project)
        throw new Error(UNRESOLVED);
    return contextFor(project);
}
let fallback = 0;
/**
 * Claude Code supplies `_meta["claudecode/toolUseId"]`. Codex does not, so its
 * PreToolUse hook spooled the id and we consume it here. A miss falls back to a
 * session-scoped id: honest, and visibly not a turn receipt.
 */
export function receiptFor(dir, tool, meta) {
    const toolUseId = meta["claudecode/toolUseId"];
    const session = metaSession(meta) ?? "unknown-session";
    if (typeof toolUseId === "string" && toolUseId)
        return { receipt: toolUseId, session };
    // Exact session only: a spooled receipt from another (or an unknown)
    // session would attribute this write to a different tool call.
    const pending = takeReceipt(dir, tool, metaSession(meta));
    if (pending)
        return { receipt: pending.receipt, session: pending.session };
    // Unique per process and call: two concurrent servers must not mint the
    // same fallback receipt for different writes.
    return { receipt: `mcp-${session}-${process.pid}-${++fallback}`, session };
}
function loadKb(dir) {
    const file = path.join(dir, "memory.nq");
    try {
        return MemStore.load(file);
    }
    catch (e) {
        if (e?.code === "ENOENT")
            return new MemStore();
        throw new Error(`contextual: refusing to read unreadable memory at ${file}: ${String(e?.message ?? e)}`);
    }
}
/** Merge anything another writer appended since we loaded, then save. */
async function persist(kb, dir) {
    const file = path.join(dir, "memory.nq");
    if (existsSync(file)) {
        const external = MemStore.load(file);
        for (const q of external.store)
            kb.store.addQuad(q);
    }
    await kb.save(dir);
}
const textResult = (text, isError = false) => ({
    content: [{ type: "text", text }],
    ...(isError ? { isError: true } : {}),
});
async function callTool(name, args, ctx, meta) {
    if (name === "memory_assert" || name === "memory_supersede") {
        // Validate before taking the lock, then hold it across load, receipt
        // consumption, write and save so concurrent writers cannot lose quads.
        if (name === "memory_assert") {
            for (const k of ["s", "p", "o"]) {
                if (typeof args[k] !== "string" || !args[k])
                    return textResult(`memory_assert: "${k}" must be a non-empty string`, true);
            }
        }
        else {
            if (typeof args.by !== "string" || !args.by)
                return textResult(`memory_supersede: "by" must be a non-empty string`, true);
            const dead = Array.isArray(args.dead) ? args.dead : typeof args.dead === "string" ? [args.dead] : [];
            if (!dead.length)
                return textResult(`memory_supersede: "dead" must name at least one thing`, true);
        }
        return withFileLock(ctx.dir, async () => {
            const kb = loadKb(ctx.dir);
            if (name === "memory_assert") {
                const { receipt, session } = ctx.receipt("assert", meta);
                const confidence = typeof args.confidence === "number" && Number.isFinite(args.confidence)
                    ? Math.min(1, Math.max(0, args.confidence))
                    : undefined;
                kb.assert({ session, entryId: receipt, s: args.s, p: args.p, o: args.o, confidence });
                await persist(kb, ctx.dir);
                return textResult(`asserted ${args.s} ${args.p} ${args.o} (${HARNESS.receiptPrefix}${receipt})`);
            }
            const dead = Array.isArray(args.dead) ? args.dead : [args.dead];
            const { receipt, session } = ctx.receipt("supersede", meta);
            kb.supersede({ session, entryId: receipt, by: args.by, dead, rationale: args.rationale });
            await persist(kb, ctx.dir);
            return textResult(`${dead.join(", ")} superseded by ${args.by} (${HARNESS.receiptPrefix}${receipt})`);
        });
    }
    const kb = loadKb(ctx.dir);
    if (name === "memory_query") {
        const sparql = String(args.sparql ?? "");
        assertReadOnlySparql(sparql);
        const bindings = await queryBindings(kb, sparql);
        const rows = [];
        let truncated = false;
        const timer = setTimeout(() => {
            try {
                bindings.destroy?.(new Error("query timeout"));
            }
            catch {
                /* already finished */
            }
        }, QUERY_TIMEOUT_MS);
        try {
            for await (const row of bindings) {
                if (rows.length >= MAX_ROWS) {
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
        return textResult(JSON.stringify({ rows, truncated }, null, 1));
    }
    if (name === "memory_why") {
        const subject = String(args.subject ?? "");
        if (!subject)
            return textResult(`memory_why: "subject" must be a non-empty string`, true);
        // Facts are stored shrunk to prefixed names; accept either form.
        const want = expand(subject);
        const matches = (iri) => iri === subject || expand(iri) === want;
        const live = await canonical(kb);
        const dead = await stale(kb);
        const liveSet = new Set(live.map((f) => `${f.s}|${f.p}|${f.o}`));
        const about = [...live, ...dead].filter((f) => matches(f.s));
        return textResult(JSON.stringify({
            subject: shrink(want),
            status: live.some((f) => matches(f.s)) ? "canonical" : about.length ? "stale" : "unknown",
            statements: about.map((f) => ({
                s: f.s,
                p: f.p,
                o: f.o,
                status: liveSet.has(`${f.s}|${f.p}|${f.o}`) ? "live" : "stale",
                model: f.model ?? null,
                entryIds: f.entryIds,
                receipts: f.entryIds.map((id) => `${HARNESS.receiptPrefix}${id}`),
                assertedAt: f.assertedAt ?? null,
                confidence: f.confidence ?? null,
                rationale: f.rationale ?? null,
            })),
        }, null, 2));
    }
    return textResult(`unknown tool: ${name}`, true);
}
export async function handleRequest(req, ctx) {
    const id = req.id ?? null;
    const method = req.method ?? "";
    if (method === "initialize") {
        // Negotiate: echo a version we implement, otherwise offer the latest.
        const supported = ["2025-06-18", "2025-03-26", "2024-11-05"];
        const requested = req.params?.protocolVersion;
        return {
            jsonrpc: "2.0",
            id,
            result: {
                protocolVersion: supported.includes(requested) ? requested : supported[0],
                capabilities: { tools: {} },
                serverInfo: SERVER,
            },
        };
    }
    // JSON-RPC: a message without an id is a notification and is never answered.
    if (req.id === undefined || req.id === null)
        return null;
    if (method === "ping")
        return { jsonrpc: "2.0", id, result: {} };
    if (method === "tools/list")
        return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
    if (method === "tools/call") {
        const name = String(req.params?.name ?? "");
        const args = (req.params?.arguments ?? {});
        const meta = (req.params?._meta ?? {});
        // Under Codex the server starts in the plugin dir; the project is only
        // known per call, from the session in `_meta`. An unknown session fails
        // closed: writing into another project or the plugin cache is worse than
        // a clear error.
        let callCtx = ctx;
        if (process.env.CONTEXTUAL_PLUGIN_CWD === "1") {
            const project = projectDir(meta);
            if (!project) {
                return { jsonrpc: "2.0", id, result: textResult(`${UNRESOLVED} Nothing was written.`, true) };
            }
            callCtx = contextFor(project);
        }
        if (!callCtx)
            return { jsonrpc: "2.0", id, result: textResult(UNRESOLVED, true) };
        try {
            return { jsonrpc: "2.0", id, result: await callTool(name, args, callCtx, meta) };
        }
        catch (e) {
            return { jsonrpc: "2.0", id, result: textResult(String(e?.message ?? e), true) };
        }
    }
    return { jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } };
}
export async function main() {
    // Under Codex the project is resolved per call from `_meta`; building a
    // server-wide context at startup could only fall back to the plugin dir.
    const ctx = process.env.CONTEXTUAL_PLUGIN_CWD === "1" ? undefined : defaultContext();
    let buf = "";
    let chain = Promise.resolve();
    const respond = async (line) => {
        let parsed;
        try {
            parsed = JSON.parse(line);
        }
        catch {
            process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }) + "\n");
            return;
        }
        if (Array.isArray(parsed)) {
            process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "batch requests are not supported" } }) + "\n");
            return;
        }
        const res = await handleRequest(parsed, ctx);
        if (res)
            process.stdout.write(JSON.stringify(res) + "\n");
    };
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, i).trim();
            buf = buf.slice(i + 1);
            if (line)
                chain = chain.then(() => respond(line));
        }
    });
    process.stdin.on("end", () => {
        void chain;
    });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    await main();
}

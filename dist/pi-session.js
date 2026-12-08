export function parseSession(text) {
    const lines = text.split("\n").filter((l) => l.trim());
    const objects = lines.map((l) => JSON.parse(l));
    const header = objects[0];
    const entries = objects.slice(1);
    const textById = new Map();
    const entryIds = new Set();
    for (const e of entries) {
        entryIds.add(e.id);
        // normalize message content to text for seed matching
        let t = "";
        if (e.message) {
            const content = Array.isArray(e.message.content) ? e.message.content : [e.message.content];
            for (const c of content) {
                if (typeof c === "string")
                    t += c + "\n";
                else if (c?.type === "text")
                    t += c.text + "\n";
                else if (c?.type === "toolCall")
                    t += `${c.name}(${JSON.stringify(c.arguments)})\n`;
            }
        }
        if (e.summary)
            t += e.summary + "\n";
        textById.set(e.id, t);
    }
    return { header, entries, textById, entryIds };
}
/** Extract memory tool calls in order, keyed to the assistant entry they were made in. */
export function memoryCalls(session) {
    const calls = [];
    for (const e of session.entries) {
        if (e.type !== "message" || !e.message || e.message.role !== "assistant")
            continue;
        const content = Array.isArray(e.message.content) ? e.message.content : [e.message.content];
        for (const c of content) {
            if (c?.type === "toolCall" && typeof c.name === "string" && c.name.startsWith("memory.")) {
                if (c.name !== "memory.assert" && c.name !== "memory.supersede") {
                    throw new Error(`unknown memory tool: ${c.name}`);
                }
                calls.push({ tool: c.name, args: c.arguments, entryId: e.id });
            }
        }
    }
    return calls;
}
/** The write path: replay every memory tool call with its true origin entry id. */
export function replay(kb, session) {
    const sessionId = String(session.header.id ?? "unknown-session");
    const calls = memoryCalls(session);
    for (const call of calls) {
        if (call.tool === "memory.assert") {
            kb.assert({
                session: sessionId,
                entryId: call.entryId,
                s: String(call.args.s),
                p: String(call.args.p),
                o: String(call.args.o),
                model: call.args.model ?? undefined,
                confidence: call.args.confidence ?? undefined,
            });
        }
        else {
            kb.supersede({
                session: sessionId,
                entryId: call.entryId,
                by: String(call.args.by),
                dead: call.args.dead ?? String(call.args.dead),
                rationale: call.args.rationale,
                model: call.args.model,
            });
        }
    }
    return { kb, calls };
}
/** Kept tail: entries from firstKeptEntryId of the last compaction onwards (text only). */
export function keptTail(session) {
    const compactions = session.entries.filter((e) => e.type === "compaction");
    const last = compactions[compactions.length - 1];
    if (!last)
        return { text: "", after: null };
    // retain-none compaction: nothing kept, everything rides on the summary
    if (last.firstKeptEntryId === last.id)
        return { text: "", after: null };
    const kept = session.entries.slice(session.entries.findIndex((e) => e.id === last.firstKeptEntryId));
    return {
        text: kept.map((e) => session.textById.get(e.id) ?? "").join("\n"),
        after: last.firstKeptEntryId ?? null,
    };
}

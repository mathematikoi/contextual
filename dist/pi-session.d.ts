/**
 * pi session-file (JSONL) reading and replaying into the memory store.
 * Session format from pi's session-format.md: one JSON object per line,
 * entries chains via id/parentId. Assistant messages carry toolCall blocks;
 * memory.* tool calls are the write path we replay with entry-id provenance.
 */
import type { MemStore } from "./store.js";
export interface PiEntry {
    type: string;
    id: string;
    parentId?: string | null;
    timestamp?: string;
    message?: {
        role: string;
        content: unknown;
    };
    summary?: string;
    firstKeptEntryId?: string;
    [k: string]: unknown;
}
export interface ToolCall {
    tool: "memory.assert" | "memory.supersede";
    args: Record<string, unknown>;
    entryId: string;
}
export interface Session {
    header: Record<string, unknown>;
    entries: PiEntry[];
    /** Message text, flattened, per entry id (for compaction seed matching). */
    textById: Map<string, string>;
    entryIds: Set<string>;
}
export declare function parseSession(text: string): Session;
/** Extract memory tool calls in order, keyed to the assistant entry they were made in. */
export declare function memoryCalls(session: Session): ToolCall[];
/** The write path: replay every memory tool call with its true origin entry id. */
export declare function replay(kb: MemStore, session: Session): {
    kb: MemStore;
    calls: ToolCall[];
};
/** Kept tail: entries from firstKeptEntryId of the last compaction onwards (text only). */
export declare function keptTail(session: Session): {
    text: string;
    after: string | null;
};

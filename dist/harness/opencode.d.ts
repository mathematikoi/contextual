/**
 * The OpenCode harness.
 *
 * Session ingestion: OpenCode exposes a session to plugins as
 * `ctx.session.context({ sessionID })` (SessionMessageInfo[]) and users can
 * export the same shape as JSON. Assistant `tool` parts carry the memory tool
 * calls in `state.input`; message ids (msg_...) are the receipts.
 *
 * Mounting lives in src/harness/opencode-plugin.ts (the V2 plugin).
 */
import type { HarnessDefinition, Session, ToolCall } from "./types.js";
/** The subset of OpenCode's SessionMessageInfo this adapter reads. */
export interface OcMessage {
    id: string;
    type: string;
    time?: {
        created?: number;
    };
    /** user / synthetic messages */
    text?: string;
    /** assistant messages */
    content?: Array<{
        type: string;
        text?: string;
        name?: string;
        state?: {
            status?: string;
            input?: Record<string, unknown>;
        };
    }>;
    /** compaction messages */
    summary?: string;
    status?: string;
    [k: string]: unknown;
}
/** OpenCode registers `memory.assert` as `memory_assert` (dots are not tool-name characters). */
export declare function normalizeToolName(name: string): string;
declare const TOOL_NAMES: Record<string, ToolCall["tool"]>;
/** Convert an OpenCode message list into the neutral session the engine reads. */
export declare function sessionFromMessages(messages: readonly OcMessage[], sessionId?: string): Session;
/** Read an exported session: SessionMessageInfo[] or { session, messages }. */
export declare function parseSessionExport(text: string): Session;
export declare const opencodeHarness: HarnessDefinition;
export { TOOL_NAMES };

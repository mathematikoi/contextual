export interface McpContext {
    dir: string;
    /** Resolve the receipt for one write; harness-specific sources live here. */
    receipt: (tool: string, meta: Record<string, unknown>) => {
        receipt: string;
        session: string;
    };
}
interface RpcRequest {
    jsonrpc?: string;
    id?: string | number | null;
    method?: string;
    params?: Record<string, any>;
}
export declare function defaultContext(meta?: Record<string, unknown>): McpContext;
/**
 * Claude Code supplies `_meta["claudecode/toolUseId"]`. Codex does not, so its
 * PreToolUse hook spooled the id and we consume it here. A miss falls back to a
 * session-scoped id: honest, and visibly not a turn receipt.
 */
export declare function receiptFor(dir: string, tool: string, meta: Record<string, unknown>): {
    receipt: string;
    session: string;
};
export declare function handleRequest(req: RpcRequest, ctx?: McpContext): Promise<object | null>;
export declare function main(): Promise<void>;
export {};

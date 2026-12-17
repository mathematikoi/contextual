export interface PendingReceipt {
    receipt: string;
    session: string;
    tool: string;
    at: string;
}
export declare const receiptsPath: (dir: string) => string;
export declare function spoolReceipt(dir: string, receipt: PendingReceipt): void;
/**
 * Consume the oldest fresh entry for this tool and session, in hook order: two
 * in-flight calls of the same tool must get their own receipts, first spooled
 * first served. The session must match exactly: an unknown session matches
 * nothing, and an entry spooled for another session is never used.
 */
export declare function takeReceipt(dir: string, tool: string, session?: string): PendingReceipt | null;

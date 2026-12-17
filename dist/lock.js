/**
 * A cross-process file lock.
 *
 * The MCP server is one process per session, so two sessions (or an MCP write
 * next to a CLI write) can target one project ledger at the same time. A
 * load-merge-save cycle without a lock silently drops the other writer's
 * quads. The lock is an exclusive-create file: the first writer wins, others
 * wait with jitter, and a crashed holder is reclaimed after STALE_MS.
 */
import { closeSync, mkdirSync, openSync, rmSync, statSync, writeSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
const STALE_MS = 30_000;
const TIMEOUT_MS = 20_000;
export async function withFileLock(dir, fn) {
    mkdirSync(dir, { recursive: true });
    const lock = path.join(dir, ".lock");
    const start = Date.now();
    for (;;) {
        try {
            const fd = openSync(lock, "wx");
            writeSync(fd, `${process.pid}\n`);
            closeSync(fd);
            break;
        }
        catch (e) {
            if (e.code !== "EEXIST")
                throw e;
            try {
                if (Date.now() - statSync(lock).mtimeMs > STALE_MS) {
                    rmSync(lock, { force: true });
                    continue;
                }
            }
            catch {
                // The holder released it between stat and now; retry immediately.
                continue;
            }
            if (Date.now() - start > TIMEOUT_MS) {
                throw new Error(`contextual: timed out waiting for the memory lock ${lock}`);
            }
            await sleep(5 + Math.random() * 20);
        }
    }
    try {
        return await fn();
    }
    finally {
        rmSync(lock, { force: true });
    }
}

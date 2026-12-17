export declare const statePath: (root: string) => string;
/** Remember which project a harness session runs in. */
export declare function recordProject(root: string, session: string, project: string): void;
/**
 * The project recorded for exactly this session, else undefined. An unknown
 * session must never inherit another project's directory, and a recorded
 * directory that no longer exists is not trusted (it would be recreated):
 * the caller decides how to fail, and never reads or writes a ledger it
 * cannot attribute.
 */
export declare function projectFor(root: string, session?: string): string | undefined;

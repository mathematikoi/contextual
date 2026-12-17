export interface HookInput {
    hook_event_name?: string;
    session_id?: string;
    transcript_path?: string | null;
    cwd?: string;
    tool_name?: string;
    tool_use_id?: string;
    tool_input?: unknown;
    prompt?: string;
    source?: string;
    trigger?: string;
    [k: string]: unknown;
}
export interface HookResult {
    exitCode: number;
    stdout: string;
}
export declare function projectDirFor(input: HookInput): string;
export declare function memoryDirFor(input: HookInput, override?: string): string;
export declare function runHook(input: HookInput, opts?: {
    dir?: string;
}): Promise<HookResult>;
export declare function main(): Promise<void>;

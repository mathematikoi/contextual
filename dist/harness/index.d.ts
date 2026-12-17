import type { HarnessDefinition } from "./types.js";
export declare const HARNESSES: Record<string, HarnessDefinition>;
export declare function resolveHarness(id?: string): HarnessDefinition;
export declare const activeHarness: () => HarnessDefinition;
export type { Capabilities, HarnessDefinition, PluginTarget, Session, SessionAdapter, SessionEntry, ToolCall, } from "./types.js";

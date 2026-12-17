/**
 * Harness adapters: everything contextual needs from a coding-agent harness.
 *
 * The memory engine is harness-neutral. A harness contributes:
 *   - identity: the prefix and namespace its receipts, session graphs and
 *     maintenance graphs live under ("pi" / "oc" today)
 *   - a project-relative memory directory
 *   - a session adapter that reads an exported session into the neutral shape
 *   - capabilities: which mounting surfaces (tools, commands, hooks) it offers
 *
 * Adding a harness means adding one file under src/harness/ and registering it
 * in index.ts. The engine never imports a harness SDK.
 */
export interface HarnessMessage {
    role: string;
    content: unknown;
}
/** One entry in a session transcript (message, compaction, custom). */
export interface SessionEntry {
    type: string;
    id: string;
    parentId?: string | null;
    timestamp?: string;
    message?: HarnessMessage;
    summary?: string;
    firstKeptEntryId?: string;
    [k: string]: unknown;
}
/** A memory tool call, keyed to the message that made it (the receipt). */
export interface ToolCall {
    tool: "memory.assert" | "memory.supersede";
    args: Record<string, unknown>;
    entryId: string;
}
/** Neutral session shape shared by every harness adapter. */
export interface Session {
    header: Record<string, unknown>;
    entries: SessionEntry[];
    /** Message text, flattened, per entry id (for compaction seed matching). */
    textById: Map<string, string>;
    entryIds: Set<string>;
}
/** Reads a harness's exported session format into the neutral shape. */
export interface SessionAdapter {
    /** File extension the CLI recognises, e.g. ".jsonl" or ".json". */
    extension: string;
    /** Human description of the accepted export format. */
    format: string;
    parse(text: string): Session;
}
/** Which mounting surfaces a harness offers. */
export interface Capabilities {
    /** Agent-callable memory tools. */
    tools: boolean;
    /** Slash commands / command palette entries. */
    commands: boolean;
    /** A pre-model-call hook that can inject memory context. */
    contextHook: boolean;
    /** A compaction hook that can replace the summary. */
    compactionHook: boolean;
    /** An idle event suitable for background extraction. */
    idleExtraction: boolean;
}
/**
 * How a harness installs a plugin bundle.
 *
 * The bundle itself — hook handler, MCP server, commands, skill — is generated
 * once from the neutral builder in src/plugin.ts. A harness only declares where
 * its manifest and marketplace live and which of the shared components it
 * reads. Adding a harness is therefore a small descriptor, not a fork of the
 * mounting layer.
 */
export interface PluginTarget {
    /** Directory that holds the plugin manifest, e.g. ".claude-plugin". */
    manifestDir: string;
    /** Manifest file name inside manifestDir. */
    manifestFile: string;
    /** Marketplace manifest path, relative to the marketplace root. */
    marketplaceFile: string;
    /** Marketplace-level fields (owner / interface / $schema). */
    marketplaceTop: Record<string, unknown>;
    /** Extra plugin-manifest fields this harness reads (e.g. an MCP path). */
    manifestExtra?: Record<string, unknown>;
    /** Extra fields for this harness's marketplace entry. */
    marketplaceEntry?: Record<string, unknown>;
    /**
     * Marketplace source shape: a bare relative path (Claude Code) or
     * `{ source: "local", path }` (Codex).
     */
    marketplaceSource: "path" | "local";
    /** Hooks file this harness loads, relative to the plugin root. */
    hooksFile: string;
    /** MCP config file this harness loads, relative to the plugin root. */
    mcpFile: string;
    /**
     * How the MCP server is launched from the installed plugin:
     * `args` (the engine ships inside the plugin), an optional `cwd`, and
     * optional extra environment. Codex resolves a relative `cwd` against the
     * plugin root; Claude Code expands `${CLAUDE_PLUGIN_ROOT}` in args.
     */
    mcp: {
        args: string[];
        cwd?: string;
        env?: Record<string, string>;
    };
    /** Generate a skill. */
    skills: boolean;
    /** Commands the user runs to register the generated marketplace. */
    install: string[];
}
export interface HarnessDefinition {
    /** Stable id used by CONTEXTUAL_HARNESS, e.g. "pi". */
    id: string;
    /** Human name. */
    label: string;
    /** Prefix label for the harness namespace in Turtle/SPARQL ("pi", "oc"). */
    prefix: string;
    /** Namespace IRI for receipts and maintenance graphs. */
    namespace: string;
    /** Literal prefix on receipts, e.g. "pi:entry:". */
    receiptPrefix: string;
    /** Project-relative memory directory, e.g. ".pi/memory". */
    memoryDir: string;
    capabilities: Capabilities;
    session: SessionAdapter;
    /** Present when the harness can install a generated plugin bundle. */
    plugin?: PluginTarget;
}

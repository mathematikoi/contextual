/**
 * OpenCode plugin entry.
 *
 * This directory is the package's OpenCode entry (the `"."` export), so
 * OpenCode loads it by package name once published, or by directory:
 *   { "plugins": ["./node_modules/contextual-memory"] }
 *
 * The entry selects the OpenCode harness before the engine loads (the engine
 * resolves its harness once at module load), then re-exports the V2 plugin.
 * The built engine is committed under dist/.
 */
process.env.CONTEXTUAL_HARNESS = "opencode";
const mod = await import("../dist/harness/opencode-plugin.js");
export default mod.default;

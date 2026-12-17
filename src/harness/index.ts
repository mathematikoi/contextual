/**
 * Harness registry. CONTEXTUAL_HARNESS selects one; pi is the default so
 * existing deployments keep working unchanged.
 *
 * Adding a harness: one file under src/harness/ exporting a HarnessDefinition,
 * plus one entry in HARNESSES. Its plugin descriptor (if it has one) is enough
 * for src/plugin.ts to emit a full installable bundle.
 */
import { claudeHarness } from "./claude.js";
import { codexHarness } from "./codex.js";
import { opencodeHarness } from "./opencode.js";
import { piHarness } from "./pi.js";
import type { HarnessDefinition } from "./types.js";

export const HARNESSES: Record<string, HarnessDefinition> = {
  [piHarness.id]: piHarness,
  [opencodeHarness.id]: opencodeHarness,
  [claudeHarness.id]: claudeHarness,
  [codexHarness.id]: codexHarness,
};

export function resolveHarness(id: string = process.env.CONTEXTUAL_HARNESS ?? "pi"): HarnessDefinition {
  const harness = HARNESSES[id];
  if (!harness) {
    throw new Error(`unknown harness "${id}" (known: ${Object.keys(HARNESSES).join(", ")})`);
  }
  return harness;
}

export const activeHarness = (): HarnessDefinition => resolveHarness();

export type {
  Capabilities,
  HarnessDefinition,
  PluginTarget,
  Session,
  SessionAdapter,
  SessionEntry,
  ToolCall,
} from "./types.js";

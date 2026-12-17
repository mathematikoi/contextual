/**
 * The pi harness — contextual's original home.
 *
 * pi is fully supported: session JSONL reading, the extension in
 * .pi/extensions/contextual.ts, and .pi/memory as the workspace.
 */
import { parseSession } from "../pi-session.js";
import type { HarnessDefinition } from "./types.js";

export const piHarness: HarnessDefinition = {
  id: "pi",
  label: "pi",
  prefix: "pi",
  namespace: "https://contextual.project/ns/pi#",
  receiptPrefix: "pi:entry:",
  memoryDir: ".pi/memory",
  capabilities: {
    tools: true,
    commands: true,
    contextHook: true,
    compactionHook: true,
    idleExtraction: true,
  },
  session: {
    extension: ".jsonl",
    format: "pi session JSONL (session-format.md)",
    parse: parseSession,
  },
};

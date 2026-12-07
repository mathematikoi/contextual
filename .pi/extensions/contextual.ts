/**
 * contextual — RDF-star memory extension for the pi harness (PoC).
 * Thin mounting of the core library (../../dist/*) on pi's hooks:
 *   - tools: memory.assert / memory.query / memory.supersede (agent-authored writes)
 *   - session_before_compact: KB-grounded compaction summary + details
 *   - before_agent_start: rehydrate what-we-know once per session
 * Build the package first: npm run build (imports resolve to dist/).
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { join } from "node:path";
import { MemStore } from "../../dist/store.js";
import { canonical, stale } from "../../dist/queries.js";
import { kbCompaction } from "../../dist/compaction.js";
import { runExtraction, type Candidate } from "../../dist/extract.js";
import { QueryEngine } from "@comunica/query-sparql";

const MEM_DIR = join(process.cwd(), ".pi", "memory");

let kb: MemStore | null = null;
let rehydrated = false;
const engine = new QueryEngine();

function loadKb(): MemStore {
  kb ??= (() => {
    try {
      return MemStore.load(join(MEM_DIR, "memory.nq"));
    } catch {
      return new MemStore();
    }
  })();
  return kb;
}

/** v2 write path — extraction at idle (agent_settled), env-gated.
 *  CONTEXTUAL_EXTRACT=on → LLM extractor on the session's current model
 *  (empty/anything else → off). Watermark: per session, last harvested entry
 *  id; restart loses it, which is safe — the duplicate gate no-ops repeats.
 *  Rehydration custom messages and tool calls are never harvested, so
 *  extraction cannot feed on itself. */
const EXTRACT_MODE = process.env.CONTEXTUAL_EXTRACT ?? "";
const watermark = new Map<string, string>();
let appendToSession: ((entry: any) => void) | null = null;

function harvestText(entries: any[]): { id: string; text: string }[] {
  const out: { id: string; text: string }[] = [];
  for (const e of entries) {
    if (e.type !== "message" || !e.message) continue;
    const role = e.message.role;
    const content = Array.isArray(e.message.content) ? e.message.content : [e.message.content];
    let text = "";
    for (const c of content as any[]) {
      if (typeof c === "string") text += c + " ";
      else if (c?.type === "text") text += c.text + " ";
      else if (c?.type === "toolCall") text += `${c.name}(${JSON.stringify(c.arguments)}) `;
    }
    if (text.trim()) out.push({ id: e.id, text: `[${e.id}] ${role}: ${text.trim()}` });
  }
  return out;
}

const EXTRACTION_PROMPT = `Extract durable, project-relevant statements from the transcript below. Output JSON ONLY, an array with one object per statement:
{"s": "ex:<kebab-slug>", "p": "a" | "mem:label" | "mem:relatesTo" | "mem:decides", "o": "...", "fromEntryId": "<entry id, exactly as inside the [id:....] prefix>", "confidence": <number 0..1>, "rationale": "<short>"}
Rules:
- predicate "a" takes o from: mem:Decision, mem:Constraint, mem:Task
- objects are prefixed names, or quoted strings for labels: "quoted label text"
- confidence below 0.7 is discarded by the gate; use it as your uncertainty knife
- prefer durable project knowledge: decisions made, constraints agreed, task states, stable relationships
- do NOT extract transient chatter, small talk, tool noise
- if nothing is durable, output []`;

async function extractAtIdle(ctx: any) {
  const session = ctx.sessionManager.getSessionId() ?? "live";
  const all: any[] = ctx.sessionManager.getEntries?.() ?? [];
  const last = watermark.get(session);
  const lastIndex = last ? all.findIndex((e: any) => e.id === last) : -1;
  const fresh = all
    .slice(lastIndex + 1)
    .filter((e: any) => e.type === "message" && e.message && ["user", "assistant"].includes(e.message.role));
  if (fresh.length <= 1) return; // a lone new prompt is not a mineable decision
  const transcript = harvestText(fresh);
  watermark.set(session, all[all.length - 1]?.id ?? transcript.at(-1)!.id);

  const model = ctx.model!;
  const response = await ctx.modelRegistry.complete(
    model,
    {
      messages: [
        {
          role: "user" as const,
          content: [
            {
              type: "text" as const,
              text:
                EXTRACTION_PROMPT +
                "\n\n<transcript>\n" +
                transcript.map((t) => t.text).join("\n") +
                "\n</transcript>",
            },
          ],
          timestamp: Date.now(),
        },
      ],
    },
    { maxTokens: 8192, cacheRetention: "none" } // e.g. 2048 starves thinking-models: reasoning eats the budget before any text block
  );
  const raw = (response.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
  const jsonMatch = raw.match(/\[[\s\S]*\]/);
  const candidates: Candidate[] = jsonMatch ? JSON.parse(jsonMatch[0]) : [];

  const report = await runExtraction(loadKb(), {
    session,
    entryIds: new Set(all.map((e: any) => e.id)),
    candidates,
    extractorName: `agent:${model.id}`,
  });
  await loadKb().save(MEM_DIR);
  try {
    appendToSession?.({
      type: "custom",
      customType: "contextual.extraction-run",
      data: { runId: report.runId, promoted: report.promoted, valueUpdated: report.valueUpdated, duplicate: report.duplicate, rejected: report.rejected, quarantined: report.outcomes.length },
    });
  } catch {}
  ctx.ui.notify(
    `contextual extraction: ${report.promoted} promoted, ${report.valueUpdated} updated, ${report.duplicate} dup, ${report.rejected} rejected (${transcript.length} entries mined)`,
    "info"
  );
  for (const o of report.outcomes.filter((x: any) => x.disposition === "rejected")) {
    ctx.ui.notify(`  rejected ${o.candidate.s} ${o.candidate.p} ${o.candidate.o} — ${o.reason}`, "warning");
  }
}

async function persist(ctx: ExtensionContext) {
  const { sha256 } = await loadKb().save(MEM_DIR);
  ctx.ui.setStatus("contextual", `kbsha:${sha256}`);
}

export default function (pi: ExtensionAPI) {
  appendToSession = (entry: any) => pi.appendEntry(entry);

  pi.on("session_start", async (_event, ctx) => {
    rehydrated = false;
    loadKb();
    ctx.ui.setStatus("contextual", `kb: ${kb!.store.size} quads`);
  });

  pi.on("before_agent_start", async (event, _ctx) => {
    if (rehydrated || event.messageType !== "user") return;
    rehydrated = true;
    const live = await canonical(loadKb());
    if (live.length === 0) return;
    const rendered = live
      .map((f) => `- ${f.s} ${f.p} ${f.o}  (pi:entry:${f.entryIds.join(", ")})`)
      .join("\n");
    return {
      message: {
        customType: "contextual-knowledge",
        content: `<memory-contextual>\nWhat previous sessions recorded; each line cites the pi session entry it came from:\n${rendered}\n</memory-contextual>`,
        display: false,
      },
    };
  });

  pi.registerTool({
    name: "memory.assert",
    label: "Remember",
    description:
      "Persist a typed statement to the project's knowledge base. s/p/o accept prefix:name (mem:, pi:, rdf:, rdfs:, ex:, xsd:), full IRIs inside <>, or quoted literals for o. 'a' means rdf:type.",
    parameters: Type.Object({
      s: Type.String({ description: "subject, e.g. ex:use-rdf-star" }),
      p: Type.String({ description: "predicate, e.g. a or mem:label" }),
      o: Type.String({ description: "object: IRI/prefixed name or literal, e.g. mem:Decision or \"Use RDF\"" }),
      confidence: Type.Optional(Type.Number({ description: "0..1, default 1" })),
    }),
    async execute(toolCallId, params, _signal, _onUpdate, ctx) {
      const entryId = ctx.sessionManager.getLeafId() ?? toolCallId;
      loadKb().assert({
        session: ctx.sessionManager.getSessionId() ?? "live",
        entryId,
        s: params.s,
        p: params.p,
        o: params.o,
        model: ctx.model?.id,
        confidence: params.confidence,
      });
      await persist(ctx);
      return {
        content: [{ type: "text", text: `asserted ${params.s} ${params.p} ${params.o} (from pi:entry:${entryId})` }],
        details: { s: params.s, p: params.p, o: params.o, entryId },
      };
    },
  });

  pi.registerTool({
    name: "memory.supersede",
    label: "Supersede",
    description:
      "Tombstone old knowledge: records that `by` replaces `dead` (entity IRIs). Old statements are kept for audit but never rehydrated. Never deletes.",
    parameters: Type.Object({
      by: Type.String({ description: "the surviving thing, e.g. ex:use-rdf-star" }),
      dead: Type.Union([Type.String(), Type.Array(Type.String())], { description: "the thing(s) now dead" }),
      rationale: Type.Optional(Type.String({ description: "why the replacement happened" })),
    }),
    async execute(toolCallId, params, _signal, _onUpdate, ctx) {
      const entryId = ctx.sessionManager.getLeafId() ?? toolCallId;
      loadKb().supersede({
        session: ctx.sessionManager.getSessionId() ?? "live",
        entryId,
        by: params.by,
        dead: params.dead,
        rationale: params.rationale,
        model: ctx.model?.id,
      });
      await persist(ctx);
      const dead = Array.isArray(params.dead) ? params.dead.join(", ") : params.dead;
      return {
        content: [{ type: "text", text: `${dead} superseded by ${params.by} (from pi:entry:${entryId})` }],
        details: { by: params.by, dead: params.dead, entryId },
      };
    },
  });

  pi.registerTool({
    name: "memory.query",
    label: "Recall SPARQL",
    description:
      "Run a SPARQL SELECT over the knowledge base (prefixes mem:, pi:, rdf:, rdfs:, ex:, xsd: declared; graphs: session graphs + pi:graph/changelog + pi:graph/meta; RDF-star << s p o >> matches provenance). Returns up to 25 rows as JSON.",
    parameters: Type.Object({
      sparql: Type.String({ description: "SELECT query" }),
    }),
    async execute(_toolCallId, params) {
      const rows: Record<string, string>[] = [];
      const b = await engine.queryBindings(params.sparql, { sources: [loadKb().store] });
      let n = 0;
      let truncated = false;
      for await (const row of b) {
        if (n++ >= 25) {
          truncated = true;
          break;
        }
        const r: Record<string, string> = {};
        for (const [k, v] of row) r[k.value] = v.value;
        rows.push(r);
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ rows, truncated }, null, 1) }],
        details: { rows: rows.length },
      };
    },
  });

  pi.on("session_before_compact", async (event, ctx) => {
    const { preparation } = event;
    const result = await kbCompaction(loadKb());
    ctx.ui.notify(
      `contextual compaction: ${result.facts.length} live facts, kbsha:${result.details.kbSha256}`,
      "info"
    );
    return {
      compaction: {
        summary: result.summary,
        firstKeptEntryId: preparation.firstKeptEntryId,
        tokensBefore: preparation.tokensBefore,
        details: { ...result.details, liveFacts: result.facts.length },
      },
    };
  });

  pi.on("agent_settled", async (_event, ctx) => {
    if (!EXTRACT_MODE) return; // off unless opted in
    try {
      await extractAtIdle(ctx);
    } catch (e: any) {
      ctx.ui.notify(`contextual extraction failed: ${String(e).slice(0, 140)}`, "warning");
    }
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    if (kb) await persist(ctx);
  });
}

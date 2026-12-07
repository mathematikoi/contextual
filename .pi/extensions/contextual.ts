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

async function persist(ctx: ExtensionContext) {
  const { sha256 } = await loadKb().save(MEM_DIR);
  ctx.ui.setStatus("contextual", `kbsha:${sha256}`);
}

export default function (pi: ExtensionAPI) {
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

  pi.on("session_shutdown", async (_event, ctx) => {
    if (kb) await persist(ctx);
  });
}

/**
 * contextual — RDF-star memory extension for the pi harness (PoC).
 * Thin mounting of the core library (../../dist/*) on pi's hooks:
 *   - tools: memory.assert / memory.query / memory.supersede (agent-authored writes)
 *   - session_before_compact: KB-grounded compaction summary + details
 *   - before_agent_start: rehydrate what-we-know once per session
 *   - commands: /why /memory /studio (overlay surfaces; they shell the
 *     dist CLI, so in-TUI views are byte-identical to the terminal ones)
 * Build the package first: npm run build (imports resolve to dist/).
 */
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { DynamicBorder, getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { Container, Markdown, matchesKey, Text } from "@earendil-works/pi-tui";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import { join } from "node:path";
import { MemStore } from "../../dist/store.js";
import { HARNESS } from "../../dist/vocab.js";
import { canonical, stale } from "../../dist/queries.js";
import { kbCompaction } from "../../dist/compaction.js";
import { runExtraction, type Candidate } from "../../dist/extract.js";
import { QueryEngine } from "@comunica/query-sparql";

const MEM_DIR = join(process.cwd(), HARNESS.memoryDir);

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
      .map((f) => `- ${f.s} ${f.p} ${f.o}  (${HARNESS.receiptPrefix}${f.entryIds.join(", ")})`)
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
        content: [{ type: "text", text: `asserted ${params.s} ${params.p} ${params.o} (from ${HARNESS.receiptPrefix}${entryId})` }],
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
        content: [{ type: "text", text: `${dead} superseded by ${params.by} (from ${HARNESS.receiptPrefix}${entryId})` }],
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


  // ---- slash-command surfaces (/why /memory /studio) ------------------------
  // All three shell out to the dist CLI and render its exact output in a
  // monospace overlay: one rendering path for terminal and TUI, zero drift.
  const cliPath = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));

  const runCtx = (args: string): Promise<string> =>
    new Promise((resolve, reject) => {
      execFile(
        process.execPath,
        [cliPath, ...args.split(/\s+/).filter(Boolean)],
        { cwd: process.cwd(), timeout: 20000, maxBuffer: 8 * 1024 * 1024 },
        (err, stdout, stderr) => {
          const out = (stdout || "").trim() || (stderr || "").trim();
          if (err && !out) reject(err);
          else resolve(out);
        },
      );
    });

  const showOverlay = async (
    title: string,
    text: string,
    ctx: ExtensionCommandContext,
    mono = true,
  ) => {
    const md = mono ? "```\n" + (text || "(empty)") + "\n```" : text || "(empty)";
    if (ctx.mode === "tui") {
      await ctx.ui.custom((_tui, theme, _kb, done) => {
        const container = new Container();
        const border = new DynamicBorder((s: string) => theme.fg("accent", s));
        container.addChild(border);
        container.addChild(new Text(theme.fg("accent", theme.bold(title)), 1, 0));
        container.addChild(new Markdown(md, 1, 1, getMarkdownTheme()));
        container.addChild(new Text(theme.fg("dim", "Enter or Esc to close"), 1, 0));
        container.addChild(border);
        return {
          render: (width: number) => container.render(width),
          invalidate: () => container.invalidate(),
          handleInput: (data: string) => {
            if (matchesKey(data, "enter") || matchesKey(data, "escape")) done(undefined);
          },
        };
      });
    } else if (ctx.hasUI) {
      ctx.ui.notify(md.slice(0, 3800), "info");
    } else {
      process.stdout.write(text + "\n");
    }
  };

  let subjectCache: string[] | null = null;
  const knownSubjects = async (): Promise<string[]> => {
    if (subjectCache) return subjectCache;
    try {
      const out = await runCtx("knowledge");
      subjectCache = [
        ...new Set(
          out
            .split("\n")
            .map((l) => l.trim().split(/\s+/)[0])
            .filter((s) => s && s.startsWith("ex:")),
        ),
      ];
    } catch {
      subjectCache = [];
    }
    return subjectCache;
  };

  const relTime = (iso?: string | null): string => {
    if (!iso) return "";
    const s = Math.max(0, Date.now() - Date.parse(iso)) / 1000;
    if (s < 60) return "just now";
    if (s < 3600) return `${(s / 60) | 0}m ago`;
    if (s < 86400) return `${(s / 3600) | 0}h ago`;
    if (s < 7 * 86400) return `${(s / 86400) | 0}d ago`;
    const d = new Date(iso);
    const y = d.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: y });
  };

  /** Group consecutive statements sharing one receipt under a single stanza:
   *  values first, receipt second, never letting the mechanics drown the story. */
  const renderWhyMd = (data: any): string => {
    const short = (m?: string | null) => (m ? m.split("/").pop()!.replace(/-\d.*$/, "") : "agent");
    const L: string[] = [];
    if (data.replacedBy?.length)
      L.push(
        `*superseded by \`${data.replacedBy.join("\`, \`")}\` — kept for audit, never rehydrated*`,
        "",
      );
    const stmts: any[] = data.statements ?? [];
    const live = stmts.filter((s) => s.status === "live");
    const stale = stmts.filter((s) => s.status !== "live");
    const isRef = (o?: string) => !!o && /^[a-z][a-z0-9-]*:/i.test(o);

    const section = (title: string, list: any[], mark: string) => {
      if (!list.length) return;
      L.push(`### ${title}`, "");
      let prev: string | null = null;
      for (const f of list) {
        const receipt = [
          f.model?.startsWith("extraction:") ? "extracted" : "agent",
          short(f.model),
          relTime(f.assertedAt),
          f.confidence && f.confidence !== "1" ? `conf ${f.confidence}` : "",
          `receipt ${f.entryIds.join(", ")}`,
        ]
          .filter(Boolean)
          .join(" · ");
        if (receipt !== prev) {
          if (prev !== null) L.push("");
          L.push(`↳ ${receipt}`);
          prev = receipt;
        }
        const obj = isRef(f.o) ? `\`${f.o}\`` : `**${f.o}**`;
        L.push(`· ${obj} — ${f.p}${mark}`);
      }
      L.push("");
    };

    if (live.length) section("now — what memory believes", live, "");
    if (stale.length) section("history — kept for audit", stale, " · *(retired)*");
    if (data.proposals?.length) {
      L.push("### extraction proposals", "");
      for (const r of data.proposals)
        L.push(
          `· ${r.disposition ?? "?"}${r.reason ? ` — ${r.reason}` : ""} · conf ${r.confidence ?? "?"}${r.run ? ` · run ${r.run}` : ""}`,
        );
      L.push("");
    }
    if (!stmts.length && !data.proposals?.length)
      L.push(`*nothing recorded under \`${data.subject}\`*`, "");
    L.push(
      "---",
      `*receipt ids are the session turns that produced each statement — raw ledger: \`ctx why ${data.subject}\` · one-fact provenance: \`ctx audit <s> <p> <o>\`*`,
    );
    return L.join("\n");
  };

  pi.registerCommand("why", {
    description: "Receipts for a memory subject — ctx why, without leaving pi",
    getArgumentCompletions: async (prefix: string) => {
      const items = (await knownSubjects()).filter((s) => s.startsWith(prefix));
      return items.length ? items.map((v) => ({ value: v, label: v })) : null;
    },
    handler: async (args, ctx) => {
      const raw = args.trim();
      if (!raw) {
        const subs = await knownSubjects();
        if (!subs.length) {
          if (ctx.hasUI) ctx.ui.notify("memory is empty — nothing to ask about yet", "warning");
          return;
        }
        const menu = [
          "### pick a subject",
          "",
          ...subs.slice(0, 10).map((s) => `- \`${s}\``),
          "",
          "*Tab-completion knows the rest; /why <subject> tells its story. The raw ledger stays in the terminal: `ctx why <subject>`.*",
        ].join("\n");
        await showOverlay("why — pick a subject", menu, ctx, false);
        return;
      }
      const subject = raw.includes(":") ? raw : "ex:" + raw;
      const out = await runCtx(`why ${subject} --json`);
      let md: string;
      try {
        md = renderWhyMd(JSON.parse(out));
      } catch {
        md = "```\n" + out + "\n```"; // structured mode failed: show raw, never lie
      }
      await showOverlay(`why ${subject} — the receipts, told plainly`, md, ctx, false);
    },
  });

  pi.registerCommand("memory", {
    description: "What the memory holds (--as-of <iso> time-travels)",
    handler: async (args, ctx) => {
      const out = await runCtx(`knowledge ${args.trim()}`.trim());
      await showOverlay("Memory — what we know", out, ctx);
    },
  });

  pi.registerCommand("studio", {
    description: "Open the contextual graph editor (spawns ctx studio)",
    handler: async (args, ctx) => {
      const port = /^\s*(\d+)\s*$/.test(args) ? args.trim() : "4567";
      const url = `http://localhost:${port}`;
      const up = async () => {
        try {
          const res = await fetch(`${url}/`, { signal: AbortSignal.timeout(1500) });
          return res.status < 500;
        } catch {
          return false;
        }
      };
      if (!(await up())) {
        const child = execFile(
          process.execPath,
          [cliPath, "studio", "--port", port],
          { cwd: process.cwd(), detached: true, stdio: "ignore" },
          () => {},
        );
        child.unref();
        await new Promise((r) => setTimeout(r, 1200));
      }
      const ok = await up();
      if (ctx.hasUI)
        ctx.ui.notify(
          ok
            ? `Studio running at ${url} (stop with: pkill -f "cli.js studio")`
            : `Studio failed to start on port ${port}`,
          ok ? "info" : "error",
        );
      else process.stdout.write(ok ? `Studio running at ${url}\n` : `Studio failed on port ${port}\n`);
    },
  });
}

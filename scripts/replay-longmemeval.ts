/**
 * LongMemEval replay — v2 extraction dogfood on public benchmark data.
 *
 * Each record: question + haystack_sessions (multi-session chat history).
 * Replay per record:
 *   1. window the history, mine each window with the same extraction prompt
 *      the extension uses (provenance = synthetic entry ids per turn)
 *   2. triage candidates chronologically through the production gates
 *   3. answer the question from canonical memory alone vs from the raw
 *      transcript; judge both answers against the gold
 *
 * Run: npx tsx scripts/replay-longmemeval.ts [--records N] [--types N-per-type]
 * Model: the session model served by pi's configured provider (hetzner GLM-5.3),
 * API key via `pi auth print-api-key`. Artifacts land in bench/replay-*.json.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { runExtraction, type Candidate } from "../src/extract.js";
import { canonical, stale } from "../src/queries.js";
import { MemStore } from "../src/store.js";

const API = "https://inference.hetzner.com/v1/chat/completions";
const MODEL = "zai-org/GLM-5.3";
const KEY = execSync("pi auth print-api-key --provider hetzner").toString().trim();

const args = process.argv.slice(2);
const numByType = Number(args[args.indexOf("--types") + 1] ?? 1);
const MAX_RECORDS = Number(args[args.indexOf("--records") + 1] ?? 6);
const wi = args.indexOf("--max-windows");
const eIdx = args.indexOf("--effort");
const EFFORT = eIdx >= 0 ? args[eIdx + 1] : "low";
const USE_SCHEMA = args.includes("--schema");
const MIV = args.includes("--memory-in-view"); // ledger-in-view extraction: the consolidation pass
const HYBRID = args.includes("--hybrid"); // hybrid answering: ledger (current+history) + entity-expanded retrieval
const tagIdx = args.indexOf("--tag");
const TAG = tagIdx >= 0 ? args[tagIdx + 1] : `${EFFORT}${USE_SCHEMA ? "-schema" : ""}${MIV ? "-miv" : ""}${HYBRID ? "-hybrid" : ""}`;
console.log(`extraction effort: ${EFFORT}${USE_SCHEMA ? " + json_schema" : ""}${MIV ? " + ledger-in-view (consolidation)" : ""} (answering/judging stay at low)`);
const MAX_WINDOWS = wi >= 0 ? Number(args[wi + 1]) || 999999 : 999999; // NaN-proof

async function llm(prompt: string, maxTokens = 16384, effort = "low", schemaName?: string): Promise<string> {
  let budget = maxTokens;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const r = await fetch(API, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${KEY}` },
        body: JSON.stringify({
          model: MODEL,
          max_tokens: budget,
          // GLM-5.3 burns minutes thinking per window without this;
          // low effort = seconds, negligible reasoning. The budget-doubling
          // fallback below covers the rare thinking-heavy stragglers.
          reasoning_effort: effort,
          ...(schemaName ? { response_format: { type: "json_schema", json_schema: { name: schemaName, strict: true, schema: EXTRACTION_JSON_SCHEMA } } } : {}),
          messages: [{ role: "user", content: prompt }],
        }),
      });
      if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 160)}`);
      const j: any = await r.json();
      const choice = j.choices?.[0];
      const text = choice?.message?.content;
      if (!text || !String(text).trim()) {
        // reasoning models can burn the whole budget thinking before answering
        const finish = choice?.finish_reason;
        if ((finish === "length" || !text) && attempt < 3) {
          budget = Math.min(budget * 2, 65_536);
          console.error(`  llm: empty content (finish=${finish}), doubling budget to ${budget}`);
          continue;
        }
        throw new Error(`empty content (finish=${finish})`);
      }
      return text;
    } catch (e) {
      console.error(`  llm retry ${attempt}: ${String(e).slice(0, 140)}`);
      await new Promise((res) => setTimeout(res, 4000 * (attempt + 1)));
    }
  }
  throw new Error("llm failed after retries");
}

const EXTRACTION_PROMPT = `Extract durable, project-relevant statements from the transcript below. Output JSON ONLY, an array with one object per statement:
{"s": "ex:<kebab-slug>", "p": "a" | "mem:label" | "mem:relatesTo" | "mem:decides", "o": "...", "fromEntryId": "<entry id, exactly as inside the [id:....] prefix>", "confidence": <number 0..1>, "rationale": "<short>"}
Rules:
- predicate "a" takes o from: mem:Decision, mem:Constraint, mem:Task
- objects are prefixed names, or quoted strings for labels: "quoted label text"
- confidence below 0.7 is discarded by the gate; use it as your uncertainty knife
- prefer durable facts about the user and their life/work: decisions made, constraints agreed, stable preferences, task states, relationships between things and people
- do NOT extract transient chatter, riddle games, small talk, tool noise
- if nothing is durable, output []`;

/** The extractor's machine contract: malformed candidates become structurally
 *  impossible at the interface instead of cleaned up at triage. The shape
 *  gate remains as defense-in-depth (o-vs-predicate coherence, semantics). */
const EXTRACTION_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    candidates: {
      type: "array",
      items: {
        type: "object",
        properties: {
          s: { type: "string", pattern: "^(ex:[a-z0-9-]+|mem:[a-z0-9-]+)$" },
          p: { type: "string", enum: ["a", "mem:label", "mem:relatesTo", "mem:decides"] },
          o: { type: "string" },
          fromEntryId: { type: "string", pattern: "^lme[0-9a-f]{8}$" },
          confidence: { type: "number", minimum: 0, maximum: 1 },
          rationale: { type: "string", maxLength: 120 },
        },
        required: ["s", "p", "o", "fromEntryId", "confidence", "rationale"],
        additionalProperties: false,
      },
    },
  },
  required: ["candidates"],
  additionalProperties: false,
} as const;

interface Turn {
  role: string;
  content: string;
}
interface Record {
  question_id: string;
  question_type: string;
  question: string;
  answer: string | string[];
  question_date: string;
  haystack_sessions: Turn[][];
  answer_session_ids: string[];
}

const data: Record[] = JSON.parse(readFileSync("bench/data/longmemeval_s.json", "utf8"));
console.log(`loaded ${data.length} records; selecting up to ${numByType} per type, max ${MAX_RECORDS}`);

// deterministic type-balanced selection
const onlyIdx = args.indexOf("--only");
const onlyTypes = onlyIdx >= 0 ? new Set(args[onlyIdx + 1].split(",")) : null;
// resume: merge into existing artifact rather than clobber it
const results: RunResult[] = (() => {
  try {
    return JSON.parse(readFileSync(`bench/replay-results-${TAG}.json`, "utf8"));
  } catch {
    return [];
  }
})();
const doneIds = new Set(results.map((r) => r.question_id));
const chosen: Record[] = [];
const seen = new Map<string, number>();
for (const r of data) {
  if (doneIds.has(r.question_id)) continue;
  if (onlyTypes && !onlyTypes.has(r.question_type)) continue;
  const have = seen.get(r.question_type) ?? 0;
  if (have < numByType) {
    seen.set(r.question_type, have + 1);
    chosen.push(r);
    if (chosen.length >= MAX_RECORDS) break;
  }
}
console.log("types in run:", chosen.map((r) => r.question_type).join(", "));

const turnId = (t: Turn, i: number) => `lme${createHash("sha256").update(`${i}|${t.role}|${t.content}`).digest("hex").slice(0, 8)}`;

function windowSessions(sessions: Turn[][], maxChars: number): { id: string; text: string }[][] {
  const windows: { id: string; text: string }[][] = [];
  let current: { id: string; text: string }[] = [];
  let size = 0;
  let n = 0;
  for (const sess of sessions) {
    for (const t of sess) {
      const line = { id: turnId(t, n++), text: `[id:${turnId(t, n - 1)}] ${t.role}: ${t.content}` };
      current.push(line);
      size += line.text.length;
      if (size > 20_000) {
        windows.push(current);
        current = [];
        size = 0;
      }
    }
  }
  if (current.length) windows.push(current);
  return windows;
}

const goldOf = (r: Record): string => (Array.isArray(r.answer) ? r.answer.join(" / ") : String(r.answer));

function renderFacts(facts: Awaited<ReturnType<typeof canonical>>): string {
  return facts.map((f) => `- ${f.s} ${f.p} ${f.o} (conf ${f.confidence ?? "?"})`).join("\n");
}

async function judge(gold: string, candidateAnswer: string): Promise<{ verdict: string; why: string }> {
  const out = await llm(
    `Gold answer: ${JSON.stringify(gold)}\nCandidate answer: ${JSON.stringify(candidateAnswer)}\n` +
      `Does the candidate answer convey the same fact(s) as the gold? Reply JSON ONLY: {"verdict": "hit" | "partial" | "miss", "why": "<max 15 words>"}`,
    16384,
    "high"
  );
  const m = out.match(/\{[\s\S]*\}/);
  if (!m) return { verdict: "unjudgeable", why: out.slice(0, 60) };
  try {
    const j = JSON.parse(m[0]);
    return { verdict: j.verdict ?? "unjudgeable", why: j.why ?? "" };
  } catch {
    return { verdict: "unjudgeable", why: m[0].slice(0, 60) };
  }
}

const STOP = new Set(["the", "and", "for", "was", "what", "did", "does", "you", "your", "how", "when", "where", "which", "with", "have", "has", "had", "that", "this", "from", "about", "their", "then", "are", "not", "can", "could", "would", "should", "who", "why", "will", "been", "were", "his", "her", "its"]);

/** Query expansion: question terms + ledger entities linked to them (the
 *  structural advantage — relations widen the retrieval net). */
function expandQueryTerms(question: string, facts: { s: string; p: string; o: string }[]): Set<string> {
  const terms = new Set<string>();
  const addWords = (text: string) => {
    for (const w of text.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/)) {
      if (w.length > 2 && !STOP.has(w)) terms.add(w);
    }
  };
  addWords(question);
  for (const f of facts) {
    const line = `${f.s} ${f.p} ${f.o}`.toLowerCase();
    if ([...terms].some((t) => line.includes(t))) {
      addWords(`${f.s.replace(/^(ex|mem):/, "").replace(/-/g, " ")} ${String(f.o).replace(/^"|"$/g, "")}`);
    }
  }
  return terms;
}

function retrieveSessions(rec: Record, terms: Set<string>, budgetChars: number): string {
  const scored = rec.haystack_sessions.map((sess, i) => {
    const lower = sess.map((t) => t.content).join(" ").toLowerCase();
    let score = 0;
    for (const t of terms) score += lower.split(t).length - 1;
    return { i, score };
  });
  scored.sort((a, b) => b.score - a.score);
  const picked: number[] = [];
  let chars = 0;
  for (const s of scored) {
    if (s.score === 0) continue;
    picked.push(s.i);
    chars += rec.haystack_sessions[s.i].map((t: Turn) => t.content).join(" ").length;
    if (chars > budgetChars) break;
  }
  return picked.map((i) => {
    const text = rec.haystack_sessions[i].map((t) => `${t.role}: ${t.content}`).join("\n");
    return `# session ${i}\n${text}`;
  }).join("\n\n");
}

interface RunResult {
  question_id: string;
  question_type: string;
  question: string;
  gold: string[];
  extraction: { windows: number; candidates: number; promoted: number; valueUpdated: number; duplicate: number; rejected: number; reasons: Record<string, number>; canonicalFacts: number };
  memoryAnswer?: string;
  memoryVerdict?: string;
  hybridAnswer?: string;
  hybridVerdict?: string;
  transcriptAnswer?: string;
  transcriptVerdict?: string;
}

mkdirSync("bench", { recursive: true });

for (const [ri, rec] of chosen.entries()) {
  console.log(`\n=== [${ri + 1}/${chosen.length}] ${rec.question_id} (${rec.question_type}) ===`);
  console.log(`Q: ${rec.question} | gold: ${goldOf(rec).slice(0, 120)}`);

  const kb = new MemStore(); // isolated per record — this conversation IS the whole world
  const windows = windowSessions(rec.haystack_sessions, 20_000).slice(0, MAX_WINDOWS);
  const entryIds = new Set<string>();
  for (const w of windows) for (const line of w) entryIds.add(line.id);
  console.log(`windows: ${windows.length} (turns: ${entryIds.size})`);

  const reasons: Record<string, number> = {};
  let candidates = 0, promoted = 0, updated = 0, dup = 0, rejected = 0;
  for (const [wi, w] of windows.entries()) {
    const transcript = w.map((l) => l.text).join("\n");
    let ledgerView = "";
    if (MIV) {
      const known = await canonical(kb);
      ledgerView = known.length
        ? `\n<current-memory>\n${renderFacts(known)}\n</current-memory>\nCross-session rules:\n- link entities in this transcript to existing ex: entities from CURRENT MEMORY using mem:relatesTo (people, places, items that recur across sessions)\n- do not re-extract facts already in CURRENT MEMORY (duplicates are discarded anyway)\n- if a new fact updates/contradicts CURRENT MEMORY (a value that changed), extract the NEW value — the gate ties it to the old one\n`
        : "\n(current memory is empty — extract fresh)\n";
    }
    const raw = await llm(`${EXTRACTION_PROMPT}${ledgerView}\n\n<transcript>\n${transcript}\n</transcript>`, 16384, EFFORT, USE_SCHEMA ? "extraction" : undefined);
    const m = raw.match(/\[[\s\S]*\]/);
    let cands: Candidate[] = [];
    try {
      cands = m ? JSON.parse(m[0]) : [];
    } catch {
      console.log(`  window ${wi}: parse fail (${raw.length} chars), skipped`);
    }
    candidates += cands.length;
    const report = await runExtraction(kb, {
      session: rec.question_id,
      entryIds,
      candidates: cands,
      extractorName: `replay:${MODEL}`,
    });
    promoted += report.promoted;
    updated += report.valueUpdated;
    dup += report.duplicate;
    rejected += report.rejected;
    for (const o of report.outcomes) {
      if (o.disposition === "rejected" && o.reason) {
        reasons[o.reason] = (reasons[o.reason] ?? 0) + 1;
      }
    }
    if (wi % 3 === 0 || wi === windows.length - 1) console.log(`  window ${wi + 1}/${windows.length}: +${report.promoted} promoted, ${report.rejected} rejected`);
  }

  const facts = await canonical(kb);
  console.log(`canonical facts: ${facts.length}`);
  const factLines = renderFacts(facts);
  const memoryCtxIsland = facts.length ? factLines : "(memory contains nothing applicable)";
  const memoryAnswer = await llm(
    `You are answering from MEMORY ONLY — a compact knowledge base distilled from a prior conversation. From these statements:\n<memory>\n${memoryCtxIsland}\n</memory>\nQuestion: ${rec.question}\nAnswer in one short sentence grounded in the memory. If the memory does not contain the answer, reply exactly: I don't have that in memory.`,
    16384,
    "high"
  );
  const mv = await judge(goldOf(rec), memoryAnswer);

  const transcriptText = rec.haystack_sessions
    .map((s, si) => s.map((t, ti) => `[id:${turnId(t, si * 1000 + ti)}] ${t.role}: ${t.content}`).join("\n"))
    .join("\n");
  // hybrid arm — the supremacy claim: ledger (current + superseded history +
  // receipts) + entity-expanded retrieval over raw sessions, one query surface
  let hybridAnswer = "";
  let hv: { verdict: string; why: string } | undefined;
  if (HYBRID) {
    const deadFacts = await stale(kb);
    const terms = expandQueryTerms(rec.question, facts as never as { s: string; p: string; o: string }[]);
    const retrieved = retrieveSessions(rec, terms, 60_000);
    hybridAnswer = await llm(
      `Answer the question from the sources below.
CRITICAL: the SESSIONS are the ground truth of what happened. The ledger is structured guidance — use it to resolve which version of a fact is CURRENT (ledger-current beats ledger-history), and NEVER conclude something does not exist merely because the ledger lacks it.
<ledger-current> structured memory (current truth, receipts attached):
${facts.length ? renderFacts(facts) : "(nothing applicable)"}
</ledger-current>
<ledger-history> superseded/retired statements — true only as of their time; a current fact beats these:
${deadFacts.length ? deadFacts.map((f: any) => `- ${f.s} ${f.p} ${f.o} (superseded/retired)`).join("\n") : "(none)"}
</ledger-history>
<retrieved-sessions> raw transcript slices selected for this question — read carefully; the answer is often here:
${retrieved || "(no sessions matched the question terms)"}
</retrieved-sessions>
Question: ${rec.question}
Answer in one short sentence. Prefer the ledger's current-vs-history resolution when present; otherwise answer from the sessions.`,
      16384,
      "high"
    );
    hv = await judge(goldOf(rec), hybridAnswer);
    console.log(`hybrid:    [${hv.verdict}] ${hybridAnswer.slice(0, 100)}`);
  }

  const transcriptAnswer = MAX_WINDOWS < 999999 ? "(skipped in capped dry-run)" : await llm(
    `Answer the question from the transcript below, in one short sentence.\nQuestion: ${rec.question}\n\n<transcript>\n${transcriptText.slice(-900_000)}\n</transcript>`,
    16384,
    "high"
  );
  const tv = await judge(goldOf(rec), transcriptAnswer);

  console.log(`memory:    [${mv.verdict}] ${memoryAnswer.slice(0, 100)}`);
  console.log(`transcript:[${tv.verdict}] ${transcriptAnswer.slice(0, 100)}`);

  results.push({
    question_id: rec.question_id,
    question_type: rec.question_type,
    question: rec.question,
    gold: rec.answer, // raw; see results.json for memory/transcript verdicts
    extraction: {
      windows: windows.length,
      candidates,
      promoted,
      valueUpdated: updated,
      duplicate: dup,
      rejected,
      reasons,
      canonicalFacts: facts.length,
    },
    memoryAnswer,
    memoryVerdict: mv.verdict,
    hybridAnswer,
    hybridVerdict: hv?.verdict,
    transcriptAnswer,
    transcriptVerdict: tv.verdict,
  });
  writeFileSync(`bench/replay-results-${TAG}.json`, JSON.stringify(results, null, 2));
    try {
      mkdirSync("bench/replay-kbs", { recursive: true });
      await kb.save(`bench/replay-kbs/${TAG}-${rec.question_id}`);
    } catch {}
}

// summary
const byType: Record<string, { n: number; mem: Record<string, number>; tr: Record<string, number> }> = {};
for (const r of results) {
  byType[r.question_type] ??= { n: 0, mem: {}, tr: {} };
  byType[r.question_type].n++;
  byType[r.question_type].mem[r.memoryVerdict ?? "?"] = (byType[r.question_type].mem[r.memoryVerdict ?? "?"] ?? 0) + 1;
  byType[r.question_type].tr[r.transcriptVerdict ?? "?"] = (byType[r.question_type].tr[r.transcriptVerdict ?? "?"] ?? 0) + 1;
}
console.log("\n==== summary ====");
console.log("type | n | memory verdicts | transcript verdicts");
for (const [t, s] of Object.entries(byType)) {
  console.log(`${t} | ${s.n} | ${JSON.stringify(s.mem)} | ${JSON.stringify(s.tr)}`);
}
const agg = results.reduce(
  (a, r) => {
    a.candidates += r.extraction.candidates;
    a.promoted += r.extraction.promoted;
    a.rejected += r.extraction.rejected;
    a.facts += r.extraction.canonicalFacts;
    if (["hit", "partial"].includes(r.memoryVerdict ?? "")) a.memOK++;
    if (["hit", "partial"].includes(r.hybridVerdict ?? "")) a.hybOK = (a.hybOK ?? 0) + 1;
    if (["hit", "partial"].includes(r.transcriptVerdict ?? "")) a.trOK++;
    a.n++;
    return a;
  },
  { candidates: 0, promoted: 0, rejected: 0, facts: 0, memOK: 0, hybOK: 0, trOK: 0, n: 0 }
);
console.log(`\naggregates: questions=${agg.n} | ledger-only=${agg.memOK} | HYBRID=${agg.hybOK} | transcript=${agg.trOK}`);
console.log(`extraction: ${agg.candidates} candidates -> ${agg.promoted} promoted, ${agg.rejected} rejected, ${agg.facts} canonical facts total`);
console.log(`artifact: bench/replay-results-${TAG}.json`);

/**
 * benchmark: correctness, latency, footprint — mechanical, seeded, reproducible.
 *
 * Generates multi-session scenarios (typed statements, scripted reversals,
 * relations, injected contradictions and dangling provenance), replays them
 * through the real library, and measures the claims the spec makes.
 *
 * Run: npm run bench   (artifacts land in bench/)
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import os from "node:os";
import path from "node:path";
import { kbCompaction } from "../src/compaction.js";
import { SCALES, generate } from "../src/scenario.js";
import { canonical, contextAbout, provenanceOf, shrink, stale } from "../src/queries.js";
import { MemStore } from "../src/store.js";
import { danglingProvenance, disjointViolation, supersedeCycle, staleLeak } from "../src/validate.js";

// ---------- harness ----------
const norm = (t: string): string => shrink(t.replace(/^https:\/\/contextual\.project\/ns\/ex#/, "ex:"));

async function runScale(scale: Scale) {
  const log = (m: string, ms?: number) =>
    console.error(`  [${scale.name}] ${m}${ms !== undefined ? ` ${Math.round(ms * 10) / 10}ms` : ""}`);
  const sc = generate(scale);
  log(`scenario: ${sc.ops.length} ops (${sc.required.length} required facts)`);
  const kb = new MemStore();

  // replay with per-op latency
  let asserts = 0, supersedes = 0;
  let tAssertUs = 0, tSupersedeUs = 0;
  const t0all = performance.now();
  for (const op of sc.ops) {
    if (op.kind === "assert") {
      const t = performance.now();
      kb.assert({
        session: op.session,
        entryId: op.entryId,
        s: op.s!,
        p: op.p!,
        o: op.o!,
        model: "bench",
        confidence: 0.9,
      });
      tAssertUs += performance.now() - t;
      asserts++;
    } else {
      const t = performance.now();
      kb.supersede({
        session: op.session,
        entryId: op.entryId,
        by: op.by!,
        dead: op.dead!,
        rationale: op.rationale,
        model: "bench",
      });
      tSupersedeUs += performance.now() - t;
      supersedes++;
    }
  }
  const replayMs = performance.now() - t0all;
  log("replay done", replayMs);

  // queries (warmup once, then timed)
  let t = performance.now();
  let live = await canonical(kb);
  const canonicalWarm = performance.now() - t;
  log("canonical warm", canonicalWarm);
  t = performance.now();
  live = await canonical(kb);
  const canonicalMs = performance.now() - t;
  log("canonical timed", canonicalMs);

  t = performance.now();
  const retired = await stale(kb);
  const staleMs = performance.now() - t;
  log("stale", staleMs);

  const seeds = live.slice(0, 5).map((f) => f.s);
  t = performance.now();
  const about = await contextAbout(kb, seeds);
  const contextAboutMs = performance.now() - t;
  log("contextAbout", contextAboutMs);

  t = performance.now();
  await provenanceOf(kb, { s: live[0].s, p: live[0].p, o: live[0].o });
  const provenanceMs = performance.now() - t;
  log("provenanceOf", provenanceMs);

  t = performance.now();
  const compaction = await kbCompaction(kb);
  const compactionMs = performance.now() - t;
  log("compaction", compactionMs);

  // serialize + sha + reload
  t = performance.now();
  const { text, sha256 } = await kb.serialize();
  const serializeMs = performance.now() - t;
  log("serialize", serializeMs);
  const file = path.join(os.tmpdir(), `ctx-bench-${scale.name.replace("/", "-")}.nq`);
  writeFileSync(file, text);
  t = performance.now();
  const reloaded = MemStore.load(file);
  const loadMs = performance.now() - t;
  log("reload", loadMs);
  const { text: text2, sha256: sha2 } = await reloaded.serialize();
  rmSync(file);
  log("reload+reserialize done");
  // steady-state claim: round-trip preserves CONTENT (sorted lines hash equal);
  // line order may differ between in-memory import order and file parse order.
  const kbShaStable = sha256 === sha2 &&
    [...text.trim().split("\n")].sort().join("\n") === [...text2.trim().split("\n")].sort().join("\n");

  // audit checks
  const dangling = danglingProvenance(kb, sc.realEntryIds);
  const disjoint = disjointViolation(kb);
  const cycle = supersedeCycle(kb);
  t = performance.now();
  const leak = staleLeak(live, retired);
  const leakMs = performance.now() - t;

  // correctness:  required ⊆ live
  const liveKeys = new Set(live.map((f) => `${norm(f.s)}|${f.p}|${f.o}`));
  const missing = sc.required.filter(([s, p, o]) => !liveKeys.has(`${norm(s)}|${p}|${o}`));
  const staleKeys = new Set(retired.map((f) => `${norm(f.s)}|${f.p}|${f.o}`));
  const resolvable = sc.required.filter(
    ([s, p, o]) =>
      liveKeys.has(`${norm(s)}|${p}|${o}`) &&
      (live.find((f) => `${norm(f.s)}|${f.p}|${f.o}` === `${norm(s)}|${p}|${o}`)!.entryIds.every((e) => sc.realEntryIds.has(e)))
  ).length;

  // footprint
  const kbContextBytes = Buffer.byteLength(compaction.summary);
  const flatJsonBytes = Buffer.byteLength(
    JSON.stringify(live.map((f) => ({ s: f.s, p: f.p, o: f.o })))
  );
  const storeBytes = Buffer.byteLength(text);
  const tok = (b: number) => Math.round(b / 4);

  return {
    scale: scale.name,
    entities: sc.entities,
    ops: { asserts, supersedes, total: sc.ops.length },
    store: {
      quads: kb.store.size,
      nqBytes: storeBytes,
      serializeMs: Math.round(serializeMs),
      loadMs: Math.round(loadMs),
      kbShaStable,
      kbSha256: sha256,
    },
    correctness: {
      required: sc.required.length,
      completeness: +(1 - missing.length / sc.required.length).toFixed(4),
      missingSample: missing.slice(0, 3),
      stalenessLeaks: leak.ok ? 0 : leak.findings.length,
      provenanceResolvable: resolvable,
      provenanceRatio: +(resolvable / sc.required.length).toFixed(4),
      contradictionsDetected: disjoint.findings.length,
      contradictionsInjected: sc.contradictions,
      danglesDetected: dangling.findings.length,
      danglesInjected: sc.dangles,
      cycleOk: cycle.ok,
    },
    latency: {
      assertUs: Math.round((tAssertUs / asserts) * 1000) / 1000,
      supersedeUs: Math.round((tSupersedeUs / supersedes) * 1000) / 1000,
      canonicalMs: Math.round(canonicalMs),
      canonicalWarmMs: Math.round(canonicalWarm),
      staleMs: Math.round(staleMs),
      contextAboutMs: Math.round(contextAboutMs),
      contextAboutFacts: about.length,
      provenanceMs: Math.round(provenanceMs * 1000) / 1000,
      compactionMs: Math.round(compactionMs),
      leakMs: Math.round(leakMs),
      replayMs: Math.round(replayMs),
    },
    footprint: {
      kbContextTokens: tok(kbContextBytes),
      flatJsonControlTokens: tok(flatJsonBytes),
      wholeStoreTokens: tok(storeBytes),
    },
  };
}

mkdirSync("bench", { recursive: true });
console.log(
  ["scale", "quads", "complete", "stale-leak", "prov", "contrad/dang", "assert µs", "canonical ms", "compaction ms", "ctx tok", "flat tok", "sha-stable"].join(" | ")
);
const results = [];
const only = process.argv[2];
for (const scale of only ? SCALES.filter((s) => s.name === only) : SCALES) {
  const r = await runScale(scale);
  results.push(r);
  console.log(
    [
      r.scale,
      r.store.quads,
      r.correctness.completeness,
      r.correctness.stalenessLeaks,
      r.correctness.provenanceRatio,
      `${r.correctness.contradictionsDetected}/${r.correctness.contradictionsInjected} ${r.correctness.danglesDetected}/${r.correctness.danglesInjected}`,
      r.latency.assertUs,
      r.latency.canonicalMs,
      r.latency.compactionMs,
      r.footprint.kbContextTokens,
      r.footprint.flatJsonControlTokens,
      r.store.kbShaStable,
    ].join(" | ")
  );
  if (r.correctness.missingSample.length) console.log("   missing sample:", r.correctness.missingSample);
}
const file = path.join("bench", `results-${new Date().toISOString().slice(0, 10)}.json`);
writeFileSync(file, JSON.stringify(results, null, 2));
console.log("artifacts:", file, "| node", process.version.replace("v", ""), "| quads per fact ratio noted in README");

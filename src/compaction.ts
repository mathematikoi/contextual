/**
 * KB-grounded compaction: what pi's session_before_compact would return.
 *
 * Targeted: when a kept tail exists, the context is the canonical facts
 * about entities mentioned there. Retain-none: the context is the full
 * canonical set — exactly complete, provably stale-free.
 */
import { canonical, stale, contextAbout, shrink, type Provenance } from "./queries.js";
import type { MemStore } from "./store.js";
import { HARNESS, MEM } from "./vocab.js";

export interface CompactionResult {
  summary: string;
  facts: Provenance[];
  details: {
    source: "contextual-kb";
    query: "canonical" | "contextAbout";
    kbSha256: string;
    revisions: number;
    generatedAt: string;
  };
}

const kindOf = (f: Provenance): string => shrink(f.o).replace("mem:", "").replace("ex:", "");

function render(f: Provenance): string {
  const slug = shrink(f.s).replace(/^(mem|ex):/, "");
  const obj = f.o.startsWith('"') ? f.o : shrink(f.o).replace(/^(mem|ex):/, "");
  const prov = ` (${HARNESS.receiptPrefix}${f.entryIds.join(", ")})`;
  return `- ${slug} ${shrink(f.p).replace(/^(mem|pi|rdf):/, "")} ${obj}${prov}`;
}

/** Render the KB-grounded summary: live knowledge, then retired knowledge with why. */
export async function kbCompaction(kb: MemStore, opts?: { keptText?: string }): Promise<CompactionResult> {
  const keptText = opts?.keptText?.trim();
  const asOf = new Date().toISOString();
  const facts = keptText
    ? await contextAbout(kb, seedsFromText(kb, keptText))
    : await canonical(kb, { asOf });
  const retired = await stale(kb);

  const live = ["Decisions", "Constraints", "Tasks", "Other"]
    .map((section) => {
      const inSection = facts.filter((f) =>
        section === "Other"
          ? !["Decision", "Constraint", "Task"].some((k) => shrink(f.o) === `mem:${k}`)
          : shrink(f.o) === `mem:${section.slice(0, -1)}`
      );
      if (inSection.length === 0) return null;
      return `${section.toLowerCase()}:
${inSection.map(render).join("\n")}`;
    })
    .filter(Boolean)
    .join("\n\n");

  const retiredBlock = retired.length
    ? `\n\nretired (superseded; never rehydrated):
${retired
  .filter((f) => shrink(f.p).replace(/^(mem|rdf):/, "") === "type" || f.p === "rdf:type")
  .map((f) => {
    const r = f.rationale ? ` — ${f.rationale}` : "";
    return `- ${shrink(f.s).replace(/^(mem|ex):/, "")} (${shrink(f.o).replace("mem:", "")})${r}`;
  })
  .join("\n")}`
    : "";

  const { sha256 } = await kb.serialize();
  const liveBlock = live || "nothing live: every recorded fact is superseded";
  return {
    summary: `<memory>
${liveBlock}${retiredBlock}
</memory>`,
    facts,
    details: {
      source: "contextual-kb",
      query: keptText ? "contextAbout" : "canonical",
      kbSha256: sha256,
      revisions: kb.revisions,
      generatedAt: new Date().toISOString(),
    },
  };
}

/** Entity slugs mentioned in the kept tail (seed extraction for targeted context). */
export function seedsFromText(kb: MemStore, text: string): string[] {
  const slugs = new Set<string>();
  for (const q of kb.store.match(null, null, null, null)) {
    for (const iri of [q.subject.value, q.object.value]) {
      const slug = iri.split("#").pop() ?? "";
      if (slug && iri.includes("#") && iri.startsWith("https://contextual.project/ns/ex#")) {
        slugs.add(slug);
      }
    }
  }
  const lower = text.toLowerCase();
  return [...slugs].filter((slug) => lower.includes(slug.toLowerCase())).map((slug) => `https://contextual.project/ns/ex#${slug}`);
}

export { MEM };

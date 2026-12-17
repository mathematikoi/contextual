/**
 * The studio: a local web UI over the memory store.
 *
 * Read path    canonical() + stale() (the same queries rehydration uses)
 * Write path   MemStore.assert / supersede / retire — provenance-stamped,
 *              append-only, tombstones never delete. Visual edits are just
 *              agent-authored writes with model "ctx-studio".
 *
 * Powered by node:http only — no framework, no build for the client.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { canonical, HEAD, shrink, stale } from "./queries.js";
import { MemStore } from "./store.js";
import type { Provenance } from "./queries.js";

const STUDIO_SESSION = "studio";
const MODEL = "ctx-studio";

export interface FactEdge {
  id: string;
  s: string;
  p: string;
  o: string;
  status: "live" | "superseded" | "retired";
  entryIds: string[];
  assertedAt?: string;
  confidence?: string;
  model?: string;
  rationale?: string;
}

export class Studio {
  kb: MemStore;
  dir: string;

  constructor(kb: MemStore, dir: string) {
    this.kb = kb;
    this.dir = dir;
  }

  static load(dir: string): Studio {
    const kb = (() => {
      try {
        return MemStore.load(path.join(dir, "memory.nq"));
      } catch {
        return new MemStore();
      }
    })();
    return new Studio(kb, dir);
  }

  async graph(): Promise<{ facts: FactEdge[]; kbSha256: string }> {
    const [live, dead] = await Promise.all([canonical(this.kb), stale(this.kb)]);
    const liveKeys = new Set(live.map((f) => `${f.s}|${f.p}|${f.o}`));
    const toEdge = (f: Provenance, status: FactEdge["status"]): FactEdge => ({
      id: `${f.s}|${f.p}|${f.o}`,
      s: f.s,
      p: f.p,
      o: f.o,
      status,
      entryIds: f.entryIds,
      assertedAt: f.assertedAt,
      confidence: f.confidence,
      model: f.model,
      rationale: f.rationale,
    });
    const facts = [
      ...live.map((f) => toEdge(f, "live")),
      ...dead.filter((f) => !liveKeys.has(`${f.s}|${f.p}|${f.o}`)).map((f) => toEdge(f, "superseded")),
    ];
    return { facts, kbSha256: (await this.kb.serialize()).sha256 };
  }

  /** Studio writes carry a fresh entry id per edit — each edit is its own provenance turn. */
  private entryId(): string {
    return `studio-${randomBytes(4).toString("hex")}`;
  }

  /** Turn plain UI text into a term: literal values get quoted, term-ish input passes through. */
  static termify(o: string): string {
    return /^[a-z][a-z0-9-]*:/i.test(o) || o.startsWith("<") || o.startsWith('"')
      ? o
      : `"${o.replace(/"/g, '\\"')}"`;
  }

  /** Reifier node URI for a statement, resolved from the store's own
   *  rdf:reifies annotations (display-form lookup). Ground truth beats term
   *  reconstruction: the reifier hash covers the term AS WRITTEN, which NQ
   *  serialization no longer knows. Falls back to the reconstruction hash. */
  private findReifier(s: string, p: string, oDisplay: string): string {
    const RDF_REIFIES = "http://www.w3.org/1999/02/22-rdf-syntax-ns#reifies";
    for (const q of this.kb.store.match(null, null, null, null)) {
      if (q.predicate.value !== RDF_REIFIES) continue;
      const inner = q.object as { termType: string; subject: { value: string }; predicate: { value: string }; object: { termType: string; value: string } };
      if (inner.termType !== "Quad" && inner.termType !== "Graph") continue;
      if (shrink(inner.subject.value) !== s || shrink(inner.predicate.value) !== p) continue;
      const display = inner.object.termType === "Literal" ? inner.object.value : shrink(inner.object.value);
      if (display !== oDisplay) continue;
      return q.subject.value;
    }
    return MemStore.reifierOf(s, p, Studio.termify(oDisplay));
  }

  async persist(): Promise<{ kbSha256: string; file: string }> {
    const saved = await this.kb.save(this.dir);
    return { kbSha256: saved.sha256, file: saved.file };
  }

  private assert(s: string, p: string, o: string, confidence?: number) {
    this.kb.assert({
      session: STUDIO_SESSION,
      entryId: this.entryId(),
      s,
      p,
      o,
      model: MODEL,
      confidence: confidence ?? 1,
    });
  }

  addFact(input: { s: string; p: string; o: string; confidence?: number }) {
    this.assert(input.s, input.p, Studio.termify(input.o), input.confidence);
    return this.persist();
  }

  /** Literal edit / replacement: new object asserted, old statement retired by it. */
  editFact(input: {
    s: string;
    p: string;
    o: string;
    newO: string;
    confidence?: number;
    rationale?: string;
  }) {
    this.assert(input.s, input.p, Studio.termify(input.newO), input.confidence);
    const oExact = Studio.termify(input.o);
    const oldReifier = this.findReifier(input.s, input.p, input.o);
    this.kb.retire({
      s: input.s,
      p: input.p,
      o: oExact,
      by: { s: input.s, p: input.p, o: Studio.termify(input.newO) },
      oldReifier,
      newReifier: MemStore.reifierOf(input.s, input.p, Studio.termify(input.newO)),
      entryId: this.entryId(),
      session: STUDIO_SESSION,
      model: MODEL,
      rationale: input.rationale ?? "edited visually in ctx studio",
    });
    return this.persist();
  }

  /** Visual delete: self-retirement — no replacement statement, kept for audit. */
  removeFact(input: { s: string; p: string; o: string; rationale?: string }) {
    const oExact = Studio.termify(input.o);
    const oldReifier = this.findReifier(input.s, input.p, input.o);
    this.kb.retire({
      s: input.s,
      p: input.p,
      o: oExact,
      by: { s: input.s, p: input.p, o: oExact },
      oldReifier,
      newReifier: oldReifier,
      entryId: this.entryId(),
      session: STUDIO_SESSION,
      model: MODEL,
      rationale: input.rationale ?? "withdrawn visually in ctx studio",
    });
    return this.persist();
  }

  supersede(input: { by: string; dead: string; rationale?: string }) {
    this.kb.supersede({
      session: STUDIO_SESSION,
      entryId: this.entryId(),
      by: input.by,
      dead: input.dead,
      model: MODEL,
      confidence: 1,
      rationale: input.rationale ?? "replaced visually in ctx studio",
    });
    return this.persist();
  }

  query(sparql: string): Promise<Record<string, string>[]> {
    return import("@comunica/query-sparql").then(async ({ QueryEngine }) => {
      const engine = new QueryEngine();
      const rows: Record<string, string>[] = [];
      const b = await engine.queryBindings(HEAD + "\n" + sparql, { sources: [this.kb.store] });
      for await (const row of b) {
        const r: Record<string, string> = {};
        for (const [k, v] of row) r[k.value] = v.value;
        rows.push(r);
      }
      return rows;
    });
  }
}

export interface StudioBody {
  s?: string;
  p?: string;
  o?: string;
  newO?: string;
  by?: string;
  dead?: string;
  sparql?: string;
  confidence?: number;
  rationale?: string;
}

const json = (res: http.ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const readBody = (req: http.IncomingMessage): Promise<StudioBody> =>
  new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      try {
        resolve(raw ? (JSON.parse(raw) as StudioBody) : {});
      } catch {
        resolve({});
      }
    });
  });

const bad = (msg: string) => new Error(msg);

export async function serve(studio: Studio, port: number): Promise<import("node:http").Server> {
  const page = readFileSync(new URL("./studio.html", import.meta.url).pathname, "utf8");

  const need = (b: StudioBody, ...keys: (keyof StudioBody)[]) => {
    for (const k of keys) if (!b[k]) throw bad(`missing ${String(k)}`);
    return b;
  };

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://local");
      const route = url.pathname;

      if (req.method === "GET" && route === "/") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(page);
        return;
      }
      if (req.method === "GET" && route === "/api/graph") {
        json(res, 200, await studio.graph());
        return;
      }
      if (req.method === "POST") {
        // CSRF guard: this server mutates memory with no auth, and a browser
        // sends cross-site "simple" POSTs without a preflight. Require JSON
        // (which forces a preflight cross-origin) and a same-origin Origin.
        const origin = req.headers.origin;
        if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) {
          json(res, 403, { error: "cross-origin write rejected" });
          return;
        }
        if (!String(req.headers["content-type"] ?? "").includes("application/json")) {
          json(res, 415, { error: "content-type must be application/json" });
          return;
        }
        const bodyStudio = await readBody(req);
        switch (route) {
          case "/api/add": {
            const b = need(bodyStudio, "s", "p", "o");
            json(res, 200, await studio.addFact({ s: b.s!, p: b.p!, o: b.o!, confidence: b.confidence }));
            return;
          }
          case "/api/edit": {
            const b = need(bodyStudio, "s", "p", "o", "newO");
            json(
              res,
              200,
              await studio.editFact({
                s: b.s!,
                p: b.p!,
                o: b.o!,
                newO: b.newO!,
                confidence: b.confidence,
                rationale: b.rationale,
              })
            );
            return;
          }
          case "/api/remove": {
            const b = need(bodyStudio, "s", "p", "o");
            json(
              res,
              200,
              await studio.removeFact({ s: b.s!, p: b.p!, o: b.o!, rationale: b.rationale })
            );
            return;
          }
          case "/api/supersede": {
            const b = need(bodyStudio, "by", "dead");
            json(res, 200, await studio.supersede({ by: b.by!, dead: b.dead!, rationale: b.rationale }));
            return;
          }
          case "/api/query": {
            const rows = await studio.query(need(bodyStudio, "sparql").sparql!);
            json(res, 200, { rows: rows.slice(0, 200) });
            return;
          }
        }
      }
      json(res, 404, { error: `no route ${req.method} ${route}` });
    } catch (e) {
      json(res, 400, { error: String(e) });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      console.log(`ctx studio — http://127.0.0.1:${port}`);
      resolve();
    });
  });
  return server;
}

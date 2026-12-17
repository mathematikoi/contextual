/**
 * Namespaces for contextual's memory vocabulary.
 *
 * `mem:` is the memory vocabulary shared by every harness. The harness
 * namespace is supplied by the active adapter (src/harness/): pi uses
 * https://contextual.project/ns/pi#, OpenCode uses .../oc#.
 */
import { activeHarness } from "./harness/index.js";

export const HARNESS = activeHarness();
export const HARNESS_NS = HARNESS.namespace;

export const MEM = "https://contextual.project/ns/mem#";
export const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
export const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
export const OWL = "http://www.w3.org/2002/07/owl#";
export const XSD = "http://www.w3.org/2001/XMLSchema#";

export const PREFIXES: Record<string, string> = {
  mem: MEM,
  [HARNESS.prefix]: HARNESS_NS,
  rdfs: RDFS,
  rdf: RDF,
  owl: OWL,
  xsd: XSD,
};

/** Graph IRIs. One named graph per session; changelog and meta are maintenance graphs. */
export const sessionGraph = (sessionId: string) => `${HARNESS_NS}graph/session/${encodeURIComponent(sessionId)}`;
export const CHANGELOG = `${HARNESS_NS}graph/changelog`;
export const META = `${HARNESS_NS}graph/meta`;

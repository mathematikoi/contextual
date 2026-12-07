/** Namespaces for contextual's memory vocabulary. */
export const MEM = "https://contextual.project/ns/mem#";
export const PI = "https://contextual.project/ns/pi#";
export const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
export const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
export const OWL = "http://www.w3.org/2002/07/owl#";
export const XSD = "http://www.w3.org/2001/XMLSchema#";

export const PREFIXES = {
  mem: MEM,
  pi: PI,
  rdfs: RDFS,
  rdf: RDF,
  owl: OWL,
  xsd: XSD,
} as const;

/** Graph IRIs. One named graph per pi session; changelog and meta are maintenance graphs. */
export const sessionGraph = (sessionId: string) => `${PI}graph/session/${encodeURIComponent(sessionId)}`;
export const CHANGELOG = `${PI}graph/changelog`;
export const META = `${PI}graph/meta`;

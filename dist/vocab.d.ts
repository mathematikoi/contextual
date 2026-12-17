export declare const HARNESS: import("./harness/types.js").HarnessDefinition;
export declare const HARNESS_NS: string;
export declare const MEM = "https://contextual.project/ns/mem#";
export declare const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
export declare const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
export declare const OWL = "http://www.w3.org/2002/07/owl#";
export declare const XSD = "http://www.w3.org/2001/XMLSchema#";
export declare const PREFIXES: Record<string, string>;
/** Graph IRIs. One named graph per session; changelog and meta are maintenance graphs. */
export declare const sessionGraph: (sessionId: string) => string;
export declare const CHANGELOG: string;
export declare const META: string;

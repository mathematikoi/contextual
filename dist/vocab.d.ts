/** Namespaces for contextual's memory vocabulary. */
export declare const MEM = "https://contextual.project/ns/mem#";
export declare const PI = "https://contextual.project/ns/pi#";
export declare const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
export declare const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
export declare const OWL = "http://www.w3.org/2002/07/owl#";
export declare const XSD = "http://www.w3.org/2001/XMLSchema#";
export declare const PREFIXES: {
    readonly mem: "https://contextual.project/ns/mem#";
    readonly pi: "https://contextual.project/ns/pi#";
    readonly rdfs: "http://www.w3.org/2000/01/rdf-schema#";
    readonly rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
    readonly owl: "http://www.w3.org/2002/07/owl#";
    readonly xsd: "http://www.w3.org/2001/XMLSchema#";
};
/** Graph IRIs. One named graph per pi session; changelog and meta are maintenance graphs. */
export declare const sessionGraph: (sessionId: string) => string;
export declare const CHANGELOG = "https://contextual.project/ns/pi#graph/changelog";
export declare const META = "https://contextual.project/ns/pi#graph/meta";

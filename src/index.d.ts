// leptris — TypeScript typings.
export const VERSION: string;

export class XmlError extends Error {
  name: "XmlError";
  line: number;
  column: number;
}

/** Load (and cache) the wasm module. */
export function init(): Promise<unknown>;

/** The engine's version string. */
export function version(): Promise<string>;

export class XsdError extends XmlError {
  name: "XsdError";
}
export class SchematronError extends XmlError {
  name: "SchematronError";
}
/** Stylesheet compilation/transformation failure (XSLT face). */
export class XsltError extends XmlError {
  name: "XsltError";
}
/** Query compilation/evaluation failure (XQuery face). */
export class XqueryError extends XmlError {
  name: "XqueryError";
}

/** Parse options (leptris#2607). */
export interface ParseOptions {
  /** Strict XML 1.0/1.1 + Namespaces well-formedness validation
   * (LEPTRIS_PARSE_STRICT_WF): rejects unbound prefixes, reserved
   * xml/xmlns declarations, duplicate expanded-name attributes, bad
   * QName lexemes, illegal XML 1.0/1.1 characters; accepts XML 1.1
   * prefix undeclaration `xmlns:p=""`. */
  strictWf?: boolean;
  /** Snake-case alias of `strictWf`. */
  strict_wf?: boolean;
}

/** Parse XML. Malformed input throws XmlError with line/column.
 * Returns the document id. */
export function load(xml: string, options?: ParseOptions): Promise<number>;

/** Serialize a document to XML (the engine's canonical emit). */
export function xml(id: number): Promise<string>;

/** Serialize synchronously after awaiting init(). */
export function xmlSync(id: number): string;

/** Serialize with emitter options (leptris-ts#135). */
export interface SerializeOptions {
  /** 0 = compact; N > 0 = pretty-print with N spaces per level. */
  indent?: number;
  /** Include the <?xml ...?> declaration. */
  xmlDeclaration?: boolean;
  /** Emit <a></a> instead of <a/>. */
  expandEmpty?: boolean;
}
export function serializeWithOptionsSync(
  id: number,
  options?: SerializeOptions,
): string;
export function serializeWithOptions(
  id: number,
  options?: SerializeOptions,
): Promise<string>;

/** HTML parse lanes: WHATWG (default) or the libxml2/Nokogiri
 * compatibility lane ("html4"). Malformed input degrades to text. */
export type HtmlParseMode = "whatwg" | "html4";
export interface HtmlParseOptions {
  mode?: HtmlParseMode;
}
export function parseHtml(
  html: string,
  options?: HtmlParseOptions,
): Promise<number>;
export function parseHtmlSync(html: string, options?: HtmlParseOptions): number;

/** Evaluate an XPath; nodesets yield the first node's string
 * value, atomics yield their string form. */
export function xpath(id: number, expr: string): Promise<string | null>;

/** Full XPath result shape (see index.js xpathFull). */
export function xpathFull(
  id: number,
  expr: string,
): Promise<{
  kind: number;
  string: string;
  boolean: boolean;
  number: number;
  nodes: { name: string | null; value: string | null; kind: number }[];
} | null>;

/** Release a document. */
export function close(id: number): Promise<void>;

/** Detached root snapshot; ordered attributes include local xmlns declarations.
 * Each attribute is [name, value, namespaceURI|null] — the third slot is the
 * RESOLVED namespace URI (null for declarations and unprefixed attributes),
 * so attribute classification matches element classification (ts#66). */
export interface XmlElement {
  readonly kind: "element";
  readonly name: string;
  readonly localName: string;
  readonly prefix: string | null;
  readonly namespaceURI: string | null;
  /** Ordinary values are engine-decoded; xmlns values retain lexical spelling. */
  readonly attributes: readonly (readonly [
    name: string,
    value: string,
    namespaceURI: string | null,
  ])[];
  readonly children: readonly XmlNode[];
}
export interface XmlText {
  readonly kind: "text" | "cdata" | "comment";
  readonly text: string;
}
export interface XmlInstruction {
  readonly kind: "pi";
  readonly target: string;
  readonly text: string;
}
export interface XmlEntityReference {
  readonly kind: "entity";
  readonly name: string;
}
export type XmlNode = XmlElement | XmlText | XmlInstruction | XmlEntityReference;

/** Document element only, not the prolog/epilog; valid after close(doc). */
export function tree(id: number): Promise<XmlElement>;
/** All Sync functions require one successful await init() first. */
export function loadSync(xml: string, options?: ParseOptions): number;
export function closeSync(id: number): void;
export function treeSync(id: number): XmlElement;

/* ---- write face: create/set/attach --------------------------------
 * Node handles are opaque engine addresses (numbers); serialize
 * through xml(id) after attaching. */
export function createElementSync(id: number, name: string): number;
export function createTextSync(id: number, text: string): number;
export function setAttributeSync(elem: number, name: string, value: string): void;
export function appendChildSync(parent: number, child: number): number;
export function setRootSync(id: number, elem: number): void;
export function createElement(id: number, name: string): Promise<number>;
export function createText(id: number, text: string): Promise<number>;
export function setAttribute(elem: number, name: string, value: string): Promise<void>;
export function appendChild(parent: number, child: number): Promise<number>;
export function setRoot(id: number, elem: number): Promise<void>;

/* ---- validation faces: XSD 1.1 + ISO Schematron --------------------
 * Schemas live in their own registries addressed by integer ids;
 * instances are documents already loaded with load(). All Sync
 * functions require one successful await init() first. */

/** Compile an XSD schema (effective 1.1/1.0 semantics come from the
 * schema root's @version). Throws XsdError on a malformed schema
 * (engine detail included). Returns the schema id. */
export function xsdCompileSync(schema: string): number;
export function xsdCompile(schema: string): Promise<number>;
/** Free a compiled schema; using the id afterwards throws XsdError
 * on the validating faces. */
export function xsdCloseSync(schemaId: number): void;
export function xsdClose(schemaId: number): Promise<void>;
/** Validate a loaded document. Throws XsdError when either id is
 * stale. */
export function xsdValidateSync(schemaId: number, docId: number): boolean;
export function xsdValidate(schemaId: number, docId: number): Promise<boolean>;
/** Findings of the LAST validate call on this schema (empty for a
 * valid document; the next validate replaces them). */
export interface XsdErrorRecord {
  kind: string | null;
  component: string | null;
  line: number;
  column: number;
  message: string | null;
}
export function xsdErrorReportSync(schemaId: number): XsdErrorRecord[];
export function xsdErrorReport(schemaId: number): Promise<XsdErrorRecord[]>;
/** The schema's effective XSD version: "1.1" or "1.0". */
export function xsdVersionSync(schemaId: number): string;
export function xsdVersion(schemaId: number): Promise<string>;
/** Top-level schema declarations compiled (0 is valid). */
export function xsdDeclarationCountSync(schemaId: number): number;
export function xsdDeclarationCount(schemaId: number): Promise<number>;
/** Validate a lexical value against a built-in datatype ("xs:NAME"
 * spelling); null when the name is not in the built-in table. */
export function xsdBuiltinValidSync(
  builtin: string,
  lexical: string,
): boolean | null;
export function xsdBuiltinValid(
  builtin: string,
  lexical: string,
): Promise<boolean | null>;
/** Validate a lexical value against a user simpleType by local
 * name; null when the schema has no such type. */
export function xsdSimpleValidSync(
  schemaId: number,
  typeName: string,
  lexical: string,
): boolean | null;
export function xsdSimpleValid(
  schemaId: number,
  typeName: string,
  lexical: string,
): Promise<boolean | null>;

/** Compile an ISO Schematron schema. `phase` optionally selects the
 * active patterns (an unknown phase id excludes every pattern — the
 * engine's semantic). Throws SchematronError on failure. */
export function schematronCompileSync(schema: string, phase?: string): number;
export function schematronCompile(
  schema: string,
  phase?: string,
): Promise<number>;
export function schematronCloseSync(schemaId: number): void;
export function schematronClose(schemaId: number): Promise<void>;
/** Schema-level error detail, or null when there is none. */
export function schematronErrorSync(schemaId: number): string | null;
export function schematronError(schemaId: number): Promise<string | null>;
/** Validity = zero failed asserts. Throws SchematronError when
 * either id is stale. */
export function schematronValidSync(schemaId: number, docId: number): boolean;
export function schematronValid(
  schemaId: number,
  docId: number,
): Promise<boolean>;
/** The SVRL report as serialized XML (parse it with load() to
 * query), or null when the engine produced no report. */
export function schematronValidateSync(
  schemaId: number,
  docId: number,
): string | null;
export function schematronValidate(
  schemaId: number,
  docId: number,
): Promise<string | null>;

/* ---- canonicalization (C14N) ---------------------------------------
 * Byte-parity with the native Document#canonicalize faces. */

export interface C14nOptions {
  /** Canonical XML version: "1.0" (default) or "1.1". */
  version?: "1.0" | "1.1";
  /** Exclusive C14N mode (default false). */
  exclusive?: boolean;
  /** Namespace prefixes to fold into exclusive output. */
  inclusiveNamespaces?: string[];
  /** Preserve comments (default false). */
  withComments?: boolean;
}
export function canonicalizeSync(id: number, options?: C14nOptions): string;
export function canonicalize(
  id: number,
  options?: C14nOptions,
): Promise<string>;

/* ---- engine faces (leptris-ts#135) ---------------------------------
 * Digest, canonical digest, string-in canonicalization, and raw wasm
 * exports access. */

export interface DigestOptions {
  /** Skip whitespace-only text nodes. */
  dropWhitespace?: boolean;
  /** Hash attributes in document order instead of sorted. */
  attrOrder?: boolean;
}
/** 16-char lowercase hex of the engine's 64-bit content digest. */
export function digestSync(id: number, options?: DigestOptions): string;
export function digest(id: number, options?: DigestOptions): Promise<string>;
export function nodeDigestSync(handle: number, options?: DigestOptions): string;
export function nodeDigest(handle: number, options?: DigestOptions): Promise<string>;
/** Lowercase SHA-256 hex digest of the canonical form. */
export function canonicalDigestSync(id: number, options?: C14nOptions): string;
export function canonicalDigest(id: number, options?: C14nOptions): Promise<string>;
export function canonicalizeXmlSync(xml: string, options?: C14nOptions): string;
export function canonicalizeXml(xml: string, options?: C14nOptions): Promise<string>;
export function canonicalDigestXmlSync(xml: string, options?: C14nOptions): string;
export function canonicalDigestXml(xml: string, options?: C14nOptions): Promise<string>;
/** The Emscripten module: raw wasm exports (HEAPU8/HEAPU32, _malloc/_free,
 * _leptris_wasm_*) for downstream live-node-handle access. */
export function wasmModule(): Record<string, unknown>;
/** Live node handle (engine address) of the document root, or 0. */
export function rootHandleSync(id: number): number;
export function rootHandle(id: number): Promise<number>;

/* ---- tree diff ------------------------------------------------------
 * Digest-pruned ordered edit script. Diffs live in their own
 * registry (16 live diffs); instances are documents already loaded
 * with load(). */

export interface DiffOptions {
  /** Treat whitespace-only text nodes as absent. */
  ignoreWs?: boolean;
}
export type DiffOpType = "insert" | "delete" | "update_text" | "update_attr";
export interface DiffOp {
  type: DiffOpType;
  /** The attribute name (UPDATE_ATTR) or element name
   * (INSERT/DELETE); "" for UPDATE_TEXT. */
  name: string;
  /** Root-relative path, e.g. "/r/i[2]". */
  path: string;
  before: string;
  after: string;
}
export function diffOpenSync(docA: number, docB: number, options?: DiffOptions): number;
export function diffOpen(docA: number, docB: number, options?: DiffOptions): Promise<number>;
/** The op list in document order (empty for identical documents). */
export function diffOpsSync(diffId: number): DiffOp[];
export function diffOps(diffId: number): Promise<DiffOp[]>;
/** The engine's line-per-op serialization. */
export function diffSerializeSync(diffId: number): string;
export function diffSerialize(diffId: number): Promise<string>;
/** Free a diff handle; the id is stale afterwards. */
export function diffCloseSync(diffId: number): void;
export function diffClose(diffId: number): Promise<void>;

/* ---- descriptor plan walk -------------------------------------------
 * The engine's tree-shaped schema-descriptor materialization: the
 * spec shape mirrors the ruby binding's Descriptor.build hash; the
 * walk result mirrors ruby PlanValue#to_ruby. */

export type PlanKind =
  | "scalar"
  | "collection"
  | "nested"
  | "raw"
  | "content"
  | "callback"
  | "wildcard";
export type PlanType = "string" | "integer" | "float" | "boolean";
export type PlanNs = "none" | "any" | "unqualified" | { exact: string; prefix?: string };
export type PlanFlags =
  | "mixed_content"
  | "ordered"
  | "cdata"
  | "ns_lenient"
  | "order_spine";

/** #1272 attribute predicate: AND across pairs. */
export type PlanWhen = Record<string, string> | [string, string][];

export interface PlanRowBase {
  name: string;
  kind?: PlanKind;
  /** Value typing: the tag travels in the plan ABI and comes back
   * cast in the walk result (unparseable source stays a string). */
  type?: PlanType;
  /** Raw host tag passthrough (0-255); ignored when `type` is set. */
  type_tag?: number;
  when?: PlanWhen;
  ns?: PlanNs;
  ns_prefix?: string;
}
export interface PlanAttrRow extends PlanRowBase {}
export interface PlanChildRow extends PlanRowBase {
  /** NESTED rows only: the (sub)tree this row recurses into. */
  plan?: PlanSpec;
}
export interface PlanSpec {
  name: string;
  ns?: PlanNs;
  ns_prefix?: string;
  flags?: PlanFlags[];
  attributes?: PlanAttrRow[];
  children?: PlanChildRow[];
}

/** The walk result, mirroring ruby PlanValue#to_ruby: elements are
 * objects, collections collapse to bare arrays, callbacks keep
 * {value, position, type_tag}, scalars/RAW are the typed value. */
export interface PlanElementValue {
  kind: "element";
  /** The producing row's wire_name; null on the walk root. */
  name: string | null;
  type_tag: number;
  attributes: Record<string, string | number | boolean>;
  children: PlanValue[];
}
export interface PlanCallbackValue {
  value: string;
  /** Source byte offset of the callback node (0 unknown). */
  position: number;
  type_tag: number;
}
export type PlanValue =
  | string
  | number
  | boolean
  | PlanElementValue
  | PlanCallbackValue
  | PlanValue[];

/** Compile a descriptor plan (16 live plans). The spec's row table
 * is retained for attribute typing at walk time. */
export function planBuildSync(spec: PlanSpec): number;
export function planBuild(spec: PlanSpec): Promise<number>;
/** Walk a loaded document against the plan: the root plan applies
 * to the context node (0 = the document root, or a write-face
 * element address). */
export function planWalkSync(planId: number, docId: number, ctx?: number): PlanElementValue;
export function planWalk(planId: number, docId: number, ctx?: number): Promise<PlanElementValue>;
/** Fused parse + walk (no document registry slot). */
export function planMaterializeSync(planId: number, source: string): PlanElementValue;
export function planMaterialize(planId: number, source: string): Promise<PlanElementValue>;
/** Free a compiled plan; the id is stale afterwards. */
export function planCloseSync(planId: number): void;
export function planClose(planId: number): Promise<void>;

/* ---- XSLT face: 1.0 and 3.0 through one compile/apply pair -----
 * Compiled stylesheets live in their own registry (16 live
 * stylesheets); the source document is a document id from load().
 * The engine reads the XSLT version off the stylesheet root's
 * @version, so 3.0 constructs (xsl:iterate, xsl:map, accumulators)
 * ride the same faces. All Sync functions require one successful
 * await init() first. */

/** Compile a stylesheet (XSLT 1.0 or 3.0). Throws XsltError with the
 * engine's detail on a malformed stylesheet. Returns the id. */
export function xsltCompileSync(stylesheet: string): number;
export function xsltCompile(stylesheet: string): Promise<number>;
/** Free a compiled stylesheet; the id is stale afterwards. */
export function xsltCloseSync(xsltId: number): void;
export function xsltClose(xsltId: number): Promise<void>;
/** Transform a loaded document; returns the serialized result
 * (top-level text nodes and result fragments preserved). Throws
 * XsltError on a stale id or a transform failure. */
export function xsltApplySync(xsltId: number, docId: number): string;
export function xsltApply(xsltId: number, docId: number): Promise<string>;

/* ---- XQuery face: compiled queries, XPath result shapes --------
 * Compiled XQuery 1.0 queries live in their own registry (16 live
 * queries). The engine reuses the XPath result type, so results take
 * the xpathFull shape (or its string value). */

/** A query result — the same shape xpathFull answers. */
export interface XQueryResult {
  /** Engine result type: 0 nodeset, 1 boolean, 2 number, 3 string,
   *  4 function item. */
  kind: number;
  string: string;
  boolean: boolean;
  number: number;
  nodes: { name: string | null; value: string | null; kind: number }[];
}

/** Compile a query (prolog + body). Throws XqueryError with the
 * engine's detail on a syntax error. Returns the query id. */
export function xqueryCompileSync(query: string): number;
export function xqueryCompile(query: string): Promise<number>;
/** Free a compiled query; the id is stale afterwards. */
export function xqueryCloseSync(queryId: number): void;
export function xqueryClose(queryId: number): Promise<void>;
/** Evaluate a compiled query against a loaded document (the document
 * root is the context item). Throws XqueryError on a stale id or an
 * evaluation failure. */
export function xqueryEvalSync(queryId: number, docId: number): XQueryResult;
export function xqueryEval(queryId: number, docId: number): Promise<XQueryResult>;
/** The string-value form: nodesets yield the first item's string
 * value, atomics their string form; null when there is none. */
export function xqueryStringSync(queryId: number, docId: number): string | null;
export function xqueryString(queryId: number, docId: number): Promise<string | null>;
/** Fused compile + evaluate + free: `expr` against a loaded document.
 * Reuse a compiled id (xqueryCompile) for hot loops. */
export function xquerySync(docId: number, expr: string): XQueryResult;
export function xquery(docId: number, expr: string): Promise<XQueryResult>;

/* ---- streaming face: the pull cursor ---------------------------
 * Pull parsers live in their own registry (16 live pullers). Events
 * follow the ruby Pull::Event vocabulary; absent fields are omitted
 * rather than null, and `attrs` rides only a start_element that
 * carries attributes. */

export type PullEventType =
  | "start_element"
  | "end_element"
  | "text"
  | "comment"
  | "cdata"
  | "pi"
  | "end_document"
  | "error"
  | "start_prefix"
  | "end_prefix";

export interface PullEvent {
  type: PullEventType;
  /** Element name, PI target, or namespace prefix. */
  name?: string;
  /** Text, comment, CDATA, PI data, namespace URI, or parse message. */
  text?: string;
  /** start_element only, when the element has attributes. */
  attrs?: Record<string, string>;
}

/** Open a pull cursor over a document. Throws XmlError on empty
 * input or a full registry. Returns the pull id. */
export function pullOpenSync(xml: string): number;
export function pullOpen(xml: string): Promise<number>;
/** The next event, or null once the stream is exhausted. The engine's
 * last events are end_document, or {type: "error", text} on a
 * malformed document. Throws XmlError on a stale pull id. */
export function pullNextSync(pullId: number): PullEvent | null;
export function pullNext(pullId: number): Promise<PullEvent | null>;
/** Up to maxCount events in one crossing (0 or omitted = the rest of
 * the stream), in stream order. Throws XmlError on a stale pull id. */
export function pullDrainSync(pullId: number, maxCount?: number): PullEvent[];
export function pullDrain(pullId: number, maxCount?: number): Promise<PullEvent[]>;
/** Release a pull cursor; the id is stale afterwards. */
export function pullCloseSync(pullId: number): void;
export function pullClose(pullId: number): Promise<void>;
/** Every event of `xml` in one call (open + drain + close) — the
 * streaming counterpart of tree(). Throws XmlError when the stream
 * ends in a parse error. */
export function streamEventsSync(xml: string): PullEvent[];
export function streamEvents(xml: string): Promise<PullEvent[]>;


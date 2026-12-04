// leptris — XML for JavaScript at libleptris speed.
//
// ES module over the wasm bridge: parse, serialize, XPath string
// evaluation. Documents live in the wasm registry addressed by an
// integer id; load/close bracket their lifetime.

export const VERSION = "1.9.460";

export class XmlError extends Error {
  constructor(message, line, column) {
    super(message);
    this.name = "XmlError";
    this.line = line;
    this.column = column;
  }
}

/** Schema compilation/validation failure (XSD face). */
export class XsdError extends XmlError {
  constructor(message, line, column) {
    super(message, line, column);
    this.name = "XsdError";
  }
}

/** Schema compilation/validation failure (Schematron face). */
export class SchematronError extends XmlError {
  constructor(message, line, column) {
    super(message, line, column);
    this.name = "SchematronError";
  }
}

let theMod = null;
let initPromise = null;

/** Load (and cache) the wasm module. */
export async function init() {
  if (theMod) return theMod;
  if (!initPromise) {
    initPromise = (async () => {
      const factory = (await import("../dist/leptris.mjs")).default;
      theMod = await factory();
      return theMod;
    })().catch((error) => {
      initPromise = null;
      throw error;
    });
  }
  return initPromise;
}

function requireInitialized() {
  if (!theMod) throw new Error("Call and await init() before using synchronous XML operations");
}

function enc(s) {
  const bytes = new TextEncoder().encode(s);
  const buf = theMod._malloc(bytes.length + 1);
  if (!buf) throw new XmlError("allocation failed", 0, 0);
  theMod.HEAPU8.set(bytes, buf);
  theMod.HEAPU8[buf + bytes.length] = 0;
  return buf;
}

function readStr(ptr, free) {
  try {
    return theMod.UTF8ToString(ptr);
  } finally {
    if (free) theMod._leptris_wasm_free_str(ptr);
  }
}

/** The engine's version string. */
export async function version() {
  await init();
  return readStr(theMod._leptris_wasm_version(), false);
}

/** Parse XML. Malformed input throws XmlError (line/column when
 * the parser reports them). Returns the document id. */
export async function load(xml) {
  await init();
  return loadSync(xml);
}

/** Parse synchronously after awaiting init(). */
export function loadSync(xml) {
  requireInitialized();
  const bytes = new TextEncoder().encode(xml);
  const buf = theMod._malloc(bytes.length + 1);
  if (!buf) throw new XmlError("allocation failed", 0, 0);
  theMod.HEAPU8.set(bytes, buf);
  theMod.HEAPU8[buf + bytes.length] = 0;
  try {
    const id = theMod._leptris_wasm_load(buf, bytes.length);
    if (id) return id;
  } finally {
    theMod._free(buf);
  }
  const msg =
    readStr(theMod._leptris_wasm_last_error(), false) ||
    "parse failed";
  const pos = theMod._malloc(8);
  if (!pos) throw new XmlError("allocation failed", 0, 0);
  try {
    theMod._leptris_wasm_last_error_position(pos, pos + 4);
    throw new XmlError(
      msg,
      theMod.HEAP32[pos >> 2],
      theMod.HEAP32[(pos + 4) >> 2]);
  } finally {
    theMod._free(pos);
  }
}

/** Serialize a document to XML (the engine's canonical emit). */
export async function xml(id) {
  await init();
  const ptr = theMod._leptris_wasm_xml(id);
  if (!ptr) throw new XmlError("serialization failed", 0, 0);
  return readStr(ptr, true);
}

/** Serialize synchronously after awaiting init(). */
export function xmlSync(id) {
  requireInitialized();
  const ptr = theMod._leptris_wasm_xml(id);
  if (!ptr) throw new XmlError("serialization failed", 0, 0);
  return readStr(ptr, true);
}

/** Evaluate an XPath; nodesets yield the first node's string
 * value, atomics yield their string form. NULL result = null. */
export async function xpath(id, expr) {
  await init();
  const buf = enc(expr);
  try {
    const ptr = theMod._leptris_wasm_xpath(id, buf);
    if (!ptr) return null;
    return readStr(ptr, true);
  } finally {
    theMod._free(buf);
  }
}

/** Full XPath result shape: {kind, string, boolean, number, nodes}.
 * kind is the engine enum (0 nodeset, 1 boolean, 2 number, 3 string,
 * 4 function item); nodes rows are {name, value, kind} in document
 * order for nodeset results. */
export async function xpathFull(id, expr) {
  await init();
  const buf = enc(expr);
  try {
    const ptr = theMod._leptris_wasm_xpath_full(id, buf);
    if (!ptr) return null;
    return JSON.parse(readStr(ptr, true));
  } finally {
    theMod._free(buf);
  }
}

/** Release a document. */
export async function close(id) {
  await init();
  closeSync(id);
}

/** Release a document synchronously after awaiting init(). */
export function closeSync(id) {
  requireInitialized();
  theMod._leptris_wasm_close(id);
}

/** Return a detached snapshot of the document element and descendants. */
export async function tree(id) {
  await init();
  return treeSync(id);
}

/** Return the same snapshot synchronously after awaiting init(). */
export function treeSync(id) {
  requireInitialized();
  const ptr = theMod._leptris_wasm_tree(id);
  if (!ptr) throw new XmlError("tree export failed", 0, 0);
  return JSON.parse(readStr(ptr, true));
}

/* ---- write face: create/set/attach (leptris-ts) -------------------
 * Node handles are opaque engine addresses (uint32); serialization
 * reads them back through the document registry. Synchronous after
 * await init(); the async twins delegate. */

function requireDoc(id) {
  requireInitialized();
  if (!Number.isInteger(id) || id < 1) {
    throw new XmlError("invalid document id", 0, 0);
  }
}

/** Create a detached element owned by `id`'s document. Returns the
 * node handle (opaque address) for appendChild/setAttribute. */
export function createElementSync(id, name) {
  requireDoc(id);
  const cname = enc(name);
  try {
    const addr = theMod._leptris_wasm_create_element(id, cname);
    if (!addr) throw new XmlError(readStr(theMod._leptris_wasm_last_error(), false) || "create_element failed", 0, 0);
    return addr;
  } finally {
    theMod._free(cname);
  }
}

/** Create a detached text node owned by `id`'s document. */
export function createTextSync(id, text) {
  requireDoc(id);
  const ctext = enc(text);
  try {
    const addr = theMod._leptris_wasm_create_text(id, ctext);
    if (!addr) throw new XmlError(readStr(theMod._leptris_wasm_last_error(), false) || "create_text failed", 0, 0);
    return addr;
  } finally {
    theMod._free(ctext);
  }
}

/** Set (or replace) an attribute on the element at `elem`. */
export function setAttributeSync(elem, name, value) {
  requireInitialized();
  if (!elem) throw new XmlError("invalid node handle", 0, 0);
  const cname = enc(name);
  const cvalue = enc(value);
  try {
    const st = theMod._leptris_wasm_set_attribute(elem, cname, cvalue);
    if (st !== 0) throw new XmlError("set_attribute failed (status " + st + ")", 0, 0);
  } finally {
    theMod._free(cname);
    theMod._free(cvalue);
  }
}

/** Append `child` under `parent`. Returns the EFFECTIVE installed
 * handle — a foreign-node attach is adopted by copy, so keep the
 * returned handle for later calls. */
export function appendChildSync(parent, child) {
  requireInitialized();
  if (!parent || !child) throw new XmlError("invalid node handle", 0, 0);
  const installedBuf = theMod._malloc(4);
  if (!installedBuf) throw new XmlError("allocation failed", 0, 0);
  try {
    const st = theMod._leptris_wasm_add_child(parent, child, installedBuf);
    if (st !== 0) throw new XmlError("add_child failed (status " + st + ")", 0, 0);
    return theMod.HEAPU8[installedBuf] |
           (theMod.HEAPU8[installedBuf + 1] << 8) |
           (theMod.HEAPU8[installedBuf + 2] << 16) |
           (theMod.HEAPU8[installedBuf + 3] << 24) >>> 0;
  } finally {
    theMod._free(installedBuf);
  }
}

/** Set the document's root element (attaches a detached element). */
export function setRootSync(id, elem) {
  requireDoc(id);
  if (!elem) throw new XmlError("invalid node handle", 0, 0);
  const st = theMod._leptris_wasm_set_root(id, elem);
  if (st !== 0) throw new XmlError("set_root failed (status " + st + ")", 0, 0);
}

export async function createElement(id, name) {
  await init();
  return createElementSync(id, name);
}
export async function createText(id, text) {
  await init();
  return createTextSync(id, text);
}
export async function setAttribute(elem, name, value) {
  await init();
  return setAttributeSync(elem, name, value);
}
export async function appendChild(parent, child) {
  await init();
  return appendChildSync(parent, child);
}
export async function setRoot(id, elem) {
  await init();
  return setRootSync(id, elem);
}

/* ---- validation faces: XSD 1.1 + ISO Schematron (leptris-ts#92) ----
 * Schemas live in their own wasm registries addressed by integer
 * ids (0 = failure), mirroring the document registry; instances are
 * documents already loaded with load(). Synchronous after await
 * init(); the async twins delegate. */

/** Encode to a NUL-terminated heap buffer, returning {buf, len}
 * (len excludes the terminator). Caller frees buf. */
function encBytes(s) {
  const bytes = new TextEncoder().encode(s);
  const buf = theMod._malloc(bytes.length + 1);
  if (!buf) throw new XmlError("allocation failed", 0, 0);
  theMod.HEAPU8.set(bytes, buf);
  theMod.HEAPU8[buf + bytes.length] = 0;
  return { buf, len: bytes.length };
}

function lastErrorMessage(fallback) {
  return readStr(theMod._leptris_wasm_last_error(), false) || fallback;
}

/** Compile an XSD schema (engine's 1.1/1.0 selection is the
 * schema's own @version). Throws XsdError on a malformed schema
 * (engine detail included) — the error-carrying handle is freed
 * before throwing. Returns the schema id for the other xsd* faces. */
export function xsdCompileSync(schema) {
  requireInitialized();
  const { buf, len } = encBytes(schema);
  try {
    const id = theMod._leptris_wasm_xsd_compile(buf, len);
    if (!id) throw new XsdError(lastErrorMessage("xsd compile failed"), 0, 0);
    const err = theMod._leptris_wasm_xsd_error(id);
    if (err) {
      const detail = readStr(err, true);
      theMod._leptris_wasm_xsd_close(id);
      throw new XsdError("XSD schema invalid: " + detail, 0, 0);
    }
    return id;
  } finally {
    theMod._free(buf);
  }
}

/** Free a compiled schema. Using the id afterwards throws XsdError
 * on the validating faces. */
export function xsdCloseSync(id) {
  requireInitialized();
  theMod._leptris_wasm_xsd_close(id);
}

/** Validate a loaded document against the schema. Throws XsdError
 * when either id is stale (status -1). */
export function xsdValidateSync(schemaId, docId) {
  requireInitialized();
  const st = theMod._leptris_wasm_xsd_validate(schemaId, docId);
  if (st === -1) {
    throw new XsdError(
      "xsd_validate: invalid schema or document id", 0, 0);
  }
  return st === 1;
}

/** Structured findings of the LAST xsdValidateSync call on this
 * schema: [{kind, component, line, column, message}] — empty when
 * the document was valid (the next validate replaces them). */
export function xsdErrorReportSync(schemaId) {
  requireInitialized();
  const ptr = theMod._leptris_wasm_xsd_error_report(schemaId);
  if (!ptr) {
    throw new XsdError("xsd error report failed (invalid schema id)", 0, 0);
  }
  return JSON.parse(readStr(ptr, true));
}

/** The schema's effective XSD version: "1.1" (root @version="1.1")
 * or "1.0". */
export function xsdVersionSync(schemaId) {
  requireInitialized();
  const ptr = theMod._leptris_wasm_xsd_version(schemaId);
  if (!ptr) throw new XsdError("invalid schema id", 0, 0);
  return readStr(ptr, true);
}

/** Top-level schema declarations compiled (0 is valid). */
export function xsdDeclarationCountSync(schemaId) {
  requireInitialized();
  const count = theMod._leptris_wasm_xsd_declaration_count(schemaId);
  if (count === -1) throw new XsdError("invalid schema id", 0, 0);
  return count;
}

/** Validate `lexical` against a built-in datatype ("xs:NAME"
 * spelling). Returns true/false, or null when the name is not in
 * the engine's built-in table. */
export function xsdBuiltinValidSync(builtin, lexical) {
  requireInitialized();
  const cb = enc(builtin);
  const cl = enc(lexical);
  try {
    const rc = theMod._leptris_wasm_xsd_builtin_valid(cb, cl);
    return rc === -1 ? null : rc === 1;
  } finally {
    theMod._free(cb);
    theMod._free(cl);
  }
}

/** Validate `lexical` against a user simpleType compiled into the
 * schema, by local name (restriction chains check every hop).
 * Returns true/false, or null when the schema has no such type. */
export function xsdSimpleValidSync(schemaId, typeName, lexical) {
  requireInitialized();
  const ct = enc(typeName);
  const cl = enc(lexical);
  try {
    const rc = theMod._leptris_wasm_xsd_simple_valid(schemaId, ct, cl);
    return rc === -1 ? null : rc === 1;
  } finally {
    theMod._free(ct);
    theMod._free(cl);
  }
}

/** Compile an ISO Schematron schema. `phase` (optional) selects the
 * active patterns; an unknown phase id excludes every pattern (the
 * engine's semantic — validity is then vacuously true). Throws
 * SchematronError with the engine's detail on failure. */
export function schematronCompileSync(schema, phase) {
  requireInitialized();
  const { buf, len } = encBytes(schema);
  const pbuf = phase != null ? enc(phase) : 0;
  try {
    const id =
      theMod._leptris_wasm_schematron_compile(buf, len, pbuf || 0);
    if (!id) {
      throw new SchematronError(
        lastErrorMessage("schematron compile failed"), 0, 0);
    }
    return id;
  } finally {
    theMod._free(buf);
    if (pbuf) theMod._free(pbuf);
  }
}

/** Free a compiled Schematron schema. */
export function schematronCloseSync(id) {
  requireInitialized();
  theMod._leptris_wasm_schematron_close(id);
}

/** Schema-level error detail, or null when there is none. */
export function schematronErrorSync(id) {
  requireInitialized();
  const ptr = theMod._leptris_wasm_schematron_error(id);
  if (!ptr) return null;
  return readStr(ptr, true);
}

/** Validity = zero failed asserts (successful reports do not
 * invalidate). Throws SchematronError when either id is stale. */
export function schematronValidSync(schId, docId) {
  requireInitialized();
  const st = theMod._leptris_wasm_schematron_valid(schId, docId);
  if (st === -1) {
    throw new SchematronError(
      "schematron_valid: invalid schema or document id", 0, 0);
  }
  return st === 1;
}

/** The full SVRL report (svrl:schematron-output with failed-assert
 * / successful-report entries) as serialized XML, or null when the
 * engine produced no report. Parse it with load() to query it. */
export function schematronValidateSync(schId, docId) {
  requireInitialized();
  const ptr = theMod._leptris_wasm_schematron_validate(schId, docId);
  if (!ptr) return null;
  return readStr(ptr, true);
}

export async function xsdCompile(schema) {
  await init();
  return xsdCompileSync(schema);
}
export async function xsdValidate(schemaId, docId) {
  await init();
  return xsdValidateSync(schemaId, docId);
}
export async function xsdErrorReport(schemaId) {
  await init();
  return xsdErrorReportSync(schemaId);
}
export async function xsdVersion(schemaId) {
  await init();
  return xsdVersionSync(schemaId);
}
export async function xsdClose(schemaId) {
  await init();
  return xsdCloseSync(schemaId);
}
export async function xsdDeclarationCount(schemaId) {
  await init();
  return xsdDeclarationCountSync(schemaId);
}
export async function xsdBuiltinValid(builtin, lexical) {
  await init();
  return xsdBuiltinValidSync(builtin, lexical);
}
export async function xsdSimpleValid(schemaId, typeName, lexical) {
  await init();
  return xsdSimpleValidSync(schemaId, typeName, lexical);
}
export async function schematronCompile(schema, phase) {
  await init();
  return schematronCompileSync(schema, phase);
}
export async function schematronClose(schemaId) {
  await init();
  return schematronCloseSync(schemaId);
}
export async function schematronError(schemaId) {
  await init();
  return schematronErrorSync(schemaId);
}
export async function schematronValid(schId, docId) {
  await init();
  return schematronValidSync(schId, docId);
}
export async function schematronValidate(schId, docId) {
  await init();
  return schematronValidateSync(schId, docId);
}

/* ---- canonicalization face (leptris-ts#105) ------------------------
 * Byte-parity with the native Document#canonicalize faces. */

/** C14N version: "1.0" (default) or "1.1" (numbers 0/1 pass
 * through). */
function c14nVersion(version) {
  if (version == null) return 0;
  if (version === "1.0") return 0;
  if (version === "1.1") return 1;
  if (version === 0 || version === 1) return version;
  throw new XmlError('c14n version must be "1.0" or "1.1"', 0, 0);
}

/* Build the NULL-terminated char** the engine's inclusive-prefix
 * parameter expects, in wasm memory. Returns {arr, encs} (null when
 * unused) — free both in the caller. */
function encPrefixArray(prefixes) {
  if (!prefixes || !prefixes.length) return null;
  const arr = theMod._malloc((prefixes.length + 1) * 4);
  if (!arr) throw new XmlError("allocation failed", 0, 0);
  const encs = prefixes.map((p) => enc(String(p)));
  for (let i = 0; i < encs.length; i++) {
    theMod.HEAPU32[(arr >> 2) + i] = encs[i];
  }
  theMod.HEAPU32[(arr >> 2) + encs.length] = 0;
  return { arr, encs };
}

function freePrefixArray(handle) {
  if (!handle) return;
  for (const e of handle.encs) theMod._free(e);
  theMod._free(handle.arr);
}

/** Canonical XML (C14N) form of a document. Options (all optional):
 * version "1.0" (default) | "1.1"; exclusive (mode, default false);
 * inclusiveNamespaces: prefixes to fold into exclusive output;
 * withComments (default false). Throws XmlError on failure. */
export function canonicalizeSync(id, options = {}) {
  requireInitialized();
  const version = c14nVersion(options.version);
  const mode = options.exclusive ? 1 : 0;
  const prefixes = encPrefixArray(options.inclusiveNamespaces);
  try {
    const ptr = theMod._leptris_wasm_c14n(
      id, version, mode, prefixes ? prefixes.arr : 0,
      options.withComments ? 1 : 0);
    if (!ptr) {
      throw new XmlError(lastErrorMessage("canonicalize failed"), 0, 0);
    }
    return readStr(ptr, true);
  } finally {
    freePrefixArray(prefixes);
  }
}

export async function canonicalize(id, options) {
  await init();
  return canonicalizeSync(id, options);
}

/* ---- tree diff face (leptris-ts#105) -------------------------------
 * Digest-pruned ordered edit script. Diffs live in their own wasm
 * registry addressed by integer ids (16 live diffs); instances are
 * documents already loaded with load(). */

/** Compute the diff between two loaded documents. Options:
 * ignoreWs (treats whitespace-only text nodes as absent). Returns
 * the diff id. Throws XmlError on stale document ids. */
export function diffOpenSync(docA, docB, options = {}) {
  requireInitialized();
  const id = theMod._leptris_wasm_diff_open(
    docA, docB, options.ignoreWs ? 1 : 0);
  if (!id) {
    throw new XmlError(
      lastErrorMessage("diff: invalid document id or registry exhausted"),
      0, 0);
  }
  return id;
}

/** The op list: [{type, name, path, before, after}] in document
 * order — the ruby Diff#ops shape ("insert" | "delete" |
 * "update_text" | "update_attr"). */
export function diffOpsSync(diffId) {
  requireInitialized();
  const ptr = theMod._leptris_wasm_diff_ops(diffId);
  if (!ptr) {
    throw new XmlError("diff ops failed (invalid diff id)", 0, 0);
  }
  return JSON.parse(readStr(ptr, true));
}

/** The engine's line-per-op serialization ("" when identical). */
export function diffSerializeSync(diffId) {
  requireInitialized();
  const ptr = theMod._leptris_wasm_diff_serialize(diffId);
  if (!ptr) {
    throw new XmlError("diff serialize failed (invalid diff id)", 0, 0);
  }
  return readStr(ptr, true);
}

/** Free a diff handle; the id is stale afterwards. */
export function diffCloseSync(diffId) {
  requireInitialized();
  theMod._leptris_wasm_diff_close(diffId);
}

export async function diffOpen(docA, docB, options) {
  await init();
  return diffOpenSync(docA, docB, options);
}
export async function diffOps(diffId) {
  await init();
  return diffOpsSync(diffId);
}
export async function diffSerialize(diffId) {
  await init();
  return diffSerializeSync(diffId);
}
export async function diffClose(diffId) {
  await init();
  return diffCloseSync(diffId);
}

/* ---- descriptor plan walk face (leptris-ts#105) --------------------
 * The engine's #1039 tree-shaped materialization: compile a plan
 * tree once, then materialize whole subtrees in one native pass.
 * The spec shape mirrors the ruby binding's Descriptor.build hash;
 * the walk result mirrors ruby PlanValue#to_ruby:
 *   element    -> {kind:"element", name, type_tag,
 *                  attributes, children}
 *   collection -> bare array
 *   callback   -> {value, position, type_tag}
 *   scalar/raw -> the typed value (type integer|float|boolean
 *                  casts; unparseable source falls back to the
 *                  string — ruby's lenient semantics). */

const PLAN_KINDS = {
  scalar: 1,
  collection: 2,
  nested: 3,
  raw: 4,
  content: 5,
  callback: 6,
  wildcard: 7,
};
const PLAN_NS_FORMS = { none: 0, any: 2, unqualified: 3 };
const PLAN_FLAGS = {
  mixed_content: 0x1,
  ordered: 0x2,
  cdata: 0x4,
  ns_lenient: 0x8,
  order_spine: 0x10,
};
const PLAN_TYPES = { string: 0, integer: 1, float: 2, boolean: 3 };

/* The compiled plan's JS-side row table (for attribute typing at
 * walk time); plan ids -> flattened plans. */
const planRows = new Map();

/** Flattens the nested spec tree into the engine's flat plans
 * array (child rows reference plans by index). Identity-memoized
 * (leptris#1743): each unique plan object flattens once and shared
 * rows reference one index; a cycle throws. Returns the root
 * index (always 0). */
function flattenPlan(tree, plans, memo) {
  const hit = memo.get(tree);
  if (hit !== undefined) {
    if (hit === "in-progress") {
      throw new XmlError(
        "plan tree contains a cycle — the plan graph must be a DAG",
        0, 0);
    }
    return hit;
  }
  if (!tree || typeof tree !== "object") {
    throw new XmlError("plan spec must be an object with a name", 0, 0);
  }
  if (typeof tree.name !== "string") {
    throw new XmlError("plan spec rows require a name", 0, 0);
  }
  memo.set(tree, "in-progress");
  const row = { ...tree };
  plans.push(row);
  const index = plans.length - 1;
  // Ruby parity (Descriptor.flatten_plan): the finished index is
  // memoized BEFORE the children recurse, so a self-referential
  // plan tree folds to a shared index instead of raising — the
  // engine's pool is static and walks data, not the plan graph.
  memo.set(tree, index);
  row.children = (row.children || []).map((child) => {
    if (child.kind === "nested" || child.kind === "ordered_deferred") {
      return {
        ...child,
        child_plan_index: flattenPlan(child.plan, plans, memo),
      };
    }
    return child;
  });
  return index;
}

function planKindCode(row) {
  const kind = row.kind == null ? "scalar" : row.kind;
  const code = PLAN_KINDS[kind];
  if (code === undefined) {
    throw new XmlError(
      `plan row kind must be one of ${Object.keys(PLAN_KINDS).join("|")}, ` +
        `got ${JSON.stringify(kind)}`, 0, 0);
  }
  return code;
}

function planTypeTagCode(row) {
  if (row.type !== undefined) {
    const code = PLAN_TYPES[row.type];
    if (code === undefined) {
      throw new XmlError(
        `plan row type must be one of ${Object.keys(PLAN_TYPES).join("|")}` +
          ` or a numeric type_tag, got ${JSON.stringify(row.type)}`, 0, 0);
    }
    return code;
  }
  return row.type_tag || 0;
}

function planNsFormCode(ns) {
  if (ns == null || ns === "none") return { form: 0, uri: null };
  if (typeof ns === "string") {
    const form = PLAN_NS_FORMS[ns];
    if (form === undefined) {
      throw new XmlError(
        `plan ns must be "none"|"any"|"unqualified" or {exact}, ` +
          `got ${JSON.stringify(ns)}`, 0, 0);
    }
    return { form, uri: null };
  }
  if (typeof ns === "object" && typeof ns.exact === "string") {
    return { form: 1, uri: ns.exact };
  }
  throw new XmlError(
    `plan ns must be "none"|"any"|"unqualified" or {exact}, got ` +
      `${JSON.stringify(ns)}`, 0, 0);
}

function planFlagsCode(flags) {
  if (!flags) return 0;
  let code = 0;
  for (const f of flags) {
    const bit = PLAN_FLAGS[f];
    if (bit === undefined) {
      throw new XmlError(
        `plan flags must be one of ${Object.keys(PLAN_FLAGS).join("|")}, ` +
          `got ${JSON.stringify(f)}`, 0, 0);
    }
    code |= bit;
  }
  return code;
}

/* ruby's when:+ vocabulary: {attr: value} or [[attr, value], ...]. */
function planPredicates(row) {
  const preds = row.when;
  if (!preds) return [];
  const pairs =
    !Array.isArray(preds) && typeof preds === "object"
      ? Object.entries(preds)
      : preds;
  if (!Array.isArray(pairs)) {
    throw new XmlError(
      "plan when must be an object or [attr, value] pairs", 0, 0);
  }
  for (const pair of pairs) {
    if (!Array.isArray(pair) || pair.length !== 2 || pair[1] == null) {
      throw new XmlError(
        "plan when pairs must be [attr, value] with non-nil values", 0, 0);
    }
  }
  return pairs;
}

/** Compile a descriptor plan (the ruby Descriptor.build spec shape).
 * Rows: {name, kind, type, when, ns, nsPrefix, plan?, type_tag?}.
 * Returns the plan id (16 live plans); the spec's row table is
 * retained for attribute typing at walk time. Throws XmlError on
 * an invalid spec. */
export function planBuildSync(spec) {
  requireInitialized();
  const plans = [];
  flattenPlan(spec, plans, new Map());
  const specId = theMod._leptris_wasm_plan_spec_new();
  if (!specId) {
    throw new XmlError("plan spec registry exhausted", 0, 0);
  }
  const anchors = [];
  const enc = (s) => {
    if (s == null) return 0;
    const bytes = new TextEncoder().encode(s);
    const buf = theMod._malloc(bytes.length + 1);
    if (!buf) throw new XmlError("allocation failed", 0, 0);
    theMod.HEAPU8.set(bytes, buf);
    theMod.HEAPU8[buf + bytes.length] = 0;
    anchors.push(buf);
    return buf;
  };
  try {
    for (let i = 0; i < plans.length; i++) {
      const p = plans[i];
      const ns = planNsFormCode(p.ns);
      const prefix = p.ns_prefix || (p.ns && p.ns.prefix);
      const pi = theMod._leptris_wasm_plan_spec_add_plan(
        specId, enc(p.name), ns.form, enc(ns.uri), enc(prefix),
        planFlagsCode(p.flags));
      if (pi !== i) throw new XmlError("plan spec add_plan failed", 0, 0);
      const attrs = p.attributes || [];
      for (let j = 0; j < attrs.length; j++) {
        const row = attrs[j];
        const rowNs = planNsFormCode(row.ns);
        const ri = theMod._leptris_wasm_plan_spec_add_attr(
          specId, i, enc(row.name), planKindCode(row),
          planTypeTagCode(row), rowNs.form, enc(rowNs.uri),
          enc(row.ns_prefix || (row.ns && row.ns.prefix)));
        if (ri !== j) throw new XmlError("plan spec add_attr failed", 0, 0);
        planPredicates(row).forEach(([name, value], k) => {
          const ki = theMod._leptris_wasm_plan_spec_add_predicate(
            specId, i, 1, j, enc(String(name)), enc(String(value)));
          if (ki !== k) {
            throw new XmlError("plan spec add_predicate failed", 0, 0);
          }
        });
      }
      const children = p.children || [];
      for (let j = 0; j < children.length; j++) {
        const row = children[j];
        const rowNs = planNsFormCode(row.ns);
        const ri = theMod._leptris_wasm_plan_spec_add_child(
          specId, i, enc(row.name), planKindCode(row),
          planTypeTagCode(row),
          row.child_plan_index != null ? row.child_plan_index : -1,
          rowNs.form,
          row.kind === "wildcard" && "ns" in row ? 1 : 0,
          enc(rowNs.uri), enc(row.ns_prefix || (row.ns && row.ns.prefix)));
        if (ri !== j) throw new XmlError("plan spec add_child failed", 0, 0);
        planPredicates(row).forEach(([name, value], k) => {
          const ki = theMod._leptris_wasm_plan_spec_add_predicate(
            specId, i, 0, j, enc(String(name)), enc(String(value)));
          if (ki !== k) {
            throw new XmlError("plan spec add_predicate failed", 0, 0);
          }
        });
      }
    }
    const planId = theMod._leptris_wasm_plan_build(specId);
    if (!planId) {
      throw new XmlError(lastErrorMessage("plan build failed"), 0, 0);
    }
    planRows.set(planId, plans);
    return planId;
  } finally {
    for (const a of anchors) theMod._free(a);
    // plan_build consumed the slot on both paths; this is a no-op
    // then, and releases on the throw paths above.
    theMod._leptris_wasm_plan_spec_free(specId);
  }
}

/** Free a compiled plan; the id is stale afterwards. */
export function planCloseSync(planId) {
  requireInitialized();
  theMod._leptris_wasm_plan_close(planId);
  planRows.delete(planId);
}

/* Attribute values come back as strings from the walk; apply the
 * row's type tag with ruby's cast_attribute semantics. */
function castAttribute(value, tag) {
  if (tag === 1) {
    const m = /^[-+]?\d+$/.exec(String(value).trim());
    return m ? Number(value) : value;
  }
  if (tag === 2) {
    const n = Number(value);
    return value !== "" && Number.isFinite(n) ? n : value;
  }
  if (tag === 3) {
    if (value === "true" || value === "1") return true;
    if (value === "false" || value === "0") return false;
    return value;
  }
  return value;
}

function castAttributes(attributes, plan) {
  const rows = (plan && plan.attributes) || [];
  const out = {};
  for (const [k, v] of Object.entries(attributes)) {
    const row = rows.find((r) => r.name === k);
    out[k] = row ? castAttribute(v, planTypeTagCode(row)) : v;
  }
  return out;
}

/* The producing row of a child value: single-row plans skip the
 * name probe (ruby's fast path); multi-row plans look the wire
 * name up. Returns the nested plan index, or null. */
function childPlanIndexFor(value, plan) {
  if (!plan || !Array.isArray(plan.children) || !plan.children.length) {
    return null;
  }
  const rows = plan.children;
  const row =
    rows.length === 1 ? rows[0] : rows.find((r) => r.name === value.name);
  if (!row || row.child_plan_index == null || row.child_plan_index < 0) {
    return null;
  }
  return row.child_plan_index;
}

/* Fold the C wire shape into the ruby to_ruby shape: collections
 * collapse to bare arrays after member-plan threading; element
 * attributes cast by the retained row table. An unresolvable
 * producing row passes no plan (ruby's child_plan_for_position
 * nil), so nothing casts. */
function decoratePlanValue(value, plans, planIndex) {
  if (value === null || typeof value !== "object") return value;
  if (value.kind === "collection") {
    const memberPlan = childPlanIndexFor(value, plans[planIndex]);
    return value.items.map((item) =>
      decoratePlanValue(item, plans, memberPlan));
  }
  if (value.kind === "element") {
    const plan = plans[planIndex];
    return {
      kind: "element",
      name: value.name,
      type_tag: value.type_tag,
      attributes: castAttributes(value.attributes || {}, plan),
      children: (value.children || []).map((child) =>
        decoratePlanValue(
          child, plans, childPlanIndexFor(child, plan))),
    };
  }
  return value; // callback {value, position, type_tag}
}

function planRowsFor(planId) {
  const plans = planRows.get(planId);
  if (!plans) throw new XmlError("invalid plan id", 0, 0);
  return plans;
}

/** Walk a loaded document against the plan (the root plan applies
 * to the context node: 0 = the document root, or a write-face
 * element address). Throws XmlError on a stale plan/document id. */
export function planWalkSync(planId, docId, ctx = 0) {
  requireInitialized();
  const plans = planRowsFor(planId);
  const ptr = theMod._leptris_wasm_plan_walk(docId, ctx, planId);
  if (!ptr) {
    throw new XmlError(lastErrorMessage("plan walk failed"), 0, 0);
  }
  return decoratePlanValue(JSON.parse(readStr(ptr, true)), plans, 0);
}

/** Fused parse + walk (no document registry slot): source bytes ->
 * the same result tree as planWalkSync on the parsed root. */
export function planMaterializeSync(planId, source) {
  requireInitialized();
  const plans = planRowsFor(planId);
  const { buf, len } = encBytes(source);
  try {
    const ptr = theMod._leptris_wasm_plan_materialize(buf, len, planId);
    if (!ptr) {
      throw new XmlError(
        lastErrorMessage("plan materialize failed"), 0, 0);
    }
    return decoratePlanValue(JSON.parse(readStr(ptr, true)), plans, 0);
  } finally {
    theMod._free(buf);
  }
}

export async function planBuild(spec) {
  await init();
  return planBuildSync(spec);
}
export async function planWalk(planId, docId, ctx) {
  await init();
  return planWalkSync(planId, docId, ctx);
}
export async function planMaterialize(planId, source) {
  await init();
  return planMaterializeSync(planId, source);
}
export async function planClose(planId) {
  await init();
  return planCloseSync(planId);
}

// leptris — XML for JavaScript at libleptris speed.
//
// ES module over the wasm bridge: parse, serialize, XPath string
// evaluation. Documents live in the wasm registry addressed by an
// integer id; load/close bracket their lifetime.

export const VERSION = "1.10.41";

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

/** Stylesheet compilation/transformation failure (XSLT face). */
export class XsltError extends XmlError {
  constructor(message, line, column) {
    super(message, line, column);
    this.name = "XsltError";
  }
}

/** Query compilation/evaluation failure (XQuery face). */
export class XqueryError extends XmlError {
  constructor(message, line, column) {
    super(message, line, column);
    this.name = "XqueryError";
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

/* LEPTRIS_PARSE_* flag bits (src/include/leptris/types.h). */
const PARSE_FLAG_STRICT_WF = 512;

function parseFlagsCode(options) {
  if (!options) return 0;
  const strict = options.strictWf ?? options.strict_wf;
  return strict ? PARSE_FLAG_STRICT_WF : 0;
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
 * the parser reports them). Returns the document id.
 *
 * `options.strictWf` (or `strict_wf`) turns on the engine's
 * LEPTRIS_PARSE_STRICT_WF validation (leptris#2607): XML 1.0/1.1 Char
 * and Namespaces well-formedness (unbound prefixes, reserved xml/xmlns
 * declarations, duplicate expanded-name attributes, QName lexical
 * rules, XML 1.1 prefix undeclaration `xmlns:p=""`). */
export async function load(xml, options) {
  await init();
  return loadSync(xml, options);
}

/** Parse synchronously after awaiting init(). */
export function loadSync(xml, options = {}) {
  requireInitialized();
  const bytes = new TextEncoder().encode(xml);
  const buf = theMod._malloc(bytes.length + 1);
  if (!buf) throw new XmlError("allocation failed", 0, 0);
  theMod.HEAPU8.set(bytes, buf);
  theMod.HEAPU8[buf + bytes.length] = 0;
  try {
    const flags = parseFlagsCode(options);
    const id = flags
      ? theMod._leptris_wasm_load_flags(buf, bytes.length, flags)
      : theMod._leptris_wasm_load(buf, bytes.length);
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

/** Parse HTML through the WHATWG engine (default) or the
 * libxml2/Nokogiri compatibility lane (`options.mode === "html4"`).
 * Malformed input degrades to text instead of throwing. Returns the
 * document id. */
export async function parseHtml(html, options) {
  await init();
  return parseHtmlSync(html, options);
}

/** Parse HTML synchronously after awaiting init(). Options:
 * `mode: "whatwg" | "html4"` (default "whatwg"). */
export function parseHtmlSync(html, options = {}) {
  requireInitialized();
  const mode = options.mode ?? "whatwg";
  if (mode !== "whatwg" && mode !== "html4") {
    throw new XmlError('HTML mode must be "whatwg" or "html4"', 0, 0);
  }
  const { buf, len } = encBytes(html);
  try {
    const id = theMod._leptris_wasm_parse_html(buf, len, mode === "html4" ? 1 : 0);
    if (id) return id;
  } finally {
    theMod._free(buf);
  }
  const msg = readStr(theMod._leptris_wasm_last_error(), false) || "HTML parse failed";
  throw new XmlError(msg, 0, 0);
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

/** Serialize with emitter options (leptris-ts#135): `indent` (0 =
 * compact, N = pretty-print with N spaces per level), `xmlDeclaration`
 * (include the <?xml ...?> declaration) and `expandEmpty`
 * (<a></a> instead of <a/>). */
export function serializeWithOptionsSync(id, options = {}) {
  requireInitialized();
  const ptr = theMod._leptris_wasm_xml_with_options(
    id,
    Number(options.indent ?? 0) | 0,
    options.xmlDeclaration ? 1 : 0,
    options.expandEmpty ? 1 : 0);
  if (!ptr) throw new XmlError(lastErrorMessage("serialization failed"), 0, 0);
  return readStr(ptr, true);
}

export async function serializeWithOptions(id, options) {
  await init();
  return serializeWithOptionsSync(id, options);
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
  const ptr = theMod._leptris_wasm_tree_bin(id);
  if (!ptr) throw new XmlError("tree export failed", 0, 0);
  try {
    return decodeTreeSnapshot(ptr);
  } finally {
    theMod._leptris_wasm_free_str(ptr);
  }
}

/* ---- binary tree snapshot decoder (leptris-ts#158) ------------------
 * Mirrors the wire layout documented at leptris_wasm_tree_bin in
 * src/leptris_wasm.c. The snapshot objects are identical to the JSON
 * export's: same node kinds, property order, attribute triples, and
 * null-vs-empty string distinction. The string blob is decoded once
 * with TextDecoder; when it holds non-ASCII bytes, a byte->UTF-16
 * index map keeps substring slicing exact (UTF-8 length -> 1 or 2
 * UTF-16 code units). */
const TREE_DECODER = new TextDecoder("utf-8");

function decodeTreeSnapshot(ptr) {
  const heap = theMod.HEAPU8;
  const dv = new DataView(heap.buffer, ptr);
  const structLen = dv.getUint32(0, true);
  const strLen = dv.getUint32(4, true);
  const flags = dv.getUint32(8, true);
  const structEnd = 12 + structLen;
  const strStart = 12 + structLen;
  let strText = "";
  let u16 = null;
  if (strLen > 0) {
    const base = ptr + strStart;
    strText = TREE_DECODER.decode(heap.subarray(base, base + strLen));
    if ((flags & 1) === 0) {
      u16 = new Uint32Array(strLen + 1);
      let pos = 0;
      let units = 0;
      while (pos < strLen) {
        u16[pos] = units;
        const c = heap[base + pos];
        if (c < 0x80) {
          pos += 1;
          units += 1;
        } else if (c < 0xE0) {
          if (pos + 1 <= strLen) u16[pos + 1] = units;
          pos += 2;
          units += 1;
        } else if (c < 0xF0) {
          if (pos + 1 <= strLen) u16[pos + 1] = units;
          if (pos + 2 <= strLen) u16[pos + 2] = units;
          pos += 3;
          units += 1;
        } else {
          if (pos + 1 <= strLen) u16[pos + 1] = units;
          if (pos + 2 <= strLen) u16[pos + 2] = units;
          if (pos + 3 <= strLen) u16[pos + 3] = units;
          pos += 4;
          units += 2;
        }
      }
      u16[strLen] = units;
    }
  }
  const readString = (off, len) => {
    if (off === 0xFFFFFFFF) return null;
    return u16
      ? strText.substring(u16[off], u16[off + len])
      : strText.substring(off, off + len);
  };
  let pos = 12;
  const childrenStack = [];
  let root = null;
  while (pos < structEnd) {
    const kind = dv.getUint8(pos++);
    if (kind === 0) {
      childrenStack.pop();
      if (childrenStack.length === 0) break;
      continue;
    }
    let node;
    if (kind === 1) {
      const prefix = readString(dv.getUint32(pos, true), dv.getUint32(pos + 4, true));
      const localName = readString(dv.getUint32(pos + 8, true), dv.getUint32(pos + 12, true));
      const namespaceURI = readString(dv.getUint32(pos + 16, true), dv.getUint32(pos + 20, true));
      const attrCount = dv.getUint32(pos + 24, true);
      pos += 28;
      const attributes = new Array(attrCount);
      for (let i = 0; i < attrCount; i++) {
        const aName = readString(dv.getUint32(pos, true), dv.getUint32(pos + 4, true));
        const aValue = readString(dv.getUint32(pos + 8, true), dv.getUint32(pos + 12, true));
        const aNs = readString(dv.getUint32(pos + 16, true), dv.getUint32(pos + 20, true));
        pos += 24;
        attributes[i] = [aName, aValue, aNs];
      }
      const name = prefix && prefix.length ? prefix + ":" + localName : localName;
      node = { kind: "element", name, localName, prefix, namespaceURI, attributes, children: [] };
    } else if (kind === 5) {
      const target = readString(dv.getUint32(pos, true), dv.getUint32(pos + 4, true));
      const text = readString(dv.getUint32(pos + 8, true), dv.getUint32(pos + 12, true));
      pos += 16;
      node = { kind: "pi", target, text };
    } else if (kind === 6) {
      const name = readString(dv.getUint32(pos, true), dv.getUint32(pos + 4, true));
      pos += 8;
      node = { kind: "entity", name };
    } else if (kind === 2 || kind === 3 || kind === 4) {
      const text = readString(dv.getUint32(pos, true), dv.getUint32(pos + 4, true));
      pos += 8;
      const kindName = kind === 2 ? "text" : kind === 3 ? "cdata" : "comment";
      node = { kind: kindName, text };
    } else {
      throw new XmlError("tree export failed", 0, 0);
    }
    if (childrenStack.length === 0) {
      root = node;
    } else {
      childrenStack[childrenStack.length - 1].push(node);
    }
    if (kind === 1) childrenStack.push(node.children);
  }
  if (!root) throw new XmlError("tree export failed", 0, 0);
  return root;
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

/* ---- engine faces (leptris-ts#135) ----------------------------------
 * Low-level faces downstream bindings consume directly: the engine's
 * content digest, the canonical digest (SHA-256 of the canonical
 * form), string-in canonicalization helpers, the root's live node
 * handle, and raw wasm exports access. */

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x, n) {
  return (x >>> n) | (x << (32 - n));
}

/** Lowercase SHA-256 hex digest (FIPS 180-4) of bytes. */
function sha256Hex(bytes) {
  const len = bytes.length;
  const total = ((len + 9 + 63) >> 6) << 6;
  const m = new Uint8Array(total);
  m.set(bytes);
  m[len] = 0x80;
  const dv = new DataView(m.buffer);
  dv.setUint32(total - 8, Math.floor(len / 0x20000000), false);
  dv.setUint32(total - 4, (len << 3) >>> 0, false);
  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const odv = new DataView(out.buffer);
  odv.setUint32(0, h0); odv.setUint32(4, h1); odv.setUint32(8, h2);
  odv.setUint32(12, h3); odv.setUint32(16, h4); odv.setUint32(20, h5);
  odv.setUint32(24, h6); odv.setUint32(28, h7);
  let hex = "";
  for (const b of out) hex += b.toString(16).padStart(2, "0");
  return hex;
}

/** Content-defined 64-bit Merkle digest of the document root, as a
 * 16-char lowercase hex string. Options: `dropWhitespace` (skip
 * whitespace-only text nodes), `attrOrder` (hash attributes in document
 * order instead of sorted). */
export function digestSync(id, options = {}) {
  requireInitialized();
  const flags = (options.dropWhitespace ? 1 : 0) | (options.attrOrder ? 2 : 0);
  const ptr = theMod._leptris_wasm_digest(id, flags);
  if (!ptr) throw new XmlError("digest failed (invalid document id)", 0, 0);
  return readStr(ptr, true);
}

export async function digest(id, options) {
  await init();
  return digestSync(id, options);
}

/** Content digest of a live node handle (createElementSync etc.). */
export function nodeDigestSync(handle, options = {}) {
  requireInitialized();
  const flags = (options.dropWhitespace ? 1 : 0) | (options.attrOrder ? 2 : 0);
  const ptr = theMod._leptris_wasm_node_digest(handle, flags);
  if (!ptr) throw new XmlError("digest failed (invalid node handle)", 0, 0);
  return readStr(ptr, true);
}

export async function nodeDigest(handle, options) {
  await init();
  return nodeDigestSync(handle, options);
}

/** Lowercase SHA-256 hex digest of the document's canonical form (the
 * canonical-digest shape). Same options as canonicalizeSync. */
export function canonicalDigestSync(id, options = {}) {
  const canonical = canonicalizeSync(id, options);
  return sha256Hex(new TextEncoder().encode(canonical));
}

export async function canonicalDigest(id, options) {
  await init();
  return canonicalDigestSync(id, options);
}

/** Canonicalize an XML string (parse + canonicalize + release). Same
 * options as canonicalizeSync. */
export function canonicalizeXmlSync(xml, options = {}) {
  requireInitialized();
  const id = loadSync(xml);
  try {
    return canonicalizeSync(id, options);
  } finally {
    closeSync(id);
  }
}

export async function canonicalizeXml(xml, options) {
  await init();
  return canonicalizeXmlSync(xml, options);
}

/** Lowercase SHA-256 hex digest of the canonical form of an XML string. */
export function canonicalDigestXmlSync(xml, options = {}) {
  requireInitialized();
  const id = loadSync(xml);
  try {
    return canonicalDigestSync(id, options);
  } finally {
    closeSync(id);
  }
}

export async function canonicalDigestXml(xml, options) {
  await init();
  return canonicalDigestXmlSync(xml, options);
}

/** The initialized Emscripten module — the raw wasm exports (HEAPU8 /
 * HEAPU32, _malloc/_free, the _leptris_wasm_* bridge functions) for
 * downstream bindings that need live node handles or direct engine
 * access. Requires `await init()` first. */
export function wasmModule() {
  requireInitialized();
  return theMod;
}

/** The live node handle (opaque engine address) of the document root
 * element, or 0 when the document has no root. */
export function rootHandleSync(id) {
  requireDoc(id);
  return theMod._leptris_wasm_root_handle(id) >>> 0;
}

export async function rootHandle(id) {
  await init();
  return rootHandleSync(id);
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

/* ---- XSLT face (leptris-ts#147) -------------------------------------
 * Compiled stylesheets live in their own wasm registry addressed by
 * integer ids (16 live stylesheets); source documents are documents
 * already loaded with load(). The engine reads the XSLT version off
 * the stylesheet root's @version, so the same compile/apply pair
 * serves the 1.0 and the 3.0 engine (xsl:iterate, xsl:map,
 * accumulators and the rest ride the 3.0 path). */

/** Compile a stylesheet. Throws XsltError with the engine's detail on
 * a malformed stylesheet. Returns the stylesheet id for xsltApply. */
export function xsltCompileSync(stylesheet) {
  requireInitialized();
  const { buf, len } = encBytes(stylesheet);
  try {
    const id = theMod._leptris_wasm_xslt_compile(buf, len);
    if (!id) {
      throw new XsltError(lastErrorMessage("xslt compile failed"), 0, 0);
    }
    return id;
  } finally {
    theMod._free(buf);
  }
}

/** Free a compiled stylesheet; the id is stale afterwards. */
export function xsltCloseSync(xsltId) {
  requireInitialized();
  theMod._leptris_wasm_xslt_close(xsltId);
}

/** Transform a loaded document with a compiled stylesheet; returns
 * the serialized result (top-level text nodes and result fragments
 * preserved — the engine's apply_string contract). Throws XsltError
 * on a stale stylesheet/document id or a transform failure. */
export function xsltApplySync(xsltId, docId) {
  requireInitialized();
  const ptr = theMod._leptris_wasm_xslt_apply(xsltId, docId);
  if (!ptr) {
    throw new XsltError(lastErrorMessage("xslt apply failed"), 0, 0);
  }
  return readStr(ptr, true);
}

export async function xsltCompile(stylesheet) {
  await init();
  return xsltCompileSync(stylesheet);
}
export async function xsltApply(xsltId, docId) {
  await init();
  return xsltApplySync(xsltId, docId);
}
export async function xsltClose(xsltId) {
  await init();
  return xsltCloseSync(xsltId);
}

/* ---- XQuery face (leptris-ts#147) -----------------------------------
 * Compiled XQuery 1.0 queries live in their own wasm registry (16 live
 * queries). The engine reuses the XPath result type, so xqueryEval
 * answers the xpathFull shape and xqueryString the string value;
 * xquery is the fused expr-against-document form (compile + evaluate
 * + free in one call). */

/** Compile a query (prolog + body). Throws XqueryError with the
 * engine's detail on a syntax error. Returns the query id. */
export function xqueryCompileSync(query) {
  requireInitialized();
  const { buf, len } = encBytes(query);
  try {
    const id = theMod._leptris_wasm_xquery_compile(buf, len);
    if (!id) {
      throw new XqueryError(lastErrorMessage("xquery parse failed"), 0, 0);
    }
    return id;
  } finally {
    theMod._free(buf);
  }
}

/** Free a compiled query; the id is stale afterwards. */
export function xqueryCloseSync(queryId) {
  requireInitialized();
  theMod._leptris_wasm_xquery_close(queryId);
}

/** Evaluate a compiled query against a loaded document (the document
 * root is the context item): the xpathFull result shape — {kind,
 * string, boolean, number, nodes}. Throws XqueryError on a stale
 * query/document id or an evaluation failure. */
export function xqueryEvalSync(queryId, docId) {
  requireInitialized();
  const ptr = theMod._leptris_wasm_xquery_eval(queryId, docId);
  if (!ptr) {
    throw new XqueryError(
      lastErrorMessage("xquery evaluation failed"), 0, 0);
  }
  return JSON.parse(readStr(ptr, true));
}

/** The string-value form (xpath parity): nodesets yield the first
 * item's string value, atomics their string form. null = no string
 * form or an evaluation failure. */
export function xqueryStringSync(queryId, docId) {
  requireInitialized();
  const ptr = theMod._leptris_wasm_xquery_eval_string(queryId, docId);
  if (!ptr) return null;
  return readStr(ptr, true);
}

/** Fused compile + evaluate + free: `expr` against a loaded document,
 * answering the same shape as xqueryEvalSync. The registry slot is
 * released before returning — reuse a compiled id for hot loops. */
export function xquerySync(docId, expr) {
  requireInitialized();
  const queryId = xqueryCompileSync(expr);
  try {
    return xqueryEvalSync(queryId, docId);
  } finally {
    xqueryCloseSync(queryId);
  }
}

export async function xqueryCompile(query) {
  await init();
  return xqueryCompileSync(query);
}
export async function xqueryClose(queryId) {
  await init();
  return xqueryCloseSync(queryId);
}
export async function xqueryEval(queryId, docId) {
  await init();
  return xqueryEvalSync(queryId, docId);
}
export async function xqueryString(queryId, docId) {
  await init();
  return xqueryStringSync(queryId, docId);
}
export async function xquery(docId, expr) {
  await init();
  return xquerySync(docId, expr);
}

/* ---- streaming face (leptris-ts#147): the pull cursor --------------
 * Pull parsers live in their own wasm registry addressed by integer
 * ids (16 live pullers). pullNext advances one event per call;
 * pullDrain delivers up to maxCount events (0 or omitted = the rest of
 * the stream) in ONE crossing; streamEvents is the one-shot bulk drain
 * of a whole document (the yeptris-wasm events() shape).
 *
 * Events are {type, name?, text?, attrs?} — the ruby Pull::Event
 * vocabulary: type is one of start_element | end_element | text |
 * comment | cdata | pi | end_document | error | start_prefix |
 * end_prefix; name carries the element name or the PI target / prefix;
 * text the text, comment, CDATA, PI data, namespace URI or parse
 * message; attrs (start_element with attributes only) is a plain
 * {name: value} object. Absent fields are omitted, never null. */

/** Open a pull cursor over a document. The engine's puller borrows its
 * input, so the bridge holds its own copy until pullClose. Returns
 * the pull id. Throws XmlError on empty input or a full registry. */
export function pullOpenSync(xml) {
  requireInitialized();
  const { buf, len } = encBytes(xml);
  try {
    const id = theMod._leptris_wasm_pull_open(buf, len);
    if (!id) {
      throw new XmlError(
        lastErrorMessage("pull: empty input or registry exhausted"), 0, 0);
    }
    return id;
  } finally {
    theMod._free(buf);
  }
}

/** The next event, or null once the stream is exhausted (the engine's
 * last events are end_document, or {type:"error", text} on a malformed
 * document). Throws XmlError on a stale pull id. */
export function pullNextSync(pullId) {
  requireInitialized();
  const ptr = theMod._leptris_wasm_pull_next(pullId);
  if (!ptr) throw new XmlError("pull: invalid pull id", 0, 0);
  const json = readStr(ptr, true);
  return json ? JSON.parse(json) : null;
}

/** Up to maxCount events in one crossing (0 or omitted = drain the
 * rest of the stream), in stream order. Throws XmlError on a stale
 * pull id. */
export function pullDrainSync(pullId, maxCount = 0) {
  requireInitialized();
  const cap = maxCount > 0 ? Math.floor(maxCount) : 0;
  const ptr = theMod._leptris_wasm_pull_drain(pullId, cap);
  if (!ptr) throw new XmlError("pull: invalid pull id", 0, 0);
  return JSON.parse(readStr(ptr, true));
}

/** Release a pull cursor; the id is stale afterwards. */
export function pullCloseSync(pullId) {
  requireInitialized();
  theMod._leptris_wasm_pull_close(pullId);
}

/** Every event of `xml` in one call (open + drain + close): the
 * streaming counterpart of tree(), for documents too large to hold a
 * tree. Throws XmlError when the stream ends in a parse error (the
 * engine's message); the raw error event stays reachable through the
 * pullNext cursor for callers who prefer to inspect it. */
export function streamEventsSync(xml) {
  requireInitialized();
  const pullId = pullOpenSync(xml);
  try {
    const events = pullDrainSync(pullId, 0);
    const failed = events.find((ev) => ev.type === "error");
    if (failed) throw new XmlError(failed.text || "parse failed", 0, 0);
    return events;
  } finally {
    pullCloseSync(pullId);
  }
}

export async function pullOpen(xml) {
  await init();
  return pullOpenSync(xml);
}
export async function pullNext(pullId) {
  await init();
  return pullNextSync(pullId);
}
export async function pullDrain(pullId, maxCount) {
  await init();
  return pullDrainSync(pullId, maxCount);
}
export async function pullClose(pullId) {
  await init();
  return pullCloseSync(pullId);
}
export async function streamEvents(xml) {
  await init();
  return streamEventsSync(xml);
}


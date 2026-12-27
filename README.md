# leptris

XML for JavaScript at [libleptris](https://github.com/leptris/leptris)
speed — the engine compiled to WebAssembly (ES module, no fallback).

```sh
npm install leptris
```

```js
import { load, xml, xpath, close } from "leptris";

const doc = await load('<catalog><item id="1">Hello</item></catalog>');
const out = await xml(doc);            // canonical XML emit
const v = await xpath(doc, "//item[1]"); // "Hello"
const n = await xpath(doc, "count(//item)"); // "1"
await close(doc);
```

- `load(xml)` — parse; malformed input throws `XmlError` with
  `line`/`column` when the parser reports them.
- `xml(doc)` — the engine's canonical serialization.
- `xpath(doc, expr)` — XPath 1.0; nodesets yield the first node's
  string value, atomics their string form.
- `close(doc)` — release the document.
- `version()` — the engine's version string.

The same model as [teptris-ts](https://github.com/leptris/teptris-ts)
and [yeptris-ts](https://github.com/leptris/yeptris-ts): a
contained C bridge (`src/leptris_wasm.c`) over the engine, compiled by
`build.sh` (emcc) from a sibling engine checkout, surfaced as an ES
module with TypeScript typings (`src/index.d.ts`). The canonical
binding names are `leptris-ts`, `yeptris-ts` and `teptris-ts` (npm
packages `leptris`, `yeptris`, `teptris`); the `*-wasm` spellings are
historical.

## Build and test

```sh
ENGINESRC=../leptris/src ./build.sh   # emcc; any Emscripten ≥ 3
npm test
```

`utf8proc` and `iconv` are compiled out (the engine's
`LEPTRIS_ENABLE_*` defaults): input is validated UTF-8 and the
encoding table covers UTF-8 only. Documents cap at the bridge's
registry size (64 live documents).

## Status

Published to npm as **`leptris`** (tag-triggered CI build). Source
lives at [leptris/leptris-ts](https://github.com/leptris/leptris-ts).

## Structured XML access

`tree(doc)` returns a detached snapshot of the document element and its
children. Element snapshots contain `name` (qualified), `localName`, `prefix`,
`namespaceURI`, ordered `attributes` pairs and ordered `children`. Attributes
include the element's own `xmlns` declarations in source order. Ordinary attribute
values are decoded by the engine; namespace declaration values retain their
original lexical spelling (including entity references). `namespaceURI` reports
the engine's resolved namespace value. Child kinds are
`element`, `text`, `cdata`, `comment`, `pi` and `entity`. Document-level prolog
and epilog nodes are outside this root snapshot. Unsupported engine node kinds
cause an error rather than being silently omitted. Snapshots remain valid after
`close(doc)` and editing them does not mutate the document.

After initialization, synchronous operations are also available:

```js
import { init, loadSync, treeSync, closeSync } from "leptris";

await init();
const doc = loadSync('<root xmlns="urn:example"><item>x</item></root>');
try {
  const root = treeSync(doc);
  console.log(root.namespaceURI, root.children[0].localName);
} finally {
  closeSync(doc);
}
```

`loadSync`, `treeSync` and `closeSync` require a successful `await init()`
first; they throw before initialization. Async `load`, `tree` and `close`
remain available. Concurrent first calls share initialization. Always release
documents in `finally`: the registry supports at most 64 live documents.
TypeScript exposes snapshots as read-only views of detached data.

## Validation: XSD and Schematron

Schemas compile once into their own registry (16 live schemas) and
validate any number of loaded documents. Every face has a `Sync`
twin (after `await init()`).

```js
import { load, close, xsdCompile, xsdValidate, xsdErrorReportSync,
         xsdCloseSync, schematronCompile, schematronValid,
         schematronValidate, schematronCloseSync } from "leptris";

// XSD — 1.1 semantics apply when the schema root carries
// @version="1.1" (the engine's own selection).
const schema = await xsdCompile(`<xs:schema .../>`);
const doc = await load("<order>...</order>");
if (!(await xsdValidate(schema, doc))) {
  for (const f of xsdErrorReportSync(schema))   // findings of the
    console.log(f.kind, f.line, f.message);     // LAST validate call
}
await close(doc);
xsdCloseSync(schema);

// Schematron — validity = zero failed asserts; the SVRL report
// comes back as XML (parse it with load() to query).
const sch = await schematronCompile(schemaText /* , phase */);
if (!(await schematronValid(sch, doc))) {
  const svrl = await schematronValidate(sch, doc); // or null
}
schematronCloseSync(sch);
```

Failures surface as `XsdError` / `SchematronError` (both extend
`XmlError`): malformed schemas throw at compile with the engine's
detail; stale schema or document ids throw on the validating faces.
`xsdBuiltinValid("xs:date", s)` / `xsdSimpleValid(id, name, s)`
check lexical values without a document, returning `null` for an
unknown type name.

## Canonicalization, diff, and the descriptor plan walk

The three faces the C/Ruby/Python bindings expose (leptris-ts#105),
byte- and shape-parity with the native engine. Every face has a
`Sync` twin (after `await init()`).

```js
import { load, close, canonicalize, diffOpen, diffOps, diffClose,
         planBuild, planWalk, planMaterialize, planClose } from "leptris";

// C14N — canonical XML for signatures/hashing. Options: version
// ("1.0"/"1.1"), exclusive mode, inclusiveNamespaces, withComments.
const doc = await load('<r xmlns:a="urn:a" b="2" a="1"/>');
console.log(await canonicalize(doc));            // <r xmlns:a="urn:a" a="1" b="2"></r>
console.log(await canonicalize(doc, { exclusive: true, inclusiveNamespaces: ["a"] }));

// Diff — digest-pruned ordered edit script between two documents.
const b = await load('<r xmlns:a="urn:a" a="1" b="3"/>');
const diff = await diffOpen(doc, b, { ignoreWs: false });
for (const op of await diffOps(diff))            // {type, name, path, before, after}
  console.log(op.type, op.path, op.before, "->", op.after);
await diffClose(diff);

// Descriptor plan walk — materialize whole subtrees in one native
// pass. The spec mirrors the ruby binding's Descriptor.build hash;
// typed rows (integer/float/boolean) come back cast.
const plan = await planBuild({
  name: "catalog",
  attributes: [{ name: "version", type: "float" }],
  children: [{ name: "item", kind: "nested", plan: {
    name: "item",
    attributes: [{ name: "id", type: "integer" }],
    children: [{ name: "price", type: "float" }] } }],
});
const tree = await planWalk(plan, doc);          // the to_ruby shape:
// {kind:"element", name:null, type_tag:0, attributes:{version:2}, children:[...]}
await planClose(plan);
```

C14N output is byte-identical with the native `Document#canonicalize`
faces. Diff ops carry `type` (`insert` / `delete` / `update_text` /
`update_attr`), `name`, root-relative `path`, and `before`/`after`
payloads; `diffSerialize` returns the engine's line-per-op form.

Plan rows: `scalar`, `collection` (repeated matches -> a bare
array), `nested` (recurse via `plan`), `raw` (verbatim serialized
subtree), `content` (mixed-content text runs; needs
`flags: ["mixed_content"]`), `callback` (raw value + byte
`position`), and `wildcard` (the remainder bucket; named rows win).
Namespaces bind per row via `ns` (`"none"`, `"any"`,
`"unqualified"`, or `{exact, prefix}`), predicates partition
same-name rows via `when`, and the walk result mirrors ruby
`PlanValue#to_ruby`: elements as `{kind, name, type_tag,
attributes, children}`, collections as arrays, callbacks as
`{value, position, type_tag}`, scalars typed by the row. The plan
registries hold 16 live plans and 16 live diffs; documents stay
capped at 64.

## Engine faces: HTML parse, serialize options, digest

The low-level engine faces downstream bindings consume directly
(leptris-ts#135). Every face has a `Sync` twin (after `await init()`).

```js
import { init, loadSync, closeSync, parseHtml, parseHtmlSync,
         serializeWithOptions, serializeWithOptionsSync,
         canonicalizeXmlSync, canonicalDigestSync, canonicalDigestXmlSync,
         digestSync, nodeDigestSync, rootHandleSync, wasmModule } from "leptris";

await init();

// HTML parse — the WHATWG engine by default; mode "html4" is the
// libxml2/Nokogiri compatibility lane. Malformed input degrades to text.
const html = parseHtmlSync("<ul><li>one<li>two</ul>");
console.log(serializeWithOptionsSync(html, { indent: 2 }));

// serialize with options: indent, xmlDeclaration, expandEmpty (<a></a>)
const doc = loadSync("<r><a/><b>x</b></r>");
console.log(serializeWithOptionsSync(doc, { indent: 2, expandEmpty: true }));

// content digest — the engine's 64-bit Merkle digest as hex; options
// dropWhitespace and attrOrder (document order is identity)
console.log(digestSync(doc));                       // 16 hex chars
console.log(nodeDigestSync(rootHandleSync(doc)));   // same value via the live root handle

// canonical digest — lowercase SHA-256 of the canonical form
console.log(canonicalDigestSync(doc));              // === sha256(canonicalizeSync(doc))
console.log(canonicalDigestXmlSync("<r b='2' a='1'/>")); // string-in shape

// raw wasm exports + live node handles
const mod = wasmModule();                           // HEAPU8, _malloc, _leptris_wasm_*
console.log(typeof mod._leptris_wasm_parse_html);   // "function"

closeSync(doc);
```

`parseHtml(html, { mode: "html4" })` selects the html4 compat lane;
`canonicalizeXml(xml, options)` / `canonicalDigestXml(xml, options)` are
string-in helpers over the same C14N options as `canonicalize`.
`wasmModule()` returns the initialized Emscripten module; live node
handles (opaque engine addresses returned by `createElementSync`,
`createTextSync`, `rootHandleSync`) feed `setAttributeSync`,
`appendChildSync` and `nodeDigestSync`.

## XSLT, XQuery, and streaming (leptris-ts#147)

Stylesheets and queries compile once into their own registries (16
live handles each) and apply to any number of loaded documents; the
streaming face is a pull cursor over the engine's `leptris_pull_*`
parser. Every face has a `Sync` twin (after `await init()`).

```js
import { init, load, close, xsltCompile, xsltApply, xsltCloseSync,
         xqueryCompile, xqueryEval, xqueryString, xqueryCloseSync,
         xquery, pullOpen, pullNext, pullClose, pullDrain,
         streamEvents } from "leptris";

await init();

// XSLT 1.0 and 3.0 — the engine reads the version off the stylesheet
// root's @version, so xsl:iterate / xsl:map / accumulators ride the
// same compile/apply pair.
const sheet = await xsltCompile(
  '<xsl:stylesheet version="3.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">' +
  '<xsl:template match="/"><o><xsl:iterate select="//i">' +
  '<k><xsl:value-of select="."/></k></xsl:iterate></o></xsl:template></xsl:stylesheet>');
const doc = await load("<r><i>a</i><i>b</i></r>");
console.log(await xsltApply(sheet, doc)); // serialized result, xml declaration included
xsltCloseSync(sheet);

// XQuery 1.0 — compiled queries answer the xpathFull result shape;
// xquery(doc, expr) is the fused compile + evaluate + free form.
const q = await xqueryCompile("for $i in //i return string($i)");
console.log(await xqueryString(q, doc));  // "a"
console.log(await xqueryEval(q, doc));    // {kind, string, boolean, number, nodes}
xqueryCloseSync(q);
console.log(await xquery(doc, "count(//i)")); // result shape, number 2

// Streaming — pullNext walks one event per call, pullDrain batches
// them in one crossing, streamEvents drains a whole document
// ({type, name?, text?, attrs?} — ruby Pull::Event vocabulary).
console.log(await streamEvents("<r a='1'><c>x</c></r>"));
// [{type:"start_element", name:"r", attrs:{a:"1"}}, ...]
const pull = await pullOpen("<r><a/><b/></r>");
console.log(await pullNext(pull));         // start_element r
console.log((await pullDrain(pull, 2)).length);
await pullClose(pull);

await close(doc);
```

`streamEvents` throws `XmlError` when the stream ends in a parse error;
the raw `{type:"error", text}` event stays reachable through the
`pullNext` cursor. `xsltCompile` failures throw `XsltError`,
`xqueryCompile` / `xqueryEval` failures throw `XqueryError` (both
extend `XmlError`).

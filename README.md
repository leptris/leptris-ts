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
  `line`/`column` when the parser reports them. `load(xml, { strictWf:
  true })` (also `loadSync`, alias `strict_wf`) turns on the engine's
  strict XML 1.0/1.1 + Namespaces well-formedness validation
  (`LEPTRIS_PARSE_STRICT_WF`, leptris#2607): unbound element/attribute
  prefixes, reserved `xml`/`xmlns` declarations, duplicate
  expanded-name attributes, QName lexical rules, illegal XML 1.0/1.1
  characters; XML 1.1 prefix undeclaration `xmlns:p=""` is accepted.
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

## Benchmarks

`benchmark/benchmark.mjs` compares the compiled wasm package against
[fast-xml-parser](https://www.npmjs.com/package/fast-xml-parser) and
[libxmljs](https://www.npmjs.com/package/libxmljs) on shared fixtures.
`SMALL`/`MEDIUM` are byte-identical to the Ruby matrix
(`leptris-ruby/benchmark/leptris_vs_nokogiri.rb`) and the Python matrix
(`leptris-py/benchmarks/matrix.py`); `attr-heavy` and `text-heavy`
stress attribute scanning and character-data copying. The fixture
strings are deterministic and live in `benchmark/fixtures.mjs`.

```sh
npm ci                     # Node 20/22; libxmljs 1.0.11 does not build on Node 24
ENGINESRC=../leptris/src ./build.sh
npm run benchmark          # node --expose-gc benchmark/benchmark.mjs
node --expose-gc benchmark/benchmark.mjs --json benchmark-results.json
```

If a competitor cannot load (libxmljs on Node 24, or `npm ci` not run),
its rows print `skip` with the reason instead of failing the run.

Rows (same iteration counts as the Ruby/Python matrices where they
overlap):

- **parse small / medium / attr-heavy / text-heavy** — parse into the
  library's native representation and drop it.
- **walk+read** — traverse the parsed `MEDIUM` tree reading every
  node's name, attributes and text (leptris: `treeSync` snapshot walk;
  libxmljs: `childNodes` DOM walk; fast-xml-parser: `preserveOrder`
  object walk).
- **xpath** — `count(//book)`, `//book`, `//book[@id='50']`,
  `//book[price > 50]`, `//author | //title` against the parsed
  `MEDIUM` document (leptris: the package's async `xpath()`; libxmljs:
  `find()`; fast-xml-parser has no XPath engine).
- **serialize** — compact XML emit of the parsed `MEDIUM` document
  (leptris `xmlSync`; libxmljs `toString({format:false,
  declaration:false})`; fast-xml-parser `XMLBuilder`).

Every library is configured to build the same tree: attributes kept,
text left as strings, no trimming, and compact fixtures with no
inter-element whitespace. fast-xml-parser has no XPath engine, and
libxmljs `find()` returns nodesets only (no scalar `count()` result),
so those cells print `skip` and carry a reason in the JSON. Losses are
results — nothing is muted.

`walk+read` measures each library's read face on an already-parsed
document, and the representations differ: fast-xml-parser walks plain
JS objects that its parse row already built (its parse row is
correspondingly heavier), libxmljs walks its C DOM through per-node FFI
calls, and leptris keeps the DOM in wasm and marshals it into JS
snapshot objects in `treeSync` (its parse row is correspondingly
lighter). Compare the parse + walk+read totals when weighing the
representations.

Output: an environment header (node, platform, loadavg, library
versions, fixture bytes), a µs/iteration table with a winner column, an
ops/s table, and a JSON dump after the `--- results json ---` marker:

```json
{
  "node": "v22.x", "platform": "linux x64",
  "libs": { "leptris": {"package_version": "0.1.132", "engine_version": "1.10.25", "wasm_bytes": 1344133} },
  "fixtures": { "small": 431, "medium": 12293, "attr-heavy": 85324, "text-heavy": 108405 },
  "iterations": { "parse medium": 1000 },
  "results": [{ "op": "parse medium", "lib": "leptris", "us": 101.45, "ops_per_sec": 9857 }]
}
```

`--json <path>` writes the same artifact to a file. The Benchmark
workflow (`.github/workflows/benchmark.yml`) runs the matrix nightly
and on dispatch on `ubuntu-latest` and `macos-latest` with Node 22
(libxmljs 1.0.11 has no Node 24 build) and uploads
`ts-benchmark-results-<os>` artifacts (JSON + text, 90-day retention).

## Wasm size budget

`build.sh` emits `dist/leptris.mjs` (ES module glue) and
`dist/leptris.wasm` (the engine payload). The wasm size is gated in CI
against `wasm-size-budget.json` — raw bytes with 5% headroom over the
recorded baseline:

| engine | package | emsdk | wasm bytes | wasm gzip9 | glue bytes | budget bytes |
|--------|---------|-------|------------|------------|------------|--------------|
| 1.10.25 | 0.1.132 | 3.1.74 | 1,347,819 | 514,398 | 144,413 | 1,411,340 |

```sh
ENGINESRC=../leptris/src ./build.sh
npm run size               # node scripts/wasm-size-check.mjs
```

`scripts/wasm-size-check.mjs` prints the scorecard (wasm raw + gzip,
glue, budget use) and exits non-zero when `dist/leptris.wasm` exceeds
`budget_bytes` by even one byte. It runs in `ci.yml` on every push/PR
and in `benchmark.yml`. Raise `budget_bytes` deliberately in the PR
that justifies the growth; the baseline block records the engine,
package, emsdk and measured sizes it was recorded against.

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

`tree`/`treeSync` decode the engine's compact binary tree snapshot
(record stream + one UTF-8 string blob, leptris-ts#158) directly into
JS objects instead of parsing an intermediate JSON document; the
snapshot shape is identical to the JSON export still available to raw
wasm-module consumers as `_leptris_wasm_tree`.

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

## Security, support and compliance

- [SECURITY.md](SECURITY.md) — how to report a vulnerability (GitHub
  private vulnerability reporting), the CRA-aligned response targets
  (24 h acknowledgement / 72 h triage / 1 month fix for severe or
  memory-safety reports) and the supported-version policy.
- [SUPPORT.md](SUPPORT.md) — support window (at least 5 years per
  release line), patch-only cadence, engine rides and the end-of-life
  policy.
- **SBOM**: every release attaches a CycloneDX 1.5 `sbom.cdx.json` (the
  npm package plus the pinned engine version), generated deterministically
  and offline by `.github/scripts/sbom.py` via `.github/workflows/sbom.yml`.
- Engine policy: [SECURITY.md](https://github.com/leptris/leptris/blob/main/SECURITY.md),
  [MEMORY-SAFETY.md](https://github.com/leptris/leptris/blob/main/docs/MEMORY-SAFETY.md)
  and [REPRODUCIBLE-BUILDS.md](https://github.com/leptris/leptris/blob/main/docs/REPRODUCIBLE-BUILDS.md)
  in the engine repository.


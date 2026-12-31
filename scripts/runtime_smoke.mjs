// Runtime smoke for the published package (leptris/.github issue #2,
// docs/runtime-native-release.md §3.3): imports the INSTALLED package
// by name and round-trips a wasm parse, exiting non-zero on failure.
//
// The shared npm-wasm-smoke workflow copies this file to a scratch
// directory holding node_modules/leptris (installed from npm), so the
// bare specifier resolves to the published copy — never this checkout.
import assert from "node:assert/strict";
import * as leptris from "leptris";

const DOC = `<?xml version="1.0"?>
<catalog id="c1">
  <item id="1">Hello</item>
  <item id="2" kind="x">World &amp; more</item>
</catalog>`;

const id = await leptris.load(DOC);
try {
  const out = await leptris.xml(id);
  assert.match(out, /<catalog id="c1">/);
  assert.match(out, /<item id="1">Hello<\/item>/);
  assert.equal(await leptris.xpath(id, "string(/catalog/@id)"), "c1");
  assert.equal(await leptris.xpath(id, "count(//item)"), "2");
  assert.equal(await leptris.xpath(id, "string(//item[@kind='x'])"), "World & more");
} finally {
  await leptris.close(id);
}

const engine = await leptris.version();
assert.ok(typeof engine === "string" && engine.length > 0, "version() returned no engine version");
console.log(`runtime smoke OK: leptris engine ${engine}`);

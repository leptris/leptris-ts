import { test } from "node:test";
import assert from "node:assert/strict";
import {
  load,
  close,
  loadSync,
  closeSync,
  init,
  canonicalize,
  canonicalizeSync,
  XmlError,
} from "../src/index.js";

// Byte-exact ground truth produced by the native engine (the ruby
// binding's Document#canonicalize, engine 1.9.454) on the same
// inputs — the wasm face must emit the identical bytes.
const DOC = `<?xml version="1.0" encoding="ISO-8859-1"?>
<!-- the doc comment -->
<r xmlns:z="urn:z" xmlns:a="urn:a" b="2" a="1">
  <e a="&lt;&amp;&quot;" x="5">1 &lt; 2 &amp; 3</e>
  <empty/>
  <t><![CDATA[raw <data>]]></t>
  <?target data?>
</r>`;

const DOC_CANONICAL = `<r xmlns:a="urn:a" xmlns:z="urn:z" a="1" b="2">\n` +
  `  <e a="&lt;&amp;&quot;" x="5">1 &lt; 2 &amp; 3</e>\n` +
  `  <empty></empty>\n` +
  `  <t>raw &lt;data&gt;</t>\n` +
  `  <?target data?>\n` +
  `</r>`;

const DOC_CANONICAL_WITH_COMMENTS =
  `<!-- the doc comment -->\n` + DOC_CANONICAL;

test("c14n: canonical form is byte-exact against the native engine", async () => {
  const doc = await load(DOC);
  try {
    assert.equal(await canonicalize(doc), DOC_CANONICAL);
  } finally {
    await close(doc);
  }
});

test("c14n: comments preserved on request", async () => {
  const doc = await load(DOC);
  try {
    assert.equal(
      await canonicalize(doc, { withComments: true }),
      DOC_CANONICAL_WITH_COMMENTS,
    );
  } finally {
    await close(doc);
  }
});

test("c14n: empty element expands, attributes sort lexicographically", async () => {
  const doc = await load("<r b='2' a='1'/>");
  try {
    assert.equal(await canonicalize(doc), `<r a="1" b="2"></r>`);
  } finally {
    await close(doc);
  }
});

test("c14n: empty attribute value is preserved with double quotes", async () => {
  const doc = await load("<r x=''/>");
  try {
    assert.equal(await canonicalize(doc), `<r x=""></r>`);
  } finally {
    await close(doc);
  }
});

test("c14n: exclusive mode omits unused namespace declarations", async () => {
  // The unprefixed <r> visibly utilizes the default namespace (exc-c14n
  // §3), so xmlns="urn:d" stays; the unused prefixed declarations move
  // down to the elements that use them.
  const doc =
    await load(`<r xmlns="urn:d" xmlns:a="urn:a" xmlns:b="urn:b"><a:e/><b:f/></r>`);
  try {
    assert.equal(
      await canonicalize(doc, { exclusive: true }),
      `<r xmlns="urn:d"><a:e xmlns:a="urn:a"></a:e><b:f xmlns:b="urn:b"></b:f></r>`,
    );
  } finally {
    await close(doc);
  }
});

test("c14n: inclusiveNamespaces fold prefixes into exclusive output", async () => {
  const doc =
    await load(`<r xmlns="urn:d" xmlns:a="urn:a" xmlns:b="urn:b"><a:e/><b:f/></r>`);
  try {
    assert.equal(
      await canonicalize(doc, { exclusive: true, inclusiveNamespaces: ["a"] }),
      `<r xmlns="urn:d" xmlns:a="urn:a"><a:e></a:e><b:f xmlns:b="urn:b"></b:f></r>`,
    );
  } finally {
    await close(doc);
  }
});

test("c14n: version 1.1 keeps the default namespace declaration", async () => {
  const doc =
    await load(`<r xmlns="urn:d" xmlns:a="urn:a" xmlns:b="urn:b"><a:e/><b:f/></r>`);
  try {
    assert.equal(
      await canonicalize(doc, { version: "1.1" }),
      `<r xmlns="urn:d" xmlns:a="urn:a" xmlns:b="urn:b">` +
        `<a:e></a:e><b:f></b:f></r>`,
    );
  } finally {
    await close(doc);
  }
});

test("c14n: canonicalizeSync after await init()", async () => {
  await init();
  const doc = loadSync("<r/>");
  try {
    assert.equal(canonicalizeSync(doc), "<r></r>");
  } finally {
    closeSync(doc);
  }
});

test("c14n: stale document id throws XmlError", async () => {
  await init();
  assert.throws(() => canonicalizeSync(999), (e) => e instanceof XmlError);
});

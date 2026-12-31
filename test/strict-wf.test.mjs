// leptris#2607: LEPTRIS_PARSE_STRICT_WF through the wasm binding —
// `load(xml, { strictWf: true })` / `loadSync(xml, { strict_wf: true })`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { init, load, loadSync, close, closeSync, XmlError } from "../src/index.js";

test("strictWf accepts well-formed namespaced documents", async () => {
  await init();
  const doc =
    '<?xml version="1.0"?><r xmlns="urn:d" xmlns:p="urn:p"><p:c p:a="1" xml:lang="en">x</p:c></r>';
  const id1 = await load(doc, { strictWf: true });
  await close(id1);
  const id2 = loadSync(doc, { strict_wf: true });
  closeSync(id2);
  /* The option does not disturb the default lane. */
  const id3 = loadSync(doc);
  closeSync(id3);
});

test("default lane stays lenient; strictWf rejects an unbound prefix with position", async () => {
  await init();
  const lenient = loadSync("<p:a/>");
  closeSync(lenient);
  assert.throws(
    () => loadSync("<r><p:a></p:a></r>", { strictWf: true }),
    (err) => {
      assert.ok(err instanceof XmlError);
      assert.match(err.message, /unbound namespace prefix 'p' on element/);
      assert.equal(err.line, 1);
      assert.ok(err.column > 0);
      return true;
    },
  );
  await assert.rejects(load("<p:a/>", { strictWf: true }), XmlError);
});

test("strictWf rejects reserved declarations, duplicate expanded names and bad QNames", async () => {
  await init();
  assert.throws(
    () => loadSync('<r xmlns:xmlns="urn:x"/>', { strictWf: true }),
    /xmlns prefix cannot be declared/,
  );
  assert.throws(
    () => loadSync('<r xmlns:xml="urn:x"/>', { strictWf: true }),
    /xml prefix can only be bound to the XML namespace URI/,
  );
  assert.throws(
    () => loadSync('<r xmlns:p=""/>', { strictWf: true }),
    /cannot be bound to the empty URI/,
  );
  assert.throws(
    () =>
      loadSync('<r xmlns:p="urn:x" xmlns:q="urn:x" p:a="1" q:a="2"/>', {
        strictWf: true,
      }),
    /duplicate attribute/,
  );
  assert.throws(
    () => loadSync('<r a:b:c="1"/>', { strictWf: true }),
    /not a valid QName/,
  );
  assert.throws(
    () => loadSync("<r>a\x01b</r>", { strictWf: true }),
    /invalid XML character/,
  );
});

test("strictWf follows XML 1.1 prefix undeclaration and character rules", async () => {
  await init();
  /* XML 1.0 forbids xmlns:p="". */
  assert.throws(
    () => loadSync('<?xml version="1.0"?><r xmlns:p=""/>', { strictWf: true }),
    /cannot be bound to the empty URI/,
  );
  /* XML 1.1 §3: xmlns:p="" undeclares p — allowed until p is used. */
  const id = loadSync(
    '<?xml version="1.1"?><r xmlns:p="urn:x"><c xmlns:p=""/></r>',
    { strictWf: true },
  );
  closeSync(id);
  assert.throws(
    () =>
      loadSync(
        '<?xml version="1.1"?><r xmlns:p="urn:x"><c xmlns:p=""><p:d/></c></r>',
        { strictWf: true },
      ),
    /unbound namespace prefix 'p' on element/,
  );
  /* XML 1.1: literal restricted chars are rejected, references accepted. */
  assert.throws(
    () => loadSync('<?xml version="1.1"?><r>\x01</r>', { strictWf: true }),
    /restricted XML 1\.1 character U\+0001/,
  );
  const ok = loadSync('<?xml version="1.1"?><r>&#x1;</r>', { strictWf: true });
  closeSync(ok);
});

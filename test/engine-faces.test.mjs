import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  init,
  load,
  loadSync,
  close,
  closeSync,
  parseHtml,
  parseHtmlSync,
  xml,
  xmlSync,
  serializeWithOptions,
  serializeWithOptionsSync,
  canonicalizeSync,
  canonicalizeXml,
  canonicalizeXmlSync,
  canonicalDigest,
  canonicalDigestSync,
  canonicalDigestXml,
  canonicalDigestXmlSync,
  digest,
  digestSync,
  nodeDigestSync,
  rootHandle,
  rootHandleSync,
  wasmModule,
  XmlError,
} from "../src/index.js";

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

test("engine faces: WHATWG HTML parse keeps the pretty-printed head run", async () => {
  await init();
  const doc = parseHtmlSync(
    '<html>\n<head>\n  <meta charset="UTF-8">\n  <title>T</title>\n</head><body></body></html>');
  try {
    assert.match(xmlSync(doc), /<head>\n  <meta charset="UTF-8">\n  <title>T<\/title>\n<\/head>/);
  } finally {
    closeSync(doc);
  }
});

test("engine faces: html4 HTML parse lane keeps a nested table in its cell", async () => {
  await init();
  const doc = parseHtmlSync(
    "<table><tr><td><table><tr><td>x</td></tr></table></td></tr></table>",
    { mode: "html4" });
  try {
    assert.equal(
      xmlSync(doc),
      "<html><body><table><tr><td><table><tr><td>x</td></tr></table></td></tr></table></body></html>");
  } finally {
    closeSync(doc);
  }
});

test("engine faces: parseHtml async twin and invalid mode", async () => {
  const doc = await parseHtml("<p>hi</p>");
  try {
    assert.match(await xml(doc), /<p>hi<\/p>/);
  } finally {
    await close(doc);
  }
  await init();
  assert.throws(
    () => parseHtmlSync("<p>x</p>", { mode: "html5" }),
    (e) => e instanceof XmlError);
});

test("engine faces: serialize_with_options indent + expand_empty + declaration", async () => {
  await init();
  const doc = loadSync("<r><a/><b>x</b></r>");
  try {
    assert.equal(
      serializeWithOptionsSync(doc, { indent: 2, expandEmpty: true }),
      "<r>\n  <a></a>\n  <b>x</b>\n</r>");
    assert.equal(
      serializeWithOptionsSync(doc, { xmlDeclaration: true }),
      '<?xml version="1.0" encoding="UTF-8"?><r><a/><b>x</b></r>');
    assert.equal(await serializeWithOptions(doc), "<r><a/><b>x</b></r>");
  } finally {
    closeSync(doc);
  }
});

test("engine faces: content digest (document + live node handle) and flags", async () => {
  await init();
  const a = loadSync("<r b='2' a='1'><c/></r>");
  const b = loadSync("<r a='1' b='2'><c/></r>");
  const c = loadSync("<r a='1' b='2'><c/></r>");
  try {
    assert.match(digestSync(a), /^[0-9a-f]{16}$/);
    // Attribute order is canonicalized by default: same content, same digest.
    assert.equal(digestSync(a), digestSync(b));
    // attrOrder makes attribute order identity.
    assert.notEqual(digestSync(a, { attrOrder: true }), digestSync(b, { attrOrder: true }));
    assert.equal(digestSync(b, { attrOrder: true }), digestSync(c, { attrOrder: true }));
    // The live root node handle digests identically to the document root.
    assert.equal(nodeDigestSync(rootHandleSync(a)), digestSync(a));
    assert.equal(await digest(a), digestSync(a));
  } finally {
    closeSync(a);
    closeSync(b);
    closeSync(c);
  }
});

test("engine faces: canonical digest is SHA-256 of the canonical form", async () => {
  await init();
  const doc = loadSync("<r><a/><b>x</b></r>");
  try {
    const canonical = canonicalizeSync(doc);
    assert.equal(canonicalDigestSync(doc), sha256(canonical));
    assert.equal(await canonicalDigest(doc), sha256(canonical));
  } finally {
    closeSync(doc);
  }
});

test("engine faces: canonicalize / canonicalDigest string helpers", async () => {
  await init();
  const xmlText = "<r b='2' a='1'/>";
  assert.equal(canonicalizeXmlSync(xmlText), '<r a="1" b="2"></r>');
  assert.equal(await canonicalizeXml(xmlText), '<r a="1" b="2"></r>');
  assert.equal(canonicalDigestXmlSync(xmlText), sha256('<r a="1" b="2"></r>'));
  assert.equal(await canonicalDigestXml(xmlText), sha256('<r a="1" b="2"></r>'));
});

test("engine faces: raw wasm module access and live root handle", async () => {
  await init();
  const mod = wasmModule();
  assert.equal(typeof mod._malloc, "function");
  assert.equal(typeof mod._leptris_wasm_parse_html, "function");
  const doc = loadSync("<r><a/></r>");
  try {
    const handle = rootHandleSync(doc);
    assert.ok(handle > 0);
    assert.equal(await rootHandle(doc), handle);
  } finally {
    closeSync(doc);
  }
});

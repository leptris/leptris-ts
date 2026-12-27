import { test } from "node:test";
import assert from "node:assert/strict";
import {
  init,
  load,
  loadSync,
  close,
  closeSync,
  xsltCompile,
  xsltCompileSync,
  xsltApply,
  xsltApplySync,
  xsltClose,
  xsltCloseSync,
  XsltError,
} from "../src/index.js";

// XSLT 1.0: selection over the source document.
const SELECT = `<xsl:stylesheet version="1.0"
  xmlns:xsl="http://www.w3.org/1999/XSL/Transform">
  <xsl:template match="/">
    <out><xsl:for-each select="//book[@price > 50]">
      <title><xsl:value-of select="title"/></title>
    </xsl:for-each></out>
  </xsl:template>
</xsl:stylesheet>`;

const IDENTITY = `<xsl:stylesheet version="1.0"
  xmlns:xsl="http://www.w3.org/1999/XSL/Transform">
  <xsl:template match="@* | node()">
    <xsl:copy><xsl:apply-templates select="@* | node()"/></xsl:copy>
  </xsl:template>
</xsl:stylesheet>`;

// XSLT 3.0: xsl:iterate and the if/then/else value expression — the
// same compile/apply pair as the 1.0 sheets (the engine reads the
// version off the stylesheet root).
const ITERATE = `<xsl:stylesheet version="3.0"
  xmlns:xsl="http://www.w3.org/1999/XSL/Transform">
  <xsl:template match="/">
    <o><xsl:iterate select="//i"><k><xsl:value-of select="."/></k></xsl:iterate></o>
  </xsl:template>
</xsl:stylesheet>`;

const CONDITIONAL = `<xsl:stylesheet version="3.0"
  xmlns:xsl="http://www.w3.org/1999/XSL/Transform">
  <xsl:template match="/">
    <o><xsl:value-of select="if (count(//i) > 1) then 'many' else 'few'"/></o>
  </xsl:template>
</xsl:stylesheet>`;

const DECL = '<?xml version="1.0"?>\n';

const CATALOG = `<catalog>
  <book price="10"><title>Cheap</title></book>
  <book price="90"><title>Pricey</title></book>
</catalog>`;

test("xslt 1.0: compile then apply serializes the result tree", async () => {
  const sheet = await xsltCompile(SELECT);
  try {
    const doc = await load(CATALOG);
    try {
      assert.equal(await xsltApply(sheet, doc),
        DECL + "<out><title>Pricey</title></out>");
    } finally {
      await close(doc);
    }
  } finally {
    xsltCloseSync(sheet);
  }
});

test("xslt 1.0: one compiled stylesheet applies to many documents", async () => {
  const sheet = await xsltCompile(IDENTITY);
  try {
    for (const xml of ["<a><b/></a>", "<c>x</c>"]) {
      const doc = await load(xml);
      try {
        assert.equal(xsltApplySync(sheet, doc), DECL + xml);
      } finally {
        closeSync(doc);
      }
    }
  } finally {
    xsltCloseSync(sheet);
  }
});

test("xslt 3.0: xsl:iterate rides the same face", async () => {
  const sheet = await xsltCompile(ITERATE);
  try {
    const doc = await load("<r><i>a</i><i>b</i></r>");
    try {
      assert.equal(xsltApplySync(sheet, doc), DECL + "<o><k>a</k><k>b</k></o>");
    } finally {
      closeSync(doc);
    }
  } finally {
    xsltCloseSync(sheet);
  }
});

test("xslt 3.0: if/then/else value expression", async () => {
  const sheet = await xsltCompile(CONDITIONAL);
  try {
    for (const [xml, expected] of [
      ["<r><i>a</i><i>b</i></r>", DECL + "<o>many</o>"],
      ["<r><i>a</i></r>", DECL + "<o>few</o>"],
    ]) {
      const doc = await load(xml);
      try {
        assert.equal(xsltApplySync(sheet, doc), expected);
      } finally {
        closeSync(doc);
      }
    }
  } finally {
    xsltCloseSync(sheet);
  }
});

test("xslt: a malformed stylesheet throws XsltError with engine detail", async () => {
  await assert.rejects(
    () => xsltCompile("<not-a-stylesheet/>"),
    (e) => e instanceof XsltError && e.message.length > 0);
});

test("xslt: stale stylesheet and document ids throw XsltError", async () => {
  await init();
  const sheet = xsltCompileSync(SELECT);
  try {
    const doc = loadSync("<catalog/>");
    try {
      assert.throws(
        () => xsltApplySync(sheet, 999),
        (e) => e instanceof XsltError);
    } finally {
      closeSync(doc);
    }
  } finally {
    xsltCloseSync(sheet);
  }
  assert.throws(
    () => xsltApplySync(sheet, 1),
    (e) => e instanceof XsltError);
});

test("xslt: sync twins and async close", async () => {
  await init();
  const sheet = xsltCompileSync(SELECT);
  const doc = loadSync(CATALOG);
  try {
    assert.equal(xsltApplySync(sheet, doc), DECL + "<out><title>Pricey</title></out>");
  } finally {
    closeSync(doc);
    await xsltClose(sheet);
  }
});

test("xslt: the registry cycles slots across compile/close rounds", async () => {
  await init();
  // More rounds than the registry size (16): every compile must land on
  // a freed slot and stay fully functional.
  for (let i = 0; i < 40; i++) {
    const sheet = xsltCompileSync(IDENTITY);
    const doc = loadSync("<r/>");
    try {
      assert.equal(xsltApplySync(sheet, doc), DECL + "<r/>");
    } finally {
      closeSync(doc);
      xsltCloseSync(sheet);
    }
  }
});

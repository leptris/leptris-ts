import { test } from "node:test";
import assert from "node:assert/strict";
import {
  init,
  load,
  loadSync,
  close,
  closeSync,
  xquery,
  xquerySync,
  xqueryCompile,
  xqueryCompileSync,
  xqueryEval,
  xqueryEvalSync,
  xqueryString,
  xqueryStringSync,
  xqueryClose,
  xqueryCloseSync,
  XqueryError,
} from "../src/index.js";

const SRC = "<r><item v='1'>alpha</item><item v='5'>beta</item></r>";

test("xquery: a compiled FLWOR evaluates against a loaded document", async () => {
  const query = await xqueryCompile("for $i in //item return $i/@v");
  try {
    const doc = await load(SRC);
    try {
      const result = await xqueryEval(query, doc);
      assert.deepEqual(result.nodes.map((n) => n.value), ["1", "5"]);
      assert.equal(result.string, "1");
    } finally {
      await close(doc);
    }
  } finally {
    xqueryCloseSync(query);
  }
});

test("xquery: scalar results keep their number type", async () => {
  const doc = await load(SRC);
  try {
    const count = await xquery(doc, "count(//item)");
    assert.equal(count.kind, 2);
    assert.equal(count.number, 2);
    assert.equal(count.string, "2");
    const arithmetic = await xquery(doc, "let $x := 2 return $x * 21");
    assert.equal(arithmetic.number, 42);
  } finally {
    await close(doc);
  }
});

test("xquery: where / order by narrows the sequence", async () => {
  const doc = await load(SRC);
  try {
    const result = await xquery(
      doc,
      "for $i in //item where $i/@v > 1 order by $i/@v descending " +
      "return string($i)");
    assert.equal(result.string, "beta");
  } finally {
    await close(doc);
  }
});

test("xquery: the string face mirrors xpath", async () => {
  const query = await xqueryCompile("for $i in //item return string($i)");
  try {
    const doc = await load(SRC);
    try {
      assert.equal(await xqueryString(query, doc), "alpha");
    } finally {
      await close(doc);
    }
  } finally {
    xqueryCloseSync(query);
  }
});

test("xquery: one compiled query evaluates against many documents", async () => {
  const query = await xqueryCompile("count(//item)");
  try {
    for (const [xml, expected] of [[SRC, 2], ["<r><item/><item/><item/></r>", 3]]) {
      const doc = await load(xml);
      try {
        assert.equal((await xqueryEval(query, doc)).number, expected);
      } finally {
        await close(doc);
      }
    }
  } finally {
    xqueryCloseSync(query);
  }
});

test("xquery: prolog declarations ride the compile", async () => {
  const doc = await load(SRC);
  try {
    const local = await xquery(
      doc, "declare function local:dbl($x) { $x * 2 }; local:dbl(4)");
    assert.equal(local.number, 8);
    const ns = await xquery(
      doc, "declare namespace x = 'urn:x'; 'ns-ok'");
    assert.equal(ns.string, "ns-ok");
  } finally {
    await close(doc);
  }
});

test("xquery: a syntax error throws XqueryError with engine detail", async () => {
  await assert.rejects(
    () => xqueryCompile("for $x in "),
    (e) => e instanceof XqueryError && e.message.length > 0);
});

test("xquery: stale query and document ids throw XqueryError", async () => {
  await init();
  const query = xqueryCompileSync("count(//item)");
  try {
    const doc = loadSync(SRC);
    closeSync(doc);
    assert.throws(
      () => xqueryEvalSync(query, doc),
      (e) => e instanceof XqueryError);
    assert.throws(
      () => xqueryEvalSync(query, 999),
      (e) => e instanceof XqueryError);
  } finally {
    xqueryCloseSync(query);
  }
  assert.throws(
    () => xqueryEvalSync(query, 1),
    (e) => e instanceof XqueryError);
});

test("xquery: the one-shot form releases its registry slot", async () => {
  await init();
  const doc = loadSync(SRC);
  try {
    // More rounds than the registry size (16): the fused form must not
    // leak slots, and a compiled query must still land afterwards.
    for (let i = 0; i < 40; i++) {
      assert.equal(xquerySync(doc, "count(//item)").number, 2);
    }
    const query = xqueryCompileSync("count(//item)");
    try {
      assert.equal(xqueryEvalSync(query, doc).number, 2);
      assert.equal(xqueryStringSync(query, doc), "2");
    } finally {
      xqueryCloseSync(query);
    }
  } finally {
    closeSync(doc);
  }
  await xqueryClose(0);
});

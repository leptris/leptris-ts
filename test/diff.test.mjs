import { test } from "node:test";
import assert from "node:assert/strict";
import {
  load,
  close,
  loadSync,
  closeSync,
  init,
  diffOpen,
  diffOpenSync,
  diffOps,
  diffOpsSync,
  diffSerialize,
  diffSerializeSync,
  diffClose,
  diffCloseSync,
  XmlError,
} from "../src/index.js";

// Ground truth from the native engine (ruby binding's
// Leptris::XML.diff, engine 1.9.454) on the same inputs.
const A = `<r><i>1</i><p x="1">keep</p></r>`;
const B = `<r><i>2</i><p x="2">keep</p><q/></r>`;

const EXPECTED_OPS = [
  { type: "update_text", name: "", path: "/r/i", before: "1", after: "2" },
  { type: "update_attr", name: "x", path: "/r/p", before: "1", after: "2" },
  { type: "insert", name: "q", path: "/r/q[1]", before: "", after: "" },
];

const EXPECTED_SERIALIZED =
  `~ /r/i "1" -> "2"\n` +
  `- /r/p @x "1" -> "2"\n` +
  `+ /r/q[1] <q>\n`;

test("diff: op list on two small documents", async () => {
  const a = await load(A);
  const b = await load(B);
  try {
    const diff = await diffOpen(a, b);
    try {
      assert.deepEqual(await diffOps(diff), EXPECTED_OPS);
    } finally {
      await diffClose(diff);
    }
  } finally {
    await close(a);
    await close(b);
  }
});

test("diff: the engine's line-per-op serialization", async () => {
  const a = await load(A);
  const b = await load(B);
  try {
    const diff = await diffOpen(a, b);
    try {
      assert.equal(await diffSerialize(diff), EXPECTED_SERIALIZED);
    } finally {
      await diffClose(diff);
    }
  } finally {
    await close(a);
    await close(b);
  }
});

test("diff: identical documents produce zero ops", async () => {
  await init();
  const a = loadSync(A);
  const b = loadSync(A);
  try {
    const diff = diffOpenSync(a, b);
    try {
      assert.deepEqual(diffOpsSync(diff), []);
      // The engine's serialize of an empty script (ground truth
      // from the same engine natively).
      assert.equal(diffSerializeSync(diff), "[]");
    } finally {
      diffCloseSync(diff);
    }
  } finally {
    closeSync(a);
    closeSync(b);
  }
});

test("diff: ignoreWs folds whitespace-only text away", async () => {
  await init();
  const a = loadSync(`<r><i>x</i></r>`);
  const b = loadSync(`<r>\n  <i>x</i>\n</r>`);
  try {
    // Without the flag the ws-only text run is an update_text op;
    // with it the pair is identical.
    const strict = diffOpenSync(a, b);
    try {
      assert.ok(diffOpsSync(strict).length >= 1);
    } finally {
      diffCloseSync(strict);
    }
    const lenient = diffOpenSync(a, b, { ignoreWs: true });
    try {
      assert.deepEqual(diffOpsSync(lenient), []);
    } finally {
      diffCloseSync(lenient);
    }
  } finally {
    closeSync(a);
    closeSync(b);
  }
});

test("diff: stale document ids throw XmlError", async () => {
  await init();
  assert.throws(
    () => diffOpenSync(999, 999),
    (e) => e instanceof XmlError,
  );
});

test("diff: stale diff id throws on the accessor faces", async () => {
  await init();
  assert.throws(() => diffOpsSync(999), (e) => e instanceof XmlError);
  assert.throws(() => diffSerializeSync(999), (e) => e instanceof XmlError);
});

test("diff: close frees the handle; using it afterwards throws", async () => {
  await init();
  const a = loadSync(A);
  const b = loadSync(B);
  try {
    const diff = diffOpenSync(a, b);
    diffCloseSync(diff);
    assert.throws(() => diffOpsSync(diff), (e) => e instanceof XmlError);
    // double close is a no-op
    diffCloseSync(diff);
  } finally {
    closeSync(a);
    closeSync(b);
  }
});

test("diff: the diff registry cycles slots across open/close rounds", async () => {
  await init();
  // More rounds than LW_MAX_DIFFS (16): every open must land on a
  // freshly closed slot and stay fully functional.
  const a = loadSync(A);
  const b = loadSync(B);
  try {
    for (let i = 0; i < 40; i++) {
      const diff = diffOpenSync(a, b);
      try {
        assert.deepEqual(diffOpsSync(diff), EXPECTED_OPS);
      } finally {
        diffCloseSync(diff);
      }
    }
  } finally {
    closeSync(a);
    closeSync(b);
  }
});

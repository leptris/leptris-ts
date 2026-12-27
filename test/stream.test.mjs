import { test } from "node:test";
import assert from "node:assert/strict";
import {
  init,
  pullOpen,
  pullOpenSync,
  pullNext,
  pullNextSync,
  pullDrain,
  pullDrainSync,
  pullClose,
  pullCloseSync,
  streamEvents,
  streamEventsSync,
  XmlError,
} from "../src/index.js";

const DOC = `<r a="1"><c>text</c></r>`;

test("stream: streamEvents drains a whole document in one call", async () => {
  assert.deepEqual(await streamEvents(DOC), [
    { type: "start_element", name: "r", attrs: { a: "1" } },
    { type: "start_element", name: "c" },
    { type: "text", text: "text" },
    { type: "end_element", name: "c" },
    { type: "end_element", name: "r" },
    { type: "end_document" },
  ]);
});

test("stream: the pull cursor walks the same events one by one", async () => {
  const pull = await pullOpen(DOC);
  try {
    const walked = [];
    for (;;) {
      const event = await pullNext(pull);
      if (!event) break;
      walked.push(event);
    }
    assert.deepEqual(walked, await streamEvents(DOC));
  } finally {
    await pullClose(pull);
  }
});

test("stream: pullDrain delivers bounded batches, then empties", async () => {
  await init();
  const pull = pullOpenSync('<r a="1" b="2"><c>x</c></r>');
  try {
    assert.deepEqual(pullDrainSync(pull, 2), [
      { type: "start_element", name: "r", attrs: { a: "1", b: "2" } },
      { type: "start_element", name: "c" },
    ]);
    assert.deepEqual(pullDrainSync(pull, 2), [
      { type: "text", text: "x" },
      { type: "end_element", name: "c" },
    ]);
    assert.deepEqual(pullDrainSync(pull), [
      { type: "end_element", name: "r" },
      { type: "end_document" },
    ]);
    assert.deepEqual(pullDrainSync(pull), []);
    assert.equal(pullNextSync(pull), null);
  } finally {
    pullCloseSync(pull);
  }
});

test("stream: comments, CDATA and processing instructions", async () => {
  assert.deepEqual(
    await streamEvents("<r><!--c--><![CDATA[x]]><?pi d?></r>"),
    [
      { type: "start_element", name: "r" },
      { type: "comment", text: "c" },
      { type: "cdata", text: "x" },
      { type: "pi", name: "pi", text: "d" },
      { type: "end_element", name: "r" },
      { type: "end_document" },
    ]);
});

test("stream: namespace mappings ride the stream as prefix events", async () => {
  assert.deepEqual(
    await streamEvents('<r xmlns:p="urn:p"><p:c/></r>'),
    [
      { type: "start_prefix", name: "p", text: "urn:p" },
      { type: "start_element", name: "r", attrs: { "xmlns:p": "urn:p" } },
      { type: "start_element", name: "p:c" },
      { type: "end_element", name: "p:c" },
      { type: "end_element", name: "r" },
      { type: "end_prefix", name: "p" },
      { type: "end_document" },
    ]);
});

test("stream: a malformed document ends the cursor in an error event", async () => {
  const pull = await pullOpen("<r><u></r>");
  try {
    const walked = [];
    for (;;) {
      const event = pullNextSync(pull);
      if (!event) break;
      walked.push(event);
    }
    assert.deepEqual(walked, [
      { type: "start_element", name: "r" },
      { type: "start_element", name: "u" },
      { type: "error", text: "Mismatched closing tag" },
    ]);
  } finally {
    pullCloseSync(pull);
  }
});

test("stream: streamEvents throws the parse error, the cursor stays readable", async () => {
  await assert.rejects(
    () => streamEvents("<r><u></r>"),
    (e) => e instanceof XmlError && e.message.length > 0);
});

test("stream: a closed or unknown pull id throws XmlError", async () => {
  await init();
  const pull = pullOpenSync(DOC);
  pullCloseSync(pull);
  assert.throws(() => pullNextSync(pull), (e) => e instanceof XmlError);
  assert.throws(() => pullDrainSync(pull), (e) => e instanceof XmlError);
  assert.throws(() => pullNextSync(999), (e) => e instanceof XmlError);
});

test("stream: empty input is refused, a full registry recycles", async () => {
  await init();
  assert.throws(() => pullOpenSync(""), (e) => e instanceof XmlError);
  // More rounds than the registry size (16): every cursor must land on a
  // freed slot and read its own document.
  for (let i = 0; i < 40; i++) {
    const pull = pullOpenSync(`<r n="${i}"/>`);
    try {
      const events = pullDrainSync(pull);
      assert.deepEqual(events, [
        { type: "start_element", name: "r", attrs: { n: String(i) } },
        { type: "end_element", name: "r" },
        { type: "end_document" },
      ]);
    } finally {
      pullCloseSync(pull);
    }
  }
  await pullClose(0);
  const last = pullOpenSync("<r/>");
  try {
    assert.equal((await pullDrain(last, 1)).length, 1);
  } finally {
    await pullClose(last);
  }
});

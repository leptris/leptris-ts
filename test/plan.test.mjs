import { test } from "node:test";
import assert from "node:assert/strict";
import {
  load,
  close,
  loadSync,
  closeSync,
  init,
  planBuild,
  planBuildSync,
  planWalk,
  planWalkSync,
  planMaterialize,
  planMaterializeSync,
  planClose,
  planCloseSync,
  createElementSync,
  setAttributeSync,
  XmlError,
} from "../src/index.js";

// The JS plan spec mirrors the ruby binding's Descriptor.build hash
// (name/kind/type/ns/flags/plan/child_plan_index/when); the walk
// result shape mirrors ruby PlanValue#to_ruby for the same input:
// elements -> {kind:"element", name, type_tag, attributes, children},
// collections -> bare arrays, callback -> {value, position, type_tag},
// scalars/RAW -> the typed value (ruby's typed_string_value).

const CATALOG_SPEC = {
  name: "catalog",
  attributes: [{ name: "version", kind: "scalar", type: "float" }],
  children: [
    {
      name: "item",
      kind: "nested",
      plan: {
        name: "item",
        attributes: [{ name: "id", kind: "scalar", type: "integer" }],
        children: [
          { name: "name", kind: "scalar" },
          { name: "price", kind: "scalar", type: "float" },
          { name: "in_stock", kind: "scalar", type: "boolean" },
        ],
      },
    },
  ],
};

const CATALOG_DOC =
  `<catalog version="2"><item id="1"><name>Widget</name>` +
  `<price>9.5</price><in_stock>true</in_stock></item>` +
  `<item id="2"><name>Gadget</name><price>3.25</price>` +
  `<in_stock>false</in_stock></item></catalog>`;

// ruby: Leptris::XML::Descriptor.build(CATALOG_SPEC).walk(doc.root).to_ruby
// (attributes cast by the row's type: 2.0 -> 2, id -> 1/2).
const CATALOG_EXPECTED = {
  kind: "element",
  name: null,
  type_tag: 0,
  attributes: { version: 2 },
  children: [
    {
      kind: "element",
      name: "item",
      type_tag: 0,
      attributes: { id: 1 },
      children: ["Widget", 9.5, true],
    },
    {
      kind: "element",
      name: "item",
      type_tag: 0,
      attributes: { id: 2 },
      children: ["Gadget", 3.25, false],
    },
  ],
};

test("plan: walk matches the ruby binding's to_ruby shape", async () => {
  const plan = await planBuild(CATALOG_SPEC);
  const doc = await load(CATALOG_DOC);
  try {
    assert.deepEqual(await planWalk(plan, doc), CATALOG_EXPECTED);
  } finally {
    await close(doc);
    await planClose(plan);
  }
});

test("plan: materialize (fused parse+walk) returns the same tree", async () => {
  const plan = await planBuild(CATALOG_SPEC);
  try {
    assert.deepEqual(
      await planMaterialize(plan, CATALOG_DOC),
      CATALOG_EXPECTED,
    );
  } finally {
    await planClose(plan);
  }
});

test("plan: sync twins after await init()", async () => {
  await init();
  const plan = planBuildSync(CATALOG_SPEC);
  const doc = loadSync(CATALOG_DOC);
  try {
    assert.deepEqual(planWalkSync(plan, doc), CATALOG_EXPECTED);
    assert.deepEqual(
      planMaterializeSync(plan, CATALOG_DOC),
      CATALOG_EXPECTED,
    );
  } finally {
    closeSync(doc);
    planCloseSync(plan);
  }
});

// ruby ground truth (engine 1.9.454), children row list:
// [["m1","m2"], {value:"2026", position:27, type_tag:0},
//  "<raw><deep/></raw>", ["<extra>e</extra>"]]
test("plan: collection, callback, raw and wildcard rows", async () => {
  await init();
  const plan = planBuildSync({
    name: "log",
    attributes: [{ name: "kind", kind: "scalar" }],
    children: [
      { name: "msg", kind: "collection" },
      { name: "stamp", kind: "callback" },
      { name: "other", kind: "wildcard" },
      { name: "raw", kind: "raw" },
    ],
  });
  const doc = loadSync(
    `<log kind="a"><msg>m1</msg><stamp>2026</stamp><extra>e</extra>` +
      `<msg>m2</msg><raw><deep/></raw></log>`,
  );
  try {
    const result = planWalkSync(plan, doc);
    assert.equal(result.kind, "element");
    assert.deepEqual(result.attributes, { kind: "a" });
    const [msgs, stamp, raw, wildcard] = result.children;
    // COLLECTION rows collapse to a bare array of typed items.
    assert.deepEqual(msgs, ["m1", "m2"]);
    // CALLBACK rows keep {value, position, type_tag}; the position
    // is the source byte offset (ruby observed 27 for this input).
    assert.equal(stamp.value, "2026");
    assert.equal(stamp.type_tag, 0);
    assert.equal(typeof stamp.position, "number");
    assert.ok(stamp.position > 0);
    // RAW rows carry the verbatim serialized subtree.
    assert.equal(raw, "<raw><deep/></raw>");
    // WILDCARD rows bind the remainder as RAW members.
    assert.deepEqual(wildcard, ["<extra>e</extra>"]);
  } finally {
    closeSync(doc);
    planCloseSync(plan);
  }
});

test("plan: mixed-content text runs ride CONTENT rows", async () => {
  await init();
  const plan = planBuildSync({
    name: "p",
    flags: ["mixed_content"],
    children: [{ name: "_", kind: "content" }],
  });
  const doc = loadSync("<p>a<b/>c</p>");
  try {
    assert.deepEqual(planWalkSync(plan, doc), {
      kind: "element",
      name: null,
      type_tag: 0,
      attributes: {},
      children: [["a", "c"]],
    });
  } finally {
    closeSync(doc);
    planCloseSync(plan);
  }
});

test("plan: DAG-shared nested plans compile once and walk both rows", async () => {
  await init();
  // leptris#1743: the same plan object reachable from many parents
  // must flatten to ONE index (no runaway, no mis-walk).
  const shared = { name: "i", attributes: [{ name: "n", kind: "scalar" }] };
  const plan = planBuildSync({
    name: "r",
    children: [
      { name: "a", kind: "nested", plan: shared },
      { name: "b", kind: "nested", plan: shared },
    ],
  });
  const doc = loadSync(`<r><a n="1"/><b n="2"/></r>`);
  try {
    assert.deepEqual(planWalkSync(plan, doc), {
      kind: "element",
      name: null,
      type_tag: 0,
      attributes: {},
      children: [
        {
          kind: "element",
          name: "a",
          type_tag: 0,
          attributes: { n: "1" },
          children: [],
        },
        {
          kind: "element",
          name: "b",
          type_tag: 0,
          attributes: { n: "2" },
          children: [],
        },
      ],
    });
  } finally {
    closeSync(doc);
    planCloseSync(plan);
  }
});

test("plan: predicates partition same-name rows", async () => {
  await init();
  const plan = planBuildSync({
    name: "r",
    children: [
      { name: "i", kind: "scalar", when: { keep: "yes" } },
      { name: "i", kind: "scalar", when: { keep: "no" } },
    ],
  });
  const doc = loadSync(`<r><i keep="yes">first</i><i keep="no">second</i></r>`);
  try {
    const result = planWalkSync(plan, doc);
    assert.deepEqual(result.children, ["first", "second"]);
  } finally {
    closeSync(doc);
    planCloseSync(plan);
  }
});

test("plan: a write-face element address walks as the context node", async () => {
  await init();
  const plan = planBuildSync({
    name: "i",
    attributes: [{ name: "n", kind: "scalar", type: "integer" }],
  });
  const doc = loadSync("<w/>");
  try {
    // createElement mints an opaque engine address (the write
    // face); plan_walk accepts it as the context node (0 = the
    // document root). The root value carries name:null by the
    // engine contract, the same as ruby's walk(element).
    const elem = createElementSync(doc, "i");
    setAttributeSync(elem, "n", "7");
    assert.deepEqual(planWalkSync(plan, doc, elem), {
      kind: "element",
      name: null,
      type_tag: 0,
      attributes: { n: 7 },
      children: [],
    });
  } finally {
    closeSync(doc);
    planCloseSync(plan);
  }
});

test("plan: self-referential plan tree folds to a shared index (ruby parity)", async () => {
  await init();
  // Ruby's identity-memo folds the self-reference to one index (the
  // engine's pool is static and walks data, not the plan graph).
  const loop = { name: "loop", children: [] };
  loop.children.push({ name: "self", kind: "nested", plan: loop });
  const plan = planBuildSync(loop);
  const doc = loadSync("<loop/>");
  try {
    // No matching children -> the walk terminates with an empty tree.
    assert.deepEqual(planWalkSync(plan, doc), {
      kind: "element",
      name: null,
      type_tag: 0,
      attributes: {},
      children: [],
    });
  } finally {
    closeSync(doc);
    planCloseSync(plan);
  }
});

test("plan: stale plan id throws on every face", async () => {
  await init();
  assert.throws(() => planWalkSync(999, 1), (e) => e instanceof XmlError);
  assert.throws(
    () => planMaterializeSync(999, "<r/>"),
    (e) => e instanceof XmlError,
  );
});

test("plan: close frees the plan; walking afterwards throws", async () => {
  await init();
  const plan = planBuildSync(CATALOG_SPEC);
  planCloseSync(plan);
  assert.throws(
    () => planMaterializeSync(plan, CATALOG_DOC),
    (e) => e instanceof XmlError,
  );
  planCloseSync(plan); // double close is a no-op
});

test("plan: the plan registry cycles slots across build/close rounds", async () => {
  await init();
  // More rounds than LW_MAX_PLANS (16).
  for (let i = 0; i < 40; i++) {
    const plan = planBuildSync(CATALOG_SPEC);
    const doc = loadSync(CATALOG_DOC);
    try {
      assert.deepEqual(planWalkSync(plan, doc), CATALOG_EXPECTED);
    } finally {
      closeSync(doc);
      planCloseSync(plan);
    }
  }
});

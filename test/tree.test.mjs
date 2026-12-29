import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { init, load, loadSync, tree, treeSync, xml, xpath, closeSync, XmlError, wasmModule } from "../src/index.js";

const entrypoint = new URL("../src/index.js", import.meta.url).href;

test("synchronous operations require explicit initialization", () => {
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { loadSync, treeSync, closeSync } from ${JSON.stringify(entrypoint)};
    for (const operation of [() => loadSync("<r/>"),
      () => treeSync(1), () => closeSync(1)]) {
      assert.throws(operation, /await init/);
    }
  `], {encoding:"utf8",timeout:30000});
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr || child.stdout);
});

test("mixed-content snapshot preserves namespaces, attribute order and node kinds", async () => {
  await init();
  const id = loadSync('<p:r first="1" xmlns:p="urn:p" p:a="2">a<![CDATA[b]]><!--c--><?pi data?><p:e/>d</p:r>');
  try {
    const snapshot = treeSync(id);
    assert.equal(snapshot.kind,"element");
    assert.equal(snapshot.name,"p:r");
    assert.equal(snapshot.localName,"r");
    assert.equal(snapshot.prefix,"p");
    assert.equal(snapshot.namespaceURI,"urn:p");
    assert.deepEqual(snapshot.attributes,[["first","1",null],["xmlns:p","urn:p",null],["p:a","2","urn:p"]]);
    assert.deepEqual(snapshot.children.map(n=>n.kind),["text","cdata","comment","pi","element","text"]);
    assert.deepEqual(snapshot.children[3],{kind:"pi",target:"pi",text:"data"});
    assert.equal(snapshot.children[4].namespaceURI,"urn:p");
    assert.equal(await xpath(id,"count(//*)"),"2");
    assert.match(await xml(id),/<p:r/);
    assert.deepEqual(await tree(id),snapshot);
  } finally { closeSync(id); }
});

test("snapshot remains usable after document release and is detached", async () => {
  const id=await load('<r><a>original</a></r>');
  const snapshot=treeSync(id);
  snapshot.children[0].children[0].text="changed";
  assert.equal(treeSync(id).children[0].children[0].text,"original");
  closeSync(id);
  assert.equal(snapshot.children[0].children[0].text,"changed");
  assert.throws(()=>treeSync(id),XmlError);
});

test("JSON export preserves quotes, backslashes, controls and Unicode", async () => {
  await init();
  const id=loadSync('<r x="&quot;\\&#9;">&quot;\\&#10;α😀</r>');
  try {
    const snapshot=treeSync(id);
    assert.equal(snapshot.attributes[0][1],'"\\\t');
    assert.equal(snapshot.children[0].text,'"\\\nα😀');
  } finally { closeSync(id); }
});

test("empty nodes and namespace undeclarations remain visible", async () => {
  await init();
  const id=loadSync('<r xmlns="urn:r"><e xmlns=""/></r>');
  try {
    const snapshot=treeSync(id);
    assert.equal(snapshot.namespaceURI,"urn:r");
    assert.ok(snapshot.children[0].namespaceURI===null || snapshot.children[0].namespaceURI==="");
    assert.deepEqual(snapshot.children[0].attributes,[["xmlns","",null]]);
    assert.deepEqual(snapshot.children[0].children,[]);
  } finally { closeSync(id); }
});

test("invalid input throws and repeated loads remain usable", async () => {
  await init();
  assert.throws(()=>treeSync(0),XmlError);
  assert.throws(()=>loadSync('<r><a></r>'),XmlError);
  for(let i=0;i<100;i++) {const id=loadSync('<r/>'); try {assert.equal(treeSync(id).name,'r');} finally {closeSync(id);}}
});

test("attribute snapshots support long namespace prefixes and distinct namespaces",async()=>{
  await init();
  const prefix="p".repeat(80);
  const id=loadSync(`<r xmlns:${prefix}="urn:long" xmlns:a="urn:a" xmlns:b="urn:b" ${prefix}:v="&quot;" a:v="one" b:v="two"/>`);
  try {
    const snapshot=treeSync(id);
    assert.deepEqual(snapshot.attributes.slice(3),[[`${prefix}:v`,'"',"urn:long"],["a:v","one","urn:a"],["b:v","two","urn:b"]]);
  } finally {closeSync(id);}
});

test("namespace declarations retain lexical entity references",async()=>{
  await init();
  const id=loadSync('<r xmlns:p="urn:a&amp;b"><p:c/></r>');
  try {assert.deepEqual(treeSync(id).attributes,[["xmlns:p","urn:a&amp;b",null]]);}
  finally {closeSync(id);}
});


test("nested snapshots preserve all levels",async()=>{
  await init();
  const depth=128;
  const id=loadSync('<r>'.repeat(depth)+'leaf'+'</r>'.repeat(depth));
  try {
    let node=treeSync(id);
    for(let i=1;i<depth;i++){assert.equal(node.children.length,1);node=node.children[0];assert.equal(node.kind,'element');}
    assert.deepEqual(node.children,[{kind:'text',text:'leaf'}]);
  }finally{closeSync(id);}
});

/* The JSON export (leptris_wasm_tree) stays the reference rendering
 * for raw wasm-module consumers; treeSync's binary fast path
 * (leptris_wasm_tree_bin, leptris-ts#158) must build the identical
 * object graph, property order and null-vs-empty strings included. */
test("treeSync binary snapshot matches the JSON export across node kinds and encodings", async () => {
  await init();
  const mod = wasmModule();
  const documents = [
    '<p:r first="1" xmlns:p="urn:p" p:a="2">a<![CDATA[b]]><!--c--><?pi data?><p:e/>d</p:r>',
    '<r x="&quot;\\&#9;">&quot;\\&#10;α😀</r>',
    '<r xmlns="urn:r"><e xmlns=""/></r>',
    '<!DOCTYPE r [<!ENTITY e "val">]><r>&e;</r>',
    '<r><é:α xmlns:é="urn:ü😀" attr="κ😀" empty="">text😀€α</é:α><ε>μετά</ε></r>',
    '<r>' + '<d>'.repeat(64) + 'leaf😀' + '</d>'.repeat(64) + '</r>',
    '<r xmlns:p="urn:a&amp;b"><p:c/></r>',
    '<r a="" b="x"/>',
    '<r>€😀α😀Ω😀</r>',
  ];
  for (const xml of documents) {
    const id = loadSync(xml);
    try {
      const legacyPtr = mod._leptris_wasm_tree(id);
      assert.ok(legacyPtr);
      let legacy;
      try {
        legacy = JSON.parse(mod.UTF8ToString(legacyPtr));
      } finally {
        mod._leptris_wasm_free_str(legacyPtr);
      }
      const snapshot = treeSync(id);
      assert.deepEqual(snapshot, legacy);
      assert.equal(JSON.stringify(snapshot), JSON.stringify(legacy));
    } finally {
      closeSync(id);
    }
  }
});

test("treeSync binary snapshot rejects invalid ids like the JSON path", async () => {
  await init();
  assert.throws(() => treeSync(0), XmlError);
  assert.throws(() => treeSync(999), XmlError);
  const id = loadSync('<r/>');
  try {
    assert.equal(treeSync(id).name, 'r');
  } finally {
    closeSync(id);
  }
  assert.throws(() => treeSync(id), XmlError);
});

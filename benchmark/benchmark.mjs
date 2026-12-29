#!/usr/bin/env node
// Benchmark matrix: leptris (WebAssembly) vs fast-xml-parser vs libxmljs.
//
// Twin of leptris-ruby/benchmark/leptris_vs_nokogiri.rb and
// leptris-py/benchmarks/matrix.py: the same SMALL/MEDIUM fixtures and
// iteration counts where the rows overlap, so the three binding
// matrices stay comparable.
//
// Rows:
//   parse small / medium / attr-heavy / text-heavy — parse into the
//     library's native document/object representation and drop it;
//   walk+read — traverse the parsed MEDIUM tree reading every node's
//     name, attributes and text (leptris: treeSync snapshot walk;
//     libxmljs: childNodes DOM walk; fast-xml-parser: preserveOrder
//     object walk);
//   xpath ... — XPath 1.0 queries against the parsed MEDIUM document
//     (leptris: the package's async xpath(); libxmljs: find();
//     fast-xml-parser has no XPath engine and skips);
//   serialize — emit the parsed MEDIUM document back to XML, compact.
//
// Fairness: every library is configured to build the same tree —
// attributes kept, text values left as strings, no whitespace
// normalization, compact XML fixtures (no inter-element whitespace).
//
// Run after `./build.sh`:
//   node --expose-gc benchmark/benchmark.mjs [--json <path>]
//
// Missing competitors (or one that cannot load, e.g. libxmljs has no
// prebuilt binary for Node 24) degrade to skipped rows with a reason.
// Losses are results; the harness exits 0 once the matrix ran.

import { readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import { dirname, join, resolve } from "node:path";

import {
  init,
  loadSync,
  closeSync,
  treeSync,
  xmlSync,
  xpath,
  version as leptrisEngineVersion,
} from "../src/index.js";
import { SMALL, MEDIUM, ATTR_HEAVY, TEXT_HEAVY } from "./fixtures.mjs";

const PACKAGE = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"));

const LIB_ORDER = ["leptris", "fast-xml-parser", "libxmljs"];

// Same counts as the Ruby/Python matrices where the rows overlap; the
// two larger fixtures run at the medium parse count.
const ITERATIONS = {
  "parse small": 5000,
  "parse medium": 1000,
  "parse attr-heavy": 1000,
  "parse text-heavy": 500,
  "walk+read": 2000,
  "xpath count(//book)": 10000,
  "xpath //book": 10000,
  "xpath //book[@id='50']": 10000,
  "xpath //book[price > 50]": 10000,
  "xpath //author | //title": 10000,
  "serialize": 1000,
};

const XPATH_QUERIES = [
  "count(//book)",
  "//book",
  "//book[@id='50']",
  "//book[price > 50]",
  "//author | //title",
];

const FIXTURE_BYTES = {
  small: Buffer.byteLength(SMALL),
  medium: Buffer.byteLength(MEDIUM),
  "attr-heavy": Buffer.byteLength(ATTR_HEAVY),
  "text-heavy": Buffer.byteLength(TEXT_HEAVY),
};

const sync = (fn) => ({ fn, async: false });
const asyncOp = (fn) => ({ fn, async: true });

function installedVersion(name) {
  const require = createRequire(import.meta.url);
  try {
    return require(`${name}/package.json`).version;
  } catch {
    // Package exports may hide package.json; walk up from the entry.
  }
  try {
    let dir = dirname(require.resolve(name));
    for (let i = 0; i < 6; i++) {
      try {
        const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
        if (pkg.name === name) return pkg.version;
      } catch {
        // not the package root — keep walking
      }
      dir = dirname(dir);
    }
  } catch {
    // resolved below
  }
  return "unknown";
}

function wasmBytes() {
  try {
    return statSync(new URL("../dist/leptris.wasm", import.meta.url)).size;
  } catch {
    return null;
  }
}

/* ---- traversal helpers: read every node's name/attributes/text ---- */

function walkLeptris(root) {
  let nodes = 0;
  let chars = 0;
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    nodes++;
    if (typeof node.name === "string") chars += node.name.length;
    if (typeof node.text === "string") chars += node.text.length;
    const attrs = node.attributes;
    if (attrs) {
      for (let i = 0; i < attrs.length; i++) {
        chars += attrs[i][0].length + attrs[i][1].length;
      }
    }
    const kids = node.children;
    if (kids) {
      for (let i = 0; i < kids.length; i++) stack.push(kids[i]);
    }
  }
  return nodes + chars;
}

function walkLibxml(root) {
  let nodes = 0;
  let chars = 0;
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    nodes++;
    const type = node.type();
    if (type === "element") {
      chars += node.name().length;
      const attrs = node.attrs();
      for (let i = 0; i < attrs.length; i++) {
        chars += attrs[i].name().length + attrs[i].value().length;
      }
    } else if (type === "text" || type === "cdata" || type === "comment") {
      const text = node.text();
      if (text) chars += text.length;
    }
    const kids = node.childNodes();
    for (let i = 0; i < kids.length; i++) stack.push(kids[i]);
  }
  return nodes + chars;
}

function walkFastXml(seq) {
  let nodes = 0;
  let chars = 0;
  const stack = [seq];
  while (stack.length) {
    const list = stack.pop();
    for (let i = 0; i < list.length; i++) {
      const node = list[i];
      nodes++;
      for (const key of Object.keys(node)) {
        if (key === ":@") {
          const attrs = node[key];
          for (const name of Object.keys(attrs)) {
            chars += name.length + String(attrs[name]).length;
          }
        } else if (key === "#text") {
          chars += String(node[key]).length;
        } else {
          chars += key.length;
          stack.push(node[key]);
        }
      }
    }
  }
  return nodes + chars;
}

/* ---- library adapters -------------------------------------------- */

async function makeLeptris() {
  await init();
  const engineVersion = await leptrisEngineVersion();
  const pinned = loadSync(MEDIUM);
  const ops = {
    "parse small": sync(() => {
      const id = loadSync(SMALL);
      closeSync(id);
    }),
    "parse medium": sync(() => {
      const id = loadSync(MEDIUM);
      closeSync(id);
    }),
    "parse attr-heavy": sync(() => {
      const id = loadSync(ATTR_HEAVY);
      closeSync(id);
    }),
    "parse text-heavy": sync(() => {
      const id = loadSync(TEXT_HEAVY);
      closeSync(id);
    }),
    "walk+read": sync(() => walkLeptris(treeSync(pinned))),
    "serialize": sync(() => xmlSync(pinned)),
  };
  // XPath rows use the package's public, async-only xpath() face; the
  // microtask await cost is part of what a caller pays.
  for (const expr of XPATH_QUERIES) {
    ops[`xpath ${expr}`] = asyncOp(() => xpath(pinned, expr));
  }
  return {
    ops,
    skips: {},
    close: () => closeSync(pinned),
    info: {
      package_version: PACKAGE.version,
      engine_version: engineVersion,
      wasm_bytes: wasmBytes(),
    },
  };
}

async function makeFastXmlParser() {
  const { XMLParser, XMLBuilder } = await import("fast-xml-parser");
  // Same-tree configuration: attributes kept, ordered node list,
  // values left as strings, no trimming.
  const options = {
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    textNodeName: "#text",
    preserveOrder: true,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: false,
  };
  const parser = new XMLParser(options);
  const builder = new XMLBuilder(options);
  const pinned = parser.parse(MEDIUM);
  return {
    ops: {
      "parse small": sync(() => parser.parse(SMALL)),
      "parse medium": sync(() => parser.parse(MEDIUM)),
      "parse attr-heavy": sync(() => parser.parse(ATTR_HEAVY)),
      "parse text-heavy": sync(() => parser.parse(TEXT_HEAVY)),
      "walk+read": sync(() => walkFastXml(pinned)),
      "serialize": sync(() => builder.build(pinned)),
    },
    skips: {},
    xpathSkip: "no XPath engine",
    info: { version: installedVersion("fast-xml-parser") },
  };
}

async function makeLibxmljs() {
  const imported = await import("libxmljs");
  const libxml = imported.default ?? imported;
  const pinned = libxml.parseXml(MEDIUM);
  const ops = {
    "parse small": sync(() => libxml.parseXml(SMALL)),
    "parse medium": sync(() => libxml.parseXml(MEDIUM)),
    "parse attr-heavy": sync(() => libxml.parseXml(ATTR_HEAVY)),
    "parse text-heavy": sync(() => libxml.parseXml(TEXT_HEAVY)),
    "walk+read": sync(() => walkLibxml(pinned.root())),
    "xpath //book": sync(() => pinned.find("//book")),
    "xpath //book[@id='50']": sync(() => pinned.find("//book[@id='50']")),
    "xpath //book[price > 50]": sync(() => pinned.find("//book[price > 50]")),
    "xpath //author | //title": sync(() => pinned.find("//author | //title")),
    // Compact (format: false), no declaration — same shape as the
    // other serializers' compact emits.
    "serialize": sync(() => pinned.toString({ format: false, declaration: false })),
  };
  return {
    ops,
    skips: {
      "xpath count(//book)":
        "find() returns nodesets only (no scalar XPath result)",
    },
    info: {
      version: installedVersion("libxmljs"),
      libxml2: typeof libxml.libxml_version === "string"
        ? libxml.libxml_version
        : "unknown",
    },
  };
}

/* ---- timing ------------------------------------------------------- */

async function timeOp(op, iterations) {
  const warmup = Math.max(1, Math.floor(iterations / 10));
  if (op.async) {
    for (let i = 0; i < warmup; i++) await op.fn();
    if (globalThis.gc) globalThis.gc();
    const start = process.hrtime.bigint();
    for (let i = 0; i < iterations; i++) await op.fn();
    const elapsed = Number(process.hrtime.bigint() - start);
    return elapsed / 1000 / iterations;
  }
  for (let i = 0; i < warmup; i++) op.fn();
  if (globalThis.gc) globalThis.gc();
  const start = process.hrtime.bigint();
  for (let i = 0; i < iterations; i++) op.fn();
  const elapsed = Number(process.hrtime.bigint() - start);
  return elapsed / 1000 / iterations;
}

/* ---- reporting ---------------------------------------------------- */

function markdownTable(header, rows) {
  const esc = (cell) => String(cell).replace(/\|/g, "\\|");
  const cells = rows.map((row) => row.map(esc));
  const widths = header.map((h, i) =>
    Math.max(esc(h).length, ...cells.map((r) => r[i].length)));
  const line = (row) =>
    "| " + row.map((c, i) => String(c).padEnd(widths[i])).join(" | ") + " |";
  return [
    line(header.map(esc)),
    "|" + widths.map((w) => "-".repeat(w + 2)).join("|") + "|",
    ...cells.map(line),
  ].join("\n");
}

function parseArgs(argv) {
  const options = { json: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(
        "usage: node benchmark/benchmark.mjs [--json <path>]\n" +
        "  --json <path>  write the machine-readable results artifact");
      process.exit(0);
    } else if (arg === "--json") {
      const value = argv[++i];
      if (!value) {
        console.error("--json requires a path");
        process.exit(2);
      }
      options.json = resolve(value);
    } else {
      console.error(`unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));

  // The package under benchmark must run; a missing dist/ is a build
  // error, not a skip.
  let leptris;
  try {
    leptris = await makeLeptris();
  } catch (error) {
    console.error(`leptris unavailable: ${error.message}`);
    console.error("build the wasm bundle first: ENGINESRC=../leptris/src ./build.sh");
    process.exit(1);
  }

  const factories = {
    "leptris": async () => leptris,
    "fast-xml-parser": makeFastXmlParser,
    "libxmljs": makeLibxmljs,
  };
  const libs = [];
  for (const name of LIB_ORDER) {
    if (name === "leptris") {
      libs.push({ name, ops: leptris.ops, skips: leptris.skips, info: leptris.info });
      continue;
    }
    try {
      const lib = await factories[name]();
      libs.push({ name, ...lib });
    } catch (error) {
      const reason = (error?.message ?? String(error)).replace(/\s+/g, " ").trim();
      libs.push({ name, ops: {}, skips: {}, info: { unavailable: reason } });
    }
  }

  const loadavg = typeof os.loadavg === "function" ? os.loadavg()[0] : null;
  const cpus = os.cpus().length;
  const contended = loadavg !== null && loadavg > 2 * cpus;
  const nodeVersion = process.version;
  const platform = `${os.platform()} ${os.arch()}`;

  console.log(`node ${nodeVersion} on ${platform} (${os.release()})`);
  console.log(`  loadavg ${loadavg === null ? "n/a" : loadavg.toFixed(2)} — ` +
    (contended ? "CONTENDED: timings are unreliable, do not record" : "quiet"));
  for (const lib of libs) {
    const version = lib.info.unavailable
      ? `unavailable (${lib.info.unavailable})`
      : Object.entries(lib.info).map(([k, v]) => `${k} ${v}`).join(", ");
    console.log(`  ${lib.name.padEnd(16)} ${version}`);
  }
  for (const [name, bytes] of Object.entries(FIXTURE_BYTES)) {
    console.log(`  fixture ${name.padEnd(12)} ${bytes} bytes`);
  }
  console.log();

  const results = [];
  const usRows = [];
  const opsRows = [];

  for (const [op, iterations] of Object.entries(ITERATIONS)) {
    const usRow = [op];
    const opsRow = [op];
    const timings = {};
    for (const lib of libs) {
      const skipReason = lib.info.unavailable
        ? `unavailable (${lib.info.unavailable})`
        : !lib.ops[op]
          ? lib.xpathSkip ?? lib.skips?.[op] ?? "not supported by library"
          : null;
      if (skipReason) {
        results.push({ op, lib: lib.name, skipped: skipReason });
        usRow.push("skip");
        opsRow.push("skip");
        continue;
      }
      const us = await timeOp(lib.ops[op], iterations);
      const opsPerSec = 1e6 / us;
      timings[lib.name] = us;
      results.push({
        op,
        lib: lib.name,
        us: Number(us.toFixed(2)),
        ops_per_sec: Math.round(opsPerSec),
      });
      usRow.push(us.toFixed(2));
      opsRow.push(String(Math.round(opsPerSec)));
    }
    const winner = Object.keys(timings).length
      ? Object.keys(timings).reduce((a, b) => (timings[a] <= timings[b] ? a : b))
      : "—";
    usRow.push(winner);
    usRows.push(usRow);
    opsRows.push(opsRow);
  }

  const libHeader = LIB_ORDER.flatMap((name) => [name]);
  console.log(markdownTable(
    ["operation", ...libHeader.map((n) => `${n} (µs)`), "winner"],
    usRows));
  console.log();
  console.log(markdownTable(
    ["operation", ...libHeader.map((n) => `${n} (ops/s)`)],
    opsRows));
  console.log();

  const artifact = {
    schema: 1,
    generated_at: new Date().toISOString(),
    node: nodeVersion,
    platform,
    os_release: os.release(),
    cpu: os.cpus()[0]?.model ?? "unknown",
    cpus,
    loadavg: loadavg === null ? null : Number(loadavg.toFixed(2)),
    contended,
    libs: Object.fromEntries(libs.map((lib) => [lib.name, lib.info])),
    fixtures: FIXTURE_BYTES,
    iterations: ITERATIONS,
    results,
  };
  console.log("--- results json ---");
  console.log(JSON.stringify(artifact, null, 2));

  if (options.json) {
    writeFileSync(options.json, JSON.stringify(artifact, null, 2) + "\n");
    console.log(`\nwrote ${options.json}`);
  }

  closeLeptris(leptris);
}

function closeLeptris(lib) {
  try {
    lib.close();
  } catch {
    // document already released or module exiting — nothing to do
  }
}

await main();

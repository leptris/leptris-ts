#!/usr/bin/env node
// Wasm binary size budget gate.
//
// ./build.sh (emcc) emits dist/leptris.mjs + dist/leptris.wasm; the
// .wasm is the engine payload every consumer downloads. This gate
// measures the built artifact against wasm-size-budget.json and exits
// non-zero when the wasm grows past its budget. Run after ./build.sh:
//
//   node scripts/wasm-size-check.mjs [--budget <path>] [--wasm <path>]
//
// CI runs it in .github/workflows/ci.yml (every push/PR) and
// .github/workflows/benchmark.yml (nightly); `npm run size` is the
// local twin.

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Compare a measured wasm size against the budget. Pure. */
export function evaluateSize(actualBytes, budgetBytes) {
  if (!Number.isInteger(actualBytes) || actualBytes < 0) {
    throw new RangeError(`invalid actual wasm size: ${actualBytes}`);
  }
  if (!Number.isInteger(budgetBytes) || budgetBytes <= 0) {
    throw new RangeError(`invalid budget: ${budgetBytes}`);
  }
  return {
    ok: actualBytes <= budgetBytes,
    actualBytes,
    budgetBytes,
    headroomBytes: budgetBytes - actualBytes,
    usedPercent: (actualBytes / budgetBytes) * 100,
  };
}

function parseArgs(argv) {
  const options = { budget: join(ROOT, "wasm-size-budget.json"), wasm: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(
        "usage: node scripts/wasm-size-check.mjs [--budget <path>] [--wasm <path>]\n" +
        "  --budget <path>  budget json (default: wasm-size-budget.json)\n" +
        "  --wasm <path>    wasm binary to measure (default: dist/leptris.wasm)");
      process.exit(0);
    } else if (arg === "--budget" || arg === "--wasm") {
      const value = argv[++i];
      if (!value) {
        console.error(`${arg} requires a path`);
        process.exit(2);
      }
      options[arg.slice(2)] = resolve(value);
    } else {
      console.error(`unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const budget = JSON.parse(readFileSync(options.budget, "utf8"));
  const wasmPath = options.wasm ??
    join(ROOT, budget.wasm_path ?? "dist/leptris.wasm");

  if (!existsSync(wasmPath)) {
    console.error(
      `wasm artifact not found: ${wasmPath}\n` +
      "build it first: ENGINESRC=../leptris/src ./build.sh");
    process.exit(1);
  }

  const wasm = readFileSync(wasmPath);
  const result = evaluateSize(wasm.length, budget.budget_bytes);
  const gzipBytes = gzipSync(wasm, { level: 9 }).length;
  const mjsPath = wasmPath.replace(/\.wasm$/, ".mjs");
  const baseline = budget.baseline ?? {};

  console.log("wasm size scorecard");
  console.log(
    `  ${String(budget.wasm_path ?? wasmPath).padEnd(20)} ` +
    `${wasm.length} B raw, ${gzipBytes} B gzip9 ` +
    `(baseline ${baseline.wasm_bytes ?? "?"} B)`);
  if (existsSync(mjsPath)) {
    const mjs = readFileSync(mjsPath);
    const label = mjsPath.endsWith("dist/leptris.mjs")
      ? "dist/leptris.mjs"
      : mjsPath;
    console.log(
      `  ${label.padEnd(20)} ` +
      `${mjs.length} B raw, ${gzipSync(mjs, { level: 9 }).length} B gzip9 ` +
      "(glue, not gated)");
  }
  console.log(
    `  budget ${result.budgetBytes} B — used ${result.usedPercent.toFixed(1)}% ` +
    (result.ok
      ? `(${result.headroomBytes} B headroom)`
      : `(${-result.headroomBytes} B over)`));

  if (!result.ok) {
    console.error(
      `\nERROR: ${budget.wasm_path ?? wasmPath} is ${result.actualBytes} B — ` +
      `${result.actualBytes - result.budgetBytes} B over the ` +
      `${result.budgetBytes} B budget (wasm-size-budget.json).`);
    console.error(
      "Either shrink the wasm or raise the budget deliberately in the PR " +
      "that justifies the growth.");
    process.exit(1);
  }
  console.log("OK: wasm within budget");
}

if (process.argv[1] &&
    import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}

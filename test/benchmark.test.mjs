import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

import {
  FIXTURES,
  SMALL,
  MEDIUM,
  ATTR_HEAVY,
  TEXT_HEAVY,
} from "../benchmark/fixtures.mjs";
import { evaluateSize } from "../scripts/wasm-size-check.mjs";

const BUDGET_URL = new URL("../wasm-size-budget.json", import.meta.url);
const WASM_URL = new URL("../dist/leptris.wasm", import.meta.url);

test("benchmark fixtures are deterministic and match the shared matrices", () => {
  // SMALL is byte-identical to leptris-ruby / leptris-py.
  assert.equal(
    SMALL,
    "<catalog>" +
      Array.from({ length: 10 }, (_, i) =>
        `<book id='${i + 1}'><title>Book ${i + 1}</title></book>`).join("") +
      "</catalog>");
  assert.equal((MEDIUM.match(/<book /g) || []).length, 100);
  assert.equal((MEDIUM.match(/<price /g) || []).length, 100);
  assert.equal((ATTR_HEAVY.match(/<record /g) || []).length, 500);
  assert.equal((ATTR_HEAVY.match(/<value>/g) || []).length, 500);
  assert.equal((TEXT_HEAVY.match(/<paragraph /g) || []).length, 200);
  assert.deepEqual(Object.keys(FIXTURES),
    ["small", "medium", "attr-heavy", "text-heavy"]);
  for (const [name, xml] of Object.entries(FIXTURES)) {
    assert.ok(xml.startsWith("<") && xml.endsWith(">"), name);
    assert.ok(!/\n/.test(xml), `${name} stays compact (no whitespace nodes)`);
  }
});

test("size gate accepts sizes within budget and rejects overruns", () => {
  const within = evaluateSize(1000, 1050);
  assert.equal(within.ok, true);
  assert.equal(within.headroomBytes, 50);
  assert.equal(evaluateSize(1050, 1050).ok, true);

  const over = evaluateSize(1051, 1050);
  assert.equal(over.ok, false);
  assert.equal(over.headroomBytes, -1);

  assert.throws(() => evaluateSize(1, 0), RangeError);
  assert.throws(() => evaluateSize(-1, 10), RangeError);
  assert.throws(() => evaluateSize(1.5, 10), RangeError);
});

test("wasm-size-budget.json pins a positive budget over the baseline", () => {
  const budget = JSON.parse(readFileSync(BUDGET_URL, "utf8"));
  assert.equal(budget.wasm_path, "dist/leptris.wasm");
  assert.ok(Number.isInteger(budget.budget_bytes));
  assert.ok(budget.budget_bytes > 0);
  assert.ok(Number.isInteger(budget.baseline.wasm_bytes));
  assert.ok(budget.baseline.wasm_bytes > 0);
  assert.ok(budget.budget_bytes >= budget.baseline.wasm_bytes);
  assert.equal(evaluateSize(budget.baseline.wasm_bytes,
    budget.budget_bytes).ok, true);
});

test("built wasm stays within budget when dist is present", (t) => {
  if (!existsSync(WASM_URL)) {
    t.skip("dist/leptris.wasm not built");
    return;
  }
  const budget = JSON.parse(readFileSync(BUDGET_URL, "utf8"));
  const result = evaluateSize(readFileSync(WASM_URL).length,
    budget.budget_bytes);
  assert.ok(result.ok,
    `dist/leptris.wasm ${result.actualBytes} B exceeds ` +
    `${result.budgetBytes} B budget`);
});

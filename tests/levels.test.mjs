import test from "node:test";
import assert from "node:assert/strict";
import { bundle, importText } from "./load.mjs";

const code = await bundle("src/levels.ts");
const { resolveLevel } = await importText(code);

test("automatic tier uses the latest free-memory result", () => {
  assert.equal(resolveLevel(null, 500, null, { phone: false, gpu: false }), 0);
});

test("automatic tier selects the chunked Medium model when its memory budget is met", () => {
  assert.equal(resolveLevel(null, 900, null, { phone: false, gpu: false }), 1);
});

test("automatic tier stays on Low when the latest estimate is below Medium's budget", () => {
  assert.equal(resolveLevel(null, 400, null, { phone: true, gpu: false }), 0);
});

test("a manual choice is not overwritten by automatic recommendation", () => {
  assert.equal(resolveLevel(0, 900, null, { phone: false, gpu: true }), 0);
});

test("a previously crashing tier is skipped by automatic selection", () => {
  assert.equal(resolveLevel(null, 900, 1, { phone: false, gpu: false }), 0);
});

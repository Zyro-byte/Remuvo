import test from "node:test";
import assert from "node:assert/strict";
import { bundle, importText } from "./load.mjs";

const code = await bundle("src/cutout.ts");
const { edgeRefinementSide } = await importText(code);

test("high-resolution edge refinement is reserved for reported high-memory devices", () => {
  assert.equal(edgeRefinementSide(8), 2048);
  assert.equal(edgeRefinementSide(16), 2048);
  assert.equal(edgeRefinementSide(4), 1536);
  assert.equal(edgeRefinementSide(undefined), 1536);
});

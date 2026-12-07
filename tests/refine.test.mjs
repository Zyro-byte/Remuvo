import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { bundle, importText } from "./load.mjs";

const { cleanEdgeColour } = await importText(await bundle("src/refine.ts"));

// Deterministic pseudo-random pixels with a mix of clear, soft and solid alpha.
function pixels(width, height, seed) {
  let s = seed;
  const next = () => (s = (s * 48271) % 2147483647);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = next() % 256; data[i + 1] = next() % 256; data[i + 2] = next() % 256;
    const kind = next() % 3;
    data[i + 3] = kind === 0 ? 0 : kind === 1 ? 255 : next() % 245;
  }
  return data;
}

// Recorded from the previous array-and-Map implementation: output must not change by one byte.
const GOLDEN = "be771865c4d2265dd27723af7e8680e3aad8a115cfb6d6f5d27db2e308288901";

test("cleanEdgeColour gives the same bytes as before", () => {
  const hash = createHash("sha256");
  for (const [w, h, seed] of [[1, 1, 3], [7, 5, 11], [320, 240, 99], [257, 513, 1234]]) {
    const data = pixels(w, h, seed);
    cleanEdgeColour(data, w, h);
    hash.update(data);
  }
  assert.equal(hash.digest("hex"), GOLDEN);
});

test("cleanEdgeColour never changes alpha", () => {
  const data = pixels(100, 80, 5), before = data.slice();
  cleanEdgeColour(data, 100, 80);
  for (let i = 3; i < data.length; i += 4) assert.equal(data[i], before[i]);
});

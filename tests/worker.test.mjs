// Runs the real inference worker with a stand-in model library.
import test from "node:test";
import assert from "node:assert/strict";
import { bundle, importText } from "./load.mjs";

const stub = `
  export const env = {};
  export const calls = globalThis.__calls = { loads: 0, disposed: 0, fail: false, inferences: 0, asked: [] };
  export class RawImage {
    constructor(data, width, height, channels) { Object.assign(this, { data, width, height, channels }); }
    static fromTensor() { return { toBlob: async () => "mask" }; }
    toBlob() { return Promise.resolve("mask"); }
  }
  const tensor = { sigmoid: () => tensor, mul: () => tensor, to: () => tensor };
  export const AutoModel = { from_pretrained: async (id, options) => {
    calls.asked.push([id, options.revision]);
    await new Promise((r) => setTimeout(r, 20));
    if (calls.fail) { calls.fail = false; throw new Error("boom"); }
    calls.loads++;
    const model = async () => { calls.inferences++; return { logits: [tensor] }; };
    model.dispose = async () => { calls.disposed++; };
    return model;
  } };
  export const AutoProcessor = { from_pretrained: async (id, options) => { calls.asked.push([id, options.revision]); return async () => ({ pixel_values: {} }); } };
  export const pipeline = async () => null;
`;
const code = await bundle("src/remove.worker.ts", {
  plugins: [{ name: "stub", setup(b) {
    b.onResolve({ filter: /^@huggingface\/transformers$/ }, () => ({ path: "stub", namespace: "stub" }));
    b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: stub }));
  } }]
});

const messages = [];
let finished = () => {};
globalThis.self = { navigator: {}, postMessage: (m) => { messages.push(m); if (m.type === "done" || m.type === "error") finished(m); } };
globalThis.createImageBitmap = async () => ({ width: 40, height: 30, close() {} });
globalThis.OffscreenCanvas = class {
  constructor(width, height) { this.width = width; this.height = height; }
  getContext() { return { drawImage() {}, getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) }; }
};
await importText(code);
const send = (data) => self.onmessage({ data });
const run = (tier) => new Promise((resolve) => { finished = resolve; send({ file: {}, tier, max: false }); });

test("a run during a preload waits for it and loads once", async () => {
  send({ preload: true, tier: 1 });
  const done = await run(1);
  assert.equal(done.type, "done");
  assert.equal(globalThis.__calls.loads, 1);
  assert.equal(done.cold, false);
  assert.ok("preloadStart" in done.timings);
  // Preload is silent: the first message belongs to the run.
  assert.equal(messages[0].message, "Preparing your image…");
});

test("the model is reused by the next photo", async () => {
  const done = await run(1);
  assert.equal(globalThis.__calls.loads, 1);
  assert.equal(done.cold, false);
  for (const key of ["decode", "resize", "preprocess", "inference", "maskEncode"]) assert.ok(key in done.timings, key);
});

test("a failed preload is silent and the run loads again", async () => {
  globalThis.__calls.loads = 0;
  // Release the current model so the preload has something to do.
  await new Promise((resolve) => { finished = resolve; send({ file: {}, tier: 1, max: false, release: true }); });
  messages.length = 0;
  globalThis.__calls.fail = true;
  send({ preload: true, tier: 1 });
  const done = await run(1);
  assert.equal(done.type, "done");
  assert.equal(done.cold, true);
  assert.ok(!messages.some((m) => m.type === "error" || m.type === "max-failed"));
});

test("on a GPU, a preload also does one throwaway run; on the CPU it does not", async () => {
  const release = () => new Promise((resolve) => { finished = resolve; send({ file: {}, tier: 1, max: false, release: true }); });
  await release();
  let before = globalThis.__calls.inferences;
  send({ preload: true, tier: 1 });
  await release();
  assert.equal(globalThis.__calls.inferences - before, 1);
  self.navigator.gpu = { requestAdapter: async () => ({ features: new Set(["shader-f16"]) }) };
  before = globalThis.__calls.inferences;
  send({ preload: true, tier: 1 });
  const done = await run(1);
  assert.equal(globalThis.__calls.inferences - before, 2);
  assert.ok("warmUp" in done.timings);
  delete self.navigator.gpu;
});

test("High and Extra high are asked for at their pinned commits", async () => {
  self.navigator.gpu = { requestAdapter: async () => ({ features: new Set(["shader-f16"]) }) };
  for (const max of [false, true]) {
    globalThis.__calls.asked.length = 0;
    await new Promise((resolve) => { finished = resolve; send({ file: {}, tier: 0, max, release: true }); });
    const asked = globalThis.__calls.asked;
    assert.equal(asked.length, 2);
    for (const [id, revision] of asked) {
      assert.equal(id, max ? "wonfy/BiRefNet-ONNX-webgpu" : "wonfy/BiRefNet_lite-ONNX-webgpu");
      assert.match(revision, /^[0-9a-f]{40}$/);
    }
  }
  delete self.navigator.gpu;
});

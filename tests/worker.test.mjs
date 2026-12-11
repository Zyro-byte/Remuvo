// Runs the real inference worker with a stand-in model library.
import test from "node:test";
import assert from "node:assert/strict";
import { bundle, importText } from "./load.mjs";

const stub = `
  export const env = {};
  export const calls = globalThis.__calls = { loads: 0, disposed: 0, fail: false };
  export class RawImage {
    constructor(data, width, height, channels) { Object.assign(this, { data, width, height, channels }); }
    static fromTensor() { return { toBlob: async () => "mask" }; }
    toBlob() { return Promise.resolve("mask"); }
  }
  const tensor = { sigmoid: () => tensor, mul: () => tensor, to: () => tensor };
  export const AutoModel = { from_pretrained: async () => {
    await new Promise((r) => setTimeout(r, 20));
    if (calls.fail) { calls.fail = false; throw new Error("boom"); }
    calls.loads++;
    const model = async () => ({ logits: [tensor] });
    model.dispose = async () => { calls.disposed++; };
    return model;
  } };
  export const AutoProcessor = { from_pretrained: async () => async () => ({ pixel_values: {} }) };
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
const run = (tier, release = false) => new Promise((resolve) => {
  finished = resolve;
  send({ file: {}, tier, max: false, release });
});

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


test("uses WASM when the WebGPU adapter is below the storage-buffer minimum", async () => {
  await run(1, true);
  self.navigator.gpu = {
    requestAdapter: async () => ({
      features: { has: (name) => name === "shader-f16" },
      limits: { maxStorageBuffersPerShaderStage: 7 }
    })
  };
  const done = await run(0, true);
  assert.equal(done.type, "done");
  assert.equal(done.tier, 1);
  assert.equal(done.device, "wasm");
});

test("uses WebGPU when f16 and the required storage-buffer limit are available", async () => {
  self.navigator.gpu = {
    requestAdapter: async () => ({
      features: { has: (name) => name === "shader-f16" },
      limits: { maxStorageBuffersPerShaderStage: 8 }
    })
  };
  const done = await run(0, true);
  assert.equal(done.type, "done");
  assert.equal(done.tier, 0);
  assert.equal(done.device, "webgpu");
});

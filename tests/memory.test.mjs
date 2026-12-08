import test from "node:test";
import assert from "node:assert/strict";
import { bundle, importText } from "./load.mjs";

const levels = await importText(await bundle("src/levels.ts"));
// A data: module cannot resolve the worker address, so give it a base.
const bench = await importText(await bundle("src/bench.ts", { define: { "import.meta.url": '"http://localhost/"' } }));
const models = await importText(await bundle("src/models.ts"));
const { LEVELS, memoryTargetMB, covers, recommended, warning, estimateSeconds } = levels;

test("stopping early changes no decision about the chosen level", () => {
  for (const limit of [200, 820, 1200, 2000]) {
    for (let level = 0; level < 4; level++) {
      for (let free = 0; free <= 2500; free += 10) {
        const before = Math.min(free, limit);
        const after = Math.min(free, limit, memoryTargetMB(level));
        const decide = (mb) => ({
          best: recommended(mb, null, { phone: false, gpu: true }),
          warned: warning(level, mb, { phone: false, gpu: true }),
          unload: mb < LEVELS[level].needMB * 1.5,
          slow: mb < LEVELS[level].needMB * 2,
          seconds: estimateSeconds(level, mb)
        });
        assert.deepEqual(decide(after), decide(before), `limit ${limit}, level ${level}, free ${free}`);
      }
    }
  }
});

test("a short check is only reused for what it answers", () => {
  const low = { megabytes: memoryTargetMB(0), limited: true };
  assert.ok(covers(low, memoryTargetMB(0)));
  assert.ok(!covers(low, memoryTargetMB(2)));
  // A real ceiling, a failed check and the phone estimate are never repeated for more.
  assert.ok(covers({ megabytes: 300, limited: false }, 1300));
  assert.ok(covers({ megabytes: 0, limited: false }, 1300));
  assert.ok(covers({ megabytes: 400, limited: true, estimated: true }, 1300));
});

const onComputer = (worker) => {
  Object.defineProperty(globalThis, "navigator", { value: { userAgent: "X11", maxTouchPoints: 0, deviceMemory: 8 }, configurable: true });
  globalThis.Worker = worker;
};

test("the check asks for no more than the target or the device limit", async () => {
  const asked = [];
  onComputer(class { postMessage({ limitMB }) { asked.push(limitMB); this.onmessage({ data: { megabytes: limitMB, limited: true } }); } terminate() {} });
  await bench.measureMemory(650);
  await bench.measureMemory(3000);
  assert.deepEqual(asked, [650, 2000]);
});

test("a check that cannot run counts as no free memory", async () => {
  onComputer(class { constructor() { throw new Error("no workers"); } });
  assert.deepEqual(await bench.measureMemory(650), { megabytes: 0, limited: false });
});

test("phones are estimated and take no memory", async () => {
  Object.defineProperty(globalThis, "navigator", { value: { userAgent: "iPhone Mobile" }, configurable: true });
  globalThis.Worker = class { constructor() { assert.fail("a phone must not run the check"); } };
  assert.equal((await bench.measureMemory(1300)).estimated, true);
});

test("a copy saved before pinning does not count as saved", () => {
  const { id, revision } = models.HIGH_MODEL;
  const url = (at) => `https://huggingface.co/${id}/resolve/${at}/onnx/model_fp16.onnx`;
  assert.ok(models.isModelFile(url(revision), id));
  assert.ok(!models.isModelFile(url("main"), id));
});

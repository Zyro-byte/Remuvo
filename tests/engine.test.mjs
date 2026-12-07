import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { bundle, importText } from "./load.mjs";

const { chooseThreads } = await importText(await bundle("src/engine.ts"));
const { compareMasks } = await importText(await bundle("src/metrics.ts"));
const computer = { isolated: true, phone: false, cores: 8, failed: false, override: null };

test("thread choice falls back to one thread", () => {
  assert.equal(chooseThreads(computer), 4);
  assert.equal(chooseThreads({ ...computer, cores: 32 }), 4);
  assert.equal(chooseThreads({ ...computer, cores: 2 }), 1);
  assert.equal(chooseThreads({ ...computer, isolated: false, override: 4 }), 1);
  assert.equal(chooseThreads({ ...computer, phone: true }), 1);
  assert.equal(chooseThreads({ ...computer, failed: true }), 1);
  assert.equal(chooseThreads({ ...computer, phone: true, override: 2 }), 2);
});

test("mask comparison", () => {
  const a = new Uint8ClampedArray(100).fill(0);
  for (let i = 0; i < 50; i++) a[i] = 255;
  assert.deepEqual(compareMasks(a, a, 10, 10), { meanDifference: 0, largestDifference: 0, iou: 1, boundaryF: 1 });
  const b = new Uint8ClampedArray(100);
  assert.equal(compareMasks(a, b, 10, 10).iou, 0);
  assert.equal(compareMasks(a, b, 10, 10).meanDifference, 127.5);
});

test("security headers: no eval on the app, and the converter frame is sandboxed", () => {
  const [app, frame] = JSON.parse(readFileSync("vercel.json")).headers;
  const policy = (rule) => rule.headers.find((h) => h.key === "Content-Security-Policy").value;
  assert.ok(!policy(app).includes("'unsafe-eval'"));
  assert.ok(new RegExp(`^${app.source}$`).test("/assets/x.js"));
  assert.ok(!new RegExp(`^${app.source}$`).test("/heic/frame.html"));
  assert.ok(policy(frame).startsWith("sandbox allow-scripts;"));
  assert.ok(!policy(frame).includes("allow-same-origin"));
  const inline = readFileSync("public/heic/frame.html", "utf8").match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.ok(policy(frame).includes(`'sha256-${createHash("sha256").update(inline).digest("base64")}'`), "update the hash in vercel.json");
});

import test from "node:test";
import assert from "node:assert/strict";
import { bundle, importText } from "./load.mjs";

const code = await bundle("src/modelDelivery.ts");
const { configureModelDelivery } = await importText(code);

test("no CDN URL keeps the default Hugging Face configuration untouched", () => {
  const environment = { remoteHost: "https://huggingface.co", remotePathTemplate: "{model}/resolve/{revision}/{file}" };
  assert.equal(configureModelDelivery(environment, undefined), false);
  assert.equal(environment.remoteHost, "https://huggingface.co");
});

test("CDN configuration preserves pinned model and revision paths", () => {
  const environment = {};
  assert.equal(configureModelDelivery(environment, "https://models.example.com/"), true);
  assert.equal(environment.remoteHost, "https://models.example.com");
  assert.equal(environment.remotePathTemplate, "models/{model}/resolve/{revision}/{file}");
});

test("a successful CDN response is used without contacting Hugging Face", async () => {
  const calls = [];
  const environment = {};
  configureModelDelivery(environment, "https://models.example.com", async (url) => {
    calls.push(String(url));
    return new Response("model", { status: 200 });
  });

  const response = await environment.fetch(
    "https://models.example.com/models/org/model/resolve/abc/config.json"
  );
  assert.equal(await response.text(), "model");
  assert.deepEqual(calls, ["https://models.example.com/models/org/model/resolve/abc/config.json"]);
});

test("missing CDN files fall back to the matching pinned Hugging Face file", async () => {
  const calls = [];
  const environment = {};
  configureModelDelivery(environment, "https://models.example.com", async (url) => {
    calls.push(String(url));
    return new Response("", { status: calls.length === 1 ? 404 : 200 });
  });

  const response = await environment.fetch(
    "https://models.example.com/models/org/model/resolve/abc/config.json"
  );
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [
    "https://models.example.com/models/org/model/resolve/abc/config.json",
    "https://huggingface.co/org/model/resolve/abc/config.json"
  ]);
});

test("CDN configuration rejects insecure non-local URLs", () => {
  assert.throws(
    () => configureModelDelivery({}, "http://models.example.com"),
    /must use HTTPS/
  );
});

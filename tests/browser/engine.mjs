// The production build with the live site's headers, real Transformers.js and ONNX Runtime,
// and small stand-in models served in place of Hugging Face and the CDN.
// Needs Playwright with Chromium and Python with onnx. Run `npm run build` first.
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const dir = mkdtempSync(join(tmpdir(), "remuvo-"));
execFileSync("python3", ["tests/browser/make_model.py", "512", "24", "6", join(dir, "m.onnx")]);
const server = spawn("npx", ["vite", "preview", "--port", "4388", "--strictPort"], { stdio: "ignore", detached: true });
await new Promise((r) => setTimeout(r, 3000));

const cors = { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" };
const files = {
  "config.json": JSON.stringify({ model_type: "birefnet" }),
  "preprocessor_config.json": JSON.stringify({ image_processor_type: "ViTImageProcessor", do_resize: true, size: { width: 512, height: 512 }, do_rescale: true, rescale_factor: 1 / 255, do_normalize: true, image_mean: [0.485, 0.456, 0.406], image_std: [0.229, 0.224, 0.225] }),
  "onnx/model_fp16.onnx": readFileSync(join(dir, "m.onnx"))
};
const blocked = [];

async function open({ url = "http://localhost:4388/", userAgent, args = [], serviceWorkers = "block" } = {}) {
  const browser = await chromium.launch({ args });
  const context = await browser.newContext({ userAgent, serviceWorkers });
  await context.route(/huggingface\.co/, (route) => {
    const name = Object.keys(files).find((key) => route.request().url().endsWith(`/${key}`));
    return route.fulfill(name ? { status: 200, headers: cors, body: files[name] } : { status: 404, headers: cors, body: "" });
  });
  await context.route(/cdn\.jsdelivr\.net/, (route) => {
    const file = join("node_modules/onnxruntime-web/dist", route.request().url().split("/").pop());
    if (!existsSync(file)) return route.fulfill({ status: 404, headers: cors, body: "" });
    return route.fulfill({ status: 200, headers: { ...cors, "content-type": file.endsWith(".wasm") ? "application/wasm" : "text/javascript" }, body: readFileSync(file) });
  });
  const page = await context.newPage();
  page.on("worker", (worker) => worker.on("console", (m) => { if (/fail|error|refused/i.test(m.text())) blocked.push(m.text().slice(0, 400)); }));
  if (process.env.DEBUG) context.on("request", (r) => console.log("  request", r.url().slice(0, 150)));
  page.on("console", (m) => { if (/Content Security Policy|Refused|Cross-Origin|failed/i.test(m.text())) blocked.push(m.text().slice(0, 300)); });
  page.on("pageerror", (e) => blocked.push(e.message));
  await page.goto(url);
  return { browser, page };
}

async function remove(page) {
  const jpg = await page.evaluate(() => {
    const c = document.createElement("canvas"); c.width = 1600; c.height = 1200;
    const x = c.getContext("2d"), g = x.createLinearGradient(0, 0, 1600, 1200);
    g.addColorStop(0, "#135"); g.addColorStop(1, "#ec8"); x.fillStyle = g; x.fillRect(0, 0, 1600, 1200);
    x.fillStyle = "#511"; x.beginPath(); x.arc(800, 600, 400, 0, 7); x.fill();
    return c.toDataURL("image/jpeg").split(",")[1];
  });
  await page.setInputFiles("input[type=file]", { name: "a.jpg", mimeType: "image/jpeg", buffer: Buffer.from(jpg, "base64") });
  await page.getByText(/^Medium/).first().click();
  await page.getByRole("button", { name: /remove background/i }).click();
  await page.locator('[aria-label="Edge options"]').waitFor({ timeout: 40000 });
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: /download/i }).click()]);
  const png = readFileSync(await download.path());
  const size = png.length, hash = createHash("sha256").update(png).digest("hex").slice(0, 12);
  await page.waitForTimeout(300);
  const log = await page.evaluate(() => JSON.parse(localStorage.getItem("remuvo_timings") || "[]"));
  return { size, hash, run: log.filter((e) => e.stage === "remove").at(-1), isolated: await page.evaluate(() => crossOriginIsolated) };
}

let failed = false;
try {
  for (const [name, options] of [
    ["desktop, headers on", {}],
    ["desktop, forced 2 threads", { url: "http://localhost:4388/?threads=2" }],
    ["phone user agent", { userAgent: "Mozilla/5.0 (iPhone) Mobile" }],
    ["phone, keepModel trial", { userAgent: "Mozilla/5.0 (iPhone) Mobile", url: "http://localhost:4388/?keepModel=1" }]
  ].filter(([name]) => !process.env.ONLY || name === process.env.ONLY)) {
    blocked.length = 0;
    const { browser, page } = await open(options);
    try {
      const first = await remove(page), second = await remove(page);
      console.log(name, JSON.stringify({ isolated: first.isolated, device: first.run.device, level: first.run.level, runs: [first.run.run, second.run.run], inference: [first.run.inference, second.run.inference], output: [first.hash, second.hash], blocked }));
    } catch (error) {
      failed = true;
      console.log(name, "FAILED", error.message.split("\n")[0], await page.locator("body").innerText().then((t) => t.slice(0, 400)), blocked);
    }
    await browser.close();
  }
  blocked.length = 0;
  const { browser, page } = await open({ url: "http://localhost:4388/?benchmark&threads=2" });
  await page.setInputFiles("input[type=file]", { name: "a.png", mimeType: "image/png", buffer: Buffer.from(await page.evaluate(() => { const c = document.createElement("canvas"); c.width = 800; c.height = 600; const x = c.getContext("2d"); x.fillStyle = "#963"; x.fillRect(100, 100, 500, 300); return c.toDataURL().split(",")[1]; }), "base64") });
  await page.locator("pre").waitFor({ timeout: 120000 }).catch(async () => { failed = true; console.log(await page.locator("body").innerText()); });
  if (!failed) console.log("benchmark page", await page.locator("pre").innerText(), blocked);
  await browser.close();
} finally {
  process.kill(-server.pid);
}
process.exit(failed ? 1 : 0);

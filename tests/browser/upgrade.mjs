// A returning visitor: loads the old build (with its offline cache), then the new one.
// Usage: node tests/browser/upgrade.mjs <old-dist-dir>   (run `npm run build` first)
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, extname } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright");
const rules = JSON.parse(readFileSync("vercel.json")).headers;
const headers = (path) => Object.fromEntries(rules.filter((r) => new RegExp(`^${r.source}$`).test(path)).flatMap((r) => r.headers.map((h) => [h.key, h.value])));
const types = { ".js": "text/javascript", ".html": "text/html", ".css": "text/css", ".wasm": "application/wasm", ".woff2": "font/woff2" };
let site = { dir: process.argv[2], live: false };
const server = createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  const file = join(site.dir, path === "/" ? "index.html" : path);
  if (!existsSync(file) || !statSync(file).isFile()) return res.writeHead(404).end();
  res.writeHead(200, { ...(site.live ? headers(path) : {}), "content-type": types[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
}).listen(4377);

const browser = await chromium.launch();
const page = await browser.newPage();
const problems = [];
page.on("console", (m) => { if (/refused|blocked|Content Security|Cross-Origin/i.test(m.text())) problems.push(m.text().slice(0, 200)); });
page.on("requestfailed", (r) => problems.push(`${r.url()} ${r.failure()?.errorText}`));
await page.goto("http://localhost:4377/");
await page.waitForTimeout(3000);
await page.reload();
await page.waitForTimeout(3000);
const before = await page.evaluate(async () => caches.keys());
site = { dir: "dist", live: true };
await page.reload();
await page.waitForTimeout(5000);
const first = await page.evaluate(async () => ({ isolated: crossOriginIsolated, caches: await caches.keys() }));
await page.reload();
await page.waitForTimeout(3000);
const memoryNote = await page.evaluate(() => localStorage.getItem("remuvo_memory_check"));
console.log(JSON.stringify({ before, first, stuckMemoryCheck: memoryNote, problems }));
await browser.close();
server.close();
process.exit(first.isolated && !problems.length ? 0 : 1);

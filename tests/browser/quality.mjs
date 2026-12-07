// Old versus new, in a real browser, on synthetic test pictures.
// Needs Playwright with Chromium (not a project dependency): node tests/browser/quality.mjs [baseline-revision]
import { createRequire } from "node:module";
import { bundle, atRevision } from "../load.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const BASELINE = process.argv[2] ?? "5907740";
const iife = (globalName) => ({ format: "iife", globalName });
const oldCode = await bundle("src/cutout.ts", { plugins: [atRevision(BASELINE)], ...iife("Old") });
const newCode = await bundle("src/cutout.ts", iife("New"));
const workerCode = await bundle("src/export.worker.ts", iife("W"));

const browser = await chromium.launch();
const page = await browser.newPage();
await page.route("http://t.local/", (route) => route.fulfill({ contentType: "text/html", body: "<p>" }));
await page.goto("http://t.local/");
await page.addScriptTag({ content: oldCode });
await page.addScriptTag({ content: newCode });

const result = await page.evaluate(async (workerSource) => {
  const canvas = (w, h) => Object.assign(document.createElement("canvas"), { width: w, height: h });
  let seed = 1;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;

  // Each case paints a photo and the soft mask a model might return for it.
  function scene(name, width, height) {
    seed = 7;
    const photo = canvas(width, height), p = photo.getContext("2d");
    const mask = canvas(1024, 1024), m = mask.getContext("2d");
    const g = p.createLinearGradient(0, 0, width, height);
    g.addColorStop(0, "#1d4e89"); g.addColorStop(1, "#d9c08c");
    p.fillStyle = g; p.fillRect(0, 0, width, height);
    if (name === "complex background") for (let i = 0; i < 900; i++) { p.fillStyle = `hsl(${random() * 360} 60% 50%)`; p.fillRect(random() * width, random() * height, width / 40, height / 40); }
    m.fillStyle = "#000"; m.fillRect(0, 0, 1024, 1024);
    p.save(); p.scale(width / 1024, height / 1024);
    const both = (draw, colour, alpha) => {
      for (const [c, style] of [[p, colour], [m, `rgb(${alpha},${alpha},${alpha})`]]) { c.fillStyle = c.strokeStyle = style; draw(c); }
    };
    const disc = (x, y, r) => (c) => { c.beginPath(); c.arc(x, y, r, 0, 7); c.fill(); };
    both(disc(512, 560, 300), "#6b3f2a", 255);
    if (name === "hair and fur") for (let i = 0; i < 700; i++) {
      const a = random() * Math.PI * 2, from = 295, to = 300 + random() * 120;
      both((c) => { c.lineWidth = 1 + random(); c.beginPath(); c.moveTo(512 + Math.cos(a) * from, 560 + Math.sin(a) * from); c.lineTo(512 + Math.cos(a) * to, 560 + Math.sin(a) * to); c.stroke(); }, "#2b1a10", 60 + Math.floor(random() * 150));
    }
    if (name === "glass") { both(disc(500, 560, 150), "#bfe3ee", 90); both(disc(560, 500, 40), "#e8f7fb", 40); }
    if (name === "thin structures") for (let i = 0; i < 24; i++) both((c) => { c.lineWidth = 1.5; c.beginPath(); c.moveTo(100 + i * 35, 40); c.lineTo(120 + i * 35, 250); c.stroke(); }, "#111", 200);
    if (name === "small objects and holes") { both(disc(120, 120, 22), "#c22", 255); both(disc(900, 150, 12), "#2a2", 255); both(disc(430, 520, 18), "#1d4e89", 0); both(disc(600, 600, 14), "#d9c08c", 0); }
    p.restore();
    return { photo, mask };
  }

  const alphaOf = (c) => { const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; const a = new Uint8Array(c.width * c.height); for (let i = 0; i < a.length; i++) a[i] = d[i * 4 + 3]; return a; };
  function metrics(a, b, w, h) {
    let diff = 0, inter = 0, union = 0;
    for (let i = 0; i < a.length; i++) { diff += Math.abs(a[i] - b[i]); const x = a[i] >= 128, y = b[i] >= 128; inter += x && y; union += x || y; }
    // Boundary F-score with a 2 pixel tolerance.
    const edge = (m) => { const e = new Uint8Array(m.length); for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const i = y * w + x, v = m[i] >= 128; if ([i - 1, i + 1, i - w, i + w].some((j) => (m[j] >= 128) !== v)) e[i] = 1; } return e; };
    const ea = edge(a), eb = edge(b);
    const near = (from, to) => { let hit = 0, n = 0; for (let y = 2; y < h - 2; y++) for (let x = 2; x < w - 2; x++) { if (!from[y * w + x]) continue; n++; let ok = false; for (let dy = -2; dy <= 2 && !ok; dy++) for (let dx = -2; dx <= 2; dx++) if (to[(y + dy) * w + x + dx]) { ok = true; break; } hit += ok; } return n ? hit / n : 1; };
    const precision = near(ea, eb), recall = near(eb, ea);
    return { mad: +(diff / a.length).toFixed(3), iou: +(inter / (union || 1)).toFixed(4), boundaryF: +((2 * precision * recall) / (precision + recall || 1)).toFixed(4) };
  }
  const bytes = (c) => c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
  const differing = (a, b) => { let n = 0; for (let i = 0; i < a.length; i++) n += a[i] !== b[i]; return n + Math.abs(a.length - b.length); };

  const scenes = [["hair and fur", 1600, 1200], ["glass", 1600, 1200], ["thin structures", 1600, 1200], ["small objects and holes", 1600, 1200], ["complex background", 1600, 1200], ["large image", 4032, 3024]];
  const quality = [];
  for (const [name, w, h] of scenes) {
    const { photo, mask } = scene(name === "large image" ? "hair and fur" : name, w, h);
    const original = await createImageBitmap(photo), maskBitmap = await createImageBitmap(mask);
    // The model's own mask at output size: what an untouched result should carry.
    const reference = canvas(w, h), r = reference.getContext("2d");
    r.imageSmoothingQuality = "high"; r.drawImage(maskBitmap, 0, 0, w, h);
    const rd = bytes(reference), want = new Uint8Array(w * h);
    for (let i = 0; i < want.length; i++) want[i] = rd[i * 4];

    const hard = { strength: 50, solid: true, sharpen: true };
    const a = canvas(w, h), b = canvas(w, h), c = canvas(w, h);
    Old.drawBase(a, original, maskBitmap, hard);
    New.drawBase(b, original, maskBitmap, { ...hard, tidy: true });
    New.drawBase(c, original, maskBitmap, { strength: 0, solid: false, sharpen: false, tidy: false });
    quality.push({ name, optionsOnBytesDiffering: differing(bytes(a), bytes(b)), oldDefault: metrics(alphaOf(a), want, w, h), newDefault: metrics(alphaOf(c), want, w, h) });
    original.close(); maskBitmap.close(); Old.releaseSnapCache(); New.releaseSnapCache();
  }

  // Model input: the old PNG round trip against reading the canvas directly.
  const input = [];
  for (const [name, translucent] of [["opaque photo", false], ["translucent PNG", true]]) {
    const source = canvas(2000, 1500), s = source.getContext("2d");
    const id = s.createImageData(2000, 1500);
    seed = 3;
    for (let i = 0; i < id.data.length; i += 4) { id.data[i] = random() * 256; id.data[i + 1] = random() * 256; id.data[i + 2] = random() * 256; id.data[i + 3] = translucent ? random() * 256 : 255; }
    s.putImageData(id, 0, 0);
    const bitmap = await createImageBitmap(source);
    const small = new OffscreenCanvas(1536, 1152), x = small.getContext("2d");
    x.drawImage(bitmap, 0, 0, 1536, 1152);
    let t = performance.now();
    const decoded = await createImageBitmap(await small.convertToBlob());
    const again = new OffscreenCanvas(1536, 1152).getContext("2d");
    again.drawImage(decoded, 0, 0);
    const before = again.getImageData(0, 0, 1536, 1152).data;
    const oldMs = Math.round(performance.now() - t);
    t = performance.now();
    const after = x.getImageData(0, 0, 1536, 1152).data;
    input.push({ name, bytesDiffering: differing(before, after), oldMs, newMs: Math.round(performance.now() - t) });
  }

  // Export on the page against export in the worker: same pixels, and how long the page freezes.
  const url = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
  const exports = [];
  for (const [w, h] of [[4032, 3024], [7296, 5472]]) {
    const { photo, mask } = scene("hair and fur", w, h);
    const original = await createImageBitmap(photo), maskBitmap = await createImageBitmap(mask);
    for (const options of [{ strength: 0, solid: false, sharpen: false, tidy: false }, { strength: 50, solid: true, sharpen: true, tidy: true }]) {
      const strokes = [{ mode: "erase", size: 60, points: [{ x: 100, y: 100 }, { x: w / 2, y: h / 2 }] }, { mode: "restore", size: 40, points: [{ x: 200, y: 300 }, { x: 700, y: 300 }] }];
      const args = [original, maskBitmap, options, strokes, { mime: "image/png", ext: "png" }, null];
      const measure = async (job) => {
        let last = performance.now(), worst = 0, live = true;
        const tick = () => { const now = performance.now(); worst = Math.max(worst, now - last); last = now; if (live) setTimeout(tick, 5); };
        tick();
        await new Promise((r) => setTimeout(r, 30));
        const start = performance.now();
        const blob = await job();
        const ms = performance.now() - start;
        await new Promise((r) => setTimeout(r, 30));
        live = false;
        return { blob, ms: Math.round(ms), freeze: Math.round(worst) };
      };
      const onPage = await measure(() => New.exportImage(...args));
      const worker = new Worker(url);
      const inWorker = await measure(() => new Promise((resolve, reject) => {
        worker.onmessage = (e) => (e.data.blob ? resolve(e.data.blob) : reject(new Error(e.data.error)));
        worker.onerror = (e) => reject(new Error(e.message));
        worker.postMessage({ original: args[0], mask: args[1], options, strokes, kind: args[4], background: null });
      }));
      worker.terminate();
      const pixels = async (blob) => { const bm = await createImageBitmap(blob); const c = canvas(bm.width, bm.height); c.getContext("2d").drawImage(bm, 0, 0); bm.close(); return bytes(c); };
      exports.push({ megapixels: +(w * h / 1e6).toFixed(1), options: options.solid ? "all on" : "default", bytesDiffering: differing(await pixels(onPage.blob), await pixels(inWorker.blob)), pageMs: onPage.ms, pageFreezeMs: onPage.freeze, workerMs: inWorker.ms, workerFreezeMs: inWorker.freeze });
      New.releaseSnapCache();
    }
    original.close(); maskBitmap.close();
  }
  return { quality, input, exports };
}, workerCode);

console.log(JSON.stringify(result, null, 1));
await browser.close();
const bad = [...result.quality.map((q) => q.optionsOnBytesDiffering), ...result.input.map((i) => i.bytesDiffering), ...result.exports.map((e) => e.bytesDiffering)].some((n) => n !== 0);
process.exit(bad ? 1 : 0);

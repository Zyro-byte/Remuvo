// Developer page (?benchmark): times the real models on this device and checks that the
// optimised setting gives the same mask as the previous one.
import { useState } from "react";
import { drawBase, exportImage, releaseSnapCache } from "./cutout";
import { engineThreads } from "./engine";
import { compareMasks } from "./metrics";
import { loadImage } from "./loadImage";
import type { Tier } from "./remove.worker";

type Done = { type: "done"; mask: Blob; device: "webgpu" | "wasm"; tier: Tier; timings: Record<string, number> };
type Setting = { name: string; threads: number; preload: boolean };
const WARM_RUNS = 3;
const NAMES = ["High", "Medium", "Low"];
const isPhone = () => /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));

function send(worker: Worker, message: unknown) {
  return new Promise<Done>((resolve, reject) => {
    worker.onmessage = ({ data }) => {
      if (data.type === "done") resolve(data);
      if (data.type === "error") reject(new Error(data.message));
    };
    worker.onerror = () => reject(new Error("The AI engine stopped."));
    worker.postMessage(message);
  });
}

// One fresh worker: a first (cold) run, then warm runs.
async function measure(file: File, tier: Tier, { threads, preload }: Setting) {
  const worker = new Worker(new URL("./remove.worker.ts", import.meta.url), { type: "module" });
  try {
    if (preload) worker.postMessage({ preload: true, tier, threads });
    const runs: (Done & { total: number })[] = [];
    for (let i = 0; i <= WARM_RUNS; i++) {
      const start = performance.now();
      const done = await send(worker, { file, tier, max: false, threads });
      runs.push({ ...done, total: Math.round(performance.now() - start) });
    }
    // Chromium only, and only on an isolated page. Includes the worker; GPU memory is not counted.
    const memory = (performance as any).measureUserAgentSpecificMemory;
    // Some browsers expose it but refuse to run it, or take very long to answer.
    const bytes: number | null = memory
      ? await Promise.race([
          memory.call(performance).then((m: { bytes: number }) => m.bytes, () => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 30_000))
        ])
      : null;
    return { runs, memoryMB: bytes === null ? null : Math.round(bytes / 1e6) };
  } finally {
    worker.terminate();
  }
}

async function maskPixels(blob: Blob) {
  const bitmap = await createImageBitmap(blob);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const context = canvas.getContext("2d")!;
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
  const grey = new Uint8ClampedArray(width * height);
  for (let i = 0; i < grey.length; i++) grey[i] = data[i * 4];
  return { grey, width, height };
}

// Refinement, compositing and PNG export of the finished cutout, as the app does them.
async function afterInference(file: File, mask: Blob) {
  const [original, bitmap] = await Promise.all([createImageBitmap(file), createImageBitmap(mask)]);
  const time = async (job: () => unknown) => { const start = performance.now(); await job(); return Math.round(performance.now() - start); };
  const canvas = document.createElement("canvas");
  canvas.width = original.width;
  canvas.height = original.height;
  const plain = { strength: 0, solid: false, sharpen: false, tidy: false };
  const compositing = await time(() => drawBase(canvas, original, bitmap, plain));
  const withSharpen = await time(() => drawBase(canvas, original, bitmap, { ...plain, sharpen: true }));
  canvas.width = canvas.height = 0;
  releaseSnapCache();
  const pngExport = await time(() => exportImage(original, bitmap, plain, [], { mime: "image/png", ext: "png" }, null));
  original.close();
  bitmap.close();
  return { compositing, compositingWithSharpen: withSharpen, pngExport };
}

const median = (values: number[]) => values.slice().sort((a, b) => a - b)[values.length >> 1];

export default function Benchmark() {
  const [tier, setTier] = useState<Tier>(1);
  const [report, setReport] = useState("");
  const [status, setStatus] = useState("Choose a photo to start.");
  const [busy, setBusy] = useState(false);
  const [images, setImages] = useState<string[]>([]);

  async function run(picked: File) {
    setBusy(true);
    setReport("");
    setImages([]);
    try {
      const file = await loadImage(picked, isPhone() ? 16_000_000 : 40_000_000);
      const threads = engineThreads(isPhone());
      const settings: Setting[] = [
        { name: "as before: 1 thread, no preload", threads: 1, preload: false },
        { name: `optimised: ${threads} thread(s), preloaded`, threads, preload: true }
      ];
      const results = [];
      let reference: Awaited<ReturnType<typeof maskPixels>> | null = null;
      for (const setting of settings) {
        setStatus(`Running "${setting.name}"…`);
        const { runs, memoryMB } = await measure(file, tier, setting);
        const [cold, ...warm] = runs;
        const mask = await maskPixels(warm[warm.length - 1].mask);
        const warmTimings = Object.fromEntries(Object.keys(warm[0].timings).map((key) => [key, median(warm.map((r) => r.timings[key] ?? 0))]));
        results.push({
          setting: setting.name,
          device: cold.device,
          model: NAMES[cold.tier],
          cold: { total: cold.total, ...cold.timings },
          warmMedian: { total: median(warm.map((r) => r.total)), ...warmTimings },
          memoryMB,
          againstFirst: reference ? compareMasks(mask.grey, reference.grey, mask.width, mask.height) : "reference"
        });
        reference ??= mask;
        setImages((list) => [...list, URL.createObjectURL(warm[warm.length - 1].mask)]);
        if (setting === settings[1]) results.push({ stage: "after inference", ...(await afterInference(file, warm[0].mask)) });
      }
      setReport(JSON.stringify({
        browser: navigator.userAgent, cores: navigator.hardwareConcurrency, isolated: self.crossOriginIsolated,
        photo: `${file.size} bytes`, results,
        note: "Times in milliseconds. A cold run includes the download only if the model was not saved yet."
      }, null, 2));
      setStatus("Done.");
    } catch (cause) {
      setStatus(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main style={{ maxWidth: 720, margin: "0 auto", padding: 16 }}>
      <h1>Remuvo benchmark</h1>
      <p>Everything runs on this device. Keep this tab in front while it works.</p>
      <p>
        <label>Model{" "}
          <select value={tier} disabled={busy} onChange={(event) => setTier(Number(event.target.value) as Tier)}>
            {NAMES.map((name, i) => <option key={name} value={i}>{name}</option>)}
          </select>
        </label>
      </p>
      <input type="file" accept="image/*,.heic,.heif" disabled={busy} onChange={(event) => { const picked = event.target.files?.[0]; event.target.value = ""; if (picked) void run(picked); }} />
      <p role="status">{status}</p>
      <div style={{ display: "flex", gap: 8 }}>
        {images.map((url, i) => <img key={url} src={url} alt={`Mask ${i + 1}`} style={{ width: "50%" }} />)}
      </div>
      {report && (
        <>
          <button type="button" onClick={() => void navigator.clipboard.writeText(report)}>Copy report</button>
          <pre style={{ overflow: "auto", fontSize: 12 }}>{report}</pre>
        </>
      )}
    </main>
  );
}

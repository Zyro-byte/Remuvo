import { AutoModel, AutoProcessor, RawImage, env, pipeline } from "@huggingface/transformers";
import { timed, type Timings } from "./timing";
import { EXTRA_MODEL, HIGH_MODEL, dropUnpinned, isModelFile } from "./models";

env.allowLocalModels = false;
env.useBrowserCache = true;
env.useWasmCache = true;

// Tiers, best first. A device moves down only when the one above fails on it.
// 0: BiRefNet Lite 1024 (GPU only)  1: BiRefNet Lite 512  2: ormbg (smallest)
export type Tier = 0 | 1 | 2;
const MODELS = [
  HIGH_MODEL,
  // Third-party MIT export, pinned so it cannot change under us.
  { id: "studioludens/birefnet-lite-512", revision: "4a3c40c36c94093cc1e724d9ea428b8fa4b57dc7" },
  // Pinned so a later upload to the model page cannot change what people get.
  { id: "onnx-community/ormbg-ONNX", revision: "034e2d884afbab897e10e78fc5bb566b29533fd6" }
] as const;
const MAX_INPUT_SIDE = 1536;
// Optional full BiRefNet for computers with a capable GPU (MIT, about 520 MB).

type Device = "webgpu" | "wasm";
type Runtime = { tier: Tier; device: Device; model: any; processor: any };
type WorkerInput = { threads?: number } & (
  | { preload?: false; file: File; tier: Tier; max: boolean; release?: boolean }
  // Loads a saved model before it is asked for. Silent: no messages, no downgrades.
  | { preload: true; tier: Tier; warmup?: boolean }
);
type WorkerOutput =
  | { type: "status"; message: string; progress?: number }
  | { type: "trying"; tier: Tier }
  | { type: "trying-max" }
  | { type: "max-failed"; network: boolean }
  | { type: "done"; mask: Blob; width: number; height: number; device: Device; tier: Tier; max: boolean; remember: boolean; cold: boolean; timings: Timings }
  | { type: "error"; message: string };

let runtime: Runtime | null = null;
// Set when the medium model fails on the GPU, so it gets one more try on the CPU.
let gpuBroken = false;

// True while preloading, so the page is not told about a run that has not started.
let quiet = false;
// When the last file of a loading model arrived: splits download (or cache read) from start-up.
let filesReady = 0;

function report(message: string, progress?: number) {
  if (quiet) return;
  self.postMessage({ type: "status", message, progress } satisfies WorkerOutput);
}

// Progress events also fire when files come from the cache, which is not a download.
let saved = false;

async function isSaved(id: string) {
  try {
    const keys = await (await caches.open("transformers-cache")).keys();
    return keys.some(({ url }) => isModelFile(url, id));
  } catch {
    return false;
  }
}

function progress_callback(event: { status?: string; progress?: number }) {
  // Only the aggregate event drives the bar; per-file events would make it jump backwards.
  if (event.status === "progress_total" && typeof event.progress === "number") {
    if (event.progress >= 100 && !filesReady) filesReady = performance.now();
    report(saved ? "Loading the saved AI model…" : "Downloading AI models…", event.progress);
  }
}

// The fp16 graphs need shader-f16 to run on the GPU.
async function canUseWebGpu(): Promise<boolean> {
  try {
    const gpu = (self.navigator as unknown as {
      gpu?: { requestAdapter(): Promise<{ features: { has(name: string): boolean } } | null> };
    }).gpu;
    const adapter = await gpu?.requestAdapter();
    return Boolean(adapter?.features.has("shader-f16"));
  } catch {
    return false;
  }
}

async function load(tier: Tier): Promise<Runtime> {
  const { id, revision } = MODELS[tier];
  saved = await isSaved(id);
  const gpu = tier < 2 && !gpuBroken && (await canUseWebGpu());
  if (tier === 0 && !gpu) throw new Error("This model needs a GPU.");
  if (tier === 0) await dropUnpinned(id);
  const device: Device = gpu ? "webgpu" : "wasm";
  // Trade a little speed for a lower memory peak on the CPU.
  const session_options = device === "wasm" ? { enableCpuMemArena: false, enableMemPattern: false } : undefined;
  if (!quiet) self.postMessage({ type: "trying", tier } satisfies WorkerOutput);

  if (tier === 2) {
    const model = await (pipeline as any)("background-removal", id, { revision, device, dtype: "q8", session_options, progress_callback });
    return { tier, device, model, processor: null };
  }
  const [model, processor] = await Promise.all([
    AutoModel.from_pretrained(id, {
      revision,
      device,
      // "fp32" adds no filename suffix, so tier 0 loads model_fp16.onnx; "fp16" would ask for model_fp16_fp16.onnx.
      dtype: tier === 0 ? "fp32" : "fp16",
      ...(tier === 0 ? { model_file_name: "model_fp16" } : {}),
      session_options,
      progress_callback
    } as any),
    AutoProcessor.from_pretrained(id, { revision, progress_callback } as any)
  ]);
  return { tier, device, model, processor };
}

async function loadMax(): Promise<Runtime> {
  if (!(await canUseWebGpu())) throw new Error("This model needs a GPU.");
  const { id, revision } = EXTRA_MODEL;
  saved = await isSaved(id);
  await dropUnpinned(id);
  const [model, processor] = await Promise.all([
    AutoModel.from_pretrained(id, { revision, device: "webgpu", dtype: "fp32", model_file_name: "model_fp16", progress_callback } as any),
    AutoProcessor.from_pretrained(id, { revision, progress_callback } as any)
  ]);
  // Same inputs and outputs as tier 0.
  return { tier: 0, device: "webgpu", model, processor };
}

async function predictMask({ tier, model, processor }: Runtime, image: RawImage, timings: Timings): Promise<Blob> {
  if (tier === 2) {
    // The pipeline does its own preprocessing, so it is counted as inference.
    const result: any = await timed(timings, "inference", () => model(image));
    const cutout = Array.isArray(result) ? result[0] : result;
    const alpha = new Uint8ClampedArray(cutout.width * cutout.height);
    for (let i = 0; i < alpha.length; i++) alpha[i] = cutout.data[i * cutout.channels + cutout.channels - 1];
    return (await timed(timings, "maskEncode", () => new RawImage(alpha, cutout.width, cutout.height, 1).toBlob())) as Blob;
  }
  const { pixel_values } = await timed<any>(timings, "preprocess", () => processor(image));
  let output: any;
  try {
    const result: any = await timed(timings, "inference", () => model({ input_image: pixel_values }));
    // The two exports name their output differently.
    output = result.output_image ?? result.logits;
    // Kept at model resolution: the page scales it once while compositing.
    const mask = RawImage.fromTensor(output[0].sigmoid().mul(255).to("uint8"));
    return (await timed(timings, "maskEncode", () => mask.toBlob())) as Blob;
  } finally {
    pixel_values.dispose?.();
    output?.dispose?.();
  }
}

// Both model sizes are at most 1024px, so a full-size copy only wastes memory.
async function readImage(file: File, timings: Timings) {
  const bitmap = await timed(timings, "decode", () => createImageBitmap(file));
  const start = performance.now();
  const { width, height } = bitmap;
  const scale = Math.min(1, MAX_INPUT_SIDE / Math.max(width, height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  const context = canvas.getContext("2d");
  if (!context) {
    bitmap.close();
    throw new Error("Your browser could not create an image canvas.");
  }
  try {
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  } finally {
    bitmap.close();
  }
  // Read straight from the canvas: no PNG round trip.
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  const image = new RawImage(pixels.data, canvas.width, canvas.height, 4);
  timings.resize = Math.round(performance.now() - start);
  return { image, width, height };
}

// A failed download: browser wording first, then the model library's for server errors.
const DOWNLOAD_ERROR = /failed to fetch|load failed|networkerror|network error|error occurred while trying to load|error \(\d{3}\) occurred/i;
// A missing or locked file says nothing about the device, though a smaller model may work.
const FILE_ERROR = /could not locate file|unauthorized|forbidden/i;
// Kept between photos, so the model is not loaded again each time.
let maxRuntime: Runtime | null = null;

// Times a model load, split where the last file arrived.
async function loadTimed(timings: Timings, loader: () => Promise<Runtime>) {
  filesReady = 0;
  const start = performance.now();
  const loaded = await loader();
  const end = performance.now();
  const split = filesReady || start;
  timings.modelFiles = Math.round(split - start);
  timings.modelStart = Math.round(end - split);
  return loaded;
}

// Filled by a preload and reported with the first run that uses that model.
let preloaded: Timings | null = null;

// A GPU compiles its shaders on the first run. Doing that run on a blank picture
// during the preload keeps the cost out of the first photo. It leaves no state in the model.
async function warmUp({ device, processor, model }: Runtime) {
  if (device !== "webgpu" || !processor) return;
  const { pixel_values } = await processor(new RawImage(new Uint8ClampedArray(64 * 64 * 4), 64, 64, 4));
  try {
    const result: any = await model({ input_image: pixel_values });
    for (const tensor of Object.values<any>(result)) tensor.dispose?.();
  } finally {
    pixel_values.dispose?.();
  }
}

async function preload(tier: Tier, warmup: boolean) {
  if (maxRuntime || runtime?.tier === tier) return;
  quiet = true;
  try {
    await runtime?.model.dispose?.().catch(() => {});
    runtime = null;
    const timings: Timings = {};
    runtime = await loadTimed(timings, () => load(tier));
    preloaded = timings;
    if (warmup) await timed(timings, "warmUp", () => warmUp(runtime!));
  } catch (error) {
    // The real run loads again and handles the failure.
    console.warn("Preload failed.", error);
  } finally {
    quiet = false;
  }
}

async function run({ file, max, release, tier: wanted }: Extract<WorkerInput, { preload?: false }>) {
  const timings: Timings = {};
  let cold = false;
  // After the result is sent, an unloaded model gives its memory back to the page.
  const unload = async () => {
    if (!release) return;
    await runtime?.model.dispose?.().catch(() => {});
    runtime = null;
    await maxRuntime?.model.dispose?.().catch(() => {});
    maxRuntime = null;
  };
  try {
    report("Preparing your image…");
    const { image, width, height } = await readImage(file, timings);
    if (max) {
      try {
        self.postMessage({ type: "trying-max" } satisfies WorkerOutput);
        if (!maxRuntime) {
          await runtime?.model.dispose?.().catch(() => {});
          runtime = null;
          report("Loading the max quality model…");
          cold = true;
          maxRuntime = await loadTimed(timings, loadMax);
        }
        report("Removing the background…");
        const mask = await predictMask(maxRuntime, image, timings);
        self.postMessage({ type: "done", mask, width, height, device: "webgpu", tier: 0, max: true, remember: false, cold, timings } satisfies WorkerOutput);
        await unload();
        return;
      } catch (error) {
        console.warn("The max quality model failed; using the standard one.", error);
        const network = DOWNLOAD_ERROR.test(String(error));
        await maxRuntime?.model.dispose?.().catch(() => {});
        maxRuntime = null;
        self.postMessage({ type: "max-failed", network } satisfies WorkerOutput);
        report("Max quality didn't work. Using the standard model…");
      }
    } else if (maxRuntime) {
      await maxRuntime.model.dispose?.().catch(() => {});
      maxRuntime = null;
    }
    let remember = true;
    let tier = wanted;
    for (;;) {
      try {
        if (!runtime || runtime.tier !== tier) {
          // Only one model stays in memory.
          await runtime?.model.dispose?.().catch(() => {});
          runtime = null;
          report("Loading the AI model…");
          cold = true;
          runtime = await loadTimed(timings, () => load(tier));
          preloaded = null;
        } else {
          if (preloaded) Object.assign(timings, { preloadFiles: preloaded.modelFiles, preloadStart: preloaded.modelStart, warmUp: preloaded.warmUp ?? 0 });
          preloaded = null;
          // A reused model can still crash the page, so it is flagged too.
          self.postMessage({ type: "trying", tier: runtime.tier } satisfies WorkerOutput);
        }
        tier = runtime.tier;
        report("Removing the background…");
        const mask = await predictMask(runtime, image, timings);
        self.postMessage({ type: "done", mask, width, height, device: runtime.device, tier, max: false, remember, cold, timings } satisfies WorkerOutput);
        await unload();
        return;
      } catch (error) {
        // A bad connection says nothing about the device, so do not downgrade it for good.
        if (tier === 2 || DOWNLOAD_ERROR.test(String(error))) throw error;
        if (FILE_ERROR.test(String(error))) remember = false;
        console.warn(`Model tier ${tier} failed; trying a smaller one.`, error);
        await runtime?.model.dispose?.().catch(() => {});
        // Also covers a failure while loading, when no runtime exists yet.
        const retryOnCpu = tier === 1 && !gpuBroken && (await canUseWebGpu());
        runtime = null;
        if (retryOnCpu) {
          gpuBroken = true;
          report("GPU processing failed. Trying on the CPU…");
          continue;
        }
        tier = (tier + 1) as Tier;
        report("Switching to a smaller model…");
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const outOfMemory = /bad_alloc|out of memory|memory allocation|ERROR_CODE: 6/i.test(message);
    self.postMessage({
      type: "error",
      message: outOfMemory
        ? "This device ran out of memory. Close other tabs and apps, then try again."
        : DOWNLOAD_ERROR.test(message)
          ? "The AI model couldn't be downloaded. Check your connection and try again."
          : `Could not remove this background: ${message}`
    } satisfies WorkerOutput);
  }
}

// One job at a time, so a run that arrives during a preload waits for it instead of loading twice.
let queue: Promise<void> = Promise.resolve();
self.onmessage = (event: MessageEvent<WorkerInput>) => {
  const data = event.data;
  // Read by the engine when it starts, so it only counts before the first model loads.
  const wasm = (env as any).backends?.onnx?.wasm;
  if (wasm) wasm.numThreads = data.threads ?? 1;
  queue = queue.then(() => (data.preload ? preload(data.tier, data.warmup ?? true) : run(data))).catch((error) => console.error(error));
};

export {};

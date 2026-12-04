/// <reference lib="webworker" />

import { AutoModel, AutoProcessor, RawImage, env, pipeline } from "@huggingface/transformers";

const WEBGPU_MODEL_ID = "wonfy/BiRefNet_lite-ONNX-webgpu";
const LIGHT_MODEL_ID = "onnx-community/ormbg-ONNX";
const MAX_INPUT_SIDE = 1536;

type Device = "webgpu" | "wasm";
type Runtime = { model: any; processor: any; device: Device };
type WorkerInput = { file: File; light: boolean; brighten: boolean };
type WorkerOutput =
  | { type: "status"; message: string; progress?: number }
  | { type: "done"; mask: Blob; width: number; height: number; device: Device; gpuFailed: boolean }
  | { type: "error"; message: string };

let runtimePromise: Promise<Runtime> | null = null;

env.useBrowserCache = true;
env.useWasmCache = true;

function report(message: string, progress?: number) {
  self.postMessage({ type: "status", message, progress } satisfies WorkerOutput);
}

function progressMessage(event: { status?: string; file?: string; progress?: number }) {
  const name = event.file?.split("/").pop();
  // Only the aggregate event drives the bar; per-file events would make it jump backwards.
  if (event.status === "progress_total" && typeof event.progress === "number") {
    report("Downloading BiRefNet Lite…", event.progress);
  } else if (event.status === "initiate") {
    report(name ? `Preparing ${name}…` : "Preparing AI model…");
  }
}

async function loadWebGpuRuntime(): Promise<Runtime> {
  report("Preparing WebGPU model…");
  const [model, processor] = await Promise.all([
    AutoModel.from_pretrained(WEBGPU_MODEL_ID, {
      device: "webgpu",
      dtype: "fp32",
      model_file_name: "model_fp16",
      progress_callback: progressMessage
    } as never),
    AutoProcessor.from_pretrained(WEBGPU_MODEL_ID)
  ]);
  return { model, processor, device: "webgpu" };
}

// Small model for phones and devices without a usable GPU. BiRefNet on CPU needs
// far more memory than a browser tab is allowed, which reloads the page.
async function loadLightRuntime(): Promise<Runtime> {
  // Remove the larger file that an earlier version offered.
  await forgetCached(LIGHT_MODEL_ID, "model_fp16");
  report("Preparing the light model…");
  const segment = await (pipeline as any)("background-removal", LIGHT_MODEL_ID, {
    device: "wasm",
    dtype: "q8",
    // Trade a little speed for a lower memory peak.
    session_options: { enableCpuMemArena: false, enableMemPattern: false },
    progress_callback: progressMessage
  });
  return { model: segment, processor: null, device: "wasm" };
}

// The WebGPU graph is fp16, so the adapter must support shader-f16.
// Checking first avoids downloading a model that cannot run on this device.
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

let webGpuDisabled = false;

function getRuntime(light: boolean): Promise<Runtime> {
  if (!runtimePromise) {
    runtimePromise = (async () => {
      if (!light && !webGpuDisabled && (await canUseWebGpu())) {
        try {
          return await loadWebGpuRuntime();
        } catch (error) {
          console.warn("WebGPU model failed to load; trying WASM.", error);
          webGpuDisabled = true;
          await forgetCached(WEBGPU_MODEL_ID);
          report("WebGPU unavailable on this device. Switching to the light model…");
        }
      }
      return loadLightRuntime();
    })().catch((error) => {
      runtimePromise = null;
      throw error;
    });
  }
  return runtimePromise;
}

// Both models work at about 1024px, so a full-size copy only wastes memory.
async function readImage(file: File, brighten: boolean) {
  const bitmap = await createImageBitmap(file);
  const { width, height } = bitmap;
  const scale = Math.min(1, MAX_INPUT_SIDE / Math.max(width, height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  const context = canvas.getContext("2d")!;
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  if (brighten) {
    // Lift shadows so dark clothing stands out from a dark background. AI input only.
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const table = Array.from({ length: 256 }, (_, v) => Math.round(255 * (v / 255) ** 0.6));
    for (let i = 0; i < pixels.data.length; i += 4) {
      for (let c = 0; c < 3; c++) pixels.data[i + c] = table[pixels.data[i + c]];
    }
    context.putImageData(pixels, 0, 0);
  }
  const image = await RawImage.fromBlob(await canvas.convertToBlob());
  return { image, width, height };
}

// Keep one model on the device: drop files that are no longer used.
async function forgetCached(...parts: string[]) {
  try {
    const cache = await caches.open("transformers-cache");
    for (const request of await cache.keys()) {
      if (parts.every((part) => request.url.includes(part))) await cache.delete(request);
    }
  } catch {}
}

async function predictMask(runtime: Runtime, image: RawImage): Promise<Blob> {
  if (runtime.device === "wasm") {
    const result = await runtime.model(image);
    const cutout = Array.isArray(result) ? result[0] : result;
    const alpha = new Uint8ClampedArray(cutout.width * cutout.height);
    for (let i = 0; i < alpha.length; i++) alpha[i] = cutout.data[i * cutout.channels + cutout.channels - 1];
    return (await new RawImage(alpha, cutout.width, cutout.height, 1).toBlob()) as Blob;
  }
  const { pixel_values } = await runtime.processor(image);
  let output: any;
  try {
    ({ output_image: output } = await runtime.model({ input_image: pixel_values }));
    // Kept at model resolution: the page scales it once while compositing.
    const mask = RawImage.fromTensor(output[0].sigmoid().mul(255).to("uint8"));
    return (await mask.toBlob()) as Blob;
  } finally {
    pixel_values.dispose?.();
    output?.dispose?.();
  }
}

self.onmessage = async (event: MessageEvent<WorkerInput>) => {
  const { file, light, brighten } = event.data;
  try {
    report("Loading the AI model…");
    let runtime = await getRuntime(light);
    report("Preparing your image…");
    const { image, width, height } = await readImage(file, brighten);
    report("Removing the background…");
    let mask: Blob;
    try {
      mask = await predictMask(runtime, image);
    } catch (error) {
      if (runtime.device !== "webgpu") throw error;
      // WebGPU can load successfully and still fail while running (e.g. out of GPU memory).
      console.warn("WebGPU inference failed; trying WASM.", error);
      webGpuDisabled = true;
      runtimePromise = null;
      await runtime.model.dispose?.().catch(() => {});
      await forgetCached(WEBGPU_MODEL_ID);
      report("GPU processing failed. Switching to the light model…");
      runtime = await getRuntime(true);
      report("Removing the background on CPU…");
      mask = await predictMask(runtime, image);
    }
    self.postMessage({
      type: "done",
      mask,
      width,
      height,
      device: runtime.device,
      gpuFailed: webGpuDisabled
    } satisfies WorkerOutput);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const outOfMemory = /bad_alloc|out of memory|memory allocation|ERROR_CODE: 6/i.test(message);
    self.postMessage({
      type: "error",
      message: outOfMemory
        ? "This device ran out of memory. Close other tabs and apps, then try again."
        : `Could not remove this background: ${message}`
    } satisfies WorkerOutput);
  }
};

export {};

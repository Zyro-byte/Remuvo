/// <reference lib="webworker" />

import { AutoModel, AutoProcessor, RawImage, env } from "@huggingface/transformers";

const WEBGPU_MODEL_ID = "wonfy/BiRefNet_lite-ONNX-webgpu";
const WASM_MODEL_ID = "onnx-community/BiRefNet_lite-ONNX";

type Device = "webgpu" | "wasm";
type Runtime = { model: any; processor: any; device: Device };
type WorkerInput = { file: File };
type WorkerOutput =
  | { type: "status"; message: string; progress?: number }
  | { type: "done"; mask: Blob; width: number; height: number; device: Device }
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

async function loadWasmRuntime(): Promise<Runtime> {
  report("Loading CPU fallback model… this first download is larger.");
  const [model, processor] = await Promise.all([
    AutoModel.from_pretrained(WASM_MODEL_ID, {
      device: "wasm",
      dtype: "fp32",
      progress_callback: progressMessage
    } as never),
    AutoProcessor.from_pretrained(WASM_MODEL_ID)
  ]);
  return { model, processor, device: "wasm" };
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

function getRuntime(): Promise<Runtime> {
  if (!runtimePromise) {
    runtimePromise = (async () => {
      if (!webGpuDisabled && (await canUseWebGpu())) {
        try {
          return await loadWebGpuRuntime();
        } catch (error) {
          console.warn("WebGPU model failed to load; trying WASM.", error);
          webGpuDisabled = true;
          report("WebGPU unavailable on this device. Switching to CPU mode…");
        }
      }
      return loadWasmRuntime();
    })().catch((error) => {
      runtimePromise = null;
      throw error;
    });
  }
  return runtimePromise;
}

async function predictMask(runtime: Runtime, image: RawImage): Promise<Blob> {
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
  const { file } = event.data;
  try {
    report("Loading BiRefNet Lite…");
    let runtime = await getRuntime();
    report("Preparing your image…");
    const image = await RawImage.fromBlob(file);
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
      report("GPU processing failed. Switching to CPU mode…");
      runtime = await getRuntime();
      report("Removing the background on CPU…");
      mask = await predictMask(runtime, image);
    }
    self.postMessage({
      type: "done",
      mask,
      width: image.width,
      height: image.height,
      device: runtime.device
    } satisfies WorkerOutput);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    self.postMessage({ type: "error", message: `Could not remove this background: ${message}` } satisfies WorkerOutput);
  }
};

export {};

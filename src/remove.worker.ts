/// <reference lib="webworker" />

import { AutoModel, AutoProcessor, RawImage, env } from "@huggingface/transformers";

const WEBGPU_MODEL_ID = "wonfy/BiRefNet_lite-ONNX-webgpu";
const WASM_MODEL_ID = "onnx-community/BiRefNet_lite-ONNX";

type Device = "webgpu" | "wasm";
type Runtime = {
  model: Awaited<ReturnType<typeof AutoModel.from_pretrained>>;
  processor: Awaited<ReturnType<typeof AutoProcessor.from_pretrained>>;
  device: Device;
};
type WorkerInput = { file: File };
type WorkerOutput =
  | { type: "status"; message: string; progress?: number }
  | { type: "done"; mask: Blob; width: number; height: number; device: Device }
  | { type: "error"; message: string };

let runtimePromise: Promise<Runtime> | null = null;

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.numThreads = Math.max(1, Math.min(4, (self.navigator.hardwareConcurrency || 2) - 1));

function report(message: string, progress?: number) {
  self.postMessage({ type: "status", message, progress } satisfies WorkerOutput);
}

function progressMessage(event: { status?: string; file?: string; progress?: number }) {
  const name = event.file?.split("/").pop();
  if (event.status === "progress" && typeof event.progress === "number") {
    report(name ? `Downloading ${name}…` : "Downloading AI model…", event.progress);
  } else if (event.status === "done") {
    report(name ? `Loaded ${name}` : "Model file loaded", 100);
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

async function getRuntime(): Promise<Runtime> {
  if (!runtimePromise) {
    runtimePromise = (async () => {
      const hasWebGpu = "gpu" in self.navigator && Boolean((self.navigator as Navigator & { gpu?: unknown }).gpu);
      if (hasWebGpu) {
        try {
          return await loadWebGpuRuntime();
        } catch (error) {
          console.warn("WebGPU model failed; trying WASM.", error);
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

self.onmessage = async (event: MessageEvent<WorkerInput>) => {
  const { file } = event.data;
  try {
    report("Loading BiRefNet Lite…");
    const runtime = await getRuntime();
    const imageUrl = URL.createObjectURL(file);
    try {
      report("Preparing your image…");
      const image = await RawImage.fromURL(imageUrl);
      report("Removing the background…");
      const { pixel_values } = await runtime.processor(image);
      const { output_image } = await runtime.model({ input_image: pixel_values });
      report("Refining the full-resolution mask…");
      const mask = await RawImage.fromTensor(output_image[0].sigmoid().mul(255).to("uint8")).resize(image.width, image.height);
      const maskBlob = await mask.toBlob();
      self.postMessage({
        type: "done",
        mask: maskBlob,
        width: image.width,
        height: image.height,
        device: runtime.device
      } satisfies WorkerOutput);
    } finally {
      URL.revokeObjectURL(imageUrl);
    }
  } catch (error) {
    runtimePromise = null;
    const message = error instanceof Error ? error.message : "Unknown inference error.";
    self.postMessage({ type: "error", message: `Could not remove this background: ${message}` } satisfies WorkerOutput);
  }
};

export {};
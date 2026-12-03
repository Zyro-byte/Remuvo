/// <reference lib="webworker" />
import { AutoModel, AutoProcessor, RawImage, env } from "@huggingface/transformers";

const MODEL_ID = "onnx-community/BiRefNet_lite-ONNX";
let runtime: Promise<{ model: any; processor: any; device: "webgpu" | "wasm" }> | null = null;

env.allowLocalModels = false;
env.useBrowserCache = true;
env.backends.onnx.wasm.numThreads = 1;

async function loadRuntime() {
  if (!runtime) {
    runtime = (async () => {
      const processor = await AutoProcessor.from_pretrained(MODEL_ID);
      if ("gpu" in navigator) {
        try {
          const model = await AutoModel.from_pretrained(MODEL_ID, {
            device: "webgpu",
            dtype: "fp32"
          });
          return { model, processor, device: "webgpu" as const };
        } catch (error) {
          console.warn("WebGPU unavailable; falling back to WASM.", error);
        }
      }
      const model = await AutoModel.from_pretrained(MODEL_ID, {
        device: "wasm",
        dtype: "fp32"
      });
      return { model, processor, device: "wasm" as const };
    })();
  }
  return runtime;
}

self.onmessage = async (event: MessageEvent<{ file: File }>) => {
  const { file } = event.data;
  try {
    self.postMessage({ type: "status", message: "Loading AI model…" });
    const { model, processor, device } = await loadRuntime();
    self.postMessage({ type: "status", message: device === "webgpu" ? "Preparing GPU…" : "Preparing CPU fallback…" });

    const imageUrl = URL.createObjectURL(file);
    try {
      const image = await RawImage.fromURL(imageUrl);
      self.postMessage({ type: "status", message: "Removing background…" });
      const { pixel_values } = await processor(image);
      const { output_image } = await model({ input_image: pixel_values });
      const mask = await RawImage.fromTensor(
        output_image[0].sigmoid().mul(255).to("uint8")
      ).resize(image.width, image.height);
      const maskBlob = await mask.toBlob();
      self.postMessage({
        type: "done",
        mask: maskBlob,
        width: image.width,
        height: image.height,
        device
      });
    } finally {
      URL.revokeObjectURL(imageUrl);
    }
  } catch (error) {
    runtime = null;
    self.postMessage({
      type: "error",
      message: error instanceof Error ? error.message : "Something went wrong while processing this image."
    });
  }
};
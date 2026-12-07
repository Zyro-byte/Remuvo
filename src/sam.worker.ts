import { AutoProcessor, RawImage, SamModel, env } from "@huggingface/transformers";

env.allowLocalModels = false;
env.useBrowserCache = true;
// Isolation would otherwise switch on several threads here; this model is left as it was.
if ((env as any).backends?.onnx?.wasm) (env as any).backends.onnx.wasm.numThreads = 1;
env.useWasmCache = true;

// Small Segment Anything model (Apache-2.0): given a tap, it outlines the object under it.
const MODEL = "Xenova/slimsam-77-uniform";
const REVISION = "5850ab45f587c112167512ffef949107115e26a0";
// The photo is reduced to this size first, which also keeps memory low.
const SIDE = 1024;

type Input = { type: "load"; photo: File } | { type: "pick"; x: number; y: number };
type Output =
  | { type: "progress"; progress: number }
  | { type: "ready" }
  | { type: "mask"; mask: Blob | null; box: [number, number, number, number] | null }
  | { type: "error"; message: string };
const post = (message: Output) => self.postMessage(message);

let model: any = null;
let processor: any = null;
let embeddings: any = null;
let image: RawImage | null = null;

self.onmessage = async (event: MessageEvent<Input>) => {
  const message = event.data;
  try {
    if (message.type === "load") {
      const progress_callback = (item: { status?: string; progress?: number }) => {
        if (item.status === "progress_total" && typeof item.progress === "number") post({ type: "progress", progress: item.progress });
      };
      [model, processor] = await Promise.all([
        (SamModel as any).from_pretrained(MODEL, {
          revision: REVISION,
          device: "wasm",
          dtype: "q8",
          session_options: { enableCpuMemArena: false, enableMemPattern: false },
          progress_callback
        }),
        AutoProcessor.from_pretrained(MODEL, { revision: REVISION, progress_callback } as any)
      ]);
      const bitmap = await createImageBitmap(message.photo);
      const scale = Math.min(1, SIDE / Math.max(bitmap.width, bitmap.height));
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close();
      image = await RawImage.fromBlob(await canvas.convertToBlob());
      // The slow part runs once per photo; each tap afterwards is quick.
      embeddings = await model.get_image_embeddings(await processor(image));
      post({ type: "ready" });
      return;
    }

    if (!model || !image) throw new Error("The selection model is not ready.");
    const { width, height } = image;
    const inputs = await processor(image, { input_points: [[[message.x * width, message.y * height]]] });
    const outputs = await model({ ...embeddings, ...inputs });
    const masks = await processor.post_process_masks(outputs.pred_masks, inputs.original_sizes, inputs.reshaped_input_sizes);
    // Three candidate outlines come back; keep the one the model trusts most.
    const scores = Array.from(outputs.iou_scores.data as ArrayLike<number>);
    const best = scores.indexOf(Math.max(...scores));
    const tensor = masks[0];
    const [, , h, w] = tensor.dims as number[];
    const data = tensor.data as ArrayLike<number>;
    const rgba = new Uint8ClampedArray(w * h * 4);
    let left = w, top = h, right = -1, bottom = -1, count = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (!data[best * w * h + y * w + x]) continue;
        rgba[(y * w + x) * 4 + 3] = 255;
        count++;
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
    // Nothing found, or nearly everything: a tap should pick one object.
    if (count === 0 || count > w * h * 0.9) return post({ type: "mask", mask: null, box: null });
    const canvas = new OffscreenCanvas(w, h);
    canvas.getContext("2d")!.putImageData(new ImageData(rgba, w, h), 0, 0);
    post({ type: "mask", mask: await canvas.convertToBlob(), box: [left / w, top / h, (right + 1) / w, (bottom + 1) / h] });
  } catch (error) {
    post({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }
};

export {};

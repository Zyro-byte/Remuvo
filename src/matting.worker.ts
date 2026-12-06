import { AutoProcessor, RawImage, VitMatteForImageMatting, env } from "@huggingface/transformers";
import { MATTING_MODEL } from "./matting";
import { adjustAlpha } from "./cutout";
import { solidAlpha } from "./refine";

env.allowLocalModels = false;
env.useBrowserCache = true;
env.useWasmCache = true;

// The matte is computed at up to this size, in tiles, to keep memory use low.
const SIDE = 1024;
const CORE = 448;
const MARGIN = 32;
// Below this share of soft pixels around the outline, the mask is already crisp. A guess, not measured.
const CRISP_SHARE = 0.04;

type Output =
  | { type: "progress"; progress: number }
  | { type: "skipped" }
  | { type: "done"; mask: Blob }
  | { type: "error"; message: string };

const post = (message: Output) => self.postMessage(message);

/** 255 where the whole neighbourhood is subject, 0 where it is all background, 128 on the outline. */
function makeTrimap(subject: Uint8Array, width: number, height: number, r: number) {
  const stride = width + 1;
  const sums = new Uint32Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += subject[y * width + x];
      sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1] + row;
    }
  }
  const trimap = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y++) {
    const top = Math.max(0, y - r), bottom = Math.min(height, y + r + 1);
    for (let x = 0; x < width; x++) {
      const left = Math.max(0, x - r), right = Math.min(width, x + r + 1);
      const total = sums[bottom * stride + right] - sums[top * stride + right] - sums[bottom * stride + left] + sums[top * stride + left];
      trimap[y * width + x] = total === 0 ? 0 : total === (bottom - top) * (right - left) ? 255 : 128;
    }
  }
  return trimap;
}

self.onmessage = async (event: MessageEvent<{ file: File; mask: Blob; strength: number }>) => {
  try {
    const photo = await createImageBitmap(event.data.file);
    const scale = Math.min(1, SIDE / Math.max(photo.width, photo.height));
    const width = Math.max(1, Math.round(photo.width * scale));
    const height = Math.max(1, Math.round(photo.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Your browser could not create an image canvas.");
    context.drawImage(photo, 0, 0, width, height);
    photo.close();
    const rgba = context.getImageData(0, 0, width, height).data;

    const first = await createImageBitmap(event.data.mask);
    context.drawImage(first, 0, 0, width, height);
    first.close();
    const firstPixels = context.getImageData(0, 0, width, height).data;
    const subject = new Uint8Array(width * height);
    for (let i = 0; i < subject.length; i++) // The same rule as the first result, so nothing it shows is dropped here.
      subject[i] = solidAlpha(adjustAlpha(firstPixels[i * 4], event.data.strength)) >= 128 ? 1 : 0;
    const trimap = makeTrimap(subject, width, height, Math.max(4, Math.round(Math.max(width, height) / 100)));

    // Edges that are already crisp gain little, so skip the second model entirely.
    let soft = 0, band = 0;
    for (let i = 0; i < trimap.length; i++) {
      if (trimap[i] !== 128) continue;
      band++;
      const value = firstPixels[i * 4];
      if (value > 25 && value < 230) soft++;
    }
    if (band === 0 || soft / band < CRISP_SHARE) {
      post({ type: "skipped" });
      return;
    }

    // Only tiles that touch the outline need the model.
    const tiles: [number, number][] = [];
    for (let y = 0; y < height; y += CORE) {
      for (let x = 0; x < width; x += CORE) {
        let uncertain = false;
        for (let v = y; v < Math.min(height, y + CORE) && !uncertain; v++) {
          for (let u = x; u < Math.min(width, x + CORE); u++) {
            if (trimap[v * width + u] === 128) { uncertain = true; break; }
          }
        }
        if (uncertain) tiles.push([x, y]);
      }
    }

    const [model, processor] = await Promise.all([
      VitMatteForImageMatting.from_pretrained(MATTING_MODEL, {
        device: "wasm",
        dtype: "q8",
        session_options: { enableCpuMemArena: false, enableMemPattern: false }
      } as any),
      AutoProcessor.from_pretrained(MATTING_MODEL)
    ]);

    // Outside the outline band the trimap is already the answer.
    const alpha = trimap.slice();
    let done = 0;
    post({ type: "progress", progress: 5 });
    for (const [x, y] of tiles) {
      const left = Math.max(0, x - MARGIN), top = Math.max(0, y - MARGIN);
      const w = Math.min(width, x + CORE + MARGIN) - left;
      const h = Math.min(height, y + CORE + MARGIN) - top;
      const rgb = new Uint8ClampedArray(w * h * 3);
      const part = new Uint8ClampedArray(w * h);
      for (let v = 0; v < h; v++) {
        for (let u = 0; u < w; u++) {
          const from = (top + v) * width + left + u, to = v * w + u;
          rgb.set(rgba.subarray(from * 4, from * 4 + 3), to * 3);
          part[to] = trimap[from];
        }
      }
      const inputs = await (processor as any)(new RawImage(rgb, w, h, 3), new RawImage(part, w, h, 1));
      const { alphas } = await (model as any)(inputs);
      // The model pads its input on the right and bottom, so read by its own row width.
      const rowWidth = alphas.dims[alphas.dims.length - 1];
      for (let v = y; v < Math.min(height, y + CORE); v++) {
        for (let u = x; u < Math.min(width, x + CORE); u++) {
          const i = v * width + u;
          if (trimap[i] === 128) alpha[i] = alphas.data[(v - top) * rowWidth + (u - left)] * 255;
        }
      }
      inputs.pixel_values?.dispose?.();
      alphas.dispose?.();
      post({ type: "progress", progress: 5 + (++done / tiles.length) * 95 });
    }

    const result = context.createImageData(width, height);
    for (let i = 0; i < alpha.length; i++) result.data.set([alpha[i], alpha[i], alpha[i], 255], i * 4);
    context.putImageData(result, 0, 0);
    post({ type: "done", mask: await canvas.convertToBlob() });
  } catch (error) {
    post({ type: "error", message: error instanceof Error ? error.message : String(error) });
  }
};

export {};

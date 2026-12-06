// Hidden test (open the site with ?model=mobile): an 80 MB BiRefNet lite made for phones.
// It is a single ONNX file with no config, so it runs on onnxruntime-web directly.
const FILE_URL = "https://huggingface.co/sohak-gg/clearcut-birefnet-lite-mobile/resolve/main/birefnet_lite_mobile.onnx";
const SHA256 = "e45685d797a4424d9aff5e194e13fe55c4b981332afd10bd0550027feda909fa";
const BYTES = 80_353_891;
const ORT_VERSION = "1.22.0";
const ORT_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
const CACHE = "remuvo-test-models";
const SIDE = 1024;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

let session: any = null;
let ort: any = null;

async function hash(buffer: ArrayBuffer) {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function download(onProgress: (percent: number) => void): Promise<ArrayBuffer> {
  const cache = await caches.open(CACHE);
  const saved = await cache.match(FILE_URL);
  if (saved) {
    const buffer = await saved.arrayBuffer();
    if ((await hash(buffer)) === SHA256) return buffer;
    await cache.delete(FILE_URL);
  }
  const response = await fetch(FILE_URL);
  if (!response.ok || !response.body) throw new Error(`Download failed (${response.status}).`);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress(Math.min(100, (loaded / BYTES) * 100));
  }
  const bytes = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  const buffer = bytes.buffer;
  if ((await hash(buffer)) !== SHA256) throw new Error("The downloaded test model did not match its checksum.");
  try { await cache.put(FILE_URL, new Response(buffer.slice(0))); } catch {}
  return buffer;
}

export async function mobileMask(image: any, onProgress: (percent: number) => void): Promise<Blob> {
  if (!session) {
    const buffer = await download(onProgress);
    ort = await import(/* @vite-ignore */ `${ORT_BASE}ort.wasm.min.mjs`);
    ort.env.wasm.wasmPaths = ORT_BASE;
    session = await ort.InferenceSession.create(new Uint8Array(buffer), {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
      extra: { optimization: { disable_specified_optimizers: "ConstantFolding" } }
    });
  }
  // RawImage -> 1024 x 1024 float input, normalised like the other BiRefNet models.
  const source = new OffscreenCanvas(image.width, image.height);
  const sourceContext = source.getContext("2d")!;
  const channels = image.channels as number;
  const rgba = new Uint8ClampedArray(image.width * image.height * 4);
  for (let i = 0; i < image.width * image.height; i++) {
    for (let c = 0; c < 3; c++) rgba[i * 4 + c] = image.data[i * channels + Math.min(c, channels - 1)];
    rgba[i * 4 + 3] = 255;
  }
  sourceContext.putImageData(new ImageData(rgba, image.width, image.height), 0, 0);
  const small = new OffscreenCanvas(SIDE, SIDE);
  const smallContext = small.getContext("2d")!;
  smallContext.imageSmoothingQuality = "high";
  smallContext.drawImage(source, 0, 0, SIDE, SIDE);
  const pixels = smallContext.getImageData(0, 0, SIDE, SIDE).data;
  const input = new Float32Array(3 * SIDE * SIDE);
  for (let i = 0; i < SIDE * SIDE; i++) {
    for (let c = 0; c < 3; c++) input[c * SIDE * SIDE + i] = (pixels[i * 4 + c] / 255 - MEAN[c]) / STD[c];
  }
  const tensor = new ort.Tensor("float32", input, [1, 3, SIDE, SIDE]);
  const result = await session.run({ input_image: tensor });
  const output = result.output_image ?? result[session.outputNames[0]];
  const alpha = new Uint8ClampedArray(SIDE * SIDE * 4);
  for (let i = 0; i < SIDE * SIDE; i++) {
    const v = Math.max(0, Math.min(255, Math.round(output.data[i] * 255)));
    alpha[i * 4] = alpha[i * 4 + 1] = alpha[i * 4 + 2] = v;
    alpha[i * 4 + 3] = 255;
  }
  tensor.dispose?.();
  output.dispose?.();
  const out = new OffscreenCanvas(SIDE, SIDE);
  out.getContext("2d")!.putImageData(new ImageData(alpha, SIDE, SIDE), 0, 0);
  return out.convertToBlob();
}

export async function forgetMobileModel() {
  try { await session?.release?.(); } catch {}
  session = null;
}

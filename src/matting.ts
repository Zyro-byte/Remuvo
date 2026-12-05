// The second AI: ViTMatte decides the alpha inside a thin band around the outline.
export const MATTING_MODEL = "Xenova/vitmatte-small-composition-1k";
export const MATTING_BYTES = 27_500_000;
const FILES = ["config.json", "preprocessor_config.json", "onnx/model_quantized.onnx"];

/**
 * Saves the model files where Transformers.js looks for them, without loading
 * them into memory, so both models download in one go.
 */
export async function prefetchMattingModel(onBytes: (loaded: number) => void) {
  const cache = await caches.open("transformers-cache");
  let loaded = 0;
  for (const file of FILES) {
    const url = `https://huggingface.co/${MATTING_MODEL}/resolve/main/${file}`;
    if (await cache.match(url)) continue;
    const response = await fetch(url);
    if (!response.ok || !response.body) throw new Error(`Download failed (${response.status}).`);
    const counted = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        loaded += chunk.byteLength;
        onBytes(loaded);
        controller.enqueue(chunk);
      }
    }));
    await cache.put(url, new Response(counted, { headers: response.headers }));
  }
}

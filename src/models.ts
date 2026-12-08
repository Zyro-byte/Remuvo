// High and Extra high, fixed to one upstream commit so a later upload cannot change
// what people get. sha256 is that commit's onnx/model_fp16.onnx, as published by
// Hugging Face; `node tests/verify-models.mjs` downloads the files and checks it.
export const HIGH_MODEL = {
  id: "wonfy/BiRefNet_lite-ONNX-webgpu",
  revision: "c40eaa22fb1af9edcf75c7b79d25ed8a8e901140",
  sha256: "2290313b335cfdb867eefac47b46aa2b225793fc3deb4da8dbc86e71e9cff2d7"
} as const;

export const EXTRA_MODEL = {
  id: "wonfy/BiRefNet-ONNX-webgpu",
  revision: "041c6b25157431ac09634955246726ea2614fd0f",
  sha256: "f5a69905dd90e6592a8030d3f7d1701d3c8c6bb840515691b2f7aab2e3d4bfd6"
} as const;

const PINNED = [HIGH_MODEL, EXTRA_MODEL];

/** Whether a cached address is this model's file. For pinned models, only the pinned commit counts. */
export function isModelFile(url: string, id: string): boolean {
  const pinned = PINNED.find((model) => model.id === id);
  return url.endsWith(".onnx") && url.includes(pinned ? `${id}/resolve/${pinned.revision}/` : `${id}/`);
}

/** Removes copies saved under `main` before pinning: nothing reads them any more. */
export async function dropUnpinned(id: string): Promise<void> {
  try {
    const cache = await caches.open("transformers-cache");
    for (const request of await cache.keys()) {
      if (request.url.includes(`${id}/resolve/main/`)) await cache.delete(request);
    }
  } catch {}
}

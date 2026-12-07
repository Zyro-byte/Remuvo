import { exportImage } from "./cutout";

type Args = Parameters<typeof exportImage>;

/**
 * exportImage in a worker, falling back to the page if the worker can't do it.
 * Phones stay on the page: sending the pictures to a worker copies them, and
 * memory matters more there.
 */
export async function exportOffThread(phone: boolean, ...args: Args): Promise<Blob> {
  if (!phone && typeof Worker !== "undefined" && typeof OffscreenCanvas !== "undefined") {
    try {
      return await inWorker(args);
    } catch (cause) {
      console.warn("Export worker failed; exporting on the page.", cause);
    }
  }
  return exportImage(...args);
}

function inWorker([original, mask, options, strokes, kind, background]: Args) {
  const worker = new Worker(new URL("./export.worker.ts", import.meta.url), { type: "module" });
  return new Promise<Blob>((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<{ blob?: Blob; error?: string }>) =>
      event.data.blob ? resolve(event.data.blob) : reject(new Error(event.data.error));
    worker.onerror = (event) => { event.preventDefault(); reject(new Error("The export worker stopped.")); };
    // Structured clone: the page keeps its own bitmaps.
    worker.postMessage({ original, mask, options, strokes, kind, background });
  }).finally(() => worker.terminate());
}

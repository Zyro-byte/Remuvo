// The four model levels the user can pick from, and the memory each one needs.
export type Level = 0 | 1 | 2 | 3;

export const LEVELS = [
  // tier: which model the worker loads. needMB: free memory the model wants to run comfortably.
  { name: "Low", id: "onnx-community/ormbg-ONNX", tier: 2, max: false, needMB: 150, seconds: 8, download: "44 MB", gpu: false },
  { name: "Medium", id: "h143N/birefnet-lite-512-chunked", tier: 1, max: false, needMB: 850, seconds: 20, download: "96 MB", gpu: false },
  { name: "High", id: "wonfy/BiRefNet_lite-ONNX-webgpu", tier: 0, max: false, needMB: 650, seconds: 10, download: "123 MB", gpu: true },
  { name: "Extra high", id: "wonfy/BiRefNet-ONNX-webgpu", tier: 0, max: true, needMB: 1500, seconds: 25, download: "520 MB", gpu: true }
] as const;

// What the page reported for a model that is running, as a level.
export function levelOfTier(tier: 0 | 1 | 2): Level {
  return (2 - tier) as Level;
}

export type Device = { phone: boolean; gpu: boolean };

/** Resolve a manual choice or calculate the automatic tier from the latest memory result. */
export function resolveLevel(choice: Level | null, freeMB: number, avoid: number | null, device: Device): Level {
  return choice ?? recommended(freeMB, avoid, device);
}

/**
 * Why a level can't be used at all, or "". Only Extra high is ever locked: it needs a
 * capable computer. Low, Medium and High can always be chosen, with a warning if needed.
 */
export function whyNot(level: Level, cap: number, device: Device): string {
  if (level !== 3) return "";
  if (level > cap) return "Turned off after a crash on this device";
  if (device.phone) return "Computers only";
  if (!device.gpu) return "Needs a GPU this browser can't use";
  return "";
}

/** A warning (not a lock) when free memory is below what a level wants. */
export function warning(level: Level, freeMB: number, device: Device): string {
  const info = LEVELS[level];
  if (info.gpu && !device.gpu && level !== 3) return `${info.name} works best with a GPU, which this browser can't use, so it may be very slow or fail.`;
  if (freeMB < info.needMB) return `${info.name} wants about ${info.needMB} MB of free memory and about ${Math.round(freeMB)} MB is free. The device might crash. If it does, nothing is lost: just pick a smaller model.`;
  return "";
}

/** Best level for this device, never above High: Extra high is a manual choice. */
export function recommended(freeMB: number, avoid: number | null, device: Device): Level {
  for (let level = 2; level >= 0; level--) {
    const info = LEVELS[level];
    if (info.gpu && !device.gpu) continue;
    if (freeMB < info.needMB) continue;
    // A level that closed the page before is not recommended again.
    if (avoid !== null && level >= avoid) continue;
    return level as Level;
  }
  return 0;
}

/** Rough seconds for one photo. Less free memory than comfortable makes it much slower. */
export function estimateSeconds(level: Level, freeMB: number): number {
  const info = LEVELS[level];
  const slowdown = Math.min(4, Math.max(1, (info.needMB * 2) / Math.max(freeMB, 1)));
  return Math.round(info.seconds * slowdown);
}

/** Which models are already saved in this browser's cache. */
export async function savedModels(): Promise<boolean[]> {
  try {
    const keys = (await (await caches.open("transformers-cache")).keys()).map(({ url }) => url);
    return LEVELS.map(({ id }) => keys.some((url) => url.includes(`${id}/`) && url.endsWith(".onnx")));
  } catch {
    return LEVELS.map(() => false);
  }
}

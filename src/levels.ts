// The four model levels the user can pick from, and the memory each one needs.
export type Level = 0 | 1 | 2 | 3;

export const LEVELS = [
  // tier: which model the worker loads. needMB: free memory the model wants to run comfortably.
  { name: "Low", tier: 2, max: false, needMB: 150, seconds: 8, download: "44 MB", gpu: false },
  { name: "Medium", tier: 1, max: false, needMB: 450, seconds: 20, download: "94 MB", gpu: false },
  { name: "High", tier: 0, max: false, needMB: 650, seconds: 10, download: "123 MB", gpu: true },
  { name: "Extra high", tier: 0, max: true, needMB: 1500, seconds: 25, download: "520 MB", gpu: true }
] as const;

// What the page reported for a model that is running, as a level.
export function levelOfTier(tier: 0 | 1 | 2): Level {
  return (2 - tier) as Level;
}

export type Device = { phone: boolean; gpu: boolean };

/** Why a level can't be used right now, or "" if it can. */
export function whyNot(level: Level, freeMB: number, cap: number, device: Device): string {
  const info = LEVELS[level];
  if (level > cap) return "Turned off after a crash on this device";
  if (info.gpu && !device.gpu) return "Needs a GPU this browser can't use";
  if (level === 3 && device.phone) return "Computers only";
  if (freeMB < info.needMB) return `Needs about ${info.needMB} MB free memory (${Math.round(freeMB)} MB free)`;
  return "";
}

/** Best level for this device, never above High: Extra high is a manual choice. */
export function recommended(freeMB: number, cap: number, device: Device): Level {
  for (let level = 2; level >= 0; level--) if (!whyNot(level as Level, freeMB, cap, device)) return level as Level;
  return 0;
}

/** Rough seconds for one photo. Less free memory than comfortable makes it much slower. */
export function estimateSeconds(level: Level, freeMB: number): number {
  const info = LEVELS[level];
  const slowdown = Math.min(4, Math.max(1, (info.needMB * 2) / Math.max(freeMB, 1)));
  return Math.round(info.seconds * slowdown);
}

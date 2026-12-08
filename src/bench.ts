// Measures how much memory this page can take right now, in a worker so a failure stays contained.
export type Memory = { megabytes: number; limited: boolean; estimated?: boolean };

function isPhone() {
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
    || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
}

/** The most the check will take: enough to tell the models apart, not enough to hurt. */
export function benchLimitMB() {
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  // Safari and Firefox don't report device memory, so they get a smaller check.
  let limit = isPhone() ? 600 : memory === undefined ? 1200 : 2000;
  if (memory !== undefined) limit = Math.min(limit, memory * 1024 * 0.4);
  return Math.max(100, Math.round(limit));
}

/** Phones don't report free memory, and taking some to find out can itself crash the tab. */
export const PHONE_ESTIMATE_MB = 400;

/** Takes at most `targetMB`, and never more than this device's own limit. */
export function measureMemory(targetMB = Infinity): Promise<Memory> {
  if (isPhone()) return Promise.resolve({ megabytes: PHONE_ESTIMATE_MB, limited: true, estimated: true });
  return new Promise((resolve) => {
    const limitMB = Math.min(benchLimitMB(), targetMB);
    let worker: Worker | null = null;
    const finish = (result: Memory) => {
      clearTimeout(timer);
      worker?.terminate();
      resolve(result);
    };
    // A check that hangs or fails counts as no free memory.
    const timer = setTimeout(() => finish({ megabytes: 0, limited: false }), 8000);
    try {
      worker = new Worker(new URL("./bench.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (event) => finish(event.data);
      worker.onerror = (event) => { event.preventDefault(); finish({ megabytes: 0, limited: false }); };
      worker.postMessage({ limitMB });
    } catch {
      finish({ megabytes: 0, limited: false });
    }
  });
}

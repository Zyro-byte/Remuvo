// Measures how much memory this page can take right now, in a worker so a failure stays contained.
export type Memory = { megabytes: number; limited: boolean };

function isPhone() {
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
    || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
}

/** The most the check will take: enough to tell the models apart, not enough to hurt. */
export function benchLimitMB() {
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  let limit = isPhone() ? 600 : 2000;
  if (memory !== undefined) limit = Math.min(limit, memory * 1024 * 0.4);
  return Math.max(100, Math.round(limit));
}

export function measureMemory(): Promise<Memory> {
  return new Promise((resolve) => {
    const limitMB = benchLimitMB();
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

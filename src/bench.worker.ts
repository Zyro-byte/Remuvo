// Memory check: takes memory 10 MB at a time until the browser refuses, the limit
// is reached or it slows down (the device starts swapping), then gives it all back.
const STEP = 10 * 1024 * 1024;

self.onmessage = (event: MessageEvent<{ limitMB: number }>) => {
  const limit = Math.floor((event.data.limitMB * 1024 * 1024) / STEP);
  const held: Uint8Array[] = [];
  let slow = 0;
  const started = performance.now();
  try {
    for (let i = 0; i < limit; i++) {
      const before = performance.now();
      const chunk = new Uint8Array(STEP);
      // Touch every page, or the system may not hand the memory out yet.
      for (let p = 0; p < STEP; p += 4096) chunk[p] = 1;
      held.push(chunk);
      if (performance.now() - before > 120 && ++slow >= 3) break;
    }
  } catch {}
  const megabytes = held.length * 10;
  held.length = 0;
  self.postMessage({ megabytes, limited: megabytes >= event.data.limitMB, ms: performance.now() - started });
};

export {};

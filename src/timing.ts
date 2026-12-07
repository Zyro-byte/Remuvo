// Real measurements of each run, kept on this device only. Read them in the console
// or with localStorage.getItem("remuvo_timings").
export type Timings = Record<string, number>;
const KEY = "remuvo_timings";
const KEEP = 20;

/** Runs a step and adds its duration in milliseconds under `name`. */
export async function timed<T>(timings: Timings, name: string, step: () => T | Promise<T>): Promise<T> {
  const start = performance.now();
  try {
    return await step();
  } finally {
    timings[name] = (timings[name] ?? 0) + Math.round(performance.now() - start);
  }
}

export function record(entry: Record<string, unknown>) {
  console.info("Remuvo timing", entry);
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    localStorage.setItem(KEY, JSON.stringify([...(Array.isArray(list) ? list : []), entry].slice(-KEEP)));
  } catch {}
}

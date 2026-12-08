import { useEffect, useRef, useState, type ReactNode } from "react";
import { exportKind, releaseSnapCache, type ExportKind } from "./cutout";
import { exportOffThread } from "./exportInWorker";
import { engineThreads, keepModelRequested, turnThreadsOff } from "./engine";
import { record, timed, type Timings } from "./timing";
import Editor, { DEFAULT_EDITS, type Edits } from "./Editor";
import type { Tier } from "./remove.worker";
import { benchLimitMB, measureMemory, type Memory } from "./bench";
import { LEVELS, covers, memoryTargetMB, estimateSeconds, levelOfTier, recommended, savedModels, warning, whyNot, type Level } from "./levels";
import { ACCEPT, loadImage } from "./loadImage";
const appIcon = new URL("./assets/remuvo-app-icon.png", import.meta.url).href;

type Device = "webgpu" | "wasm";
type WorkerMessage =
  | { type: "status"; message: string; progress?: number }
  | { type: "error"; message: string }
  | { type: "trying"; tier: Tier }
  | { type: "trying-max" }
  | { type: "max-failed"; network: boolean }
  | { type: "done"; mask: Blob; width: number; height: number; device: Device; tier: Tier; max: boolean; remember: boolean; cold: boolean; timings: Timings };

// Keep full-resolution canvas work within a safer memory budget on each device.
function maxPixelsForDevice(): number {
  const phone = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
    || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  if (phone || (memory !== undefined && memory <= 4)) return 16_000_000; // 12 MP phone photos must fit
  if (memory !== undefined && memory <= 8) return 24_000_000;
  return 40_000_000;
}
// Only Extra high can be turned off (after a crash). Other levels are never locked.
const CAP_KEY = "remuvo_level_cap";
// A level that closed the page: it is no longer recommended, but can still be picked.
const AVOID_KEY = "remuvo_avoid_level";
// Holds the level while a model runs. Still there on load means the page crashed in it.
const RUNNING_KEY = "remuvo_running_level";
// Set while the memory check runs.
const BENCH_KEY = "remuvo_memory_check";
// Set while the tap-to-add model loads or runs; still there on load means the page crashed in it.
const SAM_KEY = "remuvo_selecting";
const SAM_OFF_KEY = "remuvo_selecting_off";

function isPhone() {
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
    || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
}

// High and Extra high need 16-bit GPU maths, which not every WebGPU device has.
async function hasGpu() {
  try {
    const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<{ features: { has(name: string): boolean } } | null> } }).gpu;
    return Boolean((await gpu?.requestAdapter())?.features.has("shader-f16"));
  } catch { return false; }
}

function readNumber(key: string): number | null {
  try {
    const value = localStorage.getItem(key);
    if (value === null) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) && Number.isInteger(parsed) ? parsed : null;
  } catch { return null; }
}
function writeNumber(key: string, value: number | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(value));
  } catch {}
}
// iOS can discard a background tab without any event, which must not count as a
// crash. So the "still running" flags are only stored while the page is visible.
const running = new Map<string, number>();
function setRunning(key: string, value: number | null) {
  if (value === null) running.delete(key);
  else running.set(key, value);
  writeNumber(key, document.hidden ? null : value);
}
// The saved file matches the uploaded one where it can. Anything else saves as PNG.
function formatOf(file: File): "png" | "jpeg" | "webp" {
  if (file.type === "image/jpeg" || /\.(jpe?g|jfif)$/i.test(file.name)) return "jpeg";
  if (file.type === "image/webp" || /\.webp$/i.test(file.name)) return "webp";
  return "png";
}

const SWATCHES = ["#ffffff", "#000000", "#f3f4f6", "#ef4444", "#f97316", "#facc15", "#22c55e", "#06b6d4", "#3b82f6", "#8b5cf6", "#ec4899"];

function currentScheme(): "light" | "dark" {
  try {
    if (typeof matchMedia === "function") {
      const dark = matchMedia("(prefers-color-scheme: dark)");
      const light = matchMedia("(prefers-color-scheme: light)");
      if (dark.matches) return "dark";
      if (light.matches) return "light";
    }
  } catch {}
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function Icon({ name }: { name: "upload" | "sparkles" | "download" | "refresh" }) {
  const paths: Record<string, ReactNode> = {
    upload: <><path d="M12 16V4" /><path d="m7 9 5-5 5 5" /><path d="M4 20h16" /></>,
    sparkles: <><path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z" /><path d="m19 14 .9 2.1L22 17l-2.1.9L19 20l-.9-2.1L16 17l2.1-.9L19 14Z" /></>,
    download: <><path d="M12 4v11" /><path d="m7 10 5 5 5-5" /><path d="M4 20h16" /></>,
    refresh: <><path d="M20 7v5h-5" /><path d="M4 17v-5h5" /><path d="M5.6 9a7 7 0 0 1 11.6-2L20 12M4 12l2.8 5a7 7 0 0 0 11.6-2" /></>,
  };
  return <svg viewBox="0 0 24 24" aria-hidden="true" className="icon" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
}

export default function App() {
  const workerRef = useRef<Worker | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<File | null>(null);
  const sourceUrlRef = useRef("");
  // Bumped on every new run, cancel or image change so late results are ignored.
  const jobRef = useRef(0);
  // Orders file picks, so a rejected file leaves the current run alone.
  const pickRef = useRef(0);
  // Free memory measured by the memory check, and the highest level this device may use.
  const [memory, setMemory] = useState<Memory | null>(null);
  const [cap, setCap] = useState(() => readNumber(CAP_KEY) === 2 ? 2 : 3);
  const [avoid, setAvoid] = useState<number | null>(() => readNumber(AVOID_KEY));
  // Plain-colour background (null: transparent) and the format of the uploaded photo.
  const [bgColor, setBgColor] = useState<string | null>(null);
  const [bgOpen, setBgOpen] = useState(false);
  const [uploadFormat, setUploadFormat] = useState<"png" | "jpeg" | "webp">("png");
  const [timedStart, setTimedStart] = useState<number | null>(null);
  const [saved, setSaved] = useState<boolean[]>([false, false, false, false]);
  const [gpu, setGpu] = useState(false);
  // The level the user picked, or null to use the recommended one.
  const [choice, setChoice] = useState<Level | null>(null);
  const requestedRef = useRef<Level>(0);
  const benchRef = useRef<Promise<Memory> | null>(null);
  const lastBench = useRef<{ result: Memory; at: number } | null>(null);
  // True while the worker has not been given a photo yet, so there is nothing to release.
  const freshRef = useRef(true);
  const startedAt = useRef(0);
  const [usedLevel, setUsedLevel] = useState<Level>(0);
  const [maxNote, setMaxNote] = useState("");
  const [samOff, setSamOff] = useState(() => readNumber(SAM_OFF_KEY) === 1);
  const pasteRef = useRef<(event: ClipboardEvent) => void>(() => {});
  const [file, setFile] = useState<File | null>(null);
  const [sourceUrl, setSourceUrl] = useState("");
  const [cutout, setCutout] = useState<{ original: ImageBitmap; mask: ImageBitmap } | null>(null);
  const [edits, setEdits] = useState<Edits>(DEFAULT_EDITS);
  // Read by handlers that were created on an earlier render.
  const editsRef = useRef(edits);
  editsRef.current = edits;
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [status, setStatus] = useState("Ready when you are");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [device, setDevice] = useState<Device | null>(null);
  const [previewMode, setPreviewMode] = useState<"auto" | "checker" | "light" | "dark">("auto");
  // The system colour scheme; if the browser can't tell, the mode the site is showing.
  const [scheme, setScheme] = useState<"light" | "dark">(() => currentScheme());

  function startWorker() {
    freshRef.current = true;
    const worker = new Worker(new URL("./remove.worker.ts", import.meta.url), { type: "module" });
    workerRef.current = worker;
    worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      const message = event.data;
      if (message.type === "status") {
        setStatus(message.message);
        if (typeof message.progress === "number") {
          // The download fills the first part of the bar.
          setTimedStart(null);
          setProgress(Math.max(0, Math.min(100, message.progress)) * 0.6);
        } else if (/^Removing/.test(message.message)) {
          // Nothing reports progress while the model works, so the bar follows the estimated time.
          setTimedStart((start) => start ?? Date.now());
        }
      } else if (message.type === "trying") {
        setRunning(RUNNING_KEY, levelOfTier(message.tier));
      } else if (message.type === "trying-max") {
        setRunning(RUNNING_KEY, 3);
      } else if (message.type === "max-failed") {
        setRunning(RUNNING_KEY, null);
        if (message.network) {
          setMaxNote("The Extra high model couldn't be downloaded, so High was used.");
        } else {
          lockExtra();
          setMaxNote("Extra high didn't work on this device, so it has been turned off and High was used.");
        }
      } else if (message.type === "error") {
        setRunning(RUNNING_KEY, null);
        // The engine cannot change its thread count once started; the new worker uses one.
        if (engineThreads(isPhone()) > 1 && !/download|memory/i.test(message.message)) turnThreadsOff();
        // A fresh worker releases the memory held by the failed run.
        restartWorker();
        fail(message.message, "Processing stopped");
      } else {
        const used = message.max ? 3 : levelOfTier(message.tier);
        if (message.remember && used < requestedRef.current) {
          // Not a lock: it is just no longer recommended.
          setAvoidLevel(requestedRef.current);
          setMaxNote(`${LEVELS[requestedRef.current].name} didn't work this time, so ${LEVELS[used].name} was used. You can still pick ${LEVELS[requestedRef.current].name} again.`);
        } else {
          const avoided = readNumber(AVOID_KEY);
          if (avoided !== null && used >= avoided) setAvoidLevel(null);
        }
        void savedModels().then(setSaved);
        void showResult(message, jobRef.current);
      }
    };
    // A crashed worker (failed script load, out of memory) never sends a message.
    worker.onerror = (event) => {
      event.preventDefault();
      setRunning(RUNNING_KEY, null);
      if (engineThreads(isPhone()) > 1) turnThreadsOff();
      restartWorker();
      fail("The AI engine stopped unexpectedly. Please try again, or use a smaller image.", "Processing stopped");
    };
  }

  useEffect(() => {
    if (!busy) { setTimedStart(null); return; }
    if (timedStart === null) return;
    const seconds = estimateSeconds(requestedRef.current, memory?.megabytes ?? 500);
    const id = setInterval(() => setProgress(60 + 35 * (1 - Math.exp(-(Date.now() - timedStart) / 1000 / (seconds * 0.6)))), 250);
    return () => clearInterval(id);
  }, [timedStart, busy]);

  function lockExtra() {
    writeNumber(CAP_KEY, 2);
    setCap(2);
  }
  function setAvoidLevel(level: number | null) {
    writeNumber(AVOID_KEY, level);
    setAvoid(level);
  }

  function mayDiscard() {
    return !editsRef.current.strokes.length || window.confirm("Discard your brush edits?");
  }

  function discardCutout() {
    releaseSnapCache();
    setMaxNote("");
    setCutout((current) => {
      current?.original.close();
      current?.mask.close();
      return null;
    });
    setEdits(DEFAULT_EDITS);
  }

  function restartWorker() {
    workerRef.current?.terminate();
    startWorker();
  }
  // Frees a used worker, but never starts a second one on top of a fresh one.
  function releaseWorker() {
    if (!freshRef.current) restartWorker();
  }

  function fail(message: string, nextStatus: string) {
    setError(message);
    setBusy(false);
    setProgress(0);
    setStatus(nextStatus);
  }

  useEffect(() => {
    startWorker();
    document.title = "Remuvo — Private AI background remover";
    for (const rel of ["icon", "apple-touch-icon"]) {
      let link = document.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
      if (!link) {
        link = document.createElement("link");
        link.rel = rel;
        document.head.appendChild(link);
      }
      link.href = appIcon;
    }
    if (readNumber(SAM_KEY) !== null) {
      setRunning(SAM_KEY, null);
      writeNumber(SAM_OFF_KEY, 1);
      setSamOff(true);
      setError("The page closed while using Tap add, probably out of memory. That tool is now off on this device.");
    }
    if (readNumber(BENCH_KEY) !== null) {
      setRunning(BENCH_KEY, null);
      setAvoidLevel(1);
      setError("The page closed during the memory check. Nothing is turned off; Low is recommended for now, and you can still pick any model.");
    }
    const crashed = readNumber(RUNNING_KEY);
    if (crashed !== null && crashed >= 0 && crashed <= 3) {
      setRunning(RUNNING_KEY, null);
      if (crashed === 3) {
        lockExtra();
        setError("The page closed while running Extra high, so that level is turned off.");
      } else {
        setAvoidLevel(crashed);
        setError(`The last run closed the page, probably out of memory. Nothing is locked; ${LEVELS[crashed].name} just isn't recommended now. Try a smaller model if it happens again.`);
      }
    }
    // A normal reload or close is not a crash.
    const leaving = () => { for (const key of [RUNNING_KEY, BENCH_KEY, SAM_KEY]) writeNumber(key, null); };
    window.addEventListener("pagehide", leaving);
    const visibility = () => {
      // A hidden phone tab holding a model is the first one iOS discards.
      if (document.hidden && isPhone() && keepModelRequested() && !running.has(RUNNING_KEY)) releaseWorker();
      for (const key of [RUNNING_KEY, BENCH_KEY, SAM_KEY]) writeNumber(key, document.hidden ? null : running.get(key) ?? null);
    };
    document.addEventListener("visibilitychange", visibility);
    // Ask the browser not to evict the downloaded model.
    void navigator.storage?.persist?.().catch(() => {});
    // Stop the browser from opening a file dropped outside the drop area.
    const blockDrop = (event: DragEvent) => event.preventDefault();
    const paste = (event: ClipboardEvent) => pasteRef.current(event);
    window.addEventListener("paste", paste);
    const colours = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
    const rescheme = () => setScheme(currentScheme());
    colours?.addEventListener?.("change", rescheme);
    const themeWatch = new MutationObserver(rescheme);
    themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    void hasGpu().then(setGpu);
    void savedModels().then(setSaved);
    void checkMemory();
    window.addEventListener("dragover", blockDrop);
    window.addEventListener("drop", blockDrop);
    return () => {
      colours?.removeEventListener?.("change", rescheme);
      themeWatch.disconnect();
      window.removeEventListener("pagehide", leaving);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("dragover", blockDrop);
      window.removeEventListener("paste", paste);
      window.removeEventListener("drop", blockDrop);
      workerRef.current?.terminate();
      workerRef.current = null;
      if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
    };
  }, []);

  async function showResult(message: Extract<WorkerMessage, { type: "done" }>, job: number) {
    const currentFile = fileRef.current;
    if (!currentFile) {
      setBusy(false);
      return;
    }
    try {
      const timings = { ...message.timings };
      const [original, mask] = await timed(timings, "resultDecode", () => Promise.all([createImageBitmap(currentFile), createImageBitmap(message.mask)]));
      if (job !== jobRef.current) {
        original.close();
        mask.close();
        return;
      }
      setCutout({ original, mask });
      // The next frame comes after the editor has drawn the cutout (refinement and compositing).
      const shown = performance.now();
      requestAnimationFrame(() => setTimeout(() => {
        timings.preview = Math.round(performance.now() - shown);
        timings.total = Math.round(performance.now() - startedAt.current);
        record({ stage: "remove", run: message.cold ? "cold" : "warm", level: message.max ? 3 : levelOfTier(message.tier), device: message.device, width: message.width, height: message.height, ...timings });
      }));
      setRunning(RUNNING_KEY, null);
      setUsedLevel(message.max ? 3 : levelOfTier(message.tier));
      setDevice(message.device);
      setStatus(`Done · ${message.width.toLocaleString()} × ${message.height.toLocaleString()}`);
      setProgress(100);
      setBusy(false);
      // A phone gets all the model's memory back; the saved model loads again next time.
      if (isPhone() && !keepModelRequested()) releaseWorker();
    } catch (cause) {
      if (job !== jobRef.current) return;
      setRunning(RUNNING_KEY, null);
      fail(cause instanceof Error ? cause.message : "Could not show the result.", "Processing stopped");
    }
  }

  async function chooseFile(picked?: File) {
    if (!picked) return;
    const pick = ++pickRef.current;
    setError("");
    let nextFile: File;
    try {
      nextFile = await loadImage(picked, maxPixelsForDevice());
    } catch (cause) {
      if (pick === pickRef.current) setError(cause instanceof Error ? cause.message : "Could not read this image.");
      return;
    }
    if (pick !== pickRef.current || !mayDiscard()) return;
    jobRef.current += 1;
    setError("");
    setDevice(null);
    setProgress(0);
    discardCutout();
    if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
    const nextUrl = URL.createObjectURL(nextFile);
    sourceUrlRef.current = nextUrl;
    fileRef.current = nextFile;
    setUploadFormat(formatOf(picked));
    setFile(nextFile);
    setSourceUrl(nextUrl);
    setStatus("Image ready · original resolution will be preserved");
  }

  // Takes memory in small steps to see how much is free, with a crash flag around it.
  // It stops once the level in question has enough, so most checks are short.
  async function checkMemory(level?: Level): Promise<Memory> {
    const target = Math.min(memoryTargetMB(level), benchLimitMB());
    // One check at a time: two together would take twice the memory.
    if (benchRef.current) {
      const result = await benchRef.current;
      return covers(result, target) ? result : checkMemory(level);
    }
    // A recent measurement is reused if it answers for this level.
    const last = lastBench.current;
    if (last && Date.now() - last.at < 30_000 && covers(last.result, target)) return last.result;
    setRunning(BENCH_KEY, 1);
    benchRef.current = measureMemory(target).then((result) => {
      setRunning(BENCH_KEY, null);
      setMemory(result);
      lastBench.current = { result, at: Date.now() };
      benchRef.current = null;
      return result;
    });
    return benchRef.current;
  }

  const deviceInfo = { phone: isPhone(), gpu };
  const freeMB = memory?.megabytes ?? 0;
  const best = recommended(freeMB, avoid, deviceInfo);
  const chosen: Level = choice ?? best;

  // False while the last check stopped short of what the chosen level needs.
  const measured = !!memory && covers(memory, Math.min(memoryTargetMB(chosen), benchLimitMB()));
  useEffect(() => {
    if (memory && !measured && !busy) void checkMemory(chosen);
  }, [chosen, memory, busy]);

  // On computers, load an already saved model as soon as a photo is chosen. Phones
  // wait for the button, and so does a computer that is short of memory.
  useEffect(() => {
    if (isPhone() || !file || busy || cutout || chosen === 3 || !saved[chosen] || chosen === avoid) return;
    if (!memory || !measured || memory.megabytes < LEVELS[chosen].needMB * 1.5) return;
    freshRef.current = false;
    workerRef.current?.postMessage({ preload: true, tier: LEVELS[chosen].tier, threads: engineThreads(false) });
  }, [file, chosen, saved, memory, busy, cutout, avoid]);

  async function processImage() {
    if (!file || !workerRef.current || busy || !mayDiscard()) return;
    discardCutout();
    setDevice(null);
    const job = ++jobRef.current;
    setError("");
    setBusy(true);
    setProgress(0);
    startedAt.current = performance.now();
    try {
      // The size was already checked when the file was chosen, so it is not decoded again here.
      // Free memory changes, so it is measured again right before the model loads.
      setStatus("Checking free memory…");
      const free = await checkMemory(chosen);
      if (job !== jobRef.current) return;
      // Only Extra high can be refused; the others always run, at the user's own risk.
      let level = chosen;
      if (level === 3 && whyNot(3, readNumber(CAP_KEY) === 2 ? 2 : 3, deviceInfo)) level = 2;
      if (level !== chosen) setMaxNote("Extra high isn't available right now, so High was used.");
      requestedRef.current = level;
      // With little memory, the model is unloaded after each photo so the page keeps what it needs.
      freshRef.current = false;
      workerRef.current.postMessage({ file, tier: LEVELS[level].tier, max: LEVELS[level].max, release: free.megabytes < LEVELS[level].needMB * 1.5 && !(isPhone() && keepModelRequested()), threads: engineThreads(isPhone()) });
      setStatus(`Starting the AI model… about ${estimateSeconds(level, free.megabytes)} s${isPhone() ? ". Keep this tab open and in front." : ""}`);
    } catch (cause) {
      if (job !== jobRef.current) return;
      fail(cause instanceof Error ? cause.message : "Could not read this image.", "Processing stopped");
    }
  }

  function cancelProcessing() {
    jobRef.current += 1;
    setRunning(RUNNING_KEY, null);
    restartWorker();
    setBusy(false);
    setProgress(0);
    setStatus("Cancelled");
  }

  function clearImage() {
    if (!mayDiscard()) return;
    jobRef.current += 1;
    pickRef.current += 1;
    if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
    sourceUrlRef.current = "";
    discardCutout();
    fileRef.current = null;
    setFile(null);
    setSourceUrl("");
    setError("");
    setDevice(null);
    setBusy(false);
    setProgress(0);
    setStatus("Ready when you are");
  }

  // Builds the file to save, in the uploaded format when possible.
  async function buildExport(forcePng = false): Promise<{ blob: Blob; kind: ExportKind }> {
    if (!cutout) throw new Error("Nothing to save yet.");
    const wanted = forcePng ? exportKind("png", bgColor) : exportKind(uploadFormat, bgColor);
    const { original, mask } = cutout;
    // With the keep-model trial, a phone still frees the model before exporting a very large photo.
    if (isPhone() && !(keepModelRequested() && original.width * original.height <= 13_000_000)) releaseWorker();
    const build = async (kind: ExportKind) => {
      const timings: Timings = {};
      const blob = await timed(timings, "export", () => exportOffThread(isPhone(), original, mask, edits, edits.strokes, kind, bgColor));
      record({ stage: "export", mime: kind.mime, width: original.width, height: original.height, ...timings });
      return blob;
    };
    try {
      return { blob: await build(wanted), kind: wanted };
    } catch (cause) {
      // This browser can't write that format: PNG always works.
      if (wanted.mime === "image/png") throw cause;
      const kind = exportKind("png", bgColor);
      return { blob: await build(kind), kind };
    }
  }

  const saveKind = exportKind(uploadFormat, bgColor);
  const canShareFiles = typeof navigator.canShare === "function" && typeof navigator.share === "function";
  const canCopy = typeof ClipboardItem !== "undefined" && !!navigator.clipboard?.write;

  async function download() {
    if (!cutout || !file || saving) return;
    setSaving(true);
    setError("");
    try {
      const { blob, kind } = await buildExport();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${file.name.replace(/\.[^.]+$/, "")}-${bgColor ? "background" : "transparent"}.${kind.ext}`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      // Safari may still be reading the file right after the click.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Export failed.");
    } finally {
      setSaving(false);
    }
  }

  async function share() {
    if (!cutout || !file || saving) return;
    setSaving(true);
    setError("");
    try {
      const { blob, kind } = await buildExport();
      const shared = new File([blob], `${file.name.replace(/\.[^.]+$/, "")}-${bgColor ? "background" : "transparent"}.${kind.ext}`, { type: kind.mime });
      if (!navigator.canShare({ files: [shared] })) throw new Error("This browser can't share this file. Use Download instead.");
      await navigator.share({ files: [shared] });
    } catch (cause) {
      // Closing the share sheet is not an error.
      if (!(cause instanceof DOMException && cause.name === "AbortError")) setError(cause instanceof Error ? cause.message : "Sharing failed.");
    } finally {
      setSaving(false);
    }
  }

  async function copy() {
    if (!cutout || saving) return;
    setError("");
    setMaxNote("");
    try {
      // The clipboard takes PNG. The promise is handed over right away so Safari still counts it as a tap.
      await navigator.clipboard.write([new ClipboardItem({ "image/png": buildExport(true).then(({ blob }) => blob) })]);
      setMaxNote("Copied. You can paste it into another app.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Copying failed. Use Download instead.");
    }
  }

  pasteRef.current = (event) => {
    const image = event.clipboardData?.files[0];
    if (busy || !image?.type.startsWith("image/")) return;
    event.preventDefault();
    void chooseFile(image);
  };

  return (
    <div className="app-shell">
      <header className="masthead">
        <a className="wordmark" href="/" aria-label="Remuvo home"><img className="brand-icon" src={appIcon} alt="" />Remuvo</a>
        <nav aria-label="Site">
          <a className="nav-pill" href="https://github.com/Zyro-byte/Remuvo" target="_blank" rel="noreferrer">Source code <span aria-hidden="true">↗</span></a>
          <button type="button" className="theme-toggle" data-theme-toggle aria-label="Switch theme" title="Switch theme (D)">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" /></svg>
          </button>
        </nav>
      </header>

      <main className={file ? "stage" : "stage split"}>
        <section className="intro">
          <h1>Keep what matters.<br />Remove the rest.</h1>
          <p>Transparent PNGs at your photo’s full size. Your images stay on your device — no account, no watermark, no upload.</p>
        </section>

        <section
          className="editor-card"
          aria-label="Background remover"
          onDragOver={(event) => { event.preventDefault(); if (!busy) setDragging(true); }}
          onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
          onDrop={(event) => { event.preventDefault(); setDragging(false); if (!busy) chooseFile(event.dataTransfer.files[0]); }}
        >
          <header className="card-header">
            <h2>{file ? "Your image." : "Add an image."}</h2>
            <p>{file ? "Processed on this device." : "Most image formats, with a device-aware size limit."}</p>
          </header>

          {!file ? (
            <button
              type="button"
              className={`dropzone ${dragging ? "dragging" : ""}`}
              onClick={() => inputRef.current?.click()}
            >
              <Icon name="upload" />
              <strong>Drop your image here</strong>
              <span className="drop-subtitle">or <u>browse files</u>, or paste one</span>
            </button>
          ) : (
            <>
              {cutout ? (
                <Editor original={cutout.original} mask={cutout.mask} photo={file!} samOff={samOff} onSamRunning={(running) => setRunning(SAM_KEY, running ? 1 : null)} onSamStart={releaseWorker} onSamReset={() => { writeNumber(SAM_OFF_KEY, null); setSamOff(false); }} background={previewMode === "auto" ? scheme : previewMode} fill={bgColor} edits={edits} onChange={setEdits} />
              ) : (
                <div className="preview-grid single">
                  <div className="preview-panel">
                    <div className="preview-frame original-frame"><img src={sourceUrl} alt="Original image" /></div>
                    <div className="preview-meta">{file.name}</div>
                  </div>
                </div>
              )}
            </>
          )}

          <input ref={inputRef} type="file" accept={ACCEPT} hidden onChange={(event) => { chooseFile(event.target.files?.[0]); event.currentTarget.value = ""; }} />

          {file && !cutout && (
            <div className="model-picker" aria-label="Model quality">
              <span>Model</span>
              <div className="preview-options">
                {LEVELS.map((info, index) => {
                  const level = index as Level;
                  const reason = whyNot(level, cap, deviceInfo);
                  return (
                    <button
                      key={info.name}
                      type="button"
                      aria-pressed={chosen === level}
                      className={chosen === level ? "selected" : ""}
                      disabled={busy || !!reason}
                      onClick={() => setChoice(level)}
                    >{info.name}{saved[index] ? " ✓" : ""}{level === best && memory ? " · recommended" : ""}</button>
                  );
                })}
              </div>
              {memory ? (
                <p className="note">
                  {LEVELS[chosen].name}: {saved[chosen] ? "saved on this device" : `${LEVELS[chosen].download} download the first time`}, about {estimateSeconds(chosen, freeMB)} s per photo
                  {freeMB < LEVELS[chosen].needMB * 2 ? " (slower because free memory is low)" : ""}.
                </p>
              ) : <p className="note">Checking free memory…</p>}
              {memory && warning(chosen, freeMB, deviceInfo) && <p className="note warning" role="status">{warning(chosen, freeMB, deviceInfo)}</p>}
              {LEVELS.map((info, i) => {
                const reason = whyNot(i as Level, cap, deviceInfo);
                return reason ? <p className="note" key={info.name}>{info.name} is off: {reason}.{cap === 2 && i === 3 && !deviceInfo.phone && <> <button type="button" className="link-button" onClick={() => { writeNumber(CAP_KEY, null); setCap(3); }}>Turn it back on</button></>}</p> : null;
              })}
            </div>
          )}
          {maxNote && <p className="note" role="status">{maxNote}</p>}

          <div className="editor-actions">
            {file && (busy
              ? <button className="button-quiet" type="button" onClick={cancelProcessing}>Cancel</button>
              : <button className="button-quiet" type="button" onClick={clearImage}><Icon name="refresh" /> Change image</button>)}
            {cutout && !busy && <button className="button-quiet" type="button" onClick={() => { if (mayDiscard()) { discardCutout(); setStatus("Pick a model and run it again"); } }}>Run again with another model</button>}
            {!file ? (
              <button className="button-primary" type="button" onClick={() => inputRef.current?.click()}><Icon name="upload" /> Choose an image</button>
            ) : cutout ? (
              <button className="button-primary" type="button" onClick={download} disabled={saving}><Icon name="download" /> {saving ? "Preparing file…" : `Download ${saveKind.ext.toUpperCase()}`}</button>
            ) : (
              <button className="button-primary" type="button" onClick={processImage} disabled={busy}>
                <Icon name="sparkles" /> {busy ? "Removing background…" : "Remove background"}
              </button>
            )}
          </div>

          {cutout && (
            <div className="preview-options" aria-label="Share">
              {canShareFiles && <button type="button" onClick={share} disabled={saving}>Share</button>}
              {canCopy && <button type="button" onClick={copy} disabled={saving}>Copy image</button>}
              <button type="button" aria-pressed={bgOpen} className={bgOpen || bgColor ? "selected" : ""} onClick={() => setBgOpen(!bgOpen)}>Change background</button>
            </div>
          )}

          {cutout && bgOpen && (
            <div className="preview-options swatches" aria-label="Background colour">
              <button type="button" className={bgColor === null ? "selected" : ""} onClick={() => setBgColor(null)}>None</button>
              {SWATCHES.map((colour) => (
                <button key={colour} type="button" className={`swatch ${bgColor === colour ? "selected" : ""}`} style={{ background: colour }} aria-label={`Background ${colour}`} aria-pressed={bgColor === colour} onClick={() => setBgColor(colour)} />
              ))}
              <label className="swatch custom" aria-label="Pick any colour">
                <input type="color" value={bgColor ?? "#ffffff"} onChange={(event) => setBgColor(event.target.value)} />
              </label>
            </div>
          )}
          {cutout && uploadFormat === "jpeg" && !bgColor && <p className="note">JPG can't be transparent, so this saves as PNG. Pick a background to save as JPG.</p>}

          {cutout && !bgColor && (
            <div className="preview-options" aria-label="Preview background">
              <span>Preview background</span>
              <button type="button" className={previewMode === "auto" ? "selected" : ""} onClick={() => setPreviewMode("auto")}>Auto</button>
              <button type="button" className={previewMode === "checker" ? "selected" : ""} onClick={() => setPreviewMode("checker")}>Transparent</button>
              <button type="button" className={previewMode === "light" ? "selected" : ""} onClick={() => setPreviewMode("light")}>Light</button>
              <button type="button" className={previewMode === "dark" ? "selected" : ""} onClick={() => setPreviewMode("dark")}>Dark</button>
            </div>
          )}

          <div className="processing-status" role="status" aria-live="polite">
            <span className={busy ? "status-pulse active" : "status-pulse"} />
            <span>{status}</span>
            {device && !busy && <span className="device-chip">{LEVELS[usedLevel].name.toUpperCase()} · {device === "webgpu" ? "GPU" : "CPU"}</span>}
          </div>
          {busy && <div className="progress-track"><span style={{ transform: `scaleX(${Math.max(0, Math.min(100, progress)) / 100})` }} /></div>}
          {error && <div className="error-message" role="alert">{error}</div>}
        </section>

      </main>
    </div>
  );
}
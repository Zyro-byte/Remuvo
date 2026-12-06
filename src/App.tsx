import { useEffect, useRef, useState, type ReactNode } from "react";
import { exportPng, releaseSnapCache } from "./cutout";
import Editor, { DEFAULT_EDITS, type Edits } from "./Editor";
import type { Tier } from "./remove.worker";
import { ACCEPT, loadImage } from "./loadImage";
const appIcon = new URL("./assets/remuvo-app-icon.png", import.meta.url).href;

type Device = "webgpu" | "wasm";
type WorkerMessage =
  | { type: "status"; message: string; progress?: number }
  | { type: "error"; message: string }
  | { type: "trying"; tier: Tier }
  | { type: "trying-max" }
  | { type: "max-failed"; network: boolean }
  | { type: "test-failed"; message: string }
  | { type: "done"; mask: Blob; width: number; height: number; device: Device; tier: Tier; max: boolean; remember: boolean; test?: boolean };

// Hidden: open the site with ?model=mobile to try the phone-sized test model.
const TEST_MODEL = new URLSearchParams(location.search).get("model") === "mobile";

// Keep full-resolution canvas work within a safer memory budget on each device.
function maxPixelsForDevice(): number {
  const phone = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
    || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  if (phone || (memory !== undefined && memory <= 4)) return 16_000_000; // 12 MP phone photos must fit
  if (memory !== undefined && memory <= 8) return 24_000_000;
  return 40_000_000;
}
// "v2" drops fallbacks saved while the full model could not load.
const TIER_KEY = "remuvo_model_tier_v2";
const RUNNING_KEY = "remuvo_running_tier";
const LEGACY_RUNNING_KEY = "remove_running_tier";
const TIER_NAMES = ["FULL", "MEDIUM", "SMALL"];
// Set while the second AI runs (1: first model kept, 2: freed). Still there on load means a crash.
const REFINING_KEY = "remuvo_refining";
// Set when this device crashed in the second AI, so it is not started again.
const REFINE_OFF_KEY = "remuvo_refine_off";
// Set once keeping the first model loaded proved too much for this device.
const FREE_KEY = "remuvo_free_model";
// Set while the tap-to-add model loads or runs; still there on load means the page crashed in it.
const SAM_KEY = "remuvo_selecting";
const SAM_OFF_KEY = "remuvo_selecting_off";
// The user's choice of the optional 520 MB model.
const MAX_KEY = "remuvo_max_quality";
// Stored under RUNNING_KEY while that model runs, so a crash turns it off.
const MAX_RUNNING = 3;

// Computers only: the model is far too large for phones.
function canOfferMax() {
  const phone = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
    || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
  return !phone && "gpu" in navigator;
}

// The model needs 16-bit GPU maths, which not every WebGPU computer has.
async function canRunMax() {
  if (!canOfferMax()) return false;
  try {
    const gpu = (navigator as unknown as { gpu: { requestAdapter(): Promise<{ features: { has(name: string): boolean } } | null> } }).gpu;
    return Boolean((await gpu.requestAdapter())?.features.has("shader-f16"));
  } catch { return false; }
}
// Precise masks already have finished edges.
const PRECISE_OPTIONS = { strength: 0, solid: false, sharpen: false };

function readNumber(key: string): number | null {
  try {
    const value = localStorage.getItem(key);
    if (value === null) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) && Number.isInteger(parsed) ? parsed : null;
  } catch { return null; }
}
function writeNumber(key: string, value: number | null) {
  const legacy = key === RUNNING_KEY ? LEGACY_RUNNING_KEY : null;
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(value));
    if (legacy) localStorage.removeItem(legacy);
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
function startingTier(): Tier {
  const phone = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
    || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  // Phones get the smallest model: the 512px BiRefNet crashed the tab on a real phone.
  const byDevice = phone || (memory !== undefined && memory <= 4) ? 2 : 0;
  const saved = readNumber(TIER_KEY);
  const validSaved = saved !== null && saved >= 0 && saved <= 2 ? saved : 0;
  return Math.max(byDevice, validSaved) as Tier;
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
  const matterRef = useRef<Worker | null>(null);
  // Second pass: progress while it runs (null when idle) and its finished mask.
  const [refining, setRefining] = useState<number | null>(null);
  const [preciseMask, setPreciseMask] = useState<ImageBitmap | null>(null);
  const [usePrecise, setUsePrecise] = useState(true);
  const [maxQuality, setMaxQuality] = useState(() => canOfferMax() && readNumber(MAX_KEY) === 1);
  const [usedMax, setUsedMax] = useState(false);
  const [usedTest, setUsedTest] = useState(false);
  const [maxNote, setMaxNote] = useState("");
  const [maxAvailable, setMaxAvailable] = useState(false);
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
  const [tier, setTier] = useState<Tier>(2);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [status, setStatus] = useState("Ready when you are");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [device, setDevice] = useState<Device | null>(null);
  const [previewMode, setPreviewMode] = useState<"checker" | "light" | "dark">("checker");

  function startWorker() {
    const worker = new Worker(new URL("./remove.worker.ts", import.meta.url), { type: "module" });
    workerRef.current = worker;
    worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      const message = event.data;
      if (message.type === "status") {
        setStatus(message.message);
        setProgress(typeof message.progress === "number" ? Math.max(0, Math.min(100, message.progress)) : 0);
      } else if (message.type === "trying") {
        setRunning(RUNNING_KEY, message.tier);
      } else if (message.type === "trying-max") {
        setRunning(RUNNING_KEY, MAX_RUNNING);
      } else if (message.type === "test-failed") {
        setRunning(RUNNING_KEY, null);
        setMaxNote(`Test model failed: ${message.message}. The normal model was used.`);
      } else if (message.type === "max-failed") {
        setRunning(RUNNING_KEY, null);
        if (message.network) {
          setMaxNote("The Max quality model couldn't be downloaded, so the standard model was used.");
        } else {
          writeNumber(MAX_KEY, null);
          setMaxQuality(false);
          setMaxNote("Max quality didn't work on this computer, so it has been turned off and the standard model was used.");
        }
      } else if (message.type === "error") {
        setRunning(RUNNING_KEY, null);
        // A fresh worker releases the memory held by the failed run.
        restartWorker();
        fail(message.message, "Processing stopped");
      } else {
        // Remember a fallback so this device keeps a single model.
        if (!message.max && !message.test && message.remember && message.tier > startingTier()) writeNumber(TIER_KEY, message.tier);
        void showResult(message, jobRef.current);
      }
    };
    // A crashed worker (failed script load, out of memory) never sends a message.
    worker.onerror = (event) => {
      event.preventDefault();
      setRunning(RUNNING_KEY, null);
      restartWorker();
      fail("The AI engine stopped unexpectedly. Please try again, or use a smaller image.", "Processing stopped");
    };
  }

  function stopRefining() {
    matterRef.current?.terminate();
    matterRef.current = null;
    setRunning(REFINING_KEY, null);
    setRefining(null);
  }

  function startRefining(photo: File, mask: Blob, job: number) {
    if (readNumber(REFINE_OFF_KEY)) return;
    // Keep the first model for the next photo, unless that was too much here before.
    const free = readNumber(FREE_KEY) === 1;
    if (free) restartWorker();
    const worker = new Worker(new URL("./matting.worker.ts", import.meta.url), { type: "module" });
    matterRef.current = worker;
    const giveUp = () => {
      if (job !== jobRef.current) return;
      stopRefining();
      if (!free) {
        writeNumber(FREE_KEY, 1);
        restartWorker();
      }
      setStatus("Done · precise edges weren't available this time");
    };
    worker.onmessage = async (event) => {
      if (job !== jobRef.current || matterRef.current !== worker) return;
      const message = event.data;
      if (message.type === "progress") {
        setRefining(message.progress);
      } else if (message.type === "skipped") {
        stopRefining();
        setMaxNote("Edges were already clean, so the precise step was skipped.");
      } else if (message.type === "done") {
        try {
          const bitmap = await createImageBitmap(message.mask);
          if (job !== jobRef.current || matterRef.current !== worker) return bitmap.close();
          setPreciseMask(bitmap);
          setUsePrecise(true);
          stopRefining();
        } catch { giveUp(); }
      } else {
        console.warn("Precise edges failed.", message.message);
        giveUp();
      }
    };
    worker.onerror = (event) => { event.preventDefault(); giveUp(); };
    setRunning(REFINING_KEY, free ? 2 : 1);
    setRefining(0);
    worker.postMessage({ file: photo, mask, strength: DEFAULT_EDITS.strength });
  }

  function mayDiscard() {
    return !editsRef.current.strokes.length || window.confirm("Discard your brush edits?");
  }

  function discardCutout() {
    stopRefining();
    releaseSnapCache();
    setMaxNote("");
    setPreciseMask((current) => { current?.close(); return null; });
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
    const refineCrash = readNumber(REFINING_KEY);
    if (refineCrash !== null) {
      setRunning(REFINING_KEY, null);
      if (refineCrash === 1) {
        writeNumber(FREE_KEY, 1);
        setError("The page closed while making edges precise. From now on the first model is unloaded before that step.");
      } else {
        writeNumber(REFINE_OFF_KEY, 1);
        setError("The page closed while making edges precise, probably out of memory. This step is now off on this device.");
      }
    }
    const crashed = readNumber(RUNNING_KEY) ?? readNumber(LEGACY_RUNNING_KEY);
    if (crashed === MAX_RUNNING) {
      setRunning(RUNNING_KEY, null);
      writeNumber(MAX_KEY, null);
      setMaxQuality(false);
      setError("The page closed while running Max quality, so it has been turned off.");
    } else if (crashed !== null && crashed >= 0 && crashed <= 2) {
      setRunning(RUNNING_KEY, null);
      writeNumber(TIER_KEY, Math.min(2, crashed + 1));
      setError("The last run closed the page, probably out of memory. This device will now use a smaller model. Please try again.");
    }
    // A normal reload or close is not a crash.
    const leaving = () => { writeNumber(RUNNING_KEY, null); writeNumber(REFINING_KEY, null); writeNumber(SAM_KEY, null); };
    window.addEventListener("pagehide", leaving);
    const visibility = () => {
      for (const key of [RUNNING_KEY, REFINING_KEY, SAM_KEY]) writeNumber(key, document.hidden ? null : running.get(key) ?? null);
    };
    document.addEventListener("visibilitychange", visibility);
    // Ask the browser not to evict the downloaded model.
    void navigator.storage?.persist?.().catch(() => {});
    // Stop the browser from opening a file dropped outside the drop area.
    const blockDrop = (event: DragEvent) => event.preventDefault();
    const paste = (event: ClipboardEvent) => pasteRef.current(event);
    window.addEventListener("paste", paste);
    void canRunMax().then(setMaxAvailable);
    window.addEventListener("dragover", blockDrop);
    window.addEventListener("drop", blockDrop);
    return () => {
      window.removeEventListener("pagehide", leaving);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("dragover", blockDrop);
      window.removeEventListener("paste", paste);
      window.removeEventListener("drop", blockDrop);
      workerRef.current?.terminate();
      workerRef.current = null;
      matterRef.current?.terminate();
      matterRef.current = null;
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
      const [original, mask] = await Promise.all([createImageBitmap(currentFile), createImageBitmap(message.mask)]);
      if (job !== jobRef.current) {
        original.close();
        mask.close();
        return;
      }
      setCutout({ original, mask });
      setRunning(RUNNING_KEY, null);
      setTier(message.tier);
      setUsedMax(message.max);
      setUsedTest(!!message.test);
      setDevice(message.device);
      setStatus(`Done · ${message.width.toLocaleString()} × ${message.height.toLocaleString()}`);
      setProgress(100);
      setBusy(false);
      startRefining(currentFile, message.mask, job);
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
    setFile(nextFile);
    setSourceUrl(nextUrl);
    setStatus("Image ready · original resolution will be preserved");
  }

  async function processImage() {
    if (!file || !workerRef.current || busy || !mayDiscard()) return;
    discardCutout();
    setDevice(null);
    const job = ++jobRef.current;
    setError("");
    setBusy(true);
    setProgress(0);
    setStatus("Checking image dimensions…");
    try {
      const bitmap = await createImageBitmap(file);
      const pixels = bitmap.width * bitmap.height;
      bitmap.close();
      if (job !== jobRef.current) return;
      const maxPixels = maxPixelsForDevice();
      if (pixels > maxPixels) {
        throw new Error(`This image is too large for this device. Please use an image under ${Math.round(maxPixels / 1_000_000)} megapixels for reliable browser memory usage.`);
      }
      workerRef.current.postMessage({ file, tier: startingTier(), precise: !readNumber(REFINE_OFF_KEY), max: maxQuality && maxAvailable, test: TEST_MODEL });
      setStatus("Starting the AI model…");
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

  async function download() {
    if (!cutout || !file || saving) return;
    setSaving(true);
    setError("");
    try {
      const blob = await exportPng(
        cutout.original,
        preciseMask && usePrecise ? preciseMask : cutout.mask,
        preciseMask && usePrecise ? PRECISE_OPTIONS : edits,
        edits.strokes
      );
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${file.name.replace(/\.[^.]+$/, "")}-transparent.png`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      // Safari may still be reading the file right after the click.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "PNG export failed.");
    } finally {
      setSaving(false);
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
                <Editor original={cutout.original} mask={preciseMask && usePrecise ? preciseMask : cutout.mask} precise={preciseMask !== null && usePrecise} photo={file!} samOff={samOff} samBlocked={refining !== null} onSamRunning={(running) => setRunning(SAM_KEY, running ? 1 : null)} onSamStart={restartWorker} background={previewMode} edits={edits} onChange={setEdits} />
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

          {file && maxAvailable && (
            <div className="preview-options" aria-label="Model quality">
              <button
                type="button"
                aria-pressed={maxQuality}
                className={maxQuality ? "selected" : ""}
                disabled={busy}
                onClick={() => { writeNumber(MAX_KEY, maxQuality ? null : 1); setMaxQuality(!maxQuality); }}
              >Max quality · 520 MB download</button>
              {cutout && maxQuality !== usedMax && <button type="button" onClick={processImage}>Run again</button>}
            </div>
          )}
          {maxNote && <p className="note" role="status">{maxNote}</p>}

          <div className="editor-actions">
            {file && (busy
              ? <button className="button-quiet" type="button" onClick={cancelProcessing}>Cancel</button>
              : <button className="button-quiet" type="button" onClick={clearImage}><Icon name="refresh" /> Change image</button>)}
            {!file ? (
              <button className="button-primary" type="button" onClick={() => inputRef.current?.click()}><Icon name="upload" /> Choose an image</button>
            ) : cutout ? (
              <button className="button-primary" type="button" onClick={download} disabled={saving}><Icon name="download" /> {saving ? "Preparing PNG…" : "Download PNG"}</button>
            ) : (
              <button className="button-primary" type="button" onClick={processImage} disabled={busy}>
                <Icon name="sparkles" /> {busy ? "Removing background…" : "Remove background"}
              </button>
            )}
          </div>

          {cutout && refining !== null && (
            <div className="refining">
              <span>Making it more precise… you can skip this.</span>
              <div className="progress-track" role="progressbar" aria-label="Making edges precise" aria-valuenow={Math.round(refining)}><span style={{ width: `${refining}%` }} /></div>
              <button className="button-quiet" type="button" onClick={stopRefining}>Skip</button>
            </div>
          )}

          {preciseMask && (
            <div className="preview-options" aria-label="Edge precision">
              <button type="button" aria-pressed={usePrecise} className={usePrecise ? "selected" : ""} onClick={() => setUsePrecise(true)}>Precise edges</button>
              <button type="button" aria-pressed={!usePrecise} className={!usePrecise ? "selected" : ""} onClick={() => setUsePrecise(false)}>First result</button>
            </div>
          )}

          {cutout && (
            <div className="preview-options" aria-label="Preview background">
              <span>Preview background</span>
              <button type="button" className={previewMode === "checker" ? "selected" : ""} onClick={() => setPreviewMode("checker")}>Transparent</button>
              <button type="button" className={previewMode === "light" ? "selected" : ""} onClick={() => setPreviewMode("light")}>Light</button>
              <button type="button" className={previewMode === "dark" ? "selected" : ""} onClick={() => setPreviewMode("dark")}>Dark</button>
            </div>
          )}

          <div className="processing-status" role="status" aria-live="polite">
            <span className={busy ? "status-pulse active" : "status-pulse"} />
            <span>{status}</span>
            {device && !busy && <span className="device-chip">{usedTest ? "TEST" : usedMax ? "MAX" : TIER_NAMES[tier]} · {device === "webgpu" ? "GPU" : "CPU"}</span>}
          </div>
          {busy && <div className="progress-track"><span style={{ width: `${progress}%` }} /></div>}
          {error && <div className="error-message" role="alert">{error}</div>}
        </section>

      </main>
    </div>
  );
}
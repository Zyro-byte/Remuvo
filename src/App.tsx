import { useEffect, useRef, useState, type ReactNode } from "react";
import { ACCEPT, loadImage } from "./loadImage";

type Device = "webgpu" | "wasm";
type WorkerMessage =
  | { type: "status"; message: string; progress?: number }
  | { type: "error"; message: string }
  | { type: "done"; mask: Blob; width: number; height: number; device: Device; gpuFailed: boolean };

const MAX_PIXELS = 40_000_000;
// Set once a device needs the light model, so it only ever keeps that one.
const LIGHT_KEY = "remove_light";
// Present while a run is in progress. Still there on load means the tab crashed.
const RUNNING_KEY = "remove_running";

function readFlag(key: string) {
  try { return localStorage.getItem(key) === "1"; } catch { return false; }
}
function writeFlag(key: string, on: boolean) {
  try { if (on) localStorage.setItem(key, "1"); else localStorage.removeItem(key); } catch {}
}
function prefersLightModel() {
  const phone = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
    || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return phone || (memory !== undefined && memory <= 4) || readFlag(LIGHT_KEY);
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
  const resultUrlRef = useRef("");
  // Bumped on every new run, cancel or image change so late results are ignored.
  const jobRef = useRef(0);
  const [file, setFile] = useState<File | null>(null);
  const [sourceUrl, setSourceUrl] = useState("");
  const [resultUrl, setResultUrl] = useState("");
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
      } else if (message.type === "error") {
        writeFlag(RUNNING_KEY, false);
        // A fresh worker releases the memory held by the failed run.
        restartWorker();
        fail(message.message, "Processing stopped");
      } else {
        if (message.gpuFailed) writeFlag(LIGHT_KEY, true);
        void createExport(message, jobRef.current);
      }
    };
    // A crashed worker (failed script load, out of memory) never sends a message.
    worker.onerror = (event) => {
      event.preventDefault();
      writeFlag(RUNNING_KEY, false);
      restartWorker();
      fail("The AI engine stopped unexpectedly. Please try again, or use a smaller image.", "Processing stopped");
    };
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
    if (readFlag(RUNNING_KEY)) {
      writeFlag(RUNNING_KEY, false);
      writeFlag(LIGHT_KEY, true);
      setError("The last run closed the page, probably out of memory. This device will now use the light model. Please try again.");
    }
    // A normal reload or close is not a crash.
    const leaving = () => writeFlag(RUNNING_KEY, false);
    window.addEventListener("pagehide", leaving);
    // Ask the browser not to evict the downloaded model.
    void navigator.storage?.persist?.().catch(() => {});
    // Stop the browser from opening a file dropped outside the drop area.
    const blockDrop = (event: DragEvent) => event.preventDefault();
    window.addEventListener("dragover", blockDrop);
    window.addEventListener("drop", blockDrop);
    return () => {
      window.removeEventListener("pagehide", leaving);
      window.removeEventListener("dragover", blockDrop);
      window.removeEventListener("drop", blockDrop);
      workerRef.current?.terminate();
      workerRef.current = null;
      if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
      if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current);
    };
  }, []);

  async function createExport(message: Extract<WorkerMessage, { type: "done" }>, job: number) {
    const currentFile = fileRef.current;
    if (!currentFile) {
      setBusy(false);
      return;
    }
    try {
      setStatus("Building your transparent PNG…");
      const [original, mask] = await Promise.all([
        createImageBitmap(currentFile),
        createImageBitmap(message.mask)
      ]);
      const canvas = document.createElement("canvas");
      canvas.width = original.width;
      canvas.height = original.height;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("Your browser could not create an image canvas.");
      context.drawImage(original, 0, 0);
      const imageData = context.getImageData(0, 0, original.width, original.height);

      const maskCanvas = document.createElement("canvas");
      maskCanvas.width = original.width;
      maskCanvas.height = original.height;
      const maskContext = maskCanvas.getContext("2d", { willReadFrequently: true });
      if (!maskContext) throw new Error("Your browser could not create a mask canvas.");
      maskContext.imageSmoothingQuality = "high";
      maskContext.drawImage(mask, 0, 0, original.width, original.height);
      const maskData = maskContext.getImageData(0, 0, original.width, original.height).data;

      for (let index = 0; index < imageData.data.length; index += 4) {
        // Multiply so pixels that were already transparent stay transparent.
        imageData.data[index + 3] = Math.round((imageData.data[index + 3] * maskData[index]) / 255);
      }
      context.putImageData(imageData, 0, 0);
      original.close();
      mask.close();

      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((value) => value ? resolve(value) : reject(new Error("PNG export failed.")), "image/png");
      });
      if (job !== jobRef.current) return;
      if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current);
      const nextUrl = URL.createObjectURL(blob);
      resultUrlRef.current = nextUrl;
      setResultUrl(nextUrl);
      writeFlag(RUNNING_KEY, false);
      setDevice(message.device);
      setStatus(`Done · ${message.width.toLocaleString()} × ${message.height.toLocaleString()}`);
      setProgress(100);
      setBusy(false);
    } catch (cause) {
      if (job !== jobRef.current) return;
      writeFlag(RUNNING_KEY, false);
      fail(cause instanceof Error ? cause.message : "Could not create the transparent PNG.", "Export failed");
    }
  }

  async function chooseFile(picked?: File) {
    if (!picked) return;
    const job = ++jobRef.current;
    setError("");
    let nextFile: File;
    try {
      nextFile = await loadImage(picked, MAX_PIXELS);
    } catch (cause) {
      if (job === jobRef.current) setError(cause instanceof Error ? cause.message : "Could not read this image.");
      return;
    }
    if (job !== jobRef.current) return;
    setError("");
    setDevice(null);
    setProgress(0);
    setResultUrl("");
    if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current);
    resultUrlRef.current = "";
    if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
    const nextUrl = URL.createObjectURL(nextFile);
    sourceUrlRef.current = nextUrl;
    fileRef.current = nextFile;
    setFile(nextFile);
    setSourceUrl(nextUrl);
    setStatus("Image ready · original resolution will be preserved");
  }

  async function processImage() {
    if (!file || !workerRef.current || busy) return;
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
      if (pixels > MAX_PIXELS) {
        throw new Error("This image is very large. Please use an image under 40 megapixels for reliable browser memory usage.");
      }
      writeFlag(RUNNING_KEY, true);
      workerRef.current.postMessage({ file, light: prefersLightModel() });
      setStatus("Starting the AI model…");
    } catch (cause) {
      if (job !== jobRef.current) return;
      fail(cause instanceof Error ? cause.message : "Could not read this image.", "Processing stopped");
    }
  }

  function cancelProcessing() {
    jobRef.current += 1;
    writeFlag(RUNNING_KEY, false);
    restartWorker();
    setBusy(false);
    setProgress(0);
    setStatus("Cancelled");
  }

  function clearImage() {
    jobRef.current += 1;
    if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
    if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current);
    sourceUrlRef.current = "";
    resultUrlRef.current = "";
    fileRef.current = null;
    setFile(null);
    setSourceUrl("");
    setResultUrl("");
    setError("");
    setDevice(null);
    setBusy(false);
    setProgress(0);
    setStatus("Ready when you are");
  }

  function download() {
    if (!resultUrl || !file) return;
    const anchor = document.createElement("a");
    anchor.href = resultUrl;
    anchor.download = `${file.name.replace(/\.[^.]+$/, "")}-transparent.png`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }

  return (
    <div className="app-shell">
      <header className="masthead">
        <a className="wordmark" href="/" aria-label="Remove home">remove</a>
        <nav aria-label="Site">
          <a className="nav-pill" href="https://github.com/Zyro-byte/Remove" target="_blank" rel="noreferrer">Source code <span aria-hidden="true">↗</span></a>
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
            <p>{file ? "Processed on this device." : "Most image formats, up to 40 megapixels."}</p>
          </header>

          {!file ? (
            <button
              type="button"
              className={`dropzone ${dragging ? "dragging" : ""}`}
              onClick={() => inputRef.current?.click()}
            >
              <Icon name="upload" />
              <strong>Drop your image here</strong>
              <span className="drop-subtitle">or <u>browse files</u> from your device</span>
            </button>
          ) : (
            <div className="preview-grid">
              <div className="preview-panel">
                <div className="preview-heading">Original</div>
                <div className="preview-frame original-frame"><img src={sourceUrl} alt="Original image" /></div>
                <div className="preview-meta">{file.name}</div>
              </div>
              <div className="preview-panel">
                <div className="preview-heading">Transparent result</div>
                <div className={`preview-frame result-frame ${previewMode}`}>
                  {resultUrl ? <img src={resultUrl} alt="Image with background removed" /> : <div className="result-placeholder"><Icon name="sparkles" /><span>{busy ? "Working on your image…" : "Your result will appear here"}</span></div>}
                </div>
                <div className="preview-meta">{resultUrl ? "Transparent PNG · original dimensions" : "Waiting for processing"}</div>
              </div>
            </div>
          )}

          <input ref={inputRef} type="file" accept={ACCEPT} hidden onChange={(event) => { chooseFile(event.target.files?.[0]); event.currentTarget.value = ""; }} />

          <div className="editor-actions">
            {file && (busy
              ? <button className="button-quiet" type="button" onClick={cancelProcessing}>Cancel</button>
              : <button className="button-quiet" type="button" onClick={clearImage}><Icon name="refresh" /> Change image</button>)}
            {!file ? (
              <button className="button-primary" type="button" onClick={() => inputRef.current?.click()}><Icon name="upload" /> Choose an image</button>
            ) : resultUrl ? (
              <button className="button-primary" type="button" onClick={download}><Icon name="download" /> Download PNG</button>
            ) : (
              <button className="button-primary" type="button" onClick={processImage} disabled={busy}>
                <Icon name="sparkles" /> {busy ? "Removing background…" : "Remove background"}
              </button>
            )}
          </div>

          {file && resultUrl && (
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
            {device && !busy && <span className="device-chip">{device === "webgpu" ? "WEBGPU" : "LIGHT MODEL"}</span>}
          </div>
          {busy && <div className="progress-track"><span style={{ width: `${progress}%` }} /></div>}
          {error && <div className="error-message" role="alert">{error}</div>}
        </section>

      </main>
    </div>
  );
}
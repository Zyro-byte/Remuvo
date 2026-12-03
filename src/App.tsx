import { useEffect, useRef, useState, type ReactNode } from "react";

type Device = "webgpu" | "wasm";
type WorkerMessage =
  | { type: "status"; message: string; progress?: number }
  | { type: "error"; message: string }
  | { type: "done"; mask: Blob; width: number; height: number; device: Device };

const MAX_PIXELS = 40_000_000;

function Icon({ name }: { name: "upload" | "sparkles" | "download" | "refresh" | "shield" | "image" | "github" }) {
  const paths: Record<string, ReactNode> = {
    upload: <><path d="M12 16V4" /><path d="m7 9 5-5 5 5" /><path d="M4 20h16" /></>,
    sparkles: <><path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z" /><path d="m19 14 .9 2.1L22 17l-2.1.9L19 20l-.9-2.1L16 17l2.1-.9L19 14Z" /></>,
    download: <><path d="M12 4v11" /><path d="m7 10 5 5 5-5" /><path d="M4 20h16" /></>,
    refresh: <><path d="M20 7v5h-5" /><path d="M4 17v-5h5" /><path d="M5.6 9a7 7 0 0 1 11.6-2L20 12M4 12l2.8 5a7 7 0 0 0 11.6-2" /></>,
    shield: <><path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z" /><path d="m9 12 2 2 4-4" /></>,
    image: <><rect x="3" y="3" width="18" height="18" rx="3" /><circle cx="8.5" cy="8.5" r="1.5" /><path d="m21 15-5-5L5 21" /></>,
    github: <><path d="M9 19c-4.3 1.4-4.3-2.5-6-3m12 6v-3.9a3.4 3.4 0 0 0-.9-2.7c3-.3 6.1-1.5 6.1-6.7a5.2 5.2 0 0 0-1.4-3.6 4.8 4.8 0 0 0-.1-3.6S17.5.8 15 2.7a13 13 0 0 0-7 0C5.5.8 4.3 1.5 4.3 1.5a4.8 4.8 0 0 0-.1 3.6 5.2 5.2 0 0 0-1.4 3.6c0 5.2 3.1 6.4 6.1 6.7A3.4 3.4 0 0 0 8 18v4" /></>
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
        fail(message.message, "Processing stopped");
      } else {
        void createExport(message, jobRef.current);
      }
    };
    // A crashed worker (failed script load, out of memory) never sends a message.
    worker.onerror = (event) => {
      event.preventDefault();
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
    // Stop the browser from opening a file dropped outside the drop area.
    const blockDrop = (event: DragEvent) => event.preventDefault();
    window.addEventListener("dragover", blockDrop);
    window.addEventListener("drop", blockDrop);
    return () => {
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
      setDevice(message.device);
      setStatus(`Done · ${message.width.toLocaleString()} × ${message.height.toLocaleString()}`);
      setProgress(100);
      setBusy(false);
    } catch (cause) {
      if (job !== jobRef.current) return;
      fail(cause instanceof Error ? cause.message : "Could not create the transparent PNG.", "Export failed");
    }
  }

  function chooseFile(nextFile?: File) {
    if (!nextFile) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(nextFile.type)) {
      setError("Choose a PNG, JPG or WebP image.");
      return;
    }
    jobRef.current += 1;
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
      workerRef.current.postMessage({ file });
      setStatus("Starting BiRefNet Lite…");
    } catch (cause) {
      if (job !== jobRef.current) return;
      fail(cause instanceof Error ? cause.message : "Could not read this image.", "Processing stopped");
    }
  }

  function cancelProcessing() {
    jobRef.current += 1;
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
      <div className="ambient ambient-one" />
      <div className="ambient ambient-two" />
      <div className="corner corner-tl" aria-hidden="true" />
      <div className="corner corner-br" aria-hidden="true" />
      <header className="site-header">
        <a className="wordmark" href="/" aria-label="Remove home">
          <span className="wordmark-icon"><span /></span>
          <span>remove<span className="wordmark-period">.</span></span>
        </a>
        <div className="header-center"><span className="live-dot" /> FREE · OPEN SOURCE</div>
        <a className="github-link" href="https://github.com/Zyro-byte/Remove" target="_blank" rel="noreferrer"><Icon name="github" /> <span>Source code</span></a>
      </header>

      <main className="page-content">
        <div className={file ? "stage" : "stage split"}>
        <section className="intro">
          <div className="eyebrow"><span className="eyebrow-line" /> PRIVATE AI · RUNS IN YOUR BROWSER</div>
          <h1>Keep what matters.<br /><span>Remove the rest.</span></h1>
          <p>Clean, high-quality transparent images powered by BiRefNet. Your photos stay on your device — no account, no watermark, no upload.</p>
          <div className="feature-pills">
            <span><Icon name="shield" /> Private by design</span>
            <span><Icon name="sparkles" /> AI-powered</span>
            <span><Icon name="image" /> Full-resolution PNG</span>
          </div>
        </section>

        <section
          className="editor-card"
          aria-label="Background remover"
          onDragOver={(event) => { event.preventDefault(); if (!busy) setDragging(true); }}
          onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
          onDrop={(event) => { event.preventDefault(); setDragging(false); if (!busy) chooseFile(event.dataTransfer.files[0]); }}
        >
          <div className="editor-topline">
            <div className="editor-title"><span className="editor-status-dot" /> IMAGE WORKSPACE</div>
            <div className="engine-label">B I R E F N E T <span>·</span> LITE</div>
          </div>

          {!file ? (
            <button
              type="button"
              className={`dropzone ${dragging ? "dragging" : ""}`}
              onClick={() => inputRef.current?.click()}
            >
              <span className="upload-orbit"><Icon name="upload" /></span>
              <strong>Drop your image here</strong>
              <span className="drop-subtitle">or <u>browse files</u> from your device</span>
              <span className="file-types">PNG <i /> JPG <i /> WEBP <i /> UP TO 40 MP</span>
            </button>
          ) : (
            <div className="preview-grid">
              <div className="preview-panel">
                <div className="preview-heading"><span>01</span> ORIGINAL</div>
                <div className="preview-frame original-frame"><img src={sourceUrl} alt="Original image" /></div>
                <div className="preview-meta">{file.name}</div>
              </div>
              <div className="preview-panel">
                <div className="preview-heading"><span>02</span> TRANSPARENT RESULT</div>
                <div className={`preview-frame result-frame ${previewMode}`}>
                  {resultUrl ? <img src={resultUrl} alt="Image with background removed" /> : <div className="result-placeholder"><Icon name="sparkles" /><span>{busy ? "Working on your image…" : "Your result will appear here"}</span></div>}
                </div>
                <div className="preview-meta">{resultUrl ? "Transparent PNG · original dimensions" : "Waiting for processing"}</div>
              </div>
            </div>
          )}

          <input ref={inputRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(event) => { chooseFile(event.target.files?.[0]); event.currentTarget.value = ""; }} />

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
              <span>PREVIEW BACKGROUND</span>
              <button type="button" className={previewMode === "checker" ? "selected" : ""} onClick={() => setPreviewMode("checker")}>Transparent</button>
              <button type="button" className={previewMode === "light" ? "selected" : ""} onClick={() => setPreviewMode("light")}>Light</button>
              <button type="button" className={previewMode === "dark" ? "selected" : ""} onClick={() => setPreviewMode("dark")}>Dark</button>
            </div>
          )}

          <div className="processing-status" role="status" aria-live="polite">
            <span className={busy ? "status-pulse active" : "status-pulse"} />
            <span>{status}</span>
            {device && !busy && <span className="device-chip">{device === "webgpu" ? "WEBGPU" : "WASM CPU"}</span>}
          </div>
          {busy && <div className="progress-track"><span style={{ width: `${progress}%` }} /></div>}
          {error && <div className="error-message" role="alert">{error}</div>}
        </section>

        </div>

        <section className="trust-row">
          <div><Icon name="shield" /><span><strong>Your images stay yours</strong><small>Processing happens locally in your browser.</small></span></div>
          <div><Icon name="sparkles" /><span><strong>No export paywall</strong><small>No watermark or paid export resolution.</small></span></div>
          <div><Icon name="github" /><span><strong>Open source</strong><small>Inspect, fork and self-host the project.</small></span></div>
        </section>

        <footer className="site-footer">
          <span>Made for the simple things.</span>
          <span>REMOVE <i>·</i> POWERED BY BIREFNET LITE</span>
        </footer>
      </main>
    </div>
  );
}
import { useEffect, useRef, useState } from "react";

type WorkerMessage =
  | { type: "status"; message: string }
  | { type: "error"; message: string }
  | { type: "done"; mask: Blob; width: number; height: number; device: "webgpu" | "wasm" };

export default function App() {
  const workerRef = useRef<Worker | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [sourceUrl, setSourceUrl] = useState("");
  const [resultUrl, setResultUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("Your images stay on your device.");
  const [error, setError] = useState("");
  const [device, setDevice] = useState<"webgpu" | "wasm" | null>(null);

  useEffect(() => {
    const worker = new Worker(new URL("./remove.worker.ts", import.meta.url), { type: "module" });
    workerRef.current = worker;
    worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      const message = event.data;
      if (message.type === "status") setStatus(message.message);
      if (message.type === "error") {
        setError(message.message);
        setBusy(false);
        setStatus("Could not process this image.");
      }
      if (message.type === "done") {
        const original = new Image();
        const maskImage = new Image();
        const maskUrl = URL.createObjectURL(message.mask);
        original.onload = () => {
          maskImage.onload = () => {
            const canvas = document.createElement("canvas");
            canvas.width = message.width;
            canvas.height = message.height;
            const context = canvas.getContext("2d", { willReadFrequently: true });
            if (!context) {
              setError("Your browser could not create an image canvas.");
              setBusy(false);
              URL.revokeObjectURL(maskUrl);
              return;
            }
            context.drawImage(original, 0, 0, message.width, message.height);
            const pixels = context.getImageData(0, 0, message.width, message.height);
            const maskCanvas = document.createElement("canvas");
            maskCanvas.width = message.width;
            maskCanvas.height = message.height;
            const maskContext = maskCanvas.getContext("2d", { willReadFrequently: true });
            if (!maskContext) return;
            maskContext.drawImage(maskImage, 0, 0, message.width, message.height);
            const maskPixels = maskContext.getImageData(0, 0, message.width, message.height).data;
            for (let i = 0; i < pixels.data.length; i += 4) {
              pixels.data[i + 3] = maskPixels[i];
            }
            context.putImageData(pixels, 0, 0);
            canvas.toBlob((blob) => {
              if (blob) {
                setResultUrl((previous) => {
                  if (previous) URL.revokeObjectURL(previous);
                  return URL.createObjectURL(blob);
                });
                setDevice(message.device);
                setStatus(`Done · ${message.width} × ${message.height} · ${message.device.toUpperCase()}`);
              } else {
                setError("PNG export failed.");
              }
              setBusy(false);
              URL.revokeObjectURL(maskUrl);
            }, "image/png");
          };
          maskImage.src = maskUrl;
        };
        original.src = sourceUrl;
      }
    };
    return () => {
      worker.terminate();
      workerRef.current = null;
    };
  }, [sourceUrl]);

  useEffect(() => () => {
    if (sourceUrl) URL.revokeObjectURL(sourceUrl);
    if (resultUrl) URL.revokeObjectURL(resultUrl);
  }, [sourceUrl, resultUrl]);

  function chooseFile(nextFile?: File) {
    if (!nextFile) return;
    if (!nextFile.type.startsWith("image/")) {
      setError("Please choose an image file.");
      return;
    }
    setError("");
    setResultUrl("");
    setDevice(null);
    setFile(nextFile);
    setSourceUrl(URL.createObjectURL(nextFile));
    setStatus("Image ready. Remove its background when you're ready.");
  }

  function processImage() {
    if (!file || !workerRef.current || busy) return;
    setError("");
    setBusy(true);
    setStatus("Starting…");
    workerRef.current.postMessage({ file });
  }

  function download() {
    if (!resultUrl) return;
    const link = document.createElement("a");
    link.href = resultUrl;
    link.download = `${file?.name.replace(/\.[^.]+$/, "") ?? "image"}-no-background.png`;
    link.click();
  }

  return (
    <main className="shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="Remove home"><span className="brand-mark">r</span> remove</a>
        <span className="privacy"><span /> 100% on-device processing</span>
        <a className="github" href="https://github.com/Zyro-byte/Remove" target="_blank" rel="noreferrer">GitHub ↗</a>
      </header>

      <section className="hero">
        <div className="eyebrow">FREE · PRIVATE · OPEN SOURCE</div>
        <h1>Backgrounds out.<br /><span>Possibilities in.</span></h1>
        <p>Remove image backgrounds with AI running right in your browser. No uploads, no watermark, no account.</p>
      </section>

      <section className="workspace">
        {!file ? (
          <button className="dropzone" onClick={() => inputRef.current?.click()}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => { event.preventDefault(); chooseFile(event.dataTransfer.files[0]); }}>
            <span className="upload-icon">↑</span>
            <strong>Drop an image here</strong>
            <span>or click to browse · PNG, JPG, WEBP</span>
            <small>Your image never leaves your device</small>
          </button>
        ) : (
          <div className="preview-grid">
            <div className="preview-card">
              <div className="preview-label">ORIGINAL</div>
              <div className="preview-image"><img src={sourceUrl} alt="Original upload" /></div>
            </div>
            <div className="preview-card">
              <div className="preview-label">TRANSPARENT RESULT</div>
              <div className="preview-image checker">
                {resultUrl ? <img src={resultUrl} alt="Background removed" /> : <div className="empty-result">{busy ? "Working…" : "Your result appears here"}</div>}
              </div>
            </div>
          </div>
        )}

        <input ref={inputRef} type="file" accept="image/png,image/jpeg,image/webp" hidden
          onChange={(event) => chooseFile(event.target.files?.[0])} />

        <div className="actions">
          {file ? <>
            <button className="secondary-button" onClick={() => { setFile(null); setSourceUrl(""); setResultUrl(""); setError(""); setStatus("Your images stay on your device."); }}>Choose another</button>
            <button className="primary-button" disabled={busy} onClick={resultUrl ? download : processImage}>
              {busy ? "Removing background…" : resultUrl ? "↓ Download PNG" : "Remove background"}
            </button>
          </> : <button className="primary-button" onClick={() => inputRef.current?.click()}>Choose an image</button>}
        </div>
        <div className="status" role="status">{busy && <span className="spinner" />}{status}</div>
        {error && <div className="error" role="alert">{error}</div>}
      </section>

      <footer>
        <span>Made to keep background removal simple.</span>
        <span>{device ? `Processed locally with ${device.toUpperCase()}` : "Powered by BiRefNet Lite"}</span>
      </footer>
    </main>
  );
}
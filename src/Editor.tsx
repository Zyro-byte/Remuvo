import { useEffect, useRef, useState, type PointerEvent } from "react";
import { compose, drawBase, hasArea, type MaskOptions, type Stroke } from "./cutout";

// The on-screen copy is capped to stay responsive; the export is always full size.
const PREVIEW_SIDE = 1400;

export type Edits = MaskOptions & { strokes: Stroke[] };
// By default the AI's soft mask is used as it is. The edge options are opt-in.
export const DEFAULT_EDITS: Edits = { strength: 0, solid: false, sharpen: false, tidy: false, strokes: [] };
const HARD_STRENGTH = 50;
type Tool = "move" | "erase" | "restore" | "remove-area" | "fill-area" | "add-mask";
const ZOOMS = [1, 2, 4];

type Props = {
  original: ImageBitmap;
  mask: ImageBitmap;
  background: string;
  /** A chosen background colour, or null for the preview background. */
  fill: string | null;
  /** The mask already has finished edges, so they must not be hardened or snapped. */
  /** The photo file, for the selection model. */
  photo: File;
  /** The selection model crashed this device before. */
  samOff: boolean;
  onSamRunning: (running: boolean) => void;
  onSamStart: () => void;
  onSamReset: () => void;
  edits: Edits;
  onChange: (edits: Edits) => void;
};

export default function Editor({ original, mask, background, fill, photo, samOff, onSamRunning, onSamStart, onSamReset, edits, onChange }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const baseRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef<{ id: number; stroke: Stroke } | null>(null);
  const [tool, setTool] = useState<Tool>("move");
  const [brush, setBrush] = useState(40);
  const [past, setPast] = useState<Edits[]>([]);
  const [future, setFuture] = useState<Edits[]>([]);
  const [hint, setHint] = useState("");
  const samRef = useRef<Worker | null>(null);
  // Every outline made here, freed when the editor closes.
  const masksRef = useRef<ImageBitmap[]>([]);
  const [sam, setSam] = useState<"idle" | "loading" | "ready">("idle");
  const [picking, setPicking] = useState(false);
  const editsRef = useRef(edits);
  editsRef.current = edits;
  const [zoom, setZoom] = useState(1);
  const fitRef = useRef({ width: 0, height: 0 });
  const ringRef = useRef<HTMLDivElement>(null);
  const tapRef = useRef<{ id: number; x: number; y: number } | null>(null);
  const isBrush = tool === "erase" || tool === "restore";
  const isTap = tool === "remove-area" || tool === "fill-area" || tool === "add-mask";

  // Outline of the brush under the pointer.
  function showRing(event: PointerEvent<HTMLCanvasElement>) {
    const ring = ringRef.current;
    if (!ring || !isBrush) return;
    ring.style.display = "block";
    ring.style.left = `${event.clientX}px`;
    ring.style.top = `${event.clientY}px`;
    ring.style.width = ring.style.height = `${brush}px`;
  }
  const hideRing = () => { if (ringRef.current) ringRef.current.style.display = "none"; };

  function stopSam() {
    samRef.current?.terminate();
    samRef.current = null;
    onSamRunning(false);
    setSam("idle");
    setPicking(false);
  }
  // Leaving the editor (a new photo) frees the selection model.
  useEffect(() => () => { samRef.current?.terminate(); onSamRunning(false); masksRef.current.forEach((bitmap) => bitmap.close()); masksRef.current = []; }, []);

  function startSam() {
    if (samRef.current) return;
    // Free the first model's memory before this one loads.
    onSamStart();
    onSamRunning(true);
    setSam("loading");
    setHint("Loading the selection model. The first time it downloads.");
    const worker = new Worker(new URL("./sam.worker.ts", import.meta.url), { type: "module" });
    samRef.current = worker;
    worker.onmessage = async (event) => {
      if (samRef.current !== worker) return;
      const message = event.data;
      if (message.type === "progress") {
        setHint(`Loading the selection model… ${Math.round(message.progress)}%`);
      } else if (message.type === "ready") {
        onSamRunning(false);
        setSam("ready");
        setHint("Tap something the AI missed to add it back.");
      } else if (message.type === "mask") {
        onSamRunning(false);
        setPicking(false);
        if (!message.mask) return setHint("Couldn't outline anything there. Try tapping the middle of it.");
        try {
          const bitmap = await createImageBitmap(message.mask);
          masksRef.current.push(bitmap);
          setHint("");
          const current = editsRef.current;
          applyEdits({ ...current, strokes: [...current.strokes, { mode: "add-mask", size: 0, points: [], mask: bitmap, box: message.box }] });
        } catch { setHint("Couldn't use that outline."); }
      } else {
        console.warn("Selection model failed.", message.message);
        stopSam();
        setHint("The selection model couldn't run here. The other tools still work.");
      }
    };
    worker.onerror = (event) => {
      event.preventDefault();
      stopSam();
      setHint("The selection model couldn't run here. The other tools still work.");
    };
    worker.postMessage({ type: "load", photo });
  }

  function chooseTool(next: Tool) {
    setTool(next);
    setHint("");
    hideRing();
    if (next === "add-mask") {
      if (samOff) { onSamReset(); setHint("Tap add is on again. Tap it once more to load it."); setTool("move"); }
      else if (sam === "idle") startSam();
      else if (sam === "ready") setHint("Tap something the AI missed to add it back.");
    }
  }

  function chooseZoom(next: number) {
    const canvas = canvasRef.current;
    if (canvas && zoom === 1) {
      const box = canvas.getBoundingClientRect();
      fitRef.current = { width: box.width, height: box.height };
    }
    setZoom(next);
  }

  function applyEdits(next: Edits) {
    setPast((items) => [...items.slice(-99), edits]);
    setFuture([]);
    onChange(next);
  }

  function undo() {
    if (!past.length) return;
    const previous = past[past.length - 1];
    setPast((items) => items.slice(0, -1));
    setFuture((items) => [edits, ...items]);
    onChange(previous);
  }

  function redo() {
    if (!future.length) return;
    const next = future[0];
    setFuture((items) => items.slice(1));
    setPast((items) => [...items, edits]);
    onChange(next);
  }

  const canRevert = edits.strokes.length > 0 || edits.solid || edits.sharpen || edits.tidy;

  const scale = Math.min(1, PREVIEW_SIDE / Math.max(original.width, original.height));
  const width = Math.max(1, Math.round(original.width * scale));
  const height = Math.max(1, Math.round(original.height * scale));

  // Before/after: the left part of the picture shows the original photo.
  const [split, setSplit] = useState<number | null>(null);
  const splitRef = useRef<number | null>(null);
  splitRef.current = split;

  function redraw(strokes: Stroke[]) {
    const canvas = canvasRef.current;
    if (!canvas || !baseRef.current) return;
    compose(canvas, baseRef.current, original, strokes);
    const at = splitRef.current;
    if (at === null) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    const x = Math.round((canvas.width * at) / 100);
    context.save();
    context.beginPath();
    context.rect(0, 0, x, canvas.height);
    context.clip();
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(original, 0, 0, canvas.width, canvas.height);
    context.restore();
    context.fillStyle = "#fff";
    context.fillRect(Math.max(0, x - 1), 0, 2, canvas.height);
  }
  useEffect(() => redraw(edits.strokes), [split]);

  // iOS caps total canvas memory and frees it late unless the size is zeroed.
  // Declared before the drawing effect: React's development mode runs this
  // cleanup and then mounts again, so the size has to be restored before drawing.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas) {
      canvas.width = width;
      canvas.height = height;
    }
    return () => {
      for (const item of [canvas, baseRef.current]) if (item) item.width = item.height = 0;
    };
  }, [width, height]);

  useEffect(() => {
    const base = baseRef.current ?? document.createElement("canvas");
    base.width = width;
    base.height = height;
    baseRef.current = base;
    drawBase(base, original, mask, edits);
    redraw(edits.strokes);
  }, [original, mask, edits.strength, edits.solid, edits.sharpen, edits.tidy]);

  useEffect(() => redraw(edits.strokes), [edits.strokes]);

  function pointAt(event: PointerEvent<HTMLCanvasElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    return {
      x: ((event.clientX - box.left) / box.width) * original.width,
      y: ((event.clientY - box.top) / box.height) * original.height
    };
  }

  function start(event: PointerEvent<HTMLCanvasElement>) {
    if (split !== null || tool === "move" || drawingRef.current) return;
    if (tool === "remove-area" || tool === "fill-area" || tool === "add-mask") {
      tapRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
      return;
    }
    showRing(event);
    event.currentTarget.setPointerCapture(event.pointerId);
    const box = event.currentTarget.getBoundingClientRect();
    // Brush size is chosen in screen pixels, stored in image pixels.
    const size = brush * (original.width / box.width);
    drawingRef.current = { id: event.pointerId, stroke: { mode: tool, size, points: [pointAt(event)] } };
    redraw([...edits.strokes, drawingRef.current.stroke]);
  }

  function tap(event: PointerEvent<HTMLCanvasElement>) {
    const from = tapRef.current;
    tapRef.current = null;
    if (tool !== "remove-area" && tool !== "fill-area" && tool !== "add-mask") return;
    // A finger that moved was scrolling, not tapping.
    if (!from || from.id !== event.pointerId || Math.hypot(event.clientX - from.x, event.clientY - from.y) > 10) return;
    const point = pointAt(event);
    if (tool === "add-mask") {
      if (sam !== "ready" || picking) return setHint(sam === "ready" ? "Working on the last tap…" : "The selection model is still loading.");
      setPicking(true);
      setHint("Outlining…");
      onSamRunning(true);
      samRef.current?.postMessage({ type: "pick", x: point.x / original.width, y: point.y / original.height });
      return;
    }
    if (!canvasRef.current || !hasArea(canvasRef.current, tool, point.x * scale, point.y * scale)) {
      setHint(tool === "fill-area" ? "Nothing to fill there. Tap inside a hole surrounded by the subject." : "Nothing to remove there.");
      return;
    }
    setHint("");
    applyEdits({ ...edits, strokes: [...edits.strokes, { mode: tool, size: 0, points: [point] }] });
  }

  function move(event: PointerEvent<HTMLCanvasElement>) {
    showRing(event);
    const drawing = drawingRef.current;
    if (!drawing || drawing.id !== event.pointerId) return;
    drawing.stroke.points.push(pointAt(event));
    redraw([...edits.strokes, drawing.stroke]);
  }

  function end(event: PointerEvent<HTMLCanvasElement>) {
    if (event.pointerType === "touch") hideRing();
    if (isTap) return tap(event);
    const drawing = drawingRef.current;
    if (!drawing || drawing.id !== event.pointerId) return;
    drawingRef.current = null;
    applyEdits({ ...edits, strokes: [...edits.strokes, drawing.stroke] });
  }

  function cancel(event: PointerEvent<HTMLCanvasElement>) {
    hideRing();
    tapRef.current = null;
    const drawing = drawingRef.current;
    if (!drawing || drawing.id !== event.pointerId) return;
    drawingRef.current = null;
    redraw(edits.strokes);
  }

  const tools: [Tool, string][] = [["move", "Move"], ["erase", "Erase"], ["restore", "Restore"], ["remove-area", "Tap remove"], ["fill-area", "Tap fill"], ["add-mask", samOff ? "Tap add (off)" : "Tap add"]];

  return (
    <div className="editor">
      <div
        className={`edit-frame result-frame ${fill ? "" : background} ${zoom > 1 ? "zoomed" : ""}`}
        style={{ ...(zoom > 1 ? { height: fitRef.current.height + 2 } : {}), ...(fill ? { background: fill } : {}) }}
      >
        <canvas
          ref={canvasRef}
          width={width}
          height={height}
          className={isBrush ? "painting" : isTap ? "tapping" : ""}
          style={zoom > 1 ? { width: fitRef.current.width * zoom, height: fitRef.current.height * zoom } : undefined}
          onPointerLeave={hideRing}
          aria-label="Image with background removed"
          onPointerDown={start}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={cancel}
        />
      </div>
      <div ref={ringRef} className="brush-ring" aria-hidden="true" />

      {split !== null && (
        <label className="slider">
          <span>Before ↔ After</span>
          <input type="range" min={0} max={100} value={split} onChange={(event) => setSplit(Number(event.target.value))} />
        </label>
      )}

      <div className="preview-options" aria-label="Zoom">
        <span>Zoom</span>
        {ZOOMS.map((level) => (
          <button key={level} type="button" aria-pressed={zoom === level} className={zoom === level ? "selected" : ""} onClick={() => chooseZoom(level)}>{level}×</button>
        ))}
        {zoom > 1 && <span>Use Move to scroll around.</span>}
      </div>

      <div className="preview-options" aria-label="Brush tools">
        {tools.map(([value, label]) => (
          <button key={value} type="button" aria-pressed={tool === value} className={tool === value ? "selected" : ""} onClick={() => chooseTool(value)}>{label}</button>
        ))}
        <button type="button" disabled={!past.length} onClick={undo}>Undo</button>
        <button type="button" disabled={!future.length} onClick={redo}>Redo</button>
        <button type="button" disabled={!canRevert} onClick={() => applyEdits(DEFAULT_EDITS)}>Revert</button>
        <button type="button" aria-pressed={split !== null} className={split !== null ? "selected" : ""} onClick={() => setSplit(split === null ? 50 : null)}>Compare</button>
      </div>

      <div className="preview-options" aria-label="Edge options">
        <span>Edges</span>
        <button type="button" aria-pressed={edits.solid} className={edits.solid ? "selected" : ""} onClick={() => applyEdits({ ...edits, solid: !edits.solid, strength: edits.solid ? 0 : HARD_STRENGTH })}>Hard</button>
        <button type="button" aria-pressed={edits.sharpen} className={edits.sharpen ? "selected" : ""} onClick={() => applyEdits({ ...edits, sharpen: !edits.sharpen })}>Sharpen</button>
        <button type="button" aria-pressed={edits.tidy} className={edits.tidy ? "selected" : ""} onClick={() => applyEdits({ ...edits, tidy: !edits.tidy })}>Clean up</button>
      </div>

      {hint && <p className="note" role="status">{hint}</p>}

      {isBrush && (
        <label className="slider">
          <span>Brush size</span>
          <input type="range" min={8} max={100} value={brush} onChange={(event) => setBrush(Number(event.target.value))} />
        </label>
      )}
    </div>
  );
}

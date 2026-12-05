import { useEffect, useRef, useState, type PointerEvent } from "react";
import { compose, drawBase, type MaskOptions, type Stroke } from "./cutout";

// The on-screen copy is capped to stay responsive; the export is always full size.
const PREVIEW_SIDE = 1400;

export type Edits = MaskOptions & { strokes: Stroke[] };
export const DEFAULT_EDITS: Edits = { strength: 100, solid: true, sharpen: true, strokes: [] };
type Tool = "move" | "erase" | "restore";

type Props = {
  original: ImageBitmap;
  mask: ImageBitmap;
  background: string;
  /** The mask already has finished edges, so they must not be hardened or snapped. */
  precise: boolean;
  edits: Edits;
  onChange: (edits: Edits) => void;
};

export default function Editor({ original, mask, background, precise, edits, onChange }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const baseRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef<{ id: number; stroke: Stroke } | null>(null);
  const [tool, setTool] = useState<Tool>("move");
  const [brush, setBrush] = useState(40);
  const [past, setPast] = useState<Edits[]>([]);
  const [future, setFuture] = useState<Edits[]>([]);

  function applyEdits(next: Edits) {
    setPast((items) => [...items.slice(-99), edits]);
    setFuture([]);
    onChange(next);
  }

  // One drag of the strength slider is one undo step, not one per tick.
  const slidingRef = useRef(false);
  const endSlide = () => { slidingRef.current = false; };

  function slide(strength: number) {
    const next = { ...edits, strength };
    if (slidingRef.current) onChange(next);
    else applyEdits(next);
    slidingRef.current = true;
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

  const canRevert = edits.strokes.length > 0 || edits.strength !== DEFAULT_EDITS.strength || !edits.solid || !edits.sharpen;

  const scale = Math.min(1, PREVIEW_SIDE / Math.max(original.width, original.height));
  const width = Math.max(1, Math.round(original.width * scale));
  const height = Math.max(1, Math.round(original.height * scale));

  function redraw(strokes: Stroke[]) {
    if (canvasRef.current && baseRef.current) compose(canvasRef.current, baseRef.current, original, strokes);
  }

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
    drawBase(base, original, mask, precise ? { ...edits, solid: false, sharpen: false } : edits);
    redraw(edits.strokes);
  }, [original, mask, precise, edits.strength, edits.solid, edits.sharpen]);

  useEffect(() => redraw(edits.strokes), [edits.strokes]);

  function pointAt(event: PointerEvent<HTMLCanvasElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    return {
      x: ((event.clientX - box.left) / box.width) * original.width,
      y: ((event.clientY - box.top) / box.height) * original.height
    };
  }

  function start(event: PointerEvent<HTMLCanvasElement>) {
    if (tool === "move" || drawingRef.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const box = event.currentTarget.getBoundingClientRect();
    // Brush size is chosen in screen pixels, stored in image pixels.
    const size = brush * (original.width / box.width);
    drawingRef.current = { id: event.pointerId, stroke: { mode: tool, size, points: [pointAt(event)] } };
    redraw([...edits.strokes, drawingRef.current.stroke]);
  }

  function move(event: PointerEvent<HTMLCanvasElement>) {
    const drawing = drawingRef.current;
    if (!drawing || drawing.id !== event.pointerId) return;
    drawing.stroke.points.push(pointAt(event));
    redraw([...edits.strokes, drawing.stroke]);
  }

  function end(event: PointerEvent<HTMLCanvasElement>) {
    const drawing = drawingRef.current;
    if (!drawing || drawing.id !== event.pointerId) return;
    drawingRef.current = null;
    applyEdits({ ...edits, strokes: [...edits.strokes, drawing.stroke] });
  }

  function cancel(event: PointerEvent<HTMLCanvasElement>) {
    const drawing = drawingRef.current;
    if (!drawing || drawing.id !== event.pointerId) return;
    drawingRef.current = null;
    redraw(edits.strokes);
  }

  const tools: [Tool, string][] = [["move", "Move"], ["erase", "Erase"], ["restore", "Restore"]];

  return (
    <div className="editor">
      <div className={`edit-frame result-frame ${background}`}>
        <canvas
          ref={canvasRef}
          width={width}
          height={height}
          className={tool === "move" ? "" : "painting"}
          aria-label="Image with background removed"
          onPointerDown={start}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={cancel}
        />
      </div>

      <div className="preview-options" aria-label="Brush tools">
        {tools.map(([value, label]) => (
          <button key={value} type="button" aria-pressed={tool === value} className={tool === value ? "selected" : ""} onClick={() => setTool(value)}>{label}</button>
        ))}
        <button type="button" disabled={!past.length} onClick={undo}>Undo</button>
        <button type="button" disabled={!future.length} onClick={redo}>Redo</button>
        <button type="button" disabled={!canRevert} onClick={() => applyEdits(DEFAULT_EDITS)}>Revert</button>
      </div>

      {!precise && <div className="preview-options" aria-label="Edge settings">
        <button type="button" aria-pressed={edits.solid} className={edits.solid ? "selected" : ""} onClick={() => applyEdits({ ...edits, solid: !edits.solid })}>Solid cutout</button>
        <button type="button" aria-pressed={edits.sharpen} className={edits.sharpen ? "selected" : ""} onClick={() => applyEdits({ ...edits, sharpen: !edits.sharpen })}>Sharpen edges</button>
      </div>}

      {tool !== "move" && (
        <label className="slider">
          <span>Brush size</span>
          <input type="range" min={8} max={100} value={brush} onChange={(event) => setBrush(Number(event.target.value))} />
        </label>
      )}
      <label className="slider">
        <span>Cutout: keep less ↔ keep more</span>
        <input type="range" min={-100} max={100} step={5} value={edits.strength} onChange={(event) => slide(Number(event.target.value))} onPointerUp={endSlide} onPointerCancel={endSlide} onKeyUp={endSlide} onBlur={endSlide} />
      </label>
    </div>
  );
}

export type Point = { x: number; y: number };
export type Stroke = { mode: "erase" | "restore"; size: number; points: Point[] };

/**
 * Remaps the AI mask. Negative strength removes faint areas, positive makes them solid.
 * Range: -100 to 100.
 */
export function adjustAlpha(value: number, strength: number) {
  const amount = (Math.abs(strength) / 100) * 0.85;
  if (strength < 0) return Math.max(0, (value / 255 - amount) / (1 - amount)) * 255;
  return Math.min(1, value / 255 / (1 - amount)) * 255;
}

function context2d(canvas: HTMLCanvasElement) {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Your browser could not create an image canvas.");
  return context;
}

function sizedCanvas(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/** The photo with the adjusted AI mask applied, before any brush strokes. */
export function drawBase(target: HTMLCanvasElement, original: ImageBitmap, mask: ImageBitmap, strength: number) {
  const { width, height } = target;
  const context = context2d(target);
  context.clearRect(0, 0, width, height);
  context.drawImage(original, 0, 0, width, height);
  const image = context.getImageData(0, 0, width, height);

  const maskCanvas = sizedCanvas(width, height);
  const maskContext = context2d(maskCanvas);
  maskContext.imageSmoothingQuality = "high";
  maskContext.drawImage(mask, 0, 0, width, height);
  const alpha = maskContext.getImageData(0, 0, width, height).data;
  maskCanvas.width = maskCanvas.height = 0; // Release the memory early (matters on iOS).

  const table = Array.from({ length: 256 }, (_, value) => adjustAlpha(value, strength));
  for (let i = 0; i < image.data.length; i += 4) {
    // Multiply so pixels that were already transparent stay transparent.
    image.data[i + 3] = Math.round((image.data[i + 3] * table[alpha[i]]) / 255);
  }
  context.putImageData(image, 0, 0);
}

/** Draws the base cutout plus strokes. Stroke coordinates are in original image pixels. */
export function compose(target: HTMLCanvasElement, base: HTMLCanvasElement, original: ImageBitmap, strokes: Stroke[]) {
  const context = context2d(target);
  const scale = target.width / original.width;
  context.globalCompositeOperation = "source-over";
  context.clearRect(0, 0, target.width, target.height);
  context.drawImage(base, 0, 0);
  if (!strokes.length) return;

  let source: HTMLCanvasElement | null = null;
  let pattern: CanvasPattern | null = null;
  if (strokes.some((stroke) => stroke.mode === "restore")) {
    source = sizedCanvas(target.width, target.height);
    context2d(source).drawImage(original, 0, 0, target.width, target.height);
    pattern = context.createPattern(source, "no-repeat");
  }

  context.lineCap = "round";
  context.lineJoin = "round";
  for (const stroke of strokes) {
    context.globalCompositeOperation = stroke.mode === "erase" ? "destination-out" : "source-over";
    context.strokeStyle = stroke.mode === "erase" ? "#000" : (pattern as CanvasPattern);
    context.lineWidth = stroke.size * scale;
    context.beginPath();
    const [first, ...rest] = stroke.points;
    context.moveTo(first.x * scale, first.y * scale);
    // A single tap still needs a segment to paint a dot.
    for (const point of rest.length ? rest : [first]) context.lineTo(point.x * scale, point.y * scale);
    context.stroke();
  }
  context.globalCompositeOperation = "source-over";
  if (source) source.width = source.height = 0;
}

/** Renders the final PNG at the original size. */
export async function exportPng(original: ImageBitmap, mask: ImageBitmap, strength: number, strokes: Stroke[]) {
  const base = sizedCanvas(original.width, original.height);
  drawBase(base, original, mask, strength);
  const target = sizedCanvas(original.width, original.height);
  compose(target, base, original, strokes);
  base.width = base.height = 0;
  const blob = await new Promise<Blob | null>((resolve) => target.toBlob(resolve, "image/png"));
  target.width = target.height = 0;
  if (!blob) throw new Error("PNG export failed.");
  return blob;
}

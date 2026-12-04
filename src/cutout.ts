import { snapToEdges, solidAlpha } from "./refine";

// Edge snapping runs at this size to keep memory use low.
const SNAP_SIDE = 1536;

export type MaskOptions = { strength: number; solid: boolean; sharpen: boolean };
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

function snappedMask(original: ImageBitmap, mask: ImageBitmap) {
  const scale = Math.min(1, SNAP_SIDE / Math.max(original.width, original.height));
  const width = Math.max(1, Math.round(original.width * scale));
  const height = Math.max(1, Math.round(original.height * scale));
  const photo = sizedCanvas(width, height);
  context2d(photo).drawImage(original, 0, 0, width, height);
  const result = sizedCanvas(width, height);
  const context = context2d(result);
  context.imageSmoothingQuality = "high";
  context.drawImage(mask, 0, 0, width, height);
  const data = context.getImageData(0, 0, width, height);
  snapToEdges(context2d(photo).getImageData(0, 0, width, height).data, data.data, width, height);
  context.putImageData(data, 0, 0);
  photo.width = photo.height = 0;
  return result;
}

/** The photo with the adjusted AI mask applied, before any brush strokes. */
export function drawBase(target: HTMLCanvasElement, original: ImageBitmap, mask: ImageBitmap, options: MaskOptions) {
  const { width, height } = target;
  const context = context2d(target);
  context.clearRect(0, 0, width, height);
  context.drawImage(original, 0, 0, width, height);
  const image = context.getImageData(0, 0, width, height);

  const snapped = options.sharpen ? snappedMask(original, mask) : null;
  const maskCanvas = sizedCanvas(width, height);
  const maskContext = context2d(maskCanvas);
  maskContext.imageSmoothingQuality = "high";
  maskContext.drawImage(snapped ?? mask, 0, 0, width, height);
  const alpha = maskContext.getImageData(0, 0, width, height).data;
  maskCanvas.width = maskCanvas.height = 0; // Release the memory early (matters on iOS).
  if (snapped) snapped.width = snapped.height = 0;

  const table = Array.from({ length: 256 }, (_, value) => {
    const adjusted = adjustAlpha(value, options.strength);
    return options.solid ? solidAlpha(adjusted) : adjusted;
  });
  for (let i = 0; i < image.data.length; i += 4) {
    // Multiply so pixels that were already transparent stay transparent.
    image.data[i + 3] = Math.round((image.data[i + 3] * table[alpha[i]]) / 255);
  }
  context.putImageData(image, 0, 0);
}

/** Paints brush strokes onto an existing cutout. Coordinates use original image pixels. */
function paintStrokes(target: HTMLCanvasElement, original: ImageBitmap, strokes: Stroke[]) {
  if (!strokes.length) return;
  const context = context2d(target);
  const scale = target.width / original.width;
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
    if (!stroke.points.length) continue;
    context.globalCompositeOperation = stroke.mode === "erase" ? "destination-out" : "source-over";
    context.strokeStyle = stroke.mode === "erase" ? "#000" : (pattern as CanvasPattern);
    context.lineWidth = stroke.size * scale;
    context.beginPath();
    const [first, ...rest] = stroke.points;
    context.moveTo(first.x * scale, first.y * scale);
    for (const point of rest.length ? rest : [first]) context.lineTo(point.x * scale, point.y * scale);
    context.stroke();
  }
  context.globalCompositeOperation = "source-over";
  if (source) source.width = source.height = 0;
}

/** Draws the base cutout plus strokes. Stroke coordinates are in original image pixels. */
export function compose(target: HTMLCanvasElement, base: HTMLCanvasElement, original: ImageBitmap, strokes: Stroke[]) {
  const context = context2d(target);
  context.globalCompositeOperation = "source-over";
  context.clearRect(0, 0, target.width, target.height);
  context.drawImage(base, 0, 0);
  paintStrokes(target, original, strokes);
}

/** Renders the final PNG at the original size using a single full-size canvas. */
export async function exportPng(original: ImageBitmap, mask: ImageBitmap, options: MaskOptions, strokes: Stroke[]) {
  const target = sizedCanvas(original.width, original.height);
  try {
    drawBase(target, original, mask, options);
    paintStrokes(target, original, strokes);
    const blob = await new Promise<Blob | null>((resolve) => target.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("PNG export failed.");
    return blob;
  } finally {
    target.width = target.height = 0;
  }
}

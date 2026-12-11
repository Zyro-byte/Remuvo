import { cleanEdgeColour, snapToEdges, solidAlpha, tidyAlpha } from "./refine";

// Guided edge refinement uses more memory at higher resolution. Only high-RAM
// devices opt into 2048px; unknown/low-memory devices keep the 1536px ceiling.
export function edgeRefinementSide(deviceMemory?: number) {
  return typeof deviceMemory === "number" && deviceMemory >= 8 ? 2048 : 1536;
}
const deviceMemory = typeof navigator === "undefined"
  ? undefined
  : (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
const SNAP_SIDE = edgeRefinementSide(deviceMemory);

export type MaskOptions = { strength: number; solid: boolean; sharpen: boolean; tidy: boolean };
export type Point = { x: number; y: number };
// "-area" modes act on the whole connected patch under one tapped point.
export type Stroke = {
  mode: "erase" | "restore" | "remove-area" | "fill-area" | "add-mask";
  size: number;
  points: Point[];
  /** "add-mask": an outline from the selection model, and where it sits (0 to 1). */
  mask?: ImageBitmap;
  box?: [number, number, number, number];
};
// Patches are found at this size, so the preview and the export agree.
const AREA_SIDE = 1400;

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
  // The export worker has no document. The two canvas types behave the same for everything used here.
  const canvas = typeof document === "undefined"
    ? (new OffscreenCanvas(width, height) as unknown as HTMLCanvasElement)
    : document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

// Edge snapping is slow, and does not depend on the slider, so keep the last one.
let snapCache: { original: ImageBitmap; mask: ImageBitmap; canvas: HTMLCanvasElement } | null = null;

export function releaseSnapCache() {
  if (snapCache) snapCache.canvas.width = snapCache.canvas.height = 0;
  snapCache = null;
}

function snappedMask(original: ImageBitmap, mask: ImageBitmap) {
  if (snapCache?.original === original && snapCache.mask === mask) return snapCache.canvas;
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
  releaseSnapCache();
  snapCache = { original, mask, canvas: result };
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

  const table = Array.from({ length: 256 }, (_, value) => {
    const adjusted = adjustAlpha(value, options.strength);
    return options.solid ? solidAlpha(adjusted) : adjusted;
  });
  for (let i = 0; i < image.data.length; i += 4) {
    // Multiply so pixels that were already transparent stay transparent.
    image.data[i + 3] = Math.round((image.data[i + 3] * table[alpha[i]]) / 255);
  }
  // Optional: remove loose specks and fill small holes. It can also delete real detail,
  // so it is off by default. Brush edits come after.
  if (options.tidy) tidyAlpha(image.data, width, height);
  cleanEdgeColour(image.data, width, height);
  context.putImageData(image, 0, 0);
}

/**
 * The connected patch under a point: the visible blob to remove, or the hole to
 * fill. Returns null if there is nothing to do there. A "hole" that reaches the
 * picture border is the background, so it is never filled.
 */
function findArea(target: HTMLCanvasElement, mode: "remove-area" | "fill-area", x: number, y: number) {
  const scale = Math.min(1, AREA_SIDE / Math.max(target.width, target.height));
  const width = Math.max(1, Math.round(target.width * scale));
  const height = Math.max(1, Math.round(target.height * scale));
  const work = sizedCanvas(width, height);
  const context = context2d(work);
  context.drawImage(target, 0, 0, width, height);
  const pixels = context.getImageData(0, 0, width, height).data;
  work.width = work.height = 0;

  const wanted = (i: number) => (mode === "remove-area" ? pixels[i * 4 + 3] > 20 : pixels[i * 4 + 3] < 235);
  const startX = Math.min(width - 1, Math.max(0, Math.floor((x / target.width) * width)));
  const startY = Math.min(height - 1, Math.max(0, Math.floor((y / target.height) * height)));
  if (!wanted(startY * width + startX)) return null;

  const seen = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0, tail = 0;
  let left = startX, right = startX, top = startY, bottom = startY;
  const visit = (i: number) => {
    if (seen[i] || !wanted(i)) return;
    seen[i] = 1;
    queue[tail++] = i;
  };
  visit(startY * width + startX);
  while (head < tail) {
    const i = queue[head++];
    const px = i % width, py = (i - px) / width;
    left = Math.min(left, px); right = Math.max(right, px);
    top = Math.min(top, py); bottom = Math.max(bottom, py);
    if (px > 0) visit(i - 1);
    if (px < width - 1) visit(i + 1);
    if (py > 0) visit(i - width);
    if (py < height - 1) visit(i + width);
  }
  if (mode === "fill-area" && (left === 0 || top === 0 || right === width - 1 || bottom === height - 1)) return null;

  // Grow the patch by two pixels so no faint rim is left behind.
  const pad = 2;
  const boxX = Math.max(0, left - pad), boxY = Math.max(0, top - pad);
  const boxWidth = Math.min(width, right + pad + 1) - boxX;
  const boxHeight = Math.min(height, bottom + pad + 1) - boxY;
  const shape = sizedCanvas(boxWidth, boxHeight);
  const shapeContext = context2d(shape);
  const image = shapeContext.createImageData(boxWidth, boxHeight);
  for (let i = 0; i < tail; i++) {
    const px = queue[i] % width, py = (queue[i] - px) / width;
    for (let dy = -pad; dy <= pad; dy++) {
      for (let dx = -pad; dx <= pad; dx++) {
        const u = px + dx - boxX, v = py + dy - boxY;
        if (u >= 0 && v >= 0 && u < boxWidth && v < boxHeight) image.data[(v * boxWidth + u) * 4 + 3] = 255;
      }
    }
  }
  shapeContext.putImageData(image, 0, 0);
  const toTarget = target.width / width;
  return { shape, x: boxX * toTarget, y: boxY * toTarget, width: boxWidth * toTarget, height: boxHeight * (target.height / height) };
}

/** Whether tapping this point (in canvas pixels) would change anything. */
export function hasArea(target: HTMLCanvasElement, mode: "remove-area" | "fill-area", x: number, y: number) {
  const area = findArea(target, mode, x, y);
  if (area) area.shape.width = area.shape.height = 0;
  return area !== null;
}

function paintArea(target: HTMLCanvasElement, original: ImageBitmap, mode: "remove-area" | "fill-area", x: number, y: number) {
  const area = findArea(target, mode, x, y);
  if (!area) return;
  const context = context2d(target);
  if (mode === "remove-area") {
    context.globalCompositeOperation = "destination-out";
    context.drawImage(area.shape, area.x, area.y, area.width, area.height);
  } else {
    const patch = sizedCanvas(Math.ceil(area.width), Math.ceil(area.height));
    const patchContext = context2d(patch);
    patchContext.drawImage(area.shape, 0, 0, area.width, area.height);
    patchContext.globalCompositeOperation = "source-in";
    patchContext.drawImage(original, -area.x, -area.y, target.width, target.height);
    context.globalCompositeOperation = "source-over";
    context.drawImage(patch, area.x, area.y);
    patch.width = patch.height = 0;
  }
  context.globalCompositeOperation = "source-over";
  area.shape.width = area.shape.height = 0;
}

/** Brings back the photo inside an outline, working only on the outline's bounding box. */
function paintPicked(target: HTMLCanvasElement, original: ImageBitmap, mask: ImageBitmap, box: [number, number, number, number]) {
  const [x0, y0, x1, y1] = box;
  const x = Math.floor(x0 * target.width), y = Math.floor(y0 * target.height);
  const width = Math.min(target.width - x, Math.ceil((x1 - x0) * target.width) + 1);
  const height = Math.min(target.height - y, Math.ceil((y1 - y0) * target.height) + 1);
  if (width < 1 || height < 1) return;
  const patch = sizedCanvas(width, height);
  const context = context2d(patch);
  context.imageSmoothingQuality = "high";
  context.drawImage(mask, x0 * mask.width, y0 * mask.height, (x1 - x0) * mask.width + 1, (y1 - y0) * mask.height + 1, 0, 0, width, height);
  context.globalCompositeOperation = "source-in";
  const scaleX = original.width / target.width, scaleY = original.height / target.height;
  context.drawImage(original, x * scaleX, y * scaleY, width * scaleX, height * scaleY, 0, 0, width, height);
  const out = context2d(target);
  out.globalCompositeOperation = "source-over";
  out.drawImage(patch, x, y);
  patch.width = patch.height = 0;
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
    if (stroke.mode === "add-mask") {
      if (stroke.mask && stroke.box) paintPicked(target, original, stroke.mask, stroke.box);
      continue;
    }
    if (stroke.mode === "remove-area" || stroke.mode === "fill-area") {
      paintArea(target, original, stroke.mode, stroke.points[0].x * scale, stroke.points[0].y * scale);
      continue;
    }
    context.globalCompositeOperation = stroke.mode === "erase" ? "destination-out" : "source-over";
    context.strokeStyle = stroke.mode === "erase" ? "#000" : (pattern as CanvasPattern);
    context.lineWidth = stroke.size * scale;
    context.beginPath();
    const [first, ...rest] = stroke.points;
    if (rest.every((point) => point.x === first.x && point.y === first.y)) {
      // A single tap has no line to stroke, so paint a dot.
      context.fillStyle = context.strokeStyle;
      context.arc(first.x * scale, first.y * scale, context.lineWidth / 2, 0, Math.PI * 2);
      context.fill();
      continue;
    }
    context.moveTo(first.x * scale, first.y * scale);
    for (const point of rest) context.lineTo(point.x * scale, point.y * scale);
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
export type ExportKind = { mime: "image/png" | "image/jpeg" | "image/webp"; ext: "png" | "jpg" | "webp" };

/** Same format as the uploaded photo where possible. JPG can't be transparent, so it needs a background. */
export function exportKind(upload: "png" | "jpeg" | "webp", background: string | null): ExportKind {
  if (upload === "jpeg" && background) return { mime: "image/jpeg", ext: "jpg" };
  if (upload === "webp") return { mime: "image/webp", ext: "webp" };
  return { mime: "image/png", ext: "png" };
}

export async function exportImage(original: ImageBitmap, mask: ImageBitmap, options: MaskOptions, strokes: Stroke[], kind: ExportKind, background: string | null) {
  const target = sizedCanvas(original.width, original.height);
  try {
    drawBase(target, original, mask, options);
    paintStrokes(target, original, strokes);
    if (background) {
      // The cutout goes on top of a plain colour.
      const flat = sizedCanvas(original.width, original.height);
      const context = context2d(flat);
      context.fillStyle = background;
      context.fillRect(0, 0, flat.width, flat.height);
      context.drawImage(target, 0, 0);
      target.width = target.height = 0;
      try { return await toBlob(flat, kind); } finally { flat.width = flat.height = 0; }
    }
    return await toBlob(target, kind);
  } finally {
    target.width = target.height = 0;
  }
}

async function toBlob(canvas: HTMLCanvasElement, kind: ExportKind) {
  const blob = "convertToBlob" in canvas
    ? await (canvas as unknown as OffscreenCanvas).convertToBlob({ type: kind.mime, quality: 0.95 })
    : await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, kind.mime, 0.95));
  // A browser that can't write this format falls back to PNG; say so instead of mislabelling it.
  if (!blob) throw new Error("Export failed.");
  if (blob.type !== kind.mime) throw new Error(`This browser can't save ${kind.ext.toUpperCase()} files.`);
  return blob;
}
